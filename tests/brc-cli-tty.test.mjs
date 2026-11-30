import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { allowsInteractiveInput } from '../packages/cli/dist/commands/setup.js';

test('terminal prompts require stdin and stderr TTY independently from stdout', () => {
  assert.equal(allowsInteractiveInput({ stdinTTY: true, stderrTTY: true, stdoutTTY: false }), true);
  assert.equal(allowsInteractiveInput({ stdinTTY: false, stderrTTY: true, stdoutTTY: true }), false);
  assert.equal(allowsInteractiveInput({ stdinTTY: true, stderrTTY: false, stdoutTTY: true }), false);
});

test('CI and --no-input prohibit prompts unless explicitly overridden by --interactive', () => {
  assert.equal(allowsInteractiveInput({ stdinTTY: true, stderrTTY: true, ci: true }), false);
  assert.equal(allowsInteractiveInput({ stdinTTY: true, stderrTTY: true, ci: true, interactive: true }), true);
  assert.equal(allowsInteractiveInput({ stdinTTY: true, stderrTTY: true, interactive: true, noInput: true }), false);
});

test('read-only commands do not create a diagnostics database', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'brc-readonly-diag-'));
  try {
    const cli = fileURLToPath(new URL('../packages/cli/dist/cli.js', import.meta.url));
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('BRC_')));
    env.BRC_DATA_ROOT = root;
    env.DO_NOT_TRACK = '1';
    for (const args of [['status', '--json'], ['config', 'show', '--json']]) {
      const result = spawnSync(process.execPath, [cli, ...args], {
        env, encoding: 'utf8', windowsHide: true, timeout: 15000,
      });
      assert.equal(result.status, 0, result.stderr);
    }
    const dataDir = path.join(root, 'data');
    const dataFiles = existsSync(dataDir) ? readdirSync(dataDir) : [];
    assert.equal(dataFiles.some((name) => name.endsWith('.sqlite')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
