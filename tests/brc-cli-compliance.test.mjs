import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { parseCommand } from '../packages/cli/dist/commands/parser.js';
import { normalizeGlobalOptions } from '../packages/cli/dist/commands/options.js';

const tempRoot = realpathSync.native(tmpdir());

function invoke(args) {
  const root = path.join(tmpdir(), 'brc-agent-b-cli-contract');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('BRC_')));
  return spawnSync(process.execPath, ['packages/cli/dist/cli.js', ...args], {
    cwd: process.cwd(), encoding: 'utf8', windowsHide: true,
    env: { ...env, BRC_DATA_ROOT: root },
  });
}

test('bare brc is help-only without an uninitialized service error', () => {
  const result = invoke([]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /BRC unified CLI/);
  assert.doesNotMatch(result.stderr, /not initialized/);
});
test('JSON errors use stderr only with stable machine fields', () => {
  const result = invoke(['unknown', '--json']);
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
  const error = JSON.parse(result.stderr.trim()).error;
  for (const key of ['code', 'exit_code', 'message', 'run', 'retryable']) {
    assert.equal(key in error, true, key);
  }
});

test('output, flags and option terminator are parsed consistently', () => {
  const parsed = parseCommand(['-qv', '--output=json', 'status']);
  assert.equal(parsed.json, true);
  assert.equal(parsed.quiet, false);
  assert.equal(parsed.verbose, true);
  assert.equal(parseCommand(['status', '-o', 'yaml']).output, 'yaml');
  assert.equal(parseCommand(['logs', '--', 'cli']).logComponent, 'cli');
});

test('help and version expose machine-readable data', () => {
  for (const command of ['help', 'version']) {
    const result = invoke([command, '--json']);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotThrow(() => JSON.parse(result.stdout));
  }
});

test('shell completion is generated from the same command specification', () => {
  for (const shell of ['powershell', 'bash', 'zsh', 'fish']) {
    const result = invoke(['completion', shell]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /start/);
    assert.match(result.stdout, /diagnose/);
    assert.match(result.stdout, /completion/);
  }
});

test('clean returns JSON data without a human banner', () => {
  const result = invoke(['clean', '--json']);
  assert.equal(result.status, 0, result.stderr);
  const data = JSON.parse(result.stdout);
  assert.equal(data.command, 'clean');
  assert.equal(data.status, 'success');
});

test('config set preview shows concrete delta without writing a settings file', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'brc-preview-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const result = invokeWithRoot(['config', 'set', 'proxy.concurrent', '45', '--preview'], root);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /proxy\.concurrent/);
  assert.match(result.stdout, /16/);
  assert.match(result.stdout, /45/);
  const { existsSync } = await import('node:fs');
  assert.equal(existsSync(path.join(root, 'config', 'brc.yaml')), false);
});

function invokeWithRoot(args, root) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('BRC_')));
  return spawnSync(process.execPath, ['packages/cli/dist/cli.js', ...args], {
    cwd: process.cwd(), encoding: 'utf8', windowsHide: true,
    env: { ...env, BRC_DATA_ROOT: root },
  });
}

test('config set and logs JSON produce one structured result', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'brc-output-contract-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const changed = invokeWithRoot(['config', 'set', 'proxy.concurrent', '24', '--json'], root);
  assert.equal(changed.status, 0, changed.stderr);
  const updated = JSON.parse(changed.stdout);
  assert.equal(updated.key, 'proxy.concurrent');
  assert.equal(updated.value, 24);
  const logs = invokeWithRoot(['logs', 'cli', '--json'], root);
  assert.equal(logs.status, 0, logs.stderr);
  const logData = JSON.parse(logs.stdout);
  assert.equal(logData.component, 'cli');
  assert.equal(Array.isArray(logData.lines), true);
});

test('stop JSON emits one result and no human status line', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'brc-stop-json-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const result = invokeWithRoot(['stop', '--json'], root);
  assert.equal(result.status, 0, result.stderr);
  const data = JSON.parse(result.stdout);
  assert.equal(data.command, 'stop');
  assert.equal(data.status, 'success');
  assert.doesNotMatch(result.stdout, /services stopped\./);
});
test('clean preview never mutates local data', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'brc-clean-preview-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const result = invokeWithRoot(['clean', '--preview'], root);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /preview/);
});

test('clean preview lists removable items without claiming there are no changes', async (t) => {
  const root = await mkdtemp(path.join(tempRoot, 'brc-clean-preview-items-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const temporary = path.join(root, 'tmp');
  await mkdir(temporary);
  const expired = path.join(temporary, 'expired.tmp');
  await writeFile(expired, 'old');
  await utimes(expired, new Date(0), new Date(0));

  const result = invokeWithRoot(['clean', '--preview'], root);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^-:\n  - /m);
  assert.doesNotMatch(result.stdout, /no cleanup changes/);
  assert.equal((await stat(expired)).isFile(), true);
});

test('clean preview stays empty when the root has no removable items', async (t) => {
  const root = await mkdtemp(path.join(tempRoot, 'brc-clean-preview-empty-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await Promise.all(['traefik', 'config', 'data', 'runtime', 'logs', 'diagnostics', 'tmp']
    .map((name) => mkdir(path.join(root, name))));

  const result = invokeWithRoot(['clean', '--preview'], root);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^preview: no cleanup changes\.\n?$/);
});

test('offline Traefik update fails before querying remote metadata', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'brc-no-network-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const result = invokeWithRoot(['update', 'traefik', '--offline', '--json'], root);
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, '');
  const error = JSON.parse(result.stderr.trim()).error;
  assert.match(error.message, /offline/i);
});

test('structured uninstall returns its outcome without writing human text', async (t) => {
  const { uninstallBrc } = await import('../packages/cli/dist/adapters/storage/uninstall.js');
  const root = await mkdtemp(path.join(tempRoot, 'brc-uninstall-result-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = Object.fromEntries(['traefik', 'config', 'data', 'runtime', 'logs', 'tmp'].map((name) => [name, path.join(root, name)]));
  const writes = [];
  const result = await uninstallBrc({
    yes: true,
    structuredOutput: true,
    paths: { root, ...paths },
    confirm: async () => true,
    stopServices: async () => {},
    clean: async () => {},
    removePackage: async () => ({ scheduled: true, reportPath: 'isolated-report.json' }),
    write: (message) => writes.push(message),
  });
  assert.equal(result.status, 'success');
  assert.deepEqual(result.data, {
    command: 'uninstall',
    status: 'success',
    dataRemoved: true,
    packageRemoval: 'scheduled',
    reportPath: 'isolated-report.json',
    residuals: [],
  });
  assert.deepEqual(writes, []);
});

test('DO_NOT_TRACK is inherited by all managed child processes', async () => {
  const { createDefaultServices } = await import('../packages/cli/dist/adapters/process/specs.js');
  const { DEFAULT_SETTINGS } = await import('../packages/shared/dist/index.js');
  const root = path.join(tmpdir(), 'brc-no-telemetry');
  const paths = Object.fromEntries(['traefik', 'config', 'data', 'runtime', 'logs', 'tmp'].map((name) => [name, path.join(root, name)]));
  const services = createDefaultServices({ root, ...paths }, DEFAULT_SETTINGS, { DO_NOT_TRACK: '1' });
  assert.equal(services.length, 3);
  assert.equal(services.every((service) => service.env.DO_NOT_TRACK === '1'), true);
});

test('offline update fails before side effects while uninstall preview succeeds', () => {
  const offline = invoke(['update', 'traefik', '--offline', '--json']);
  assert.equal(offline.status, 2);
  assert.equal(offline.stdout, '');
  const offlineError = JSON.parse(offline.stderr.trim()).error;
  assert.match(offlineError.message, /--offline prevents remote queries|release lookup/i);

  const preview = invoke(['uninstall', '--confirm', 'root', '--yes', '--preview', '--json']);
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(JSON.parse(preview.stdout.trim()).preview, true);
});

test('top-level help documents the implemented global CLI contract', () => {
  const result = invoke(['help']);
  assert.equal(result.status, 0, result.stderr);
  for (const flag of ['--output', '--timeout', '--offline', '--no-telemetry', '--preview', '--interactive', '--no-color', '--debug']) {
    assert.match(result.stdout, new RegExp(flag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
});

test('option terminator preserves flag-like values as positional arguments', () => {
  const normalized = normalizeGlobalOptions(['config', 'set', 'proxy.rate.average', '--', '--quiet']);
  assert.equal(normalized.quiet, false);
  assert.deepEqual(normalized.args, ['config', 'set', 'proxy.rate.average', '--quiet']);
  assert.throws(
    () => parseCommand(['config', 'set', 'proxy.rate.average', '--', '--quiet']),
    /must be a number/,
  );
  const parsed = parseCommand(['config', 'set', 'agent.defaultShell', '--', '--quiet']);
  assert.deepEqual(parsed.args, ['set', 'agent.defaultShell', '--quiet']);
  assert.equal(parsed.quiet, false);
});

test('unknown config subcommands and flags suggest the nearest name', () => {
  assert.throws(() => parseCommand(['config', 'shwo']), /Did you mean "show"\?/);
  assert.throws(() => parseCommand(['config', 'show', '--jsn']), /Did you mean "--json"\?/);
  assert.throws(
    () => parseCommand(['start', '--timng']),
    (error) => error.exitCode === 2 && /Did you mean "--timing"\?/.test(error.message),
  );
});

test('config preview lists the changed key under the change action', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'brc-preview-changes-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const result = invokeWithRoot(['config', 'set', 'proxy.rate.average', '20', '--preview'], root);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /~:\n  - proxy\.rate\.average: .* -> 20/);
});

test('clean preview prints a grouped summary and no inline JSON object', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'brc-clean-changes-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const result = invokeWithRoot(['clean', '--preview'], root);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^preview: clean\nsummary: [^\n]+\n~:\n  - /);
  assert.doesNotMatch(result.stdout, /^\{/);
  assert.doesNotMatch(result.stdout, /\{"path"/);
});

test('update traefik preview on an uninstalled root keeps the four-part error block', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'brc-update-preview-error-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const result = invokeWithRoot(['update', 'traefik', '--preview'], root);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /^error: /m);
  assert.match(result.stderr, /^  --> /m);
  assert.match(result.stderr, /^   \| /m);
  assert.match(result.stderr, /^help: /m);
  assert.doesNotMatch(result.stdout, /preview:/);
});

test('uninstall preview prints add, change and remove groups with counts', () => {
  const result = invoke(['uninstall', '--preview']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /summary: [^\n]*~ \d+[^\n]*- \d+/);
  assert.match(result.stdout, /^~:$/m);
  assert.match(result.stdout, /^-:$/m);
  if (process.platform === 'win32') {
    assert.match(result.stdout, /summary: [^\n]*\+ \d+/);
    assert.match(result.stdout, /^\+:$/m);
    assert.match(result.stdout, /uninstall report in the temporary directory/);
  } else {
    assert.doesNotMatch(result.stdout, /\+ \d/);
    assert.doesNotMatch(result.stdout, /^\+:$/m);
    assert.doesNotMatch(result.stdout, /uninstall report/);
  }
});

test('preview with no changes prints one empty message and exits zero', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'brc-empty-preview-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const result = invokeWithRoot(['config', 'apply', '--preview'], root);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^preview: no configuration changes\.\n?$/);
});
