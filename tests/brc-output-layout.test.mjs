import assert from 'node:assert/strict';
import { test } from 'node:test';
import { displayWidth } from '../packages/shared/dist/cli/core/display-width.js';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const cliEntry = fileURLToPath(new URL('../packages/cli/dist/cli.js', import.meta.url));
const cliUrl = JSON.stringify(pathToFileURL(cliEntry).href);

function runCli(args, dataRoot) {
  const inheritedEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('BRC_')));
  return spawnSync(process.execPath, [cliEntry, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    env: { ...inheritedEnv, BRC_DATA_ROOT: dataRoot },
  });
}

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

test('preview data renders summary and grouped changes in table mode', async () => {
  const { renderCliResult, cliSuccess } = await import('../packages/shared/dist/index.js');
  let output = '';
  renderCliResult(cliSuccess({
    command: 'uninstall', preview: true,
    changes: [
      { action: 'stop', target: 'relay' },
      { action: 'remove', target: 'data root' },
      { action: 'remove', target: 'config root' },
    ],
    summary: { remove: 2, stop: 1 },
  }), { format: 'table' }, { stdout: (text) => { output = text; }, stderr: () => {} });
  const summary = output.indexOf('summary: remove 2, stop 1');
  const stop = output.indexOf('stop:');
  const remove = output.indexOf('remove:');
  assert.match(output, /preview: uninstall/);
  assert.ok(summary >= 0 && summary < stop && stop < remove);
  assert.match(output, /- relay/);
  assert.match(output, /- config root/);
});

test('human errors without explicit location and context use distinct fallback lines', async () => {
  const { renderCliResult, cliFailure } = await import('../packages/shared/dist/index.js');
  let output = '';
  renderCliResult(cliFailure({
    code: 'RUNTIME_ERROR', exitCode: 1, message: 'boom', run: 'brc status', retryable: true,
  }), { format: 'table' }, { stdout: () => {}, stderr: (text) => { output = text; } });
  const lines = output.trimEnd().split('\n');
  const location = lines.find((line) => line.startsWith('  --> '));
  const context = lines.find((line) => line.startsWith('   | '));
  assert.equal(location, '  --> RUNTIME_ERROR');
  assert.ok(context && context !== location);
  assert.match(context, /exit code 1/);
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

test('status prints a stopped row with the symbol and state at the left edge', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'brc-layout-status-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const result = runCli(['status'], root);
  assert.equal(result.status, 0, result.stderr);
  const lines = result.stdout.split(/\r?\n/);
  assert.ok(lines.some((line) => line.startsWith('✗ stopped')), result.stdout);
  for (const name of ['relay', 'traefik', 'agent']) assert.match(result.stdout, new RegExp(`\\b${name}\\b`));
});

test('status JSON keeps service records and carries no shape', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'brc-layout-status-json-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const result = runCli(['status', '--json'], root);
  assert.equal(result.status, 0, result.stderr);
  const data = JSON.parse(result.stdout);
  assert.ok(Array.isArray(data.services));
  for (const service of data.services) {
    assert.deepEqual(Object.keys(service).sort(), ['detail', 'name', 'pid', 'state']);
  }
  assert.equal(Object.hasOwn(data, 'shape'), false);
});

test('stop closing summary uses the status list', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'brc-layout-stop-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const result = runCli(['stop'], root);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.split(/\r?\n/).some((line) => line.startsWith('✗ stopped')), result.stdout);
});

test('status result carries a status-list shape and degraded maps to an informative failure', () => {
  const body = `
import { serviceStatusResult } from ${cliUrl};
const stopped = serviceStatusResult([{ name: 'relay', state: 'stopped', pid: null, detail: 'No managed process record.' }]);
const degraded = serviceStatusResult([{ name: 'relay', state: 'degraded', pid: 42, detail: 'health probe failed' }]);
console.log(JSON.stringify({ stopped, degraded }));
`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', body], { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  const { stopped, degraded } = JSON.parse(result.stdout.trim());
  assert.equal(stopped.status, 'success');
  assert.equal(stopped.shape.kind, 'status-list');
  assert.equal(stopped.data[0].state, 'stopped');
  assert.equal(degraded.status, 'error');
  assert.equal(degraded.error.exitCode, 1);
  assert.match(degraded.error.message, /relay: health probe failed/);
});
