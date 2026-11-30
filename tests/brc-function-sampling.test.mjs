import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FunctionTiming } from '../packages/shared/dist/diagnostics/core/functions.js';
import {
  FUNCTION_HIGH_FREQUENCY_CALLS,
  FUNCTION_SAMPLE_EVERY,
} from '../packages/shared/dist/config/core/settings.js';

function countingClock() {
  let value = 0;
  const clock = () => { value += 1; return value; };
  return clock;
}

test('function timing samples high frequency calls while counting all calls', () => {
  const clock = countingClock();
  const timing = new FunctionTiming({ clock, samplePolicy: { highFrequencyCalls: 4, sampleEvery: 2 } });
  for (let index = 0; index < 10; index += 1) {
    const token = timing.begin('hot');
    timing.end(token);
  }
  const entry = timing.snapshot().entries.find((item) => item.id === 'hot');
  assert.ok(entry);
  assert.equal(entry.calls, 10);
  assert.equal(entry.sampledCalls, 7);
  assert.equal(entry.sampleRate, 0.5);
  assert.equal(entry.totalMs, 10);
});

test('unsampled calls do not read the clock', () => {
  let reads = 0;
  const clock = () => { reads += 1; return reads; };
  const timing = new FunctionTiming({ clock, samplePolicy: { highFrequencyCalls: 2, sampleEvery: 4 } });
  for (let index = 0; index < 10; index += 1) {
    const token = timing.begin('sparse');
    timing.end(token);
  }
  const entry = timing.snapshot().entries.find((item) => item.id === 'sparse');
  assert.equal(entry.sampledCalls, 4);
  assert.equal(reads, 8);
});

test('function timing keeps full error counts for unsampled calls', () => {
  const clock = countingClock();
  const timing = new FunctionTiming({ clock, samplePolicy: { highFrequencyCalls: 1000, sampleEvery: 16 } });
  const total = FUNCTION_HIGH_FREQUENCY_CALLS + FUNCTION_SAMPLE_EVERY * 2;
  for (let index = 0; index < total; index += 1) {
    const token = timing.begin('mostly');
    timing.end(token, index % 7 === 0, new Error('boom'));
  }
  const entry = timing.snapshot().entries.find((item) => item.id === 'mostly');
  assert.ok(entry);
  assert.equal(entry.calls, total);
  assert.equal(entry.errors, 148);
  assert.equal(entry.sampleRate, 0.0625);
  assert.equal(entry.sampledCalls, FUNCTION_HIGH_FREQUENCY_CALLS + 2);
});

test('function timing estimates total from sampled durations', () => {
  const clock = countingClock();
  const timing = new FunctionTiming({ clock, samplePolicy: { highFrequencyCalls: 2, sampleEvery: 2 } });
  for (let index = 0; index < 4; index += 1) {
    const token = timing.begin('estimated');
    timing.end(token);
  }
  const entry = timing.snapshot().entries.find((item) => item.id === 'estimated');
  assert.ok(entry);
  assert.equal(entry.sampledCalls, 3);
  assert.equal(entry.totalMs, 4);
});

test('nested calls do not inflate the sampled duration estimate', () => {
  const reads = [0, 5];
  let index = 0;
  const clock = () => reads[index++] ?? reads[reads.length - 1];
  const timing = new FunctionTiming({ clock, samplePolicy: { highFrequencyCalls: 1, sampleEvery: 100 } });
  const root = timing.begin('nested');
  for (let inner = 0; inner < 10; inner += 1) timing.end(timing.begin('nested'));
  timing.end(root);
  const entry = timing.snapshot().entries.find((item) => item.id === 'nested');
  assert.ok(entry);
  assert.equal(entry.calls, 11);
  assert.equal(entry.sampledCalls, 1);
  assert.equal(entry.totalMs, 5);
});

test('function timing default policy marks low frequency calls as full samples', () => {
  const timing = new FunctionTiming({ clock: countingClock() });
  const token = timing.begin('low');
  timing.end(token);
  const entry = timing.snapshot().entries.find((item) => item.id === 'low');
  assert.equal(entry.sampleRate, 1);
  assert.equal(entry.sampledCalls, 1);
});
