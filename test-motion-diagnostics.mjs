import assert from 'node:assert/strict';
import test from 'node:test';
import { bindMotionDiagnostics, motionTrace } from './motion-diagnostics.js';

test('motion recording is opt-in, stops automatically and can be stopped early', t => {
    let now = 0, frame, timeout;
    const button = new EventTarget();
    button.textContent = 'Record 30 s';
    const report = { hidden: true };
    globalThis.document = Object.assign(new EventTarget(), {
        getElementById: id => id === 'fe_trace_start' ? button : report,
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
    assert.match(report.value, /1\.00 1000 51 10 1 0 1 motion resume@500 tap@500/);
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
