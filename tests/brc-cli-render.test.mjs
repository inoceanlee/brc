import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatDataTable, formatDetailPanel, formatErrorBlock, formatGroupTree, formatHelp, formatPreview, formatProgressSummary, formatStatusList } from '../packages/shared/dist/cli/adapters/layout/index.js';
import { cliFailure, cliSuccess, renderCliResult } from '../packages/shared/dist/index.js';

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
  assert.match(output, /Stages:\n  boot 1s/);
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
