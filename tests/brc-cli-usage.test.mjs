import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const cliEntry = fileURLToPath(new URL('../packages/cli/dist/cli.js', import.meta.url));
const dataRoot = path.join(os.tmpdir(), 'brc-cli-usage-test');

function runCli(args) {
  const inheritedEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('BRC_')));
  return spawnSync(process.execPath, [cliEntry, ...args], {
    encoding: 'utf8',
    windowsHide: true,
    env: { ...inheritedEnv, BRC_DATA_ROOT: dataRoot },
  });
}

test('top-level help puts the summary before usage and keeps every section', () => {
  const result = runCli(['--help']);
  assert.equal(result.status, 0, result.stderr);
  const lines = result.stdout.split(/\r?\n/);
  const summary = lines.findIndex((line) => line.startsWith('BRC unified CLI'));
  const usage = lines.findIndex((line) => line === 'Usage:');
  assert.ok(summary >= 0 && usage > summary, result.stdout);
  for (const heading of ['Examples:', 'Commands:', 'Global flags:', 'Run brc help <command>']) {
    assert.ok(lines.some((line) => line.trimStart().startsWith(heading)), `${heading}\n${result.stdout}`);
  }
});

test('top-level help command rows stay compact and subcommand help keeps full usage', () => {
  const result = runCli(['--help']);
  assert.equal(result.status, 0, result.stderr);
  const lines = result.stdout.split(/\r?\n/);
  const commands = lines.indexOf('Commands:');
  const flags = lines.indexOf('Flags:');
  const rows = lines.slice(commands + 1, flags).filter((line) => line.trim());
  assert.ok(rows.length >= 14, result.stdout);
  for (const row of rows) assert.doesNotMatch(row, / {10,}/, row);

  const subcommand = runCli(['help', 'diagnose']);
  assert.equal(subcommand.status, 0, subcommand.stderr);
  assert.match(subcommand.stdout, /--output <format>/);
});

test('command help lists flags with a default value', () => {
  const result = runCli(['help', 'start']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Flags:/);
  assert.match(result.stdout, /--timing/);
  assert.match(result.stdout, /default:/);
});

test('help JSON keeps the command catalogue and excludes shape metadata', () => {
  const result = runCli(['--help', '--json']);
  assert.equal(result.status, 0, result.stderr);
  const data = JSON.parse(result.stdout);
  assert.ok(Array.isArray(data.commands) && data.commands.length > 0);
  assert.equal(typeof data.version, 'string');
  assert.equal(Object.hasOwn(data, 'shape'), false);
});

test('version stays a single version string', () => {
  const expected = runCli(['version']).stdout.trim();
  assert.match(expected, /^\d+\.\d+\.\d+/);
  assert.equal(runCli(['--version']).stdout.trim(), expected);
});
