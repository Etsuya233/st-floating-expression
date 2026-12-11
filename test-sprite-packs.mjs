import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// Load the real render functions without starting SillyTavern.
const source = readFileSync(new URL('./index.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const resolution = source.slice(source.indexOf('function resolveSpriteFolderName'), source.indexOf('//  Rendering'));
const processing = source.slice(source.indexOf('async function processMessage'), source.indexOf('/** Get the last non-user'));

function loadRenderer({ initialPack = '', fetchSpritesList }) {
    const fixture = { pack: initialPack, fetchSpritesList, rendered: [] };
    fixture.processMessage = new Function('fixture', `
        let spriteRenderVersion = 0;
        let currentExpression = null;
        let currentImageSrc = '';
        const settings = { enabled: true, fallbackExpression: 'neutral' };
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
