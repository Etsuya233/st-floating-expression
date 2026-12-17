import assert from 'node:assert/strict';
import test from 'node:test';
import { createReader, readingCues } from './reading.js';
import { compileSceneRule, DEFAULT_SCENE_RULE } from './scene-background.js';

const rules = {
    regex: compileSceneRule(DEFAULT_SCENE_RULE).regex,
    filenames: ['room.png', 'hall.png', 'garden.png', 'garden.webp'],
    sceneText: message => message.mes,
};

function setup(t, chat, mode, first = 0, sceneRules = rules, paused = false) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const tick = ms => t.mock.timers.tick(ms);
    const settings = { readingGranularity: mode, readingInterval: 0.5, readingLoop: true };
    let scroll, scene, label;
    const frame = () => [scene, label];
    const rect = y => ({ top: y - panel.scrollTop });
    const bodies = chat.slice(first).map(({ paragraphs }, i) => ({
        closest: () => ({
            getAttribute: () => String(first + i),
            getBoundingClientRect: () => rect(i * 500),
        }),
        nodes: paragraphs?.map((data, j) => ({
            data, parentElement: { closest: () => null }, top: i * 500 + 50 + j * 150,
        })),
    }));
    const panel = {
        scrollTop: 0, scrollHeight: 500 * bodies.length, clientHeight: 500,
        classList: { add() {}, remove() {} },
        querySelectorAll: () => bodies,
        getBoundingClientRect: () => ({ top: 0, bottom: 500 }),
        addEventListener(type, fn) { if (type === 'scroll') scroll = fn; },
        removeEventListener() {},
    };
    globalThis.document = {
        getElementById: () => panel,
        createTreeWalker(body) {
            const nodes = body.nodes.values();
            return { nextNode: () => nodes.next().value };
        },
        createRange: () => ({
            setStart(node) { this.getBoundingClientRect = () => rect(node.top); },
            setEnd() {},
        }),
    };
    globalThis.NodeFilter = { SHOW_TEXT: 4 };
    globalThis.window = { innerHeight: 500 };
    globalThis.requestAnimationFrame = fn => setTimeout(fn, 1);
    globalThis.cancelAnimationFrame = clearTimeout;
    globalThis.ResizeObserver = class { observe() {} disconnect() {} };
    globalThis.MutationObserver = globalThis.ResizeObserver;
    const context = { chat };
    const reader = createReader({
        paused,
        getContext: () => context, getSettings: () => settings,
        onCue: cue => { label = cue?.label; },
        scenes: { readingRules: () => sceneRules, showReadingScene: value => { scene = value; } },
    });
    t.after(() => reader.stop());
    reader.start();
    tick(1);
    function move(top) {
        panel.scrollTop = top;
        scroll();
        tick(1);
        tick(90);
        return frame();
    }
    return { move, frame, tick, reader, context, settings };
}

test('a covered reader waits for visibility, then resumes the current expression without skipping ahead', t => {
    const { reader, frame, tick } = setup(t, [
        { mes: '[scene:room.png]<expression>joy</expression><expression>calm</expression>' },
    ], 'message', 0, rules, true);
    tick(1000);
    assert.deepEqual(frame(), [undefined, undefined]);
    reader.setPaused(false);
    tick(1);
    assert.deepEqual(frame(), ['room.png', 'joy']);
    tick(500);
    assert.deepEqual(frame(), ['room.png', 'calm']);
    reader.setPaused(true);
    tick(500);
    assert.deepEqual(frame(), ['room.png', 'calm']);
    reader.setPaused(false);
    tick(1);
    assert.deepEqual(frame(), ['room.png', 'calm']);
    tick(500);
    assert.deepEqual(frame(), ['room.png', 'joy']);
});

test('a covered reader defers refresh and follows the latest scroll position and edit on return', t => {
    const chat = [
        { mes: '[scene:room.png]<expression>joy</expression>' },
        { mes: '[scene:hall.png]<expression>sad</expression>' },
    ];
    const { reader, frame, tick, move } = setup(t, chat, 'text');
    assert.deepEqual(frame(), ['room.png', 'joy']);
    reader.refresh();
    reader.setPaused(true);
    move(500);
    chat[1].mes = '[scene:garden.png]<expression>calm</expression>';
    reader.onMessageChanged(1);
    tick(1000);
    assert.deepEqual(frame(), ['room.png', 'joy']);
    reader.setPaused(false);
    tick(1);
    assert.deepEqual(frame(), ['garden.png', 'calm']);
});

for (const mode of ['message', 'text']) {
    test(`${mode}: stream detection off only skips an active assistant draft`, t => {
        const bedroom = '方家_卧室_夜晚.webp';
        const chat = [
            { mes: '<expression>caring</expression>\n<scene>' + bedroom + '</scene>' },
            { is_user: true, mes: 'Next' },
            { mes: '<expression>desire</expression>\n\n<scene>' + bedroom + '</scene>' },
        ];
        const { reader, context, settings, frame, move, tick } = setup(t, chat, mode, 0, {
            ...rules, filenames: [bedroom], regex: compileSceneRule({ mode: 'html_tag', tag: 'scene' }).regex,
        });
        Object.assign(settings, { streamDetection: false, readingLine: 46, readingInterval: 3, readingLoop: false });
        context.streamingProcessor = null;
        reader.setStreaming(true);
        reader.refresh();
        assert.deepEqual(move(1000), [bedroom, 'desire']);

        function refresh() {
            reader.refresh();
            tick(1);
            return frame();
        }
        context.streamingProcessor = { messageId: -1 };
        assert.deepEqual(refresh(), [bedroom, 'desire']);
        context.streamingProcessor = { messageId: 2, type: 'normal', isFinished: false };
        assert.deepEqual(refresh(), [bedroom, 'caring']);
        settings.streamDetection = true;
        assert.deepEqual(refresh(), [bedroom, 'desire']);
        settings.streamDetection = false;
        context.streamingProcessor.isFinished = true;
        assert.deepEqual(refresh(), [bedroom, 'desire']);
        context.streamingProcessor = { messageId: 2, isStopped: true };
        assert.deepEqual(refresh(), [bedroom, 'desire']);
        context.streamingProcessor = { messageId: 2, type: 'impersonate' };
        assert.deepEqual(refresh(), [bedroom, 'desire']);
    });
}

test('without a processor, receiving a finished reply releases the token-based draft', t => {
    const chat = [{ mes: '<expression>caring</expression>' }, { mes: '<expression>desire</expression>' }];
    const { settings, reader, tick, frame, move } = setup(t, chat, 'message');
    settings.streamDetection = false;
    reader.setStreaming(true);
    reader.refresh();
    assert.deepEqual(move(500), [null, 'caring']);
    reader.onMessageReceived(1);
    tick(1);
    assert.deepEqual(frame(), [null, 'desire']);
});

test('text follows paragraphs, paired tags, end tags in either order, and scene-only changes', t => {
    const { move, frame } = setup(t, [
        { mes: 'Hello <expression>A|joy</expression> [scene:room.png]' },
        { mes: 'Next [scene:hall] <expression>B|sad</expression>' },
        {
            mes: '[scene:room.png]<expression>calm</expression>One[scene:garden.png]Two<expression>shy</expression>Three',
            paragraphs: ['One', 'Two', 'Three'],
        },
        { mes: 'No change' },
    ], 'text');
    assert.deepEqual(frame(), ['room.png', 'joy']);
    assert.deepEqual(move(300), ['hall.png', 'sad']);
    assert.deepEqual(move(850), ['room.png', 'calm']);
    assert.deepEqual(move(1000), ['garden.png', 'calm']);
    assert.deepEqual(move(1500), ['garden.png', 'shy']);
    assert.deepEqual(move(900), ['room.png', 'calm']);
    assert.deepEqual(move(0), ['room.png', 'joy']);
});

test('message uses one valid scene throughout the loop and inherits unloaded history independently', t => {
    const chat = [
        { mes: '[scene:room.png]' },
        { mes: '<expression>joy</expression>' },
        { mes: '[scene:garden.png]', is_user: true },
        { mes: 'No tags' },
        { mes: '[scene:room.png]<expression>calm</expression>[scene:hall]<expression>shy</expression>[scene:garden]' },
        { mes: 'Nobody here [scene:garden.webp]' },
    ];
    const { frame, move, tick, reader } = setup(t, chat, 'message', 3);
    assert.deepEqual(frame(), ['room.png', 'joy']);
    assert.deepEqual(move(350), ['hall.png', 'calm']);
    tick(500);
    assert.deepEqual(frame(), ['hall.png', 'shy']);
    tick(500);
    assert.deepEqual(frame(), ['hall.png', 'calm']);
    assert.deepEqual(move(1000), ['garden.webp', 'shy']);
    assert.deepEqual(move(0), ['room.png', 'joy']);
    chat[0].mes = 'Removed';
    reader.refresh();
    tick(1);
    assert.deepEqual(frame(), [null, 'joy']);
});

test('inline expressions share a trailing scene, and edits refresh both at the current position', t => {
    const chat = [
        { mes: '<expression>joy</expression>A<expression>sad</expression>B[scene:hall]', paragraphs: ['A', 'B'] },
        { mes: 'End [scene:room.png]' },
    ];
    const { frame, reader, tick } = setup(t, chat, 'text');
    assert.deepEqual(frame(), ['hall.png', 'sad']);
    chat[0].mes = 'AB <expression>shy</expression> [scene:garden]';
    reader.refresh();
    tick(1);
    assert.deepEqual(frame(), [null, 'shy']);
});

test('custom scene rules exclude reasoning, unfinished drafts and unknown files', () => {
    const custom = { ...rules, regex: compileSceneRule({ mode: 'html_tag', tag: 'bg' }).regex };
    const committed = '<think><bg>hall</bg></think><bg>room</bg><bg>missing</bg>';
    const raw = committed + '<bg>garden.png</bg><expression>shy</expression>';
    const cues = readingCues(raw, custom, committed);
    assert.deepEqual(cues.map(cue => cue.scene).filter(Boolean), ['room.png']);
    assert.equal(cues.at(-1).label, 'shy');
});

test('unchanged or reordered folders reuse text ranges, but filename and rule changes invalidate them', t => {
    const catalog = { ...rules };
    const { reader, tick, frame } = setup(t, [
        { mes: '[scene:room]<expression>joy</expression>Hello', paragraphs: ['Hello'] },
    ], 'text', 0, catalog);
    const walker = t.mock.method(document, 'createTreeWalker');
    assert.deepEqual(frame(), ['room.png', 'joy']);
    catalog.filenames = [...rules.filenames].reverse();
    reader.refresh();
    tick(1);
    assert.equal(walker.mock.callCount(), 0);
    catalog.filenames = ['room.webp', ...rules.filenames.slice(1)];
    reader.refresh();
    tick(1);
    assert.equal(walker.mock.callCount(), 1);
    assert.deepEqual(frame(), ['room.webp', 'joy']);
    catalog.regex = compileSceneRule({ mode: 'html_tag', tag: 'bg' }).regex;
    reader.refresh();
    tick(1);
    assert.deepEqual(frame(), [null, 'joy']);
});

test('ordinary updates reuse distant history while edits and deletions invalidate it', t => {
    let reads = 0;
    const chat = [
        { mes: '[scene:room]' },
        { get mes() { reads++; return 'Unmarked'; } },
        { mes: 'Nothing yet' },
        { mes: '<expression>sad</expression>' },
        { mes: 'Visible' },
    ];
    const { reader, tick, frame } = setup(t, chat, 'message', 4);
    assert.deepEqual(frame(), ['room.png', 'sad']);
    reads = 0;
    reader.refresh();
    tick(1);
    reader.onMessageChanged(4);
    tick(1);
    reader.setStreaming(false);
    tick(1);
    assert.equal(reads, 0);
    chat[2].mes = '[scene:hall]';
    reader.onMessageChanged(2);
    tick(1);
    assert.deepEqual(frame(), ['hall.png', 'sad']);
    chat[2] = { mes: 'Removed' };
    reader.onMessageChanged();
    tick(1);
    assert.deepEqual(frame(), ['room.png', 'sad']);
});

test('a missing scene is cached until the folder or unloaded history changes', t => {
    let reads = 0;
    const catalog = { ...rules };
    const chat = [
        { get mes() { reads++; return '[scene:previously-missing]'; } },
        { mes: 'Hello <expression>joy</expression>' },
    ];
    const { reader, frame, tick } = setup(t, chat, 'text', 1, catalog);
    assert.deepEqual(frame(), [null, 'joy']);
    reads = 0;
    reader.refresh();
    tick(1);
    assert.equal(reads, 0);
    catalog.filenames = [...rules.filenames, 'previously-missing.png'];
    reader.refresh();
    tick(1);
    assert.deepEqual(frame(), ['previously-missing.png', 'joy']);
});

test('disabled scenes skip custom matching and preserve trailing expression tags', t => {
    const disabled = { ...rules, filenames: null, regex: { [Symbol.matchAll]() { assert.fail('unexpected match'); } } };
    const { frame, move } = setup(t, [
        { mes: 'First <expression>joy</expression> [scene:room.png]' },
        { mes: 'Next [scene:room.png] <expression>shy</expression>' },
        { mes: 'Last <expression>sad</expression> [scene：hall.png]' },
    ], 'text', 0, disabled);
    assert.deepEqual(frame(), [null, 'joy']);
    assert.deepEqual(move(350), [null, 'shy']);
    assert.deepEqual(move(1000), [null, 'sad']);
});
