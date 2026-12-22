import assert from 'node:assert/strict';
import test from 'node:test';

import { cli } from './testing/cli.js';

test('`form edit Kp7mQ2 --help` is still the command help', async () => {
  const result = await cli(['form', 'edit', 'Kp7mQ2', '--help']);
  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /Usage: jinshuju form edit/);
});

test('`form edit --help Kp7mQ2` reads Kp7mQ2 as a key, and says what was probably meant', async () => {
  const result = await cli(['form', 'edit', '--help', 'Kp7mQ2']);
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /no key "Kp7mQ2"/);
  assert.match(result.stderr, /`jinshuju form edit Kp7mQ2 --help`/);
});

test('`--help entry list` is the help of entry list, as before', async () => {
  const result = await cli(['--help', 'entry', 'list']);
  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /Usage: jinshuju entry list/);
});

test('a key inside a branch written out in place is found, and offered when misspelt', async () => {
  const found = await cli(['field', 'update-choices', '--help', 'remove[].api_code']);
  assert.equal(found.exitCode, 0, found.stderr);
  assert.match(found.stdout, /^path: remove\[\]\.api_code$/m);
  const misspelt = await cli(['field', 'update-choices', '--help', 'remove[].api_cod']);
  assert.equal(misspelt.exitCode, 2);
  assert.match(misspelt.stderr, /Nearest: remove\[\]\.api_code/);
});

test('a command that takes no JSON has no keys to look up', async () => {
  const result = await cli(['form', 'get', '--help', 'name']);
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /does not take a JSON payload/);
});

test('a failure under --output json is JSON on stderr', async () => {
  const result = await cli(['form', 'edit', '--help', 'nope', '--output', 'json']);
  assert.equal(result.exitCode, 2);
  assert.equal((JSON.parse(result.stderr) as { error: { kind: string } }).error.kind, 'usage');
});

test('a key an argument gives is marked, so it is not written into the JSON', async () => {
  const result = await cli(['field', 'update', '--help', 'api_code']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout, /^required: yes \(the argument <api-code> gives it, not the JSON\)$/m);
  const view = await cli(['view', 'create', '--help', '.']);
  assert.match(view.stdout, /^ {2}name +string required \(argument <name>\)/m);
});

test('the next step keeps what picked the operation: --batch, --table and its token, a fill link', async () => {
  const lastLine = async (...args: string[]) => (await cli(args)).stdout.trimEnd().split('\n').at(-1);
  assert.match(String(await lastLine('table', 'edit', '--help', '.')), /^`jinshuju table edit --help <key>`/);
  const view = await lastLine('view', 'create', '--table', 'Vn4xR8', '--help', '.');
  assert.match(String(view), /^`jinshuju view create --table Vn4xR8 --help <key>`/);
  const batch = await lastLine('pseudo-form', 'create', '--batch', '--help', '.');
  assert.match(String(batch), /^`jinshuju pseudo-form create --batch --help <key>`/);
  const wrong = await cli(['view', 'create', '--table', 'Vn4xR8', '--help', 'nope']);
  assert.match(wrong.stderr, /`jinshuju view create --table Vn4xR8 --help \.` lists the payload's keys/);
});
