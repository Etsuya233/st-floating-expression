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
    assert.match(report.value, /1\.00 1000 51 10 500 1 0 1 motion touch-focus@0 resume@500 tap@500/);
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

test('copy report supports LAN HTTP, secure clipboard and manual selection', async t => {
    const start = new EventTarget(), copy = new EventTarget(), status = {};
    const report = { hidden: true, focus() {}, select() {}, setSelectionRange: t.mock.fn() };
    const writeText = t.mock.fn(async () => {});
    const execCommand = t.mock.fn(() => true);
    copy.focus = () => {};
    globalThis.document = Object.assign(new EventTarget(), {
        execCommand,
        getElementById: id => ({
            fe_trace_start: start, fe_trace_result: report, fe_trace_copy: copy, fe_trace_copy_status: status,
        })[id],
    });
    globalThis.requestAnimationFrame = () => 1;
    globalThis.cancelAnimationFrame = () => {};
    globalThis.isSecureContext = false;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    t.after(() => { delete globalThis.isSecureContext; delete navigator.clipboard; });
    bindMotionDiagnostics(() => ({ source: 'motion' }));
    const click = el => el.dispatchEvent(new Event('click'));
    click(start);
    assert.ok(copy.hidden);
    click(start);
    assert.equal(copy.hidden, false);
    click(copy);
    assert.equal(writeText.mock.callCount(), 0);
    assert.deepEqual(execCommand.mock.calls[0].arguments, ['copy']);
    assert.deepEqual(report.setSelectionRange.mock.calls[0].arguments, [0, report.value.length]);
    assert.equal(status.textContent, 'Report copied.');

    globalThis.isSecureContext = true;
    click(copy);
    await Promise.resolve();
    assert.deepEqual(writeText.mock.calls[0].arguments, [report.value]);
    assert.equal(execCommand.mock.callCount(), 1);
    writeText.mock.mockImplementation(async () => { throw new Error('denied'); });
    execCommand.mock.mockImplementation(() => false);
    click(copy);
    await Promise.resolve();
    assert.match(status.textContent, /Long-press/);
    click(start);
    assert.ok(copy.hidden);
    assert.equal(status.textContent, '');
    click(start);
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
