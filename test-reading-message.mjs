import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createReader } from './reading.js';

test('message playback follows the reading line and cancels stale timers', t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const tick = ms => t.mock.timers.tick(ms);
    const settings = { readingGranularity: 'message', readingInterval: 0.5, readingLoop: false };
    const chat = [
        { mes: '<expression>A|joy</expression><expression>B|sad</expression>' },
        { is_user: true, mes: '<expression>ignore</expression>' },
        { mes: 'No tags' },
        { mes: '<expression>calm</expression>' },
    ];
    const bodies = chat.map((_, id) => ({
        closest: () => ({
            getAttribute: () => String(id),
            getBoundingClientRect: () => ({ top: id * 500 - panel.scrollTop }),
        }),
    }));
    let scroll, mutate;
    const panel = {
        scrollTop: 0, scrollHeight: 2000, clientHeight: 500,
        classList: { add() {}, remove() {} },
        querySelectorAll: () => bodies,
        getBoundingClientRect: () => ({ top: 0, bottom: 500 }),
        addEventListener(type, fn) { if (type === 'scroll') scroll = fn; },
        removeEventListener() {},
    };
    globalThis.document = { getElementById: () => panel };
    globalThis.window = { innerHeight: 500 };
    globalThis.requestAnimationFrame = fn => setTimeout(fn, 1);
    globalThis.cancelAnimationFrame = clearTimeout;
    globalThis.ResizeObserver = class { observe() {} disconnect() {} };
    globalThis.MutationObserver = class extends ResizeObserver {
        constructor(fn) { super(); mutate = () => fn([{ target: { nodeType: 1, closest: () => bodies[0] } }]); }
    };
    const seen = [];
    const reader = createReader({
        getSettings: () => settings, getContext: () => ({ chat }),
        onCue: cue => seen.push(cue && [cue.name, cue.label]),
    });
    function move(top) {
        panel.scrollTop = top;
        scroll();
        tick(1);
        tick(90);
    }
    reader.start();
    tick(1);
    assert.deepEqual(seen, [['A', 'joy']]);
    move(400);
    tick(408);
    assert.equal(seen.length, 1);
    tick(1);
    tick(2000);
    assert.deepEqual(seen, [['A', 'joy'], ['B', 'sad']]);
    settings.readingLoop = true;
    reader.refresh();
    tick(1);
    tick(500);
    assert.deepEqual(seen.at(-1), ['A', 'joy']);
    move(800);
    assert.deepEqual(seen.at(-1), ['B', 'sad']);
    move(0);
    assert.deepEqual(seen.at(-1), ['A', 'joy']);
    tick(470);
    const beforeSwitch = seen.length;
    move(1500);
    assert.equal(seen.length, beforeSwitch + 1);
    const count = seen.length;
    tick(1000);
    assert.equal(seen.length, count);
    assert.deepEqual(seen.at(-1), ['', 'calm']);
    move(0);
    tick(500);
    chat[0].mes += '<expression>new</expression>';
    mutate();
    tick(1);
    tick(499);
    assert.deepEqual(seen.at(-1), ['', 'new']);
    reader.stop();
    const stopped = seen.length;
    tick(1000);
    assert.equal(seen.length, stopped);
});
