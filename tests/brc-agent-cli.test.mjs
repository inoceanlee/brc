import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { test } from 'node:test';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const binary = fileURLToPath(new URL('../packages/agent/dist/cli.js', import.meta.url));
const credentials = { relayUrl: 'https://relay.example', deviceId: 'local', deviceToken: 'private-secret', name: 'local', pairedAt: '2026-01-01' };

function run(args, options = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'brc-agent-cli-'));
  const file = path.join(root, 'data', 'agent', 'device.json');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(credentials));
  const base = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('BRC_')));
  const probe = options.tty && `
Object.defineProperty(process.stdin, 'isTTY', { value: ${Boolean(options.tty.stdin)} });
Object.defineProperty(process.stderr, 'isTTY', { value: ${Boolean(options.tty.stderr)} });
process.argv = [process.execPath, ${JSON.stringify(binary)}, ...${JSON.stringify(args)}];
await import(${JSON.stringify(new URL('../packages/agent/dist/cli.js', import.meta.url).href)});
`;
  const result = spawnSync(process.execPath, probe ? ['--input-type=module', '-e', probe] : [binary, ...args], {
    encoding: 'utf8', timeout: 5000, input: options.input ?? '',
    env: { ...base, CI: 'true', DO_NOT_TRACK: '1', BRC_DATA_ROOT: root, BRC_UPSTREAM_TELEMETRY: '0', ...options.env },
  });
  const present = existsSync(file);
  const stored = present ? JSON.parse(readFileSync(file, 'utf8')) : null;
  rmSync(root, { recursive: true, force: true });
  return { ...result, present, stored };
}

test('bare, help, and version commands are offline and return success', () => {
  for (const args of [[], ['help'], ['--help'], ['version'], ['--version']]) {
    const result = run(args);
    assert.equal(result.status, 0, String(result.stderr));
    assert.ok(result.stdout.trim());
    assert.doesNotMatch(result.stdout, /private-secret/);
  }
});

test('secret flags are rejected before connecting or logging', () => {
  const result = run(['connect', '--token', 'private-secret', '--json']);
  assert.equal(result.status, 2, result.stderr);
  assert.equal(result.stdout, '');
  assert.doesNotMatch(result.stderr, /private-secret/);
  assert.equal(JSON.parse(result.stderr).error.exit_code, 2);
  assert.equal(result.present, true);
});

test('CLI error output redacts bearer credentials', () => {
  const result = run(['version', 'Bearer ' + 'fixture-private-value', '--json']);
  assert.equal(result.status, 2);
  assert.doesNotMatch(result.stderr, /fixture-private-value/);
  assert.match(JSON.parse(result.stderr).error.message, /Bearer \[redacted\]/);
});

test('logout without confirmation cannot remove saved credentials', () => {
  const result = run(['credentials', 'logout', '--no-input', '--json']);
  assert.equal(result.status, 2, result.stderr);
  assert.equal(result.stdout, '');
  assert.equal(JSON.parse(result.stderr).error.exit_code, 2);
  assert.deepEqual(result.stored, credentials);
});

test('preview takes precedence over yes and does not remove credentials', () => {
  const result = run(['credentials', 'logout', '--yes', '--preview', '--json']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.present, true);
  assert.doesNotMatch(result.stdout, /private-secret/);
  assert.doesNotMatch(result.stderr, /private-secret/);
});

test('confirmed logout removes only Agent credentials', () => {
  const result = run(['credentials', 'logout', '--yes', '--interactive', '--json']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.present, false);
  assert.equal(JSON.parse(result.stdout).removed, true);
});

test('token stdin requires nonempty data and does not echo it on failure', () => {
  const result = run(['connect', '--relay', 'https://relay.example', '--device-id', 'local', '--token-stdin', '--json'], { input: '' });
  assert.equal(result.status, 2, result.stderr);
  assert.equal(result.stdout, '');
  assert.equal(JSON.parse(result.stderr).error.exit_code, 2);
  assert.deepEqual(result.stored, credentials);
});


test('connect preview is offline and does not open a Relay connection', () => {
  const result = run(['connect', '--relay', 'https://relay.example', '--preview', '--json']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).changed, false);
  assert.deepEqual(result.stored, credentials);
});

test('explicit --output json formats parser errors as JSON on stderr', () => {
  const result = run(['--output', 'json', 'connect', '--not-real']);
  assert.equal(result.status, 2, result.stderr);
  assert.equal(result.stdout, '');
  const error = JSON.parse(result.stderr).error;
  assert.equal(error.exit_code, 2);
  assert.equal(error.code, 'INVALID_USAGE');
});

test('logout prompts only with stdin and stderr terminals', () => {
  for (const tty of [{ stdin: false, stderr: true }, { stdin: true, stderr: false }]) {
    const result = run(['credentials', 'logout', '--interactive'], { tty, input: 'yes\n', env: { CI: 'false' } });
    assert.equal(result.status, 2, result.stderr);
    assert.match(result.stderr, /--yes/);
    assert.deepEqual(result.stored, credentials);
  }
});

test('interactive overrides CI, but no-input overrides interactive', () => {
  const tty = { stdin: true, stderr: true };
  const denied = run(['credentials', 'logout', '--interactive', '--no-input', '--json'], { tty, input: 'yes\n' });
  assert.equal(denied.status, 2, denied.stderr);
  assert.deepEqual(denied.stored, credentials);
  const accepted = run(['credentials', 'logout', '--interactive'], { tty, input: 'yes\n' });
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.match(accepted.stdout, /removed: true/);
  assert.equal(accepted.present, false);
  const ciDefault = run(['credentials', 'logout', '--json'], { tty, input: 'yes\n' });
  assert.equal(ciDefault.status, 2, ciDefault.stderr);
  assert.deepEqual(ciDefault.stored, credentials);
  const jsonInteractive = run(['credentials', 'logout', '--interactive', '--json'], { tty, input: 'yes\n', env: { CI: 'false' } });
  assert.equal(jsonInteractive.status, 2, jsonInteractive.stderr);
  const jsonError = JSON.parse(jsonInteractive.stderr).error;
  assert.equal(jsonError.exit_code, 2);
  assert.match(jsonError.message, /interactive.*JSON/i);
  assert.match(jsonError.run, /--yes/);
  assert.deepEqual(jsonInteractive.stored, credentials);
});

test('service confirmation refuses redirected stderr without changing registration', () => {
  const result = run(['service', 'uninstall', '--interactive'], {
    tty: { stdin: true, stderr: false }, input: 'yes\n', env: { CI: 'false' },
  });
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /--yes/);
  assert.deepEqual(result.stored, credentials);
});

test('Agent diagnostics resolves YAML and environment as one configuration', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'brc-agent-diagnostics-'));
  try {
    const configFile = path.join(root, 'config', 'brc.yaml');
    mkdirSync(path.dirname(configFile), { recursive: true });
    writeFileSync(configFile, 'version: 1\nlogs:\n  maxTotalMiB: 128\n');
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('BRC_')));
    const result = spawnSync(process.execPath, [
      binary, 'connect', '--relay', 'https://relay.example', '--device-id', 'local', '--token-stdin', '--json',
    ], {
      encoding: 'utf8',
      input: '',
      timeout: 5000,
      env: {
        ...env, BRC_DATA_ROOT: root, BRC_CONFIG_FILE: configFile, BRC_DIAGNOSTICS_ENABLED: 'true',
        BRC_DIAGNOSTICS_DIR: path.join(root, 'diagnostics'), BRC_LOG_ROTATE_MIB: '64',
      },
    });
    assert.equal(result.status, 2, result.stderr);
    assert.equal(JSON.parse(result.stderr).error.code, 'INVALID_USAGE');
    assert.doesNotMatch(result.stderr, /logs\.rotateMiB cannot exceed/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('disabled Agent diagnostics does not validate inactive sampling overrides', () => {
  const result = run(['connect', '--relay', 'https://relay.example', '--device-id', 'local', '--token-stdin', '--json'], {
    input: '',
    env: { BRC_DIAGNOSTICS_ENABLED: 'false', BRC_DIAGNOSTICS_RESOURCE_SAMPLE_MS: 'invalid' },
  });
  assert.equal(result.status, 2, result.stderr);
  assert.equal(JSON.parse(result.stderr).error.code, 'INVALID_USAGE');
  assert.doesNotMatch(result.stderr, /BRC_DIAGNOSTICS_RESOURCE_SAMPLE_MS/);
});

test('timeout accepts duration units and rejects zero or malformed values', () => {
  const accepted = run(['help', '--timeout', '15s']);
  assert.equal(accepted.status, 0, String(accepted.stderr));
  for (const value of ['0', 'abc']) {
    const rejected = run(['help', '--timeout', value]);
    assert.equal(rejected.status, 2, String(rejected.stderr));
    assert.match(rejected.stderr, /ms, s, or m/);
  }
});

test('unknown commands and options suggest the closest spelling', () => {
  const command = run(['conect']);
  assert.equal(command.status, 2, command.stderr);
  assert.match(command.stderr, /Did you mean "connect"\?/);
  const option = run(['version', '--jso']);
  assert.equal(option.status, 2, option.stderr);
  assert.match(option.stderr, /Did you mean "--json"\?/);
});

test('Agent CLI accepts the supervisor managed identity marker', () => {
  const managedId = '11111111-2222-3333-4444-555555555555';
  const accepted = run(['connect', '--relay', 'https://relay.example', '--preview', `--brc-managed-id=${managedId}`, '--json']);
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(JSON.parse(accepted.stdout).action, 'connect');

  const wrongCommand = run(['version', `--brc-managed-id=${managedId}`, '--json']);
  assert.equal(wrongCommand.status, 2, wrongCommand.stderr);
  assert.equal(JSON.parse(wrongCommand.stderr).error.code, 'INVALID_USAGE');

  const empty = run(['connect', '--relay', 'https://relay.example', '--preview', '--brc-managed-id=', '--json']);
  assert.equal(empty.status, 2, empty.stderr);
  assert.equal(JSON.parse(empty.stderr).error.code, 'INVALID_USAGE');
});
