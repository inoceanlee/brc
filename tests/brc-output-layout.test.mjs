import assert from 'node:assert/strict';
import { test } from 'node:test';
import { displayWidth } from '../packages/shared/dist/cli/core/display-width.js';

test('wide characters count as two display columns', () => {
  assert.equal(displayWidth('中文'), 4);
  assert.equal(displayWidth('协作终端'), 8);
});

test('mixed text sums narrow and wide characters', () => {
  assert.equal(displayWidth('brc 设备 relay'), 14);
});

test('fullwidth punctuation counts as two columns', () => {
  assert.equal(displayWidth('状态：正常'), 10);
});

test('plain text keeps one column per character and empty text is zero', () => {
  assert.equal(displayWidth('relay'), 5);
  assert.equal(displayWidth(''), 0);
});

test('astral ideographs count as two columns and combining marks as zero', () => {
  assert.equal(displayWidth('\u{20000}'), 2);
  assert.equal(displayWidth('e\u0301'), 1);
});
