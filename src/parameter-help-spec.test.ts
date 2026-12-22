import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { runCli } from './cli.js';
import { tempConfig, tempDir } from './testing/cli.js';
import { dropOperation, servedSpec, serving } from './testing/spec-server.js';

test('an API that cannot be asked means the bundled copy, said so, and a failure kept beside the config', async () => {
  const configPath = tempConfig();
  let asked = 0;
  const fetch = (async () => {
    asked += 1;
    throw new Error('down');
  }) as typeof globalThis.fetch;
  const result = await runCli(['form', 'edit', '--help', 'setting', '--config', configPath], { env: {}, fetch });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(asked, 1);
  assert.match(
    result.stdout,
    /^source: bundled copy from \d{4}-\d{2}-\d{2} \(the API's openapi\.yaml was unreachable; may be out of date\)\n/
  );
  assert.ok(existsSync(join(dirname(configPath), 'cache')));
});

test('help asks the host in effect for its spec, with the token already there, and caches it beside the config', async () => {
  const dir = tempDir();
  const configPath = join(dir, 'nested', 'config.json');
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const fetch = (async (url: string | URL, init: RequestInit = {}) => {
    calls.push({ url: String(url), headers: init.headers as Record<string, string> });
    return new Response(readFileSync(new URL('../spec/openapi.yaml', import.meta.url), 'utf8'), {
      status: 200,
      headers: { etag: 'W/"x"' }
    });
  }) as typeof globalThis.fetch;
  const runtime = { env: { JINSHUJU_ACCESS_TOKEN: 'tok' }, fetch };
  const first = await runCli(
    [
      'form',
      'edit',
      '--help',
      'setting',
      '--config',
      configPath,
      '--host',
      'https://proxy.example/c/1',
      '--output',
      'json'
    ],
    runtime
  );
  assert.equal(first.exitCode, 0, first.stderr);
  assert.equal(JSON.parse(first.stdout).source, 'live');
  assert.equal(calls[0]?.url, 'https://proxy.example/c/1/api/v1/openapi.yaml');
  assert.equal(calls[0]?.headers.Authorization, 'Bearer tok');
  assert.ok(existsSync(join(dir, 'nested', 'cache')));

  const second = await runCli(
    ['form', 'edit', '--help', 'setting', '--config', configPath, '--host', 'https://proxy.example/c/2'],
    runtime
  );
  // Text says nothing of where an answer from the API's own spec came from.
  assert.match(second.stdout, /^command: jinshuju form edit\n/);
  assert.doesNotMatch(second.stdout, /^source:/m);
  const third = await runCli(
    [
      'form',
      'edit',
      '--help',
      'setting',
      '--config',
      configPath,
      '--host',
      'https://proxy.example/c/3',
      '--output',
      'json'
    ],
    runtime
  );
  assert.equal(JSON.parse(third.stdout).source, 'cache');
  assert.equal(calls.length, 1);
});

test('a served spec that still has the operation answers from it', async () => {
  const server = serving(servedSpec((document) => dropOperation(document, 'getForm')));
  const result = await runCli(['form', 'edit', '--help', 'setting', '--config', tempConfig()], {
    env: {},
    fetch: server.fetch
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout, /^command: /);
});

test('an OAuth session about to expire is sent as it is, never refreshed for help', async () => {
  const configPath = tempConfig();
  writeFileSync(
    configPath,
    JSON.stringify({
      auth: {
        type: 'oauth',
        auth_host: 'https://account.example',
        client_id: 'c',
        access_token: 'stale',
        refresh_token: 'r',
        expires_at: new Date(Date.now() + 1000).toISOString()
      }
    })
  );
  const urls: string[] = [];
  const headers: Record<string, string>[] = [];
  const fetch = (async (url: string | URL, init: RequestInit = {}) => {
    urls.push(String(url));
    headers.push(init.headers as Record<string, string>);
    return new Response('nope', { status: 401 });
  }) as typeof globalThis.fetch;
  const result = await runCli(['form', 'edit', '--help', 'setting', '--config', configPath], { env: {}, fetch });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(
    result.stdout,
    /^source: bundled copy from \S+ \(the API's openapi\.yaml was unreachable; may be out of date\)\n/
  );
  assert.deepEqual(urls, ['https://jinshuju.net/api/v1/openapi.yaml']);
  assert.equal(headers[0]?.Authorization, 'Bearer stale');
  assert.equal(JSON.parse(readFileSync(configPath, 'utf8')).auth.access_token, 'stale');
});

test('a config that does not read only means asking without a token', async () => {
  const configPath = tempConfig();
  writeFileSync(configPath, '{ not json');
  let auth: string | undefined = 'unset';
  const fetch = (async (_url: string | URL, init: RequestInit = {}) => {
    auth = (init.headers as Record<string, string>).Authorization;
    throw new Error('down');
  }) as typeof globalThis.fetch;
  const result = await runCli(['form', 'edit', '--help', 'setting', '--config', configPath], { env: {}, fetch });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(auth, undefined);
});

test('a cached spec the API could not be asked about again says when it was last checked', async () => {
  const args = ['form', 'edit', '--help', 'setting', '--config', tempConfig()];
  let at = Date.UTC(2026, 11, 22, 3, 10);
  await runCli(args, { env: {}, fetch: serving(servedSpec(() => {})).fetch, now: () => at });
  // A cache still in its five minutes is not in doubt, and says nothing of when.
  const current = await runCli([...args, '--output', 'json'], { env: {}, now: () => at });
  assert.equal(JSON.parse(current.stdout).source, 'cache');
  assert.equal('checked_at' in JSON.parse(current.stdout), false);
  at += 60 * 60 * 1000;
  const down = (async () => {
    throw new Error('down');
  }) as typeof globalThis.fetch;
  const text = await runCli(args, { env: {}, fetch: down, now: () => at });
  assert.match(
    text.stdout,
    /^source: cached copy last checked 2026-12-22 03:10 UTC \(the API's openapi\.yaml was unreachable; may be out of date\)\ncommand: /
  );
  const json = JSON.parse(
    (await runCli([...args, '--output', 'json'], { env: {}, fetch: down, now: () => at })).stdout
  );
  assert.equal(json.source, 'cache');
  assert.equal(json.checked_at, '2026-12-22T03:10:00.000Z');
});
