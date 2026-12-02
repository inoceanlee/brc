import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../packages/cli/dist/cli.js', import.meta.url));
const cleanEnvironment = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.startsWith('BRC_') && key !== 'NODE_OPTIONS'),
);

async function isolatedRoot(t, prefix = 'brc-real-usage-') {
  const root = await mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function invoke(root, args, options = {}) {
  const env = {
    ...cleanEnvironment,
    BRC_DATA_ROOT: root,
    BRC_ADMIN_PASSWORD: 'real-usage-password',
    CI: '1',
  };
  delete env.TERM;
  delete env.NO_COLOR;
  if (options.preload) env.NODE_OPTIONS = `--require=${options.preload}`;
  return spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 20000,
    env,
  });
}

function assertFourPartError(result, exitCode, pattern) {
  assert.equal(result.status, exitCode, result.stderr);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^error: /m);
  assert.match(result.stderr, /^  --> /m);
  assert.match(result.stderr, /^   \| exit code \d+/m);
  assert.match(result.stderr, /^help: /m);
  if (pattern) assert.match(result.stderr, pattern);
}

async function writePreload(root, name, body) {
  const filename = path.join(root, name);
  await writeFile(filename, body);
  return filename;
}

async function seedProgressFixture(t) {
  const root = await isolatedRoot(t, 'brc-real-usage-progress-');
  const version = '3.7.17';
  const versionDirectory = path.join(root, 'traefik', 'versions', version);
  await mkdir(versionDirectory, { recursive: true });
  await writeFile(path.join(versionDirectory, process.platform === 'win32' ? 'traefik.exe' : 'traefik'), 'invalid executable\n');
  await writeFile(path.join(root, 'traefik', 'versions.json'), `${JSON.stringify({ version: 1, current: version, previous: null })}\n`);
  await mkdir(path.join(root, 'data'), { recursive: true });
  await writeFile(path.join(root, 'data', 'relay.sqlite.setup-pending'), '');
  return root;
}

test('--quiet suppresses Traefik progress while keeping the command error', async (t) => {
  const root = await seedProgressFixture(t);
  const normal = invoke(root, ['setup', '--offline', '--no-input']);
  assert.notEqual(normal.status, 0);
  assert.match(normal.stderr, /Traefik setup: verify/);
  assert.match(normal.stderr, /^summary: /m);

  const quiet = invoke(root, ['setup', '--offline', '--no-input', '--quiet']);
  assert.notEqual(quiet.status, 0);
  assert.doesNotMatch(quiet.stderr, /Traefik setup: verify/);
  assert.doesNotMatch(quiet.stderr, /^summary: /m);
  assert.match(quiet.stderr, /^error: /m);
});

test('--no-color removes ANSI control sequences from terminal progress', async (t) => {
  const root = await seedProgressFixture(t);
  const preload = await writePreload(
    root,
    'tty-preload.cjs',
    "Object.defineProperty(process.stderr, 'isTTY', { value: true, configurable: true });\n",
  );
  const colored = invoke(root, ['setup', '--offline', '--no-input'], { preload });
  assert.notEqual(colored.status, 0);
  assert.match(colored.stderr, /\u001b\[2K/);
  assert.match(colored.stderr, /Traefik setup: verify/);

  const noColor = invoke(root, ['setup', '--offline', '--no-input', '--no-color'], { preload });
  assert.notEqual(noColor.status, 0);
  assert.doesNotMatch(noColor.stderr, /\u001b\[/);
  assert.match(noColor.stderr, /Traefik setup: verify/);
});

test('--timeout accepts a valid duration and runs the command', async (t) => {
  const root = await isolatedRoot(t);
  const result = invoke(root, ['--timeout', '15s', 'version']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^\d+\.\d+\.\d+\s*$/);
  assert.equal(result.stderr, '');
});

test('--timeout rejects an invalid duration with a four-part usage error', async (t) => {
  const root = await isolatedRoot(t);
  const result = invoke(root, ['--timeout', 'nonsense', 'version']);
  assertFourPartError(result, 2, /--timeout.*positive integer.*ms, s, or m/);
});

test('--offline refuses Traefik release lookup before any network call', async (t) => {
  const root = await isolatedRoot(t);
  const preload = await writePreload(
    root,
    'no-network-preload.cjs',
    "globalThis.fetch = () => { throw new Error('NETWORK_CALL_MARKER'); };\n",
  );
  const result = invoke(root, ['--offline', 'update', 'traefik'], { preload });
  assertFourPartError(result, 2, /release metadata.*--offline prevents remote queries/);
  assert.doesNotMatch(result.stderr, /NETWORK_CALL_MARKER/);
});

test('--no-telemetry lets a command finish and print its result', async (t) => {
  const root = await isolatedRoot(t);
  const result = invoke(root, ['--no-telemetry', 'version']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^\d+\.\d+\.\d+\s*$/);
  assert.equal(result.stderr, '');
});

test('--no-input lets a command finish without prompting', async (t) => {
  const root = await isolatedRoot(t);
  const result = invoke(root, ['--no-input', 'config', 'show']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /key: proxy\.rate\.average/);
  assert.equal(result.stderr, '');
});

test('logs names the missing log for every component and exits zero', async (t) => {
  for (const component of ['relay', 'agent', 'traefik', 'cli']) {
    const root = await isolatedRoot(t, `brc-real-usage-logs-${component}-`);
    const result = invoke(root, ['logs', component]);
    assert.equal(result.status, 0, component + result.stderr);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, new RegExp(`${component} log not found\\.`));
  }
});

test('diagnose reports an explicit empty state for every target', async (t) => {
  for (const target of ['startup', 'lifecycle', 'functions', 'resources', 'logs']) {
    const root = await isolatedRoot(t, `brc-real-usage-diagnose-${target}-`);
    const result = invoke(root, ['diagnose', target, '--json']);
    assert.equal(result.status, 0, target + result.stderr);
    const payload = JSON.parse(result.stdout);
    if (target === 'startup' || target === 'lifecycle') {
      assert.equal(payload.state, 'missing');
      assert.match(payload.message, new RegExp(`No ${target} diagnosis has been recorded\\.`));
    } else {
      assert.deepEqual(payload, []);
    }
  }
});

test('config path prints the effective configuration file location', async (t) => {
  const root = await isolatedRoot(t);
  const result = invoke(root, ['config', 'path']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^path: .*brc\.yaml$/m);
  assert.ok(result.stdout.includes(path.join(root, 'config', 'brc.yaml')));
});

test('config get prints the value and its source', async (t) => {
  const root = await isolatedRoot(t);
  const result = invoke(root, ['config', 'get', 'services.relayPort']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^   key: services\.relayPort$/m);
  assert.match(result.stdout, /^ value: 3000$/m);
  assert.match(result.stdout, /^source: default$/m);
});

test('config set preview lists the changed key without changing state', async (t) => {
  const root = await isolatedRoot(t);
  const result = invoke(root, ['config', 'set', '--preview', 'services.relayPort', '31337']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^preview: 1 change$/m);
  assert.match(result.stdout, /services\.relayPort: 3000 -> 31337/);
});

test('config apply preview lists pending changes from the last good file', async (t) => {
  const root = await isolatedRoot(t);
  await mkdir(path.join(root, 'config'), { recursive: true });
  await writeFile(path.join(root, 'config', 'brc.yaml'), 'version: 1\nservices:\n  relayPort: 3100\n');
  await writeFile(path.join(root, 'config', 'brc.yaml.last-good'), 'version: 1\nservices:\n  relayPort: 3000\n');
  const result = invoke(root, ['config', 'apply', '--preview']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^preview: 1 change$/m);
  assert.match(result.stdout, /services\.relayPort: 3000 -> 3100/);
});

test('config show lists structured settings instead of indexed records', async (t) => {
  const root = await isolatedRoot(t);
  const result = invoke(root, ['config', 'show']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^  source: default$/m);
  assert.match(result.stdout, /^  key: proxy\.rate\.average$/m);
  assert.doesNotMatch(result.stdout, /^\d+:\s*\{/m);
});

test('config get without a key returns a four-part usage error', async (t) => {
  const root = await isolatedRoot(t);
  const result = invoke(root, ['config', 'get']);
  assertFourPartError(result, 2, /Missing required <key> for brc config get/);
});

test('config set with a non-numeric value reports a usage error', async (t) => {
  const root = await isolatedRoot(t);
  const result = invoke(root, ['config', 'set', 'services.relayPort', 'abc']);
  assertFourPartError(result, 2, /services\.relayPort must be a number/);
  assert.match(result.stderr, /-->\s+USAGE_ERROR/);
});

test('config get with an unknown key returns a four-part usage error', async (t) => {
  const root = await isolatedRoot(t);
  const result = invoke(root, ['config', 'get', 'not.a.key']);
  assertFourPartError(result, 2, /Invalid setting key "not\.a\.key"/);
});
