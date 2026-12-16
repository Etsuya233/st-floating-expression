import assert from 'node:assert/strict';
import { readingCues, speechOffsets, activeIndex } from './reading.js';

const raw = [
    '<think><expression>fake</expression></think>',
    '<expression> 小雪 | 微笑 </expression>',
    '「**早上**好呀！」',
    '<expression>千夏｜惊讶</expression>',
    '你们认识吗？',
    '<expression>坏笑</expression>',
    '你们认识吗？',
    '<expression>未完成',
].join('\n');
const cues = readingCues(raw);
assert.deepEqual(cues.map(cue => [cue.name, cue.label]), [
    ['小雪', '微笑'], ['千夏', '惊讶'], ['', '坏笑'],
]);
assert.deepEqual(speechOffsets(cues, '早上好呀你们认识吗你们认识吗'), [0, 4, 9]);
assert.deepEqual(speechOffsets(cues, '小雪微笑早上好呀千夏惊讶你们认识吗坏笑你们认识吗'), [4, 12, 19]);
assert.deepEqual(speechOffsets(cues, '早上好呀'), [0, -1, -1]);
const repeated = readingCues('嗯。<expression>A|joy</expression>嗯。嗯。<expression>B|sad</expression>嗯。');
assert.deepEqual(speechOffsets(repeated, '嗯嗯嗯嗯'), [1, 3]);
const long = '测试'.repeat(80);
assert.deepEqual(speechOffsets(readingCues(`<expression>A|joy</expression>${long}<expression>B|sad</expression>测试`), long + '测试'), [0, long.length]);
assert.deepEqual(readingCues('<expression>A|</expression><expression>A|B|C</expression>'), []);
assert.deepEqual(readingCues('<expression>小雪|微笑'), []);
assert.deepEqual(speechOffsets(readingCues('<expression>A|joy</expression>✨'), '✨'), [0]);

const entries = [100, 300, 500].map(top => ({ range: { getBoundingClientRect: () => ({ top }) } }));
assert.equal(activeIndex(entries, 90, false), -1);
assert.equal(activeIndex(entries, 100, false), 0);
assert.equal(activeIndex(entries, 450, false), 1);
assert.equal(activeIndex(entries, 450, true), 2);
assert.equal(activeIndex(entries, 299, false), 0);
assert.equal(activeIndex([{}, ...entries], 0, false), 0);
assert.equal(activeIndex([], 500, true), -1);
console.log('Reading cues, hidden and visible labels, repeated lines, history and scrolling passed.');
