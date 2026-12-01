import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatDataTable, formatErrorBlock, formatGroupTree, formatPreview, formatProgressSummary } from '../packages/shared/dist/cli/adapters/layout/index.js';
import { cliFailure, cliSuccess } from '../packages/shared/dist/index.js';

const error = {
  code: 'TEST_ERROR',
  exitCode: 1,
  message: 'test failure',
  run: 'brc status',
  retryable: false,
};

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
