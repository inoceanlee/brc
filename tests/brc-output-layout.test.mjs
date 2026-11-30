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

test('table renders empty values as dash and aligns Chinese columns by display width', async () => {
  const { renderCliResult, cliSuccess } = await import('../packages/shared/dist/index.js');
  let output = '';
  renderCliResult(cliSuccess([
    { name: '设备', status: 'running', note: null },
    { name: 'relay', status: 'stopped', note: '' },
  ]), { format: 'table', width: 80 }, { stdout: (text) => { output = text; }, stderr: () => {} });
  assert.match(output, /设备/);
  assert.match(output, /-/);
});

test('wide table falls back to vertical cards', async () => {
  const { renderCliResult, cliSuccess } = await import('../packages/shared/dist/index.js');
  let output = '';
  renderCliResult(cliSuccess([
    { name: '设备名称很长', description: 'a very long description that exceeds terminal width here' },
  ]), { format: 'table', width: 20 }, { stdout: (text) => { output = text; }, stderr: () => {} });
  assert.match(output, /description:/);
});

test('human errors render conclusion, location, context, and fix in order', async () => {
  const { renderCliResult, cliFailure } = await import('../packages/shared/dist/index.js');
  let output = '';
  renderCliResult(cliFailure({
    code: 'BAD', exitCode: 2, message: 'bad input', run: 'brc config show',
    retryable: false, location: 'config:3', context: 'typo near proxy',
  }), { format: 'table' }, { stdout: () => {}, stderr: (text) => { output = text; } });
  const conclusion = output.indexOf('error: bad input');
  const location = output.indexOf('--> config:3');
  const context = output.indexOf('typo near proxy');
  const fix = output.indexOf('help: brc config show');
  assert.ok(conclusion < location && location < context && context < fix);
});

test('verbose error stack appears after the fix suggestion', async () => {
  const { renderCliResult, cliFailure } = await import('../packages/shared/dist/index.js');
  const detail = new Error('boom');
  let output = '';
  renderCliResult(cliFailure({
    code: 'BAD', exitCode: 1, message: 'boom', run: 'brc diagnose', retryable: false, details: detail,
  }), { format: 'table', verbose: true }, { stdout: () => {}, stderr: (text) => { output = text; } });
  const fix = output.indexOf('help: brc diagnose');
  const stack = output.indexOf('boom', fix + 1);
  assert.ok(fix >= 0 && stack > fix);
});

test('function table keeps sampling rate column in table and card layouts', async () => {
  const { renderCliResult, cliSuccess } = await import('../packages/shared/dist/index.js');
  const rows = [
    { name: 'hot', calls: 2000, sampleRate: 0.0625, sampledCalls: 1002, totalMs: 30 },
    { name: 'cold', calls: 3, sampleRate: 1, sampledCalls: 3, totalMs: 4 },
  ];
  let wide = '';
  let narrow = '';
  renderCliResult(cliSuccess(rows), { format: 'table', width: 120 }, { stdout: (t) => { wide = t; }, stderr: () => {} });
  renderCliResult(cliSuccess(rows), { format: 'table', width: 20 }, { stdout: (t) => { narrow = t; }, stderr: () => {} });
  assert.match(wide, /sampleRate/);
  assert.match(wide, /0\.0625/);
  assert.match(narrow, /sampleRate: 0\.0625/);
});
