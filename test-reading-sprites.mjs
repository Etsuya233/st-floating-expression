import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createReadingLoader, readingFolder } from './reading-sprites.js';

const settings = {
    spritePacks: ['yuki-v2', 'natsu'],
    readingPeople: [{ aliases: '小雪，雪, Yuki', folder: 'yuki-v2' }],
    fallbackExpression: 'joy',
};

test('only aliases and registered folders can select a named pack', () => {
    for (const name of ['小雪', '雪', 'YUKI', 'Yuki-V2']) {
        assert.equal(readingFolder(name, settings), 'yuki-v2');
    }
    assert.equal(readingFolder('Natsu', settings), 'natsu');
    assert.equal(readingFolder('../unknown', settings), undefined);
});

function setup(t, decode) {
    const original = globalThis.Image;
    globalThis.Image = class { decode() { return decode(this.src); } };
    t.after(() => {
        if (original) globalThis.Image = original;
        else delete globalThis.Image;
    });
    return createReadingLoader({
        getSettings: () => settings,
        resolveSpriteFolderName: message => message.pack,
        fetchSpritesList: async folder => [folder],
        findSprite: ([folder], label) => label === 'joy' ? folder + '/joy.png' : null,
    });
}

test('expression-only tags use the current chat pack even after a named speaker', async t => {
    const loader = setup(t, () => Promise.resolve());
    const cue = { name: '', label: 'joy', message: { pack: 'native' } };
    assert.equal((await loader.load({ ...cue, name: '小雪' })).path, 'yuki-v2/joy.png');
    assert.equal((await loader.load(cue)).path, 'native/joy.png');
    cue.message.pack = 'natsu';
    assert.equal((await loader.load(cue)).path, 'natsu/joy.png');
});

test('falls back within the chosen pack and shares decoded neighbors', async t => {
    const paths = [];
    const loader = setup(t, path => Promise.resolve(paths.push(path)));
    const cue = { name: '小雪', label: 'missing' };
    const result = await Promise.all([loader.load(cue), loader.load({ ...cue, label: 'JOY' })]);
    assert.deepEqual(paths, ['yuki-v2/joy.png']);
    assert.deepEqual(result[0], { path: paths[0], label: 'joy' });
    assert.deepEqual(result[1], result[0]);
    assert.equal(await loader.load({ name: 'unknown', label: 'joy' }), null);
    assert.equal((await loader.load({ name: '', label: 'joy', message: { pack: 'native' } })).path, 'native/joy.png');
});

test('a failed decode is retried and switching chats invalidates pending images', async t => {
    let attempts = 0;
    const pending = Promise.withResolvers();
    const started = Promise.withResolvers();
    const loader = setup(t, () => {
        if (++attempts === 1) return Promise.reject(new Error('image unavailable'));
        started.resolve();
        return pending.promise;
    });
    const cue = { name: '小雪', label: 'joy' };
    assert.equal(await loader.load(cue), null);
    const loading = loader.load(cue);
    await started.promise;
    loader.clear();
    pending.resolve();
    assert.equal(await loading, null);
    assert.equal((await loader.load(cue)).path, 'yuki-v2/joy.png');
    assert.equal(attempts, 3);
});
