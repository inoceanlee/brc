import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { TraefikManager } from '../packages/cli/dist/adapters/traefik/manager.js';
import { DEFAULT_SETTINGS } from '../packages/shared/dist/index.js';

test('Traefik update preview fetches target version without downloading or modifying install', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'brc-traefik-preview-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = { root, traefik: path.join(root, 'traefik'), tmp: path.join(root, 'tmp') };
  await mkdir(paths.traefik);
  const manifest = path.join(paths.traefik, 'versions.json');
  const oldText = JSON.stringify({ version: 1, current: '3.7.16', previous: null });
  await writeFile(manifest, oldText);
  let releaseCalls = 0;
  const manager = new TraefikManager(paths, DEFAULT_SETTINGS, {
    withLock: async (task) => task(),
    status: async () => [],
  }, {
    input: {
      latestRelease: async () => { releaseCalls++; return { version: '3.7.17' }; },
      downloadArchive: async () => { throw new Error('preview must never download'); },
    },
  });
  const result = await manager.previewUpdate();
  assert.deepEqual(result, { current: '3.7.16', target: '3.7.17', changed: true });
  assert.equal(releaseCalls, 1);
  assert.equal(await readFile(manifest, 'utf8'), oldText);
});

test('clean preview lists entries without changing the data root', async (t) => {
  const { spawnSync } = await import('node:child_process');
  const { readdirSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const root = await mkdtemp(path.join(os.tmpdir(), 'brc-clean-preview-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'data');
  await mkdir(dataDir, { recursive: true });
  await writeFile(path.join(dataDir, 'marker.txt'), 'keep me');
  const before = readdirSync(dataDir);
  const cli = fileURLToPath(new URL('../packages/cli/dist/cli.js', import.meta.url));
  const env = { ...process.env, BRC_DATA_ROOT: root, DO_NOT_TRACK: '1' };
  const result = spawnSync(process.execPath, [cli, 'clean', '--preview', '--json'], {
    env, encoding: 'utf8', windowsHide: true, timeout: 15000,
  });
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.preview, true);
  assert.equal(typeof payload.summary.remove, 'number');
  assert.match(payload.scope, /temporary files/);
  assert.deepEqual(readdirSync(dataDir), before);
});

test('uninstall preview lists affected objects without removing data', async (t) => {
  const { spawnSync } = await import('node:child_process');
  const { existsSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const root = await mkdtemp(path.join(os.tmpdir(), 'brc-uninstall-preview-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dataDir = path.join(root, 'data');
  await mkdir(dataDir, { recursive: true });
  await writeFile(path.join(dataDir, 'marker.txt'), 'keep me');
  const cli = fileURLToPath(new URL('../packages/cli/dist/cli.js', import.meta.url));
  const env = { ...process.env, BRC_DATA_ROOT: root, DO_NOT_TRACK: '1' };
  const result = spawnSync(process.execPath, [cli, 'uninstall', '--preview', '--json'], {
    env, encoding: 'utf8', windowsHide: true, timeout: 15000,
  });
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.equal(payload.preview, true);
  assert.equal(payload.summary.stop, 1);
  assert.ok(payload.changes.some((item) => item.action === 'remove'));
  assert.equal(existsSync(path.join(dataDir, 'marker.txt')), true);
});
