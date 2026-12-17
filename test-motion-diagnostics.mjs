import assert from 'node:assert/strict';
import test from 'node:test';
import { bindMotionDiagnostics, motionTrace } from './motion-diagnostics.js';

test('motion recording is opt-in, stops automatically and can be stopped early', t => {
    let now = 0, frame, timeout;
    const button = new EventTarget();
    button.textContent = 'Record 30 s';
    const report = { hidden: true };
    globalThis.document = Object.assign(new EventTarget(), {
        getElementById: id => ({ fe_trace_start: button, fe_trace_result: report })[id],
    });
    globalThis.requestAnimationFrame = fn => frame = fn;
    globalThis.cancelAnimationFrame = () => frame = null;
    t.mock.method(performance, 'now', () => now);
    t.mock.method(globalThis, 'setTimeout', (fn, delay) => {
        assert.equal(delay, 30000);
        timeout = fn;
    });
    t.mock.method(globalThis, 'clearTimeout', () => timeout = null);
    const click = () => button.dispatchEvent(new Event('click'));
    bindMotionDiagnostics(() => ({ source: 'motion' }));
    assert.equal(motionTrace, null);
    assert.equal(frame, undefined);
    click();
    motionTrace.orientation++;
    motionTrace.frames++;
    now = 500;
    motionTrace.mark('resume');
    document.dispatchEvent(new Event('pointerdown'));
    for (; now <= 1000; now += 10) frame();
    now = 30000;
    timeout();
    assert.match(report.value, /1\.00 1000 51 10 500 1 0 1 motion resume@500 tap@500/);
    assert.equal(report.hidden, false);
    assert.equal(motionTrace, null);
    assert.equal(frame, null);
    click();
    assert.equal(report.hidden, true);
    click();
    assert.doesNotMatch(report.value, /tap@/);
    assert.equal(motionTrace, null);
    assert.equal(timeout, null);
    assert.equal(frame, null);
});

test('drawer recording reports state changes without copying arbitrary identifiers', t => {
    const bar = new EventTarget();
    const button = new EventTarget();
    const report = {};
    let open = false, hover = false, notify, disconnected = false;
    const panel = { id: 'right-nav-panel', classList: { contains: () => open } };
    const other = { id: 'private-plugin-name', classList: { contains: () => true } };
    const icon = { closest: () => ({ querySelector: () => panel }) };
    bar.querySelectorAll = () => [panel, other];
    bar.querySelector = () => hover ? icon : null;
    globalThis.MutationObserver = class {
        constructor(fn) { notify = fn; }
        observe() {}
        disconnect() { disconnected = true; }
    };
    globalThis.document = Object.assign(new EventTarget(), {
        getElementById: id => ({ fe_trace_start: button, fe_trace_result: report, 'top-settings-holder': bar })[id],
    });
    globalThis.requestAnimationFrame = () => 1;
    globalThis.cancelAnimationFrame = () => {};
    t.after(() => { delete globalThis.MutationObserver; });
    bindMotionDiagnostics(() => ({ source: null }));
    button.dispatchEvent(new Event('click'));
    open = hover = true;
    document.activeElement = icon;
    document.dispatchEvent(new Event('focusin'));
    notify([{ target: panel }]);
    open = false;
    notify([{ target: panel }]);
    hover = false;
    document.activeElement = null;
    document.dispatchEvent(new Event('click'));
    button.dispatchEvent(new Event('click'));
    assert.match(report.value, /open-other@.*focus-characters@.*hover-characters@.*open-characters@.*close-characters@.*focus-none@.*hover-none@/);
    assert.doesNotMatch(report.value, /private-plugin-name/);
    assert.ok(disconnected);
});
