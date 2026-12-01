import assert from 'node:assert/strict';
import { test } from 'node:test';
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
