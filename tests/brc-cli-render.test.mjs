import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatDataTable, formatDetailPanel, formatErrorBlock, formatGroupTree, formatHelp, formatPreview, formatProgressSummary, formatStatusList } from '../packages/shared/dist/cli/adapters/layout/index.js';
import { cliFailure, cliSuccess, renderCliResult } from '../packages/shared/dist/index.js';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { completionResult, logsResult, runCli } from '../packages/cli/dist/cli.js';
import { TraefikProgress } from '../packages/cli/dist/adapters/terminal/progress.js';
import { runConfigCommand } from '../packages/cli/dist/commands/config.js';
import { diagnosticLogResult, functionDiagnosticResult, resourceDiagnosticResult, startupDiagnosticResult } from '../packages/cli/dist/commands/diagnostics.js';
import { LifecycleLock } from '../packages/cli/dist/adapters/storage/lock.js';
import { LockStore } from '../packages/cli/dist/adapters/storage/lock-store.js';
import { SettingsManager } from '../packages/cli/dist/config/manager.js';
import { resolveBrcPaths } from '../packages/cli/dist/config/paths.js';
import { SqliteDiagnosticLog, resolveDiagnosticsDbPath } from '../packages/shared/dist/index.js';

const error = {
  code: 'TEST_ERROR',
  exitCode: 1,
  message: 'test failure',
  run: 'brc status',
  retryable: false,
};

function captureStreams() {
  const stdout = [];
  const stderr = [];
  return {
    stdout,
    stderr,
    streams: {
      stdout: (text) => stdout.push(text),
      stderr: (text) => stderr.push(text),
    },
  };
}

test('status-list shape writes a symbol and state at the left edge', () => {
  const capture = captureStreams();
  const result = cliSuccess([{ name: 'api-gateway', state: 'running', detail: 'ready' }], undefined, { kind: 'status-list' });
  const code = renderCliResult(result, { format: 'table', width: 80 }, capture.streams);
  assert.equal(code, 0);
  assert.match(capture.stdout.join(''), /^✓ running/);
});

test('error shape writes a four-part error block to stderr', () => {
  const capture = captureStreams();
  const result = cliFailure(error, undefined, { kind: 'error' });
  const code = renderCliResult(result, { format: 'table' }, capture.streams);
  assert.equal(code, 1);
  const lines = capture.stderr.join('').trimEnd().split('\n');
  assert.equal(lines.length, 4);
  assert.match(lines[0], /^error: test failure$/);
  assert.match(lines[3], /^help: brc status$/);
});

test('json format with a shape serializes only result data', () => {
  const capture = captureStreams();
  const result = cliSuccess({ value: 1 }, undefined, { kind: 'detail-panel' });
  renderCliResult(result, { format: 'json' }, capture.streams);
  assert.equal(capture.stdout.join(''), '{"value":1}\n');
});

test('yaml and plain formats serialize only result data', () => {
  const yamlCapture = captureStreams();
  renderCliResult(cliSuccess({ value: 1 }, undefined, { kind: 'status-list' }), {
    format: 'yaml',
    stringifyYaml: (data) => JSON.stringify(data),
  }, yamlCapture.streams);
  assert.equal(yamlCapture.stdout.join(''), '{"value":1}\n');
  const plainCapture = captureStreams();
  renderCliResult(cliSuccess({ value: 1 }, undefined, { kind: 'status-list' }), { format: 'plain' }, plainCapture.streams);
  assert.equal(plainCapture.stdout.join(''), 'value: 1\n');
});

test('plain format expands nested records into one line each', () => {
  const capture = captureStreams();
  const data = { services: [
    { name: 'relay', state: 'stopped', detail: 'No managed process record.' },
    { name: 'agent', state: 'running', detail: 'Ready.' },
  ] };
  renderCliResult(cliSuccess(data), { format: 'plain' }, capture.streams);
  assert.equal(capture.stdout.join(''), 'relay stopped No managed process record.\nagent running Ready.\n');
});

test('debug option shows the stack below the fix suggestion', () => {
  const capture = captureStreams();
  const stack = 'Error: test at handler';
  const result = cliFailure({ ...error, details: { stack } }, undefined, { kind: 'error' });
  renderCliResult(result, { format: 'table', debug: true }, capture.streams);
  const lines = capture.stderr.join('').trimEnd().split('\n');
  assert.equal(lines.length, 5);
  assert.equal(lines[4], stack);
});

test('help shape honors the brief flag', () => {
  const capture = captureStreams();
  const data = {
    summary: 'Manage clusters.',
    usage: 'brc clusters <command>',
    examples: ['brc clusters list'],
    commands: [{ label: 'list', description: 'List all clusters' }],
    flags: [],
    guide: 'See the guide.',
  };
  renderCliResult(cliSuccess(data, undefined, { kind: 'help', brief: true }), { format: 'table' }, capture.streams);
  const output = capture.stdout.join('');
  assert.match(output, /Commands:/);
  assert.equal(output.includes('Examples:'), false);
  assert.equal(output.includes('See the guide.'), false);
});

test('detail-panel shape renders scalar keys and nested stages', () => {
  const capture = captureStreams();
  const data = { component: 'relay', stages: [{ name: 'boot', duration: '1s' }] };
  renderCliResult(cliSuccess(data, undefined, { kind: 'detail-panel' }), { format: 'table', width: 80 }, capture.streams);
  const output = capture.stdout.join('');
  assert.match(output, /component:\s+relay/);
});

test('detail-panel keeps one space after a short key colon', () => {
  const capture = captureStreams();
  const result = startupDiagnosticResult({ state: 'missing', summary: null }, 'startup');
  renderCliResult(result, { format: 'table', width: 80 }, capture.streams);
  const output = capture.stdout.join('');
  assert.match(output, /state: missing/);
  assert.doesNotMatch(output, /state:\s{2,}/);
});

test('preview shape routes preview data even without a preview marker', () => {
  const capture = captureStreams();
  const data = { command: 'apply', changes: [{ action: 'add', target: 'config' }] };
  renderCliResult(cliSuccess(data, undefined, { kind: 'preview' }), { format: 'table' }, capture.streams);
  assert.match(capture.stdout.join(''), /^preview: apply\nsummary: add 1\nadd:\n  - config\n/);
});

test('group-tree shape prints grouped items under their titles', () => {
  const capture = captureStreams();
  const data = [{ group: 'auth', items: ['token issued'] }];
  renderCliResult(cliSuccess(data, undefined, { kind: 'group-tree' }), { format: 'table' }, capture.streams);
  assert.match(capture.stdout.join(''), /^auth\n  token issued\n$/);
});

test('progress-summary shape prints the four completion counts', () => {
  const capture = captureStreams();
  const data = { success: 3, failure: 1, skipped: 2, cancelled: 0 };
  renderCliResult(cliSuccess(data, undefined, { kind: 'progress-summary' }), { format: 'table' }, capture.streams);
  assert.match(capture.stdout.join(''), /^summary: 3 success, 1 failure, 2 skipped, 0 cancelled\n$/);
});

test('data-table shape and unshaped results share the table layout', () => {
  const data = [{ name: 'api', state: 'running' }];
  const shaped = captureStreams();
  renderCliResult(cliSuccess(data, undefined, { kind: 'data-table' }), { format: 'table', width: 80 }, shaped.streams);
  const unshaped = captureStreams();
  renderCliResult(cliSuccess(data), { format: 'table', width: 80 }, unshaped.streams);
  assert.equal(shaped.stdout.join(''), unshaped.stdout.join(''));
  assert.match(shaped.stdout.join(''), /^name\s+state\n/);
});

test('cliSuccess carries the requested shape and omits it otherwise', () => {
  const shaped = cliSuccess({ value: 1 }, undefined, { kind: 'status-list' });
  assert.equal(shaped.shape?.kind, 'status-list');
  assert.equal(cliSuccess({ value: 1 }).shape, undefined);
});

test('cliFailure carries the requested shape and omits it otherwise', () => {
  const shaped = cliFailure(error, undefined, { kind: 'error' });
  assert.equal(shaped.shape?.kind, 'error');
  assert.equal(cliFailure(error).shape, undefined);
});

test('wide data table falls back to cards with the title on its own line', () => {
  const rows = [
    { title: 'alpha-service-with-a-long-identifier', state: 'running', detail: 'first extended description value' },
    { title: 'beta-service-with-a-long-identifier', state: 'stopped', detail: 'second extended description value' },
  ];
  const output = formatDataTable(rows, 40);
  const blocks = output.split('\n\n');
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].split('\n')[0], 'alpha-service-with-a-long-identifier');
  assert.match(blocks[0], /\n  state: running/);
});

test('preview groups changes by action in first-seen order with counts first', () => {
  const output = formatPreview({
    command: 'clean',
    changes: [
      { action: '+', target: 'a' },
      { action: '~', target: 'b' },
      { action: '-', target: 'c' },
    ],
  });
  assert.match(output, /summary: \+ 1, ~ 1, - 1/);
  assert.ok(output.indexOf('+:\n') < output.indexOf('~:\n'));
  assert.ok(output.indexOf('~:\n') < output.indexOf('-:\n'));
});

test('error block omits the stack unless showStack is set', () => {
  const stackError = { ...error, details: new Error('boom') };
  const plain = formatErrorBlock(stackError, false);
  const verbose = formatErrorBlock(stackError, true);
  assert.match(plain, /^error: test failure\n  --> TEST_ERROR\n   \| /);
  assert.match(plain, /help: brc status/);
  assert.equal(plain.includes('boom'), false);
  assert.equal(verbose.includes('boom'), true);
});

test('group tree prints a shared prefix once and indents its members', () => {
  const output = formatGroupTree([
    { group: 'src/auth', text: 'token.py' },
    { group: 'src/auth', text: 'routes.py' },
  ]);
  assert.equal(output.split('src/auth').length - 1, 1);
  assert.match(output, /src\/auth\n  token\.py\n  routes\.py/);
});

test('progress summary writes one line with all four counts', () => {
  const output = formatProgressSummary({ success: 3, failure: 1, skipped: 2, cancelled: 0 });
  assert.equal(output.split('\n').length, 1);
  assert.match(output, /3 success/);
  assert.match(output, /1 failure/);
  assert.match(output, /2 skipped/);
  assert.match(output, /0 cancelled/);
});

test('help layout writes summary, usage, examples, commands, flags, and guide in order', () => {
  const output = formatHelp({
    summary: 'Manage clusters.',
    usage: 'brc clusters <command> [flags]',
    examples: ['brc clusters list  List all clusters'],
    commands: [{ label: 'list', description: 'List all clusters' }],
    flags: [{ label: '-h, --help', description: 'Show help' }],
    guide: 'Run "brc clusters <command> --help" for details.',
  });
  const summaryAt = output.indexOf('Manage clusters.');
  const usageAt = output.indexOf('Usage:');
  const examplesAt = output.indexOf('Examples:');
  const commandsAt = output.indexOf('Commands:');
  const flagsAt = output.indexOf('Flags:');
  const guideAt = output.indexOf('Run "brc clusters');
  assert.ok(summaryAt >= 0 && summaryAt < usageAt);
  assert.ok(usageAt < examplesAt);
  assert.ok(examplesAt < commandsAt);
  assert.ok(commandsAt < flagsAt);
  assert.ok(flagsAt < guideAt);
  assert.match(output, /  brc clusters <command> \[flags\]/);
  assert.match(output, /  list\s+List all clusters/);
});

test('brief help drops examples and guide but keeps commands and flags', () => {
  const data = {
    summary: 'Manage clusters.',
    usage: 'brc clusters <command> [flags]',
    examples: ['brc clusters list'],
    commands: [{ label: 'list', description: 'List all clusters' }],
    flags: [{ label: '-h, --help', description: 'Show help' }],
    guide: 'Run "brc clusters <command> --help" for details.',
  };
  const output = formatHelp(data, true);
  assert.equal(output.includes('Examples:'), false);
  assert.equal(output.includes(data.guide), false);
  assert.match(output, /Commands:/);
  assert.match(output, /Flags:/);
});

test('status list puts symbol and state at the left edge for starting and running rows', () => {
  const output = formatStatusList([
    { name: 'auth-service', state: 'starting', detail: 'warming up' },
    { name: 'api-gateway', state: 'running', detail: '2m ago' },
  ]);
  const lines = output.split('\n');
  assert.match(lines[0], /^· starting/);
  assert.match(lines[1], /^✓ running/);
  assert.match(lines[0], /auth-service/);
  assert.match(lines[1], /2m ago/);
});

test('detail panel places scalar keys before an indented stages section', () => {
  const output = formatDetailPanel({
    component: 'relay',
    status: 'ok',
    stages: [
      { name: 'boot', duration: '1s' },
      { name: 'ready', duration: '2s' },
    ],
  }, 80);
  const componentAt = output.indexOf('component:');
  const statusAt = output.indexOf('status:');
  const stagesAt = output.indexOf('Stages:');
  assert.ok(componentAt >= 0 && componentAt < stagesAt);
  assert.ok(statusAt >= 0 && statusAt < stagesAt);
  assert.match(output, /Stages:\n  boot 1s\n  ready 2s/);
  assert.match(output, /component:\s+relay/);
});

test('detail panel moves long scalar values to an indented continuation line', () => {
  const output = formatDetailPanel({ description: 'x'.repeat(90) }, 40);
  assert.match(output, /^description:\n  x{90}$/);
});

const cliEntry = fileURLToPath(new URL('../packages/cli/dist/cli.js', import.meta.url));
const cleanEnvironment = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('BRC_')));

async function configFixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'brc-shape-config-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = { BRC_DATA_ROOT: root };
  const paths = resolveBrcPaths(env);
  await mkdir(paths.config, { recursive: true });
  const lock = new LifecycleLock(paths, new LockStore(paths));
  const manager = await SettingsManager.load(paths, env, { lock, apply: async () => {} });
  return { manager, paths, root };
}

function invokeCli(root, args) {
  return spawnSync(process.execPath, [cliEntry, ...args], {
    encoding: 'utf8', windowsHide: true, timeout: 20000,
    env: { ...cleanEnvironment, BRC_DATA_ROOT: root },
  });
}

test('config show uses a table shape and get uses a detail-panel shape', async (t) => {
  const { manager, paths } = await configFixture(t);
  const show = await runConfigCommand(['show'], { manager, paths });
  const get = await runConfigCommand(['get', 'services.relayPort'], { manager, paths });
  assert.equal(show.shape?.kind, 'data-table');
  assert.equal(get.shape?.kind, 'detail-panel');
});

test('config show prints structured rows and keeps JSON records unchanged', async (t) => {
  const { manager, paths, root } = await configFixture(t);
  const shown = await runConfigCommand(['show'], { manager, paths });
  const capture = captureStreams();
  renderCliResult(shown, { format: 'table', width: 400 }, capture.streams);
  assert.match(capture.stdout.join(''), /^value\s+source\s+key$/m);

  const table = invokeCli(root, ['config', 'show', '--no-input']);
  assert.equal(table.status, 0, table.stderr);
  assert.match(table.stdout, /source: default/);
  assert.match(table.stdout, /key: proxy\.rate\.average/);
  assert.doesNotMatch(table.stdout, /^\d+:\s*\{/m);

  const json = invokeCli(root, ['config', 'show', '--json', '--no-input']);
  assert.equal(json.status, 0, json.stderr);
  const records = JSON.parse(json.stdout);
  assert.ok(Array.isArray(records) && records.length > 0);
  for (const record of records) {
    assert.equal(Object.hasOwn(record, 'value'), true);
    assert.equal(Object.hasOwn(record, 'source'), true);
    assert.equal(Object.hasOwn(record, 'key'), true);
  }
});

test('config set and apply preview results carry the preview shape', async (t) => {
  const { manager, paths } = await configFixture(t);
  const set = await runConfigCommand(['set', 'services.relayPort', '3100'], { manager, paths, preview: true });
  const apply = await runConfigCommand(['apply'], { manager, paths, preview: true });
  assert.equal(set.shape?.kind, 'preview');
  assert.equal(apply.shape?.kind, 'preview');
});

test('diagnosis results carry the table and panel shapes', () => {
  assert.equal(functionDiagnosticResult([]).shape?.kind, 'data-table');
  assert.equal(resourceDiagnosticResult([]).shape?.kind, 'data-table');
  assert.equal(diagnosticLogResult([], false).shape?.kind, 'data-table');
  assert.equal(startupDiagnosticResult({ state: 'missing', summary: null }, 'startup').shape?.kind, 'detail-panel');
  assert.equal(startupDiagnosticResult({ state: 'missing', summary: null }, 'lifecycle').shape?.kind, 'detail-panel');
});

test('logs and completion results carry the group-tree shape', () => {
  assert.equal(logsResult([{ group: 'cli log', lines: ['first'] }]).shape?.kind, 'group-tree');
  assert.equal(completionResult('bash').shape?.kind, 'group-tree');
});

test('diagnose logs omits the stack by default and shows it with verbose or debug', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'brc-shape-logs-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const log = new SqliteDiagnosticLog({ databasePath: resolveDiagnosticsDbPath(path.join(root, 'data'), {}) });
  await log.write({
    level: 'error', component: 'cli', source: { file: 'cli.ts', function: 'main' },
    message: 'boom', stack: 'STACK_MARKER\n  at main', now: new Date(),
  });
  await log.flush();
  log.close();

  const plain = invokeCli(root, ['diagnose', 'logs', '--component', 'cli']);
  assert.equal(plain.status, 0, plain.stderr);
  assert.match(plain.stdout, /boom/);
  assert.doesNotMatch(plain.stdout, /STACK_MARKER/);

  for (const flag of ['--verbose', '--debug']) {
    const detailed = invokeCli(root, ['diagnose', 'logs', '--component', 'cli', flag]);
    assert.equal(detailed.status, 0, detailed.stderr);
    assert.match(detailed.stdout, /STACK_MARKER/);
  }
});

test('cleanup summarizes preserved items unless verbose is set', async () => {
  const paths = { root: 'root', traefik: 'traefik', config: 'config', data: 'data', runtime: 'runtime', logs: 'logs', tmp: 'tmp' };
  const preserved = Array.from({ length: 5 }, (_, index) => ({ path: `preserved-${index}`, reason: 'identity unknown' }));
  const report = { removed: 0, bytesRemoved: 0, wouldRemove: 0, failures: [], preserved };
  const invoke = async (args) => {
    const errors = [];
    const code = await runCli(args, {
      paths,
      commands: {},
      clean: async () => report,
      write: () => {},
      writeError: (message) => errors.push(message),
    });
    return { code, errors: errors.join('\n') };
  };

  const plain = await invoke(['clean']);
  assert.equal(plain.code, 0);
  assert.match(plain.errors, /BRC cleanup preserved 5 items \(run brc clean --verbose for details\)/);
  for (const item of preserved) assert.doesNotMatch(plain.errors, new RegExp(item.path));

  const verbose = await invoke(['clean', '--verbose']);
  assert.equal(verbose.code, 0);
  for (const item of preserved) assert.match(verbose.errors, new RegExp(item.path));
});

test('runtime error with --debug includes the stack below the fix suggestion', async () => {
  const paths = { root: 'root', traefik: 'traefik', config: 'config', data: 'data', runtime: 'runtime', logs: 'logs', tmp: 'tmp' };
  const boom = Object.assign(new Error('runtime failure'), { exitCode: 1, stack: 'Error: runtime failure\n  at DEBUG_STACK_MARKER' });
  const invoke = async (args) => {
    const errors = [];
    const code = await runCli(args, {
      paths,
      commands: { status: async () => { throw boom; } },
      clean: async () => undefined,
      write: () => {},
      writeError: (message) => errors.push(message),
    });
    return { code, errors: errors.join('\n') };
  };

  const plain = await invoke(['status']);
  assert.equal(plain.code, 1);
  assert.doesNotMatch(plain.errors, /DEBUG_STACK_MARKER/);

  const debug = await invoke(['status', '--debug']);
  assert.equal(debug.code, 1);
  assert.match(debug.errors, /DEBUG_STACK_MARKER/);
  const lines = debug.errors.trimEnd().split('\n');
  const helpIndex = lines.findIndex((line) => line.startsWith('help:'));
  const stackIndex = lines.findIndex((line) => line === 'Error: runtime failure');
  assert.ok(helpIndex >= 0 && stackIndex > helpIndex);
});

test('terminal progress end line uses the shared summary layout', () => {
  const writes = [];
  const output = {
    isTTY: true,
    write: (text, callback) => {
      writes.push(text);
      callback?.();
      return true;
    },
  };
  const progress = new TraefikProgress(output, { enabled: true, color: false });
  progress.report({ operation: 'update', stage: 'release', status: 'started' });
  progress.report({ operation: 'update', stage: 'release', status: 'completed' });
  progress.report({ operation: 'update', stage: 'download', status: 'started' });
  progress.report({ operation: 'update', stage: 'download', status: 'failed' });
  progress.finish();
  assert.equal(writes.at(-1), `${formatProgressSummary({ success: 1, failure: 1, skipped: 0, cancelled: 0 })}\n`);
});

async function uninstallPreview(platform) {
  const writes = [];
  const original = process.platform;
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  try {
    const code = await runCli(['uninstall', '--preview'], {
      paths: { root: 'root', traefik: 'traefik', config: 'config', data: 'data', runtime: 'runtime', logs: 'logs', tmp: 'tmp' },
      commands: {},
      clean: async () => ({ removed: 0, bytesRemoved: 0, wouldRemove: 0, failures: [], preserved: [] }),
      write: (text) => writes.push(text),
      writeError: () => {},
    });
    return { code, output: writes.join('\n') };
  } finally {
    Object.defineProperty(process, 'platform', { value: original, configurable: true });
  }
}

test('uninstall preview lists the report file only on Windows', async () => {
  const windows = await uninstallPreview('win32');
  assert.equal(windows.code, 0);
  assert.match(windows.output, /^\+:\n  - uninstall report in the temporary directory$/m);
  assert.match(windows.output, /summary: [^\n]*\+ 1/);

  const unix = await uninstallPreview('linux');
  assert.equal(unix.code, 0);
  assert.doesNotMatch(unix.output, /uninstall report/);
  assert.doesNotMatch(unix.output, /^\+:$/m);
  assert.doesNotMatch(unix.output, /\+ \d/);
  assert.match(unix.output, /^~:$/m);
  assert.match(unix.output, /^-:$/m);
});

test('layout modules share one value renderer', async () => {
  const { displayValue } = await import('../packages/shared/dist/cli/adapters/layout/index.js');
  assert.equal(displayValue(null), '-');
  assert.equal(displayValue(undefined), '-');
  assert.equal(displayValue(''), '-');
  assert.equal(displayValue('ready'), 'ready');
  assert.equal(displayValue({ ready: true }), '{"ready":true}');
});
