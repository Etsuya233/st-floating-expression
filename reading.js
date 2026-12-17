import { findMessageScene, matchSceneFilename } from './scene-background.js';

// A display-only Regex script can remove every tag before the Markdown is
// rendered. Keep the markers from chat history and align the following speech
// with real text nodes. Never write markers into SillyTavern's saved messages.
const tag = /<expression\s*>\s*([^<>]+?)\s*<\/expression\s*>/gi;

function withoutReasoning(raw) {
    return raw.replace(/<(think|reasoning)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi, '');
}

export function readingCues(raw, rules, committed = raw) {
    const text = withoutReasoning(raw);
    const cues = [];
    for (const match of text.matchAll(tag)) {
        const parts = match[1].split(/[|｜]/).map(part => part.trim());
        if (parts.length > 2 || parts.some(part => !part)) continue;
        const label = parts.pop();
        cues.push({ name: parts[0] || '', label, index: match.index, start: match.index + match[0].length });
    }
    if (rules?.filenames?.length) {
        // Keep draft tags out of the visible text, but only display committed scenes.
        const limit = committed === raw ? text.length : withoutReasoning(committed).length;
        for (const match of text.matchAll(rules.regex)) {
            const start = match.index + match[0].length;
            const value = match[1]?.trim();
            const scene = value && start <= limit
                ? matchSceneFilename(value, rules.filenames).filename : null;
            cues.push({ scene, index: match.index, start });
        }
        cues.sort((a, b) => a.index - b.index);
    } else if (cues.length) {
        // A disabled background must not turn a trailing expression into an
        // inline cue just because the standard scene tag follows it.
        const last = cues.at(-1);
        const tail = text.slice(last.start).trim();
        if ((tail.startsWith('[scene:') || tail.startsWith('[scene：')) && tail.indexOf(']') === tail.length - 1) {
            last.start = text.length;
        }
    }
    for (const [i, cue] of cues.entries()) {
        cue.prefix = i ? '' : text.slice(0, cue.index);
        cue.speech = text.slice(cue.start, cues[i + 1]?.index);
    }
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

// Adjacent tags share the next paragraph. If all tags of one kind come
// after the prose, they describe the whole reply, in either order.
function textRanges(body, row, cues) {
    const lastText = cues.findLastIndex(cue => cue.speech.trim());
    if (lastText < 0) return cues.map(() => row);
    const ranges = locate(body, cues);
    for (let i = lastText - 1; i >= 0; i--) {
        if (!cues[i].speech.trim()) ranges[i] = ranges[i + 1];
    }
    if (lastText === cues.length - 1) return ranges;
    const trailingScene = cues.findIndex(cue => cue.scene) > lastText;
    const trailingExpression = cues.findIndex(cue => cue.label) > lastText;
    for (let i = lastText + 1; i < cues.length; i++) {
        if (cues[i].label ? trailingExpression : trailingScene) ranges[i] = row;
    }
    return ranges;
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

function createMessagePlayer(getSettings, onCue) {
    let current, timer, position = 0;

    function pause() {
        clearTimeout(timer);
        timer = undefined;
    }

    function stop() {
        pause();
        current = undefined;
        position = 0;
    }

    function display() {
        const { cues } = current;
        const { readingLoop, readingInterval } = getSettings();
        const next = position + 1 < cues.length ? position + 1 : 0;
        const advance = cues.length > 1 && (next !== 0 || readingLoop);
        onCue(cues[position] ?? null, advance ? [cues[next]] : []);
        timer = undefined;
        if (advance) {
            const delay = Math.min(2147483647, Math.max(500, readingInterval * 1000 || 3000));
            timer = setTimeout(() => {
                position = (position + 1) % current.cues.length;
                display();
            }, delay);
        }
    }

    function play(entry, force) {
        if (current && current.message === entry.message) {
            // Streaming can append tags without changing the sequence already played.
            const unchanged = current.cues.every((cue, i) => {
                const other = entry.cues[i];
                return other && cue.message === other.message && cue.name === other.name && cue.label === other.label;
            });
            if (unchanged) {
                current = entry;
                const finished = position + 1 >= entry.cues.length && !getSettings().readingLoop;
                if (!force && (timer != null || finished || entry.cues.length < 2)) return;
            } else {
                position = 0;
            }
        } else {
            position = 0;
        }
        clearTimeout(timer);
        current = entry;
        display();
    }

    return { play, pause, stop };
}

function sameCue(a, b) {
    return a === b || (a && b && a.message === b.message && !!a.cues === !!b.cues
        && a.name === b.name && a.label === b.label);
}

function sameFiles(a, b) {
    if (a === b) return true;
    if (!a || !b || a.length !== b.length) return false;
    const names = new Set(a);
    return b.every(name => names.has(name));
}

// The last expression and location may come from different unloaded replies.
// Once we find either, only look for the other in older messages.
function readHistory(messages, first, rules) {
    let last, scene;
    const sources = [];
    const followScenes = !!rules?.filenames?.length;
    for (let id = Math.min(first, messages.length) - 1; id >= 0; id--) {
        const message = messages[id];
        if (!message || message.is_user || message.is_system) continue;
        const cue = !last && readingCues(message.mes || '').at(-1);
        const location = followScenes && !scene
            && findMessageScene(withoutReasoning(rules.sceneText(message) ?? ''), rules.regex, rules.filenames);
        if (cue || location) sources.push({ id, message, raw: message.mes });
        if (cue) last = { name: cue.name, label: cue.label, message };
        if (location) scene = location;
        if (last && (scene || !followScenes)) break;
    }
    return { first, messages, last, scene, sources };
}

export function createReader({ getContext, getSettings, onCue, scenes, paused = false }) {
    const player = createMessagePlayer(getSettings, onCue);
    let chat, observer, resize, frame, timer;
    let entries = [], backgrounds = [], cache = new WeakMap();
    let streaming = false, dirty = true, force = true;
    let shown, pending, history;
    let sceneRegex, sceneFiles;

    function hiddenDraft(context) {
        if (getSettings().streamDetection) return null;
        // Prompt previews and background requests can start a generation
        // without streaming a chat reply. Only hide the actual draft.
        const processor = context.streamingProcessor;
        if (!('streamingProcessor' in context)) return streaming ? context.chat?.at(-1) : null;
        if (!processor || processor.isFinished || processor.isStopped || processor.type === 'impersonate') return null;
        return context.chat?.[processor.messageId];
    }

    function rebuild() {
        const byMessage = getSettings().readingGranularity === 'message';
        const rules = scenes?.readingRules();
        // A catalog fetch returns a fresh array even when nothing changed.
        if (sceneRegex !== rules?.regex || !sameFiles(sceneFiles, rules?.filenames)) {
            history = undefined;
            cache = new WeakMap();
        }
        sceneRegex = rules?.regex;
        sceneFiles = rules?.filenames;
        const context = getContext();
        const messages = context.chat || [];
        const draft = hiddenDraft(context);
        const bodies = chat.querySelectorAll('.mes[mesid] .mes_text');
        entries = [];
        backgrounds = [];
        const first = Number(bodies[0]?.closest('.mes').getAttribute('mesid'));
        if (history?.first !== first || history?.messages !== messages) {
            history = readHistory(messages, first, rules);
        }
        let last = history.last;
        if (last) entries.push(last);
        if (history.scene) backgrounds.push({ scene: history.scene });
        for (const body of bodies) {
            const row = body.closest('.mes');
            const message = messages[row.getAttribute('mesid')];
            if (!message || message.is_user || message.is_system || message === draft) continue;
            const raw = message.mes || '';
            const committed = rules?.sceneText(message);
            let data = cache.get(body);
            if (data?.raw !== raw || data.committed !== committed) {
                const cues = readingCues(raw, rules, committed);
                data = { raw, committed, cues };
                cache.set(body, data);
            }
            if (byMessage) {
                const scene = data.cues.findLast(cue => cue.scene)?.scene;
                if (scene) backgrounds.push({ scene, range: row });
                const cues = data.cues.filter(cue => cue.label).map(({ name, label }) => ({ name, label, message }));
                if (cues.length) last = cues.at(-1);
                else if (last) cues.push(last);
                entries.push({ message, range: row, cues });
                continue;
            }
            data.ranges ??= textRanges(body, row, data.cues);
            data.cues.forEach((cue, index) => {
                const range = data.ranges[index];
                if (!range) return;
                if (cue.scene) backgrounds.push({ scene: cue.scene, range });
                if (cue.label) entries.push({ name: cue.name, label: cue.label, message, range });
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
        const scene = backgrounds[activeIndex(backgrounds, line, bottom)]?.scene ?? null;
        const target = { cue, scene };
        const same = other => other && other.scene === scene && sameCue(other.cue, cue);
        if (!force && same(pending)) {
            pending = target;
            return;
        }
        const interrupted = pending !== undefined;
        clearTimeout(timer);
        pending = undefined;
        if (!force && same(shown)) {
            if (cue?.cues && (shown.cue !== cue || interrupted)) player.play(cue, false);
            shown = target;
            return;
        }
        function emit(next, immediate) {
            const previous = shown;
            shown = next;
            pending = undefined;
            if (immediate || previous?.scene !== next.scene) scenes?.showReadingScene(next.scene);
            if (next.cue?.cues) player.play(next.cue, immediate);
            else {
                player.stop();
                if (immediate || !sameCue(previous?.cue, next.cue)) {
                    onCue(next.cue, [entries[index + 1], entries[index - 1]].filter(entry => entry && !entry.cues));
                }
            }
        }
        if (force) emit(target, true);
        else {
            player.pause();
            pending = target;
            timer = setTimeout(() => emit(pending, false), 90);
        }
        force = false;
    }

    function schedule() {
        if (!paused && chat && frame == null) frame = requestAnimationFrame(update);
    }

    function setPaused(value) {
        if (paused === value) return;
        paused = value;
        // Keep tracking edits while covered. Reconcile the reading line once
        // on return, retaining the current expression in an unchanged message.
        if (!paused) return refresh();
        player.pause();
        clearTimeout(timer);
        pending = undefined;
        cancelAnimationFrame(frame);
        frame = null;
    }

    function refresh() {
        clearTimeout(timer);
        pending = undefined;
        // Check only the (at most two) replies supplying the inherited state.
        if (history?.sources.some(({ id, message, raw }) => history.messages[id] !== message || message.mes !== raw)) {
            history = undefined;
        }
        force = dirty = true;
        schedule();
    }

    function onMessageChanged(id) {
        // An edit can introduce a newer tag in a previously unmarked reply.
        const index = Number(id);
        if (history && (!Number.isInteger(index) || index < history.first)) history = undefined;
        refresh();
    }

    function onMessageReceived(id) {
        if (Number(id) === getContext().chat.length - 1) streaming = false;
        onMessageChanged(id);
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
        player.stop();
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
        backgrounds = [];
        cache = new WeakMap();
    }

    function setStreaming(value) {
        streaming = value;
        if (!value) refresh();
    }

    return { start, stop, refresh, onMessageChanged, onMessageReceived, setStreaming, setPaused };
}
