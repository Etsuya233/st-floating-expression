import assert from 'node:assert/strict';
import test from 'node:test';
import {
    DEFAULT_SCENE_RULE,
    compileSceneRule,
    extractSceneTags,
    findHistoryScene,
    matchSceneFilename,
    parseSceneCatalog,
} from './scene-background.js';

const filenames = ['教室 - 日.v2.webp', '走廊.png', '走廊.webp'];

function defaultRegex() {
    const { errors, regex } = compileSceneRule(DEFAULT_SCENE_RULE);
    assert.deepEqual(errors, {});
    return regex;
}

test('extracts complete scene tags alongside independent expression tags', () => {
    const text = '[expression：joy]\n[scene:  教室 - 日.v2.webp ]\n[scene：走廊.png]\n[scene：走廊.webp';
    assert.deepEqual(extractSceneTags(text, defaultRegex()), ['教室 - 日.v2.webp', '走廊.png']);
});

test('matches exact filenames first and rejects ambiguous stems and foreign paths', () => {
    assert.equal(matchSceneFilename('走廊.png', filenames).filename, '走廊.png');
    assert.equal(matchSceneFilename('教室 - 日.v2', filenames).filename, '教室 - 日.v2.webp');
    assert.equal(matchSceneFilename('走廊', filenames).status, 'ambiguous');
    assert.equal(matchSceneFilename('走廊', filenames.filter(name => name !== '走廊.webp')).filename, '走廊.png');
    for (const foreign of ['走廊.PNG', '../走廊.png', 'https://example.org/走廊.png', '城市.png']) {
        assert.equal(matchSceneFilename(foreign, filenames).status, 'missing');
    }
});

test('HTML and custom-regex prompt examples round-trip the full filename', () => {
    for (const rule of [
        { ...DEFAULT_SCENE_RULE, mode: 'html_tag', tag: 'background' },
        { ...DEFAULT_SCENE_RULE, pattern: '【地点：([^】]+)】', example: '【地点：{{filename}}】' },
    ]) {
        const { errors, regex, example } = compileSceneRule(rule);
        assert.deepEqual(errors, {});
        assert.deepEqual(extractSceneTags(example.replace('{{filename}}', filenames[0]), regex), [filenames[0]]);
    }
});

test('rejects invalid syntax, missing capture groups, and mismatched examples', () => {
    for (const rule of [
        { ...DEFAULT_SCENE_RULE, pattern: '(' },
        { ...DEFAULT_SCENE_RULE, pattern: '【地点：[^】]+】', example: '【地点：{{filename}}】' },
        { ...DEFAULT_SCENE_RULE, pattern: '【地点：([^】]+)】', example: '【位置：{{filename}}】' },
    ]) {
        assert.ok(Object.keys(compileSceneRule(rule).errors).length > 0);
    }
});

test('validates a filename-specific rule against an eligible member rather than a generic sample', () => {
    const rule = {
        ...DEFAULT_SCENE_RULE,
        pattern: '【地点：(CH03_[A-Z]+\\.webp)】',
        example: '【地点：{{filename}}】',
    };
    const exampleFilename = 'CH03_LIBRARY.webp';
    const { errors, regex, example, validationFilename } = compileSceneRule(rule, ['走廊.jpg', exampleFilename]);
    assert.deepEqual(errors, {});
    assert.equal(validationFilename, exampleFilename);
    assert.deepEqual(extractSceneTags(example.replace('{{filename}}', validationFilename), regex), [exampleFilename]);
});

test('takes the last unique match and restores the latest valid visible history after edits', () => {
    const regex = defaultRegex();
    const chat = [
        { mes: '[scene：教室 - 日.v2.webp]' },
        { mes: '[scene：走廊.webp][scene：走廊.png][scene：走廊][scene：未知.png]' },
        { mes: '留在原场景。' },
        { mes: '[scene：走廊.webp]', is_user: true },
        { mes: '[scene：走廊.webp]', is_system: true },
    ];
    assert.equal(findHistoryScene(chat, regex, filenames), '走廊.png');
    chat[1].mes = '仍在教室。';
    assert.equal(findHistoryScene(chat, regex, filenames), '教室 - 日.v2.webp');
    assert.equal(findHistoryScene(chat.slice(1), regex, filenames), null);
});

test('only the selected reply text participates in history', () => {
    const regex = defaultRegex();
    const reply = {
        mes: '[scene：教室 - 日.v2.webp]',
        swipe_id: 0,
        swipes: ['[scene：教室 - 日.v2.webp]', '[scene：走廊.png]'],
    };
    assert.equal(findHistoryScene([reply], regex, filenames), '教室 - 日.v2.webp');
    reply.swipe_id = 1;
    reply.mes = reply.swipes[1];
    assert.equal(findHistoryScene([reply], regex, filenames), '走廊.png');
});

test('joins the actual global image catalog to stable folder IDs and filters stale or animated entries', () => {
    const folderData = {
        folders: [
            { id: 'school', name: '改名后的校园篇' },
            { id: 'city', name: '城市篇' },
            { id: 'empty', name: '空文件夹' },
        ],
        imageFolderMap: {
            '教室 - 日.v2.webp': ['school', 'city'],
            '走廊.png': ['school'],
            '走廊.webp': ['school'],
            '已删除.jpg': ['school'],
            '截图.txt': ['city'],
            '视频.mp4': ['city'],
        },
    };
    const imageData = {
        images: [
            { filename: '教室 - 日.v2.webp', isAnimated: false },
            { filename: '走廊.png', isAnimated: false },
            { filename: '走廊.webp', isAnimated: true },
            { filename: '未分组.jpg', isAnimated: false },
            { filename: '截图.txt', isAnimated: false },
            { filename: '视频.mp4', isAnimated: false },
        ],
    };
    assert.deepEqual(parseSceneCatalog(folderData, imageData), [
        { id: 'school', name: '改名后的校园篇', filenames: ['教室 - 日.v2.webp', '走廊.png'] },
        { id: 'city', name: '城市篇', filenames: ['教室 - 日.v2.webp'] },
        { id: 'empty', name: '空文件夹', filenames: [] },
    ]);
    assert.throws(() => parseSceneCatalog({ folders: [] }, imageData));
});
