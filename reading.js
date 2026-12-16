// A display-only Regex script can remove every tag before the Markdown is
// rendered. Keep the markers from chat history and align the following speech
// with real text nodes. Never write markers into SillyTavern's saved messages.
const tag = /<expression\s*>\s*([^<>]+?)\s*<\/expression\s*>/gi;

export function readingCues(raw) {
    const text = raw.replace(/<(think|reasoning)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi, '');
    const cues = [];
    for (const match of text.matchAll(tag)) {
        const parts = match[1].split(/[|｜]/).map(part => part.trim());
        if (parts.length > 2 || parts.some(part => !part)) continue;
        const label = parts.pop();
        const previous = cues.at(-1);
        if (previous) previous.speech = text.slice(previous.start, match.index);
        const prefix = previous ? '' : text.slice(0, match.index);
        cues.push({ name: parts[0] || '', label, prefix, start: match.index + match[0].length });
    }
    if (cues.length) cues.at(-1).speech = text.slice(cues.at(-1).start);
    return cues;
}

// Markdown formatting, smart quotes and whitespace can differ. Return offsets
// into the normalized DOM text, advancing even for repeated lines of dialogue.
function normalize(text) {
    return text.replace(/<[^>]+>/g, '').replace(/[^\p{L}\p{N}\p{So}]/gu, '');
}

export function speechOffsets(cues, rendered) {
    const prefix = normalize(cues[0]?.prefix || '');
    let cursor = rendered.startsWith(prefix) ? prefix.length : 0;
    return cues.map(({ speech }) => {
        const plain = normalize(speech);
        for (let size = plain.length; size > 0; size = Math.min(32, Math.floor(size / 2))) {
            const index = rendered.indexOf(plain.slice(0, size), cursor);
            if (index >= 0) {
                cursor = index + size;
                return index;
            }
            if (size <= 4) break;
        }
        return -1;
    });
}

function locate(body, cues) {
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    let rendered = '';
    const chunks = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.parentElement.closest('expression, script, style, [hidden]')) continue;
        const plain = node.data.replace(/[^\p{L}\p{N}\p{So}]/gu, '');
        if (!plain) continue;
        chunks.push({ node, start: rendered.length });
        rendered += plain;
    }
    let chunk = 0, matches, pos;
    return speechOffsets(cues, rendered).map(index => {
        if (index < 0) return null;
        while (chunks[chunk + 1]?.start <= index) {
            chunk++;
            matches = undefined;
        }
        const { node, start } = chunks[chunk];
        if (!matches) {
            matches = node.data.matchAll(/[\p{L}\p{N}\p{So}]/gu);
            pos = start;
        }
        for (const match of matches) {
            pos += match[0].length;
            if (pos > index) {
                const range = document.createRange();
                range.setStart(node, match.index);
                range.setEnd(node, match.index + match[0].length);
                return range;
            }
        }
        return null;
    });
}

// Find the last paragraph that crossed the reading line. Live ranges account
// for wrapping, image loads and resizes without measuring every line on scroll.
export function activeIndex(entries, line, atBottom) {
    if (atBottom) return entries.length - 1;
    let low = 0, high = entries.length;
    while (low < high) {
        const mid = (low + high) >>> 1;
        const top = entries[mid].range?.getBoundingClientRect().top ?? -Infinity;
        if (top <= line) low = mid + 1;
        else high = mid;
    }
    return low - 1;
}

export function createReader({ getContext, getSettings, onCue }) {
    let chat, observer, resize, frame, timer;
    let entries = [], cache = new WeakMap();
    let streaming = false, dirty = true, force = true;
    let shown, pending, history;

    function rebuild() {
        const messages = getContext().chat || [];
        const bodies = chat.querySelectorAll('.mes[mesid] .mes_text');
        entries = [];
        let name = '';
        // A label-only cue can inherit its speaker from outside loaded history.
        const first = Number(bodies[0]?.closest('.mes').getAttribute('mesid'));
        if (history?.first !== first || history?.messages !== messages) {
            let last;
            for (let id = Math.min(first, messages.length) - 1; id >= 0 && !name; id--) {
                const message = messages[id];
                if (!message || message.is_user || message.is_system) continue;
                for (const cue of readingCues(message.mes || '').reverse()) {
                    last ??= { label: cue.label, message };
                    if (cue.name) {
                        name = cue.name;
                        break;
                    }
                }
            }
            history = { first, messages, last, name };
        }
        name = history.name;
        if (history.last) entries.push({ ...history.last, name });
        for (const body of bodies) {
            const message = messages[body.closest('.mes').getAttribute('mesid')];
            if (!message || message.is_user || message.is_system) continue;
            if (streaming && !getSettings().streamDetection && message === messages.at(-1)) continue;
            const raw = message.mes || '';
            let data = cache.get(body);
            if (data?.raw !== raw) {
                const cues = readingCues(raw);
                data = { raw, cues, ranges: cues.length ? locate(body, cues) : [] };
                cache.set(body, data);
            }
            data.cues.forEach((cue, index) => {
                name = cue.name || name;
                const range = data.ranges[index];
                if (range) entries.push({ name, label: cue.label, message, range });
            });
        }
        dirty = false;
    }

    function update() {
        frame = null;
        if (dirty) rebuild();
        const rect = chat.getBoundingClientRect();
        const top = Math.max(0, rect.top);
        const height = Math.min(window.innerHeight, rect.bottom) - top;
        if (height <= 0) return;
        const line = top + height * (getSettings().readingLine ?? 40) / 100;
        const bottom = chat.scrollHeight - chat.scrollTop - chat.clientHeight <= 2;
        const index = activeIndex(entries, line, bottom);
        const cue = entries[index] || null;
        const same = other => other === cue || (other && cue && other.message === cue.message
            && other.name === cue.name && other.label === cue.label);
        if (!force && same(pending)) return;
        clearTimeout(timer);
        pending = undefined;
        if (!force && same(shown)) return;
        const emit = () => {
            shown = cue;
            pending = undefined;
            onCue(cue, [entries[index + 1], entries[index - 1]].filter(Boolean));
        };
        if (force) emit();
        else {
            pending = cue;
            timer = setTimeout(emit, 90);
        }
        force = false;
    }

    function schedule() {
        if (chat && frame == null) frame = requestAnimationFrame(update);
    }

    function refresh() {
        history = undefined;
        force = dirty = true;
        schedule();
    }

    function start() {
        if (chat) return refresh();
        chat = document.getElementById('chat');
        if (!chat) return;
        chat.classList.add('fe-reading');
        chat.addEventListener('scroll', schedule, { passive: true });
        resize = new ResizeObserver(schedule);
        resize.observe(chat);
        observer = new MutationObserver(records => {
            for (const record of records) {
                const element = record.target.nodeType === 1 ? record.target : record.target.parentElement;
                const body = element?.closest('.mes_text');
                if (body) cache.delete(body);
                if (body || element === chat || record.attributeName === 'mesid'
                    || [...record.addedNodes, ...record.removedNodes].some(node => node.matches?.('.mes, .mes_text'))) dirty = true;
            }
            if (dirty) schedule();
        });
        observer.observe(chat, { subtree: true, childList: true, characterData: true, attributeFilter: ['mesid'] });
        chat.addEventListener('load', schedule, true);
        refresh();
    }

    function stop() {
        observer?.disconnect();
        resize?.disconnect();
        chat?.removeEventListener('scroll', schedule);
        chat?.removeEventListener('load', schedule, true);
        chat?.classList.remove('fe-reading');
        cancelAnimationFrame(frame);
        clearTimeout(timer);
        chat = frame = shown = pending = history = null;
        streaming = false;
        entries = [];
        cache = new WeakMap();
    }

    function setStreaming(value) {
        streaming = value;
        if (!value) refresh();
    }

    return { start, stop, refresh, setStreaming };
}
