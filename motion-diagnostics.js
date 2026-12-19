// Count only events the sampler actually receives. Adding a separate
// sensor listener here would keep the sensors alive while a panel is open.
export let motionTrace = null;

// Only report fixed categories. Drawer IDs from third-party plugins can
// contain user-defined names, and focused elements can contain chat text.
const drawerNames = new Map([
    ['rm_extensions_block', 'extensions'], ['right-nav-panel', 'characters'],
    ['left-nav-panel', 'ai'], ['WorldInfo', 'world'], ['rm_api_block', 'connection'],
    ['AdvancedFormatting', 'format'], ['user-settings-block', 'settings'],
    ['Backgrounds', 'backgrounds'], ['PersonaManagement', 'personas'],
]);

function traceDrawers(trace, options) {
    const bar = document.getElementById('top-settings-holder');
    if (!bar) return;
    const drawers = [...bar.querySelectorAll('.drawer > .drawer-content')];
    const names = new Map(drawers.map(el => [el, drawerNames.get(el.id) ?? 'other']));
    const open = new Set();
    let touchedToggle, probeTimer;
    function cancelProbe() {
        clearTimeout(probeTimer);
        touchedToggle = null;
    }
    document.addEventListener('pointerdown', event => {
        cancelProbe();
        if (event.pointerType === 'touch') {
            touchedToggle = event.target.closest?.('.drawer-toggle');
        }
    }, options);
    for (const type of ['keydown', 'pointercancel', 'visibilitychange']) {
        document.addEventListener(type, cancelProbe, options);
    }
    options.signal.addEventListener('abort', cancelProbe);

    // Separate losing focus from the next physical tap. Only intervene on
    // the exact touched control, never on an editor or another drawer.
    function probeAfterClose(panel) {
        const name = names.get(panel);
        if (name !== 'characters' && name !== 'extensions') return;
        const toggle = touchedToggle;
        const icon = document.activeElement;
        if (!toggle || toggle.parentElement !== panel.parentElement ||
            !toggle.contains(icon) || !icon.matches('.drawer-icon, .drawer-toggle')) {
            trace.mark('skip-focus-' + name);
            return;
        }
        trace.mark('armed-' + name);
        probeTimer = setTimeout(() => {
            if (document.hidden || open.size || !icon.isConnected ||
                document.activeElement !== icon || !toggle.contains(icon)) {
                trace.mark('skip-focus-' + name);
                return;
            }
            snapshot();
            trace.mark('blur-' + name);
            icon.blur();
            snapshot();
            trace.mark('after-focus-' + focus + '-hover-' + hover);
        }, 3000);
    }
    const observer = new MutationObserver(records => {
        for (const { target } of records) track(target);
    });
    function track(el) {
        const active = el.classList.contains('openDrawer');
        if (active === open.has(el)) return;
        if (active) {
            open.add(el);
            cancelProbe();
        } else {
            open.delete(el);
        }
        trace.mark((active ? 'open-' : 'close-') + names.get(el));
        if (!active) probeAfterClose(el);
    }
    for (const drawer of drawers) {
        track(drawer);
        observer.observe(drawer, { attributeFilter: ['class'] });
    }
    options.signal.addEventListener('abort', () => observer.disconnect());
    function transition(event) {
        if (!names.has(event.target) || !['height', 'display', 'clip-path', 'translate'].includes(event.propertyName)) return;
        const phase = event.type === 'transitioncancel' ? 'cancel' : 'end';
        trace.mark(phase + '-' + names.get(event.target) + '-' + event.propertyName);
    }
    bar.addEventListener('transitionend', transition, options);
    bar.addEventListener('transitioncancel', transition, options);

    function region(element) {
        const panel = element?.closest('.drawer')?.querySelector('.drawer-content');
        if (names.has(panel)) return names.get(panel);
        if (element?.closest('#extensionsMenuButton, #extensionsMenu')) return 'wand';
        if (element?.closest('#chat, #send_form')) return 'chat';
        return element && element !== document.body ? 'other' : 'none';
    }
    let focus, hover;
    function snapshot() {
        const nextFocus = region(document.activeElement);
        const nextHover = region(bar.querySelector('.drawer:hover'));
        if (nextFocus !== focus) trace.mark('focus-' + nextFocus);
        if (nextHover !== hover) trace.mark('hover-' + nextHover);
        focus = nextFocus;
        hover = nextHover;
    }
    snapshot();
    for (const type of ['focusin', 'focusout', 'click', 'pointerover', 'pointerout']) {
        document.addEventListener(type, snapshot, options);
    }
}

function record(getStatus, done) {
    const started = performance.now();
    const lines = ['end(s) duration(ms) rAF p95(ms) max(ms) orientation motion parallax source events'];
    const events = [];
    const intervals = [];
    let previous = started;
    let start = started;
    let frame;
    const trace = {
        orientation: 0, motion: 0, frames: 0,
        mark(name) {
            if (events.length < 32) events.push(name + '@' + Math.round(performance.now() - started));
        },
    };
    motionTrace = trace;
    trace.mark('focus-test');

    function flush(now) {
        intervals.sort((a, b) => a - b);
        const p95 = intervals[Math.floor(intervals.length * 0.95)];
        lines.push([
            ((now - started) / 1000).toFixed(2), Math.round(now - start), intervals.length,
            p95 === undefined ? '-' : Math.round(p95), intervals.length ? Math.round(intervals.at(-1)) : '-',
            trace.orientation, trace.motion,
            trace.frames, getStatus().source ?? 'off', ...events,
        ].join(' '));
        start = now;
        intervals.length = events.length = 0;
        trace.orientation = trace.motion = trace.frames = 0;
    }

    function tick() {
        const now = performance.now();
        intervals.push(now - previous);
        previous = now;
        if (now - start >= 1000) flush(now);
        frame = requestAnimationFrame(tick);
    }

    const controller = new AbortController();
    const options = { capture: true, passive: true, signal: controller.signal };
    document.addEventListener('pointerdown', () => trace.mark('tap'), options);
    traceDrawers(trace, options);
    document.addEventListener('visibilitychange', () => trace.mark(document.hidden ? 'hidden' : 'visible'), options);
    frame = requestAnimationFrame(tick);
    const timeout = setTimeout(stop, 30000);
    function stop() {
        clearTimeout(timeout);
        cancelAnimationFrame(frame);
        controller.abort();
        motionTrace = null;
        flush(performance.now());
        done(lines.join('\n'));
    }
    return stop;
}

async function copyReport(report, button, status) {
    const text = report.value;
    if (!text || report.hidden) return;
    let copied = false;
    if (globalThis.isSecureContext && navigator.clipboard?.writeText) {
        try {
            await navigator.clipboard.writeText(text);
            copied = true;
        } catch {
            // The WebView can deny clipboard access even in a secure context.
        }
    }
    if (report.hidden || report.value !== text) return;
    if (!copied) {
        // Keep this synchronous on LAN HTTP so the tap still authorizes copy.
        report.focus({ preventScroll: true });
        report.select();
        report.setSelectionRange(0, text.length);
        try {
            copied = document.execCommand('copy');
        } catch {
            // Leave the actual report selected for the native copy menu.
        }
        if (copied) button.focus({ preventScroll: true });
    }
    status.textContent = copied ? 'Report copied.' : 'Report selected. Long-press the text and choose Copy.';
}

export function bindMotionDiagnostics(getStatus) {
    const button = document.getElementById('fe_trace_start');
    const report = document.getElementById('fe_trace_result');
    if (!button || !report) return;
    const copy = document.getElementById('fe_trace_copy');
    const status = document.getElementById('fe_trace_copy_status');
    if (copy && status) copy.addEventListener('click', () => copyReport(report, copy, status));
    const label = button.textContent;
    let stop;
    button.addEventListener('click', () => {
        if (stop) return stop();
        report.hidden = true;
        if (copy) copy.hidden = true;
        if (status) status.textContent = '';
        button.textContent = 'Stop recording';
        stop = record(getStatus, text => {
            stop = null;
            button.textContent = label;
            report.value = text;
            report.hidden = false;
            if (copy && status) copy.hidden = false;
        });
    });
}
