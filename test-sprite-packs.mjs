import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// Load the real render functions without starting SillyTavern.
const source = readFileSync(new URL('./index.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const resolution = source.slice(source.indexOf('function resolveSpriteFolderName'), source.indexOf('//  Rendering'));
const processing = source.slice(source.indexOf('async function processMessage'), source.indexOf('/** Get the last non-user'));

test('rapid changes release the previous fade and covered sprites switch without a fade', () => {
    const outgoing = new Set();
    const image = {
        src: 'first.png',
        not() { return this; },
        attr(key, value) {
            if (value === undefined) return this[key];
            this[key] = value;
        },
        clone() {
            const animation = { cancel() { this.cancelled = true; } };
            const node = {
                animate: () => animation,
                getAnimations: () => [animation],
                remove: () => outgoing.delete(node),
            };
            return { 0: node, addClass() {}, remove: node.remove };
        },
    };
    const holder = {
        length: 1,
        hasClass: () => false,
        append: clone => outgoing.add(clone[0]),
        find: selector => selector === 'img.fe-sprite' ? image : {
            each: fn => outgoing.forEach(node => fn(0, node)),
        },
    };
    const set = new Function('holder', `
        const $ = () => holder, getSettings = () => ({ displayMode: 'fullscreen' });
        let currentImageSrc, currentExpression, motionPaused;
        function syncSpriteMotion() {}
        function applySpriteTransform() {}
        function setMotionTransform(node, value) { node.transform = value; }
        ${source.slice(source.indexOf('function setSprite('), source.indexOf('/**\n * Render the custom HTML'))}
        return (src, paused = false) => { motionPaused = paused; setSprite(src); };
    `)(holder);
    set('second.png');
    const [first] = outgoing;
    set('third.png');
    assert.equal(first.getAnimations()[0].cancelled, true);
    assert.equal(first.transform, '');
    assert.equal(outgoing.size, 1);
    const [second] = outgoing;
    second.getAnimations()[0].onfinish();
    assert.equal(second.transform, '');
    assert.equal(outgoing.size, 0);
    set('fourth.png', true);
    assert.equal(image.src, 'fourth.png');
    assert.equal(outgoing.size, 0);
});

function loadRenderer({ initialPack = '', fetchSpritesList }) {
    const fixture = { pack: initialPack, fetchSpritesList, rendered: [] };
    fixture.processMessage = new Function('fixture', `
        let spriteRenderVersion = 0;
        let currentExpression = null;
        let currentImageSrc = '';
        const settings = fixture.settings = { enabled: true, fallbackExpression: 'neutral' };
        const getSettings = () => settings;
        const getContext = () => ({ characterId: 0 });
        const getCharaFilename = () => 'alice.png';
        const extension_settings = { expressionOverrides: [{ name: 'alice', path: 'native-folder' }] };
        const spritePacks = { selectedFolder: () => fixture.pack };
        const detectExpression = text => text;
        const fetchSpritesList = fixture.fetchSpritesList;
        function ensureHolder() {}
        function showHolder() {}
        function hideHolder() {}
        function setSprite(path) { fixture.rendered.push({ path, label: currentExpression }); }
        ${resolution}
        ${processing}
        return processMessage;
    `)(fixture);
    return fixture;
}

test('uses the selected pack and restores the native override when following the chat character', async () => {
    const renderer = loadRenderer({
        initialPack: 'alice-v4',
        fetchSpritesList: async folder => [{ label: 'joy', path: `${folder}/joy.png` }],
    });
    await renderer.processMessage('joy');
    renderer.pack = '';
    await renderer.processMessage('joy');
    assert.deepEqual(renderer.rendered, [
        { path: 'alice-v4/joy.png', label: 'joy' },
        { path: 'native-folder/joy.png', label: 'joy' },
    ]);
});

test('keeps the streaming choice through completion and rerolls on each subsequent render', async t => {
    const sprites = [
        { label: 'joyful', path: 'other' },
        { label: 'joy', path: 'first' },
        { label: 'joy', path: 'second' },
    ];
    const renderer = loadRenderer({ fetchSpritesList: async () => sprites });
    const message = {};
    const random = t.mock.method(Math, 'random', () => 0.99);
    await renderer.processMessage('joy', message);
    renderer.settings.spriteSelection = 'random';
    await renderer.processMessage('joy', message, true);
    random.mock.mockImplementation(() => 0);
    await renderer.processMessage('joy', message, true);
    await renderer.processMessage('joy', message);
    await renderer.processMessage('joy', message);
    await renderer.processMessage('joy', message);
    assert.deepEqual(renderer.rendered.map(x => x.path), ['first', 'second', 'second', 'second', 'first', 'first']);
    assert.equal(random.mock.callCount(), 3);
});

test('randomizes only within the resolved prefix or fallback label', async t => {
    const sprites = ['joy', 'joy', 'joyful', 'neutral', 'neutral'].map((label, i) => ({ label, path: String(i) }));
    const renderer = loadRenderer({ fetchSpritesList: async () => sprites });
    renderer.settings.spriteSelection = 'random';
    t.mock.method(Math, 'random', () => 0.99);
    await renderer.processMessage('jo');
    await renderer.processMessage('missing');
    assert.deepEqual(renderer.rendered.map(x => x.path), ['1', '4']);
});

test('looks for the configured fallback in the selected pack', async () => {
    const renderer = loadRenderer({
        initialPack: 'alice-v4',
        fetchSpritesList: async folder => [{ label: 'neutral', path: `${folder}/neutral.png` }],
    });
    await renderer.processMessage('joy');
    assert.deepEqual(renderer.rendered, [{ path: 'alice-v4/neutral.png', label: 'neutral' }]);
});

test('ignores a lookup from the previous pack that finishes after a newer render', async () => {
    let finishEarlier;
    const earlier = new Promise(resolve => { finishEarlier = resolve; });
    const renderer = loadRenderer({
        initialPack: 'alice-v3',
        fetchSpritesList: async folder => folder === 'alice-v3'
            ? earlier : [{ label: 'joy', path: 'alice-v4/joy.png' }],
    });
    const stale = renderer.processMessage('joy');
    renderer.pack = 'alice-v4';
    await renderer.processMessage('joy');
    finishEarlier([{ label: 'joy', path: 'alice-v3/joy.png' }]);
    await stale;
    assert.deepEqual(renderer.rendered, [{ path: 'alice-v4/joy.png', label: 'joy' }]);
});
