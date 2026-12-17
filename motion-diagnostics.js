// Count only events the sampler actually receives. Adding a separate
// sensor listener here would keep the sensors alive while a panel is open.
export let motionTrace = null;

function record(getStatus, done) {
    const started = performance.now();
    const lines = ['end(s) duration(ms) rAF p95(ms) orientation motion parallax source events'];
    const events = [];
    const intervals = [];
    let previous = started;
    let start = started;
    let frame;
    const trace = {
        orientation: 0, motion: 0, frames: 0,
        mark(name) {
            if (events.length < 12) events.push(name + '@' + Math.round(performance.now() - started));
        },
    };
    motionTrace = trace;

    function flush(now) {
        intervals.sort((a, b) => a - b);
        const p95 = intervals[Math.floor(intervals.length * 0.95)];
        lines.push([
            ((now - started) / 1000).toFixed(2), Math.round(now - start), intervals.length,
            p95 === undefined ? '-' : Math.round(p95), trace.orientation, trace.motion,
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
    document.addEventListener('focusin', () => trace.mark('focus'), options);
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

export function bindMotionDiagnostics(getStatus) {
    const button = document.getElementById('fe_trace_start');
    const report = document.getElementById('fe_trace_result');
    const label = button.textContent;
    let stop;
    button.addEventListener('click', () => {
        if (stop) return stop();
        report.hidden = true;
        button.textContent = 'Stop recording';
        stop = record(getStatus, text => {
            stop = null;
            button.textContent = label;
            report.value = text;
            report.hidden = false;
        });
    });
}
