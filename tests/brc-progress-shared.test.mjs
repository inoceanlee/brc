import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TraefikProgress } from '../packages/cli/dist/adapters/terminal/progress.js';
import { clearProgressLine, PROGRESS_REFRESH_INTERVAL_MS } from '../packages/shared/dist/progress/core.js';
import { RELEASE_CONFIG } from '../scripts/release-config.mjs';

const wait = () => new Promise((resolve) => setTimeout(resolve, 180));

test('known totals render the completed count with the percentage', async () => {
  const output = { isTTY: true, text: '', write(value) { this.text += value; } };
  const progress = new TraefikProgress(output);
  progress.report({ operation: 'setup', stage: 'download', status: 'started' });
  progress.report({ operation: 'setup', stage: 'download', status: 'started', completedBytes: 50, totalBytes: 100 });
  await wait();
  assert.match(output.text, /50\/100 50%/);
  progress.stop();
});

test('clearing progress without color overwrites the old line with spaces', () => {
  const cleared = clearProgressLine(false, 12);
  assert.equal(cleared, '\r' + ' '.repeat(12));
  assert.equal(cleared.includes('\x1b'), false);
});

test('clearing progress with color keeps the erase-line escape', () => {
  assert.equal(clearProgressLine(true), '\r\x1b[2K');
});

test('the shared refresh interval matches the release configuration', () => {
  assert.equal(RELEASE_CONFIG.progressIntervalMs, PROGRESS_REFRESH_INTERVAL_MS);
});

test('no-color progress erases the previous frame with spaces and no escapes', () => {
  const output = { isTTY: true, text: '', write(value) { this.text += value; } };
  const progress = new TraefikProgress(output, { color: false });
  progress.report({ operation: 'setup', stage: 'download', status: 'started' });
  progress.report({ operation: 'setup', stage: 'download', status: 'started', completedBytes: 100, totalBytes: 100 });
  progress.report({ operation: 'setup', stage: 'download', status: 'completed', completedBytes: 100, totalBytes: 100 });
  assert.match(output.text, /\r {25}\r/);
  assert.match(output.text, /\r +\r$/);
  assert.equal(output.text.includes('\x1b'), false);
});
