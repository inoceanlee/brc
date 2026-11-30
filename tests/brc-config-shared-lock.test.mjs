import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ConfigStorage } from '../packages/agent/dist/adapters/storage/config-storage.js';
import { BRC_SETTING_KEYS, FileSettingsLock, YamlSettingsStore, runWithFileLock } from '../packages/shared/dist/index.js';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');
const lockfile = createRequire(path.resolve('packages/shared/package.json'))('proper-lockfile');

function createStore(filename, directory) {
  return new YamlSettingsStore({
    filename,
    backupFilename: filename + '.last-good',
    backupKeys: BRC_SETTING_KEYS.filter((key) => key.startsWith('agent.')),
    codec: { parse: (source) => yaml.safeLoad(source), stringify: (settings) => yaml.safeDump(settings, { noRefs: true }) },
    lock: new FileSettingsLock(directory),
  });
}

test('shared file lock serializes independent stores and preserves concurrent settings updates', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'brc-shared-lock-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = path.join(root, 'config');
  const filename = path.join(directory, 'brc.yaml');
  const first = createStore(filename, directory);
  const second = createStore(filename, directory);

  await Promise.all([
    first.update((settings) => { settings.agent.fileReadLineLimit = 111; }),
    second.update((settings) => { settings.agent.fileWriteLineLimit = 22; }),
  ]);

  const current = await first.read();
  assert.equal(current.settings.agent.fileReadLineLimit, 111);
  assert.equal(current.settings.agent.fileWriteLineLimit, 22);
});

test('Agent writes update only Agent keys in the shared last-good snapshot', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'brc-shared-backup-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = path.join(root, 'config');
  const filename = path.join(directory, 'brc.yaml');
  const store = createStore(filename, directory);
  const backup = new YamlSettingsStore({
    filename: filename + '.last-good',
    codec: { parse: (source) => yaml.safeLoad(source), stringify: (settings) => yaml.safeDump(settings, { noRefs: true }) },
    lock: new FileSettingsLock(directory),
  });

  await store.update((settings) => { settings.agent.allowedDirectories = ['C:\\workspace']; });
  const saved = await backup.read();
  assert.deepEqual(saved.settings.agent.allowedDirectories, ['C:\\workspace']);
  const current = await store.read();
  assert.deepEqual(current.settings.agent.allowedDirectories, saved.settings.agent.allowedDirectories);
});

test('shared file lock wrapper serializes operations and releases after failure', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'brc-file-lock-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = path.join(root, 'shared');
  await mkdir(target);
  const order = [];
  let firstStarted;
  const started = new Promise((resolve) => { firstStarted = resolve; });
  const first = runWithFileLock(target, { realpath: true }, async () => {
    order.push('first:start');
    firstStarted();
    await new Promise((resolve) => setTimeout(resolve, 150));
    order.push('first:end');
  });
  await started;
  const second = runWithFileLock(target, { realpath: true }, async () => { order.push('second'); });
  await Promise.all([first, second]);
  assert.deepEqual(order, ['first:start', 'first:end', 'second']);
  await assert.rejects(
    runWithFileLock(target, { realpath: true }, async () => { throw new Error('locked operation failed'); }),
    /locked operation failed/,
  );
  assert.equal(await runWithFileLock(target, { realpath: true }, async () => 'released'), 'released');
});

test('shared file lock wrapper skips acquisition for an already cancelled signal', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'brc-file-lock-cancelled-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = path.join(root, 'shared');
  await mkdir(target);
  await assert.rejects(
    runWithFileLock(target, { realpath: true }, async () => 'ran', AbortSignal.abort()),
    { name: 'AbortError' },
  );
  assert.equal(existsSync(target + '.lock'), false);
});

test('shared and Agent configuration locks both reject cancelled signals without lock files', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'brc-config-lock-cancelled-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = path.join(root, 'config');
  const configPath = path.join(root, 'state.json');
  const signal = AbortSignal.abort();
  await assert.rejects(new FileSettingsLock(directory).runExclusive(async () => 'ran', signal), { name: 'AbortError' });
  await assert.rejects(new ConfigStorage(configPath).withLock(async () => 'ran', signal), { name: 'AbortError' });
  assert.equal(existsSync(directory), false);
  assert.equal(existsSync(directory + '.lock'), false);
  assert.equal(existsSync(configPath + '.lock'), false);
});

test('aborting while another holder owns the lock stops waiting without acquiring', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'brc-file-lock-contended-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const target = path.join(root, 'shared');
  await mkdir(target);
  const releaseHolder = await lockfile.lock(target, { realpath: true });
  let holderReleased = false;
  const releaseOnce = async () => {
    if (holderReleased) return;
    holderReleased = true;
    await releaseHolder().catch(() => {});
  };
  t.after(releaseOnce);
  const controller = new AbortController();
  const abortTimer = setTimeout(() => controller.abort(), 50);
  let timeoutTimer;
  const timeout = new Promise((resolve) => {
    timeoutTimer = setTimeout(() => resolve('timeout'), 1500);
  });
  let ran = false;
  const started = Date.now();
  const outcome = await Promise.race([
    runWithFileLock(target, { realpath: true }, async () => { ran = true; }, controller.signal)
      .then(() => 'resolved', (error) => error),
    timeout,
  ]);
  const elapsed = Date.now() - started;
  clearTimeout(abortTimer);
  clearTimeout(timeoutTimer);
  assert.equal(ran, false);
  assert.ok(outcome instanceof Error, `lock wait ended with ${String(outcome)}`);
  assert.equal(outcome.name, 'AbortError');
  assert.ok(elapsed < 1500, `abort took ${elapsed}ms`);
  assert.equal(existsSync(target + '.lock'), true);
  await releaseOnce();
  assert.equal(existsSync(target + '.lock'), false);
});

test('Agent backup update does not promote unrelated pending CLI edits', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'brc-shared-pending-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = path.join(root, 'config');
  const filename = path.join(directory, 'brc.yaml');
  await mkdir(directory, { recursive: true });
  await writeFile(filename, 'version: 1\nservices:\n  relayPort: 3100\n');
  await writeFile(filename + '.last-good', 'version: 1\nservices:\n  relayPort: 3001\n');
  const store = createStore(filename, directory);
  await store.update((settings) => { settings.agent.fileReadLineLimit = 77; });
  const current = yaml.safeLoad(await readFile(filename, 'utf8'));
  const backup = yaml.safeLoad(await readFile(filename + '.last-good', 'utf8'));
  assert.equal(current.services.relayPort, 3100);
  assert.equal(backup.services.relayPort, 3001);
  assert.equal(backup.agent.fileReadLineLimit, 77);
});
