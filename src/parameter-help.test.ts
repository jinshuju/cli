import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { splitArgs } from './args.js';
import { runCli, type CliRuntime } from './cli.js';
import { COMMANDS } from './commands/index.js';
import { selectTarget } from './help/parameter-help.js';
import type { HttpClient, HttpRequest } from './http.js';
import { GLOBAL_OPTIONS } from './options.js';
import { operation, operationOf, targetSchema, type OperationId } from './spec.js';

/** A fetch nobody expected: help that was meant to stay offline fails loudly instead of reaching out. */
const noFetch = (async () => {
  throw new Error('help asked the network');
}) as typeof globalThis.fetch;

function tempConfig(): string {
  return join(mkdtempSync(join(tmpdir(), 'jsj-param-help-')), 'config.json');
}

function cli(args: string[], runtime: CliRuntime = {}) {
  return runCli([...args, '--config', tempConfig()], { env: {}, fetch: noFetch, ...runtime });
}

test('`form edit Kp7mQ2 --help` is still the command help', async () => {
  const result = await cli(['form', 'edit', 'Kp7mQ2', '--help']);
  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /Usage: jinshuju form edit/);
});

test('`form edit --help Kp7mQ2` reads Kp7mQ2 as a key, and says what was probably meant', async () => {
  const result = await cli(['form', 'edit', '--help', 'Kp7mQ2', '--offline']);
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /no key "Kp7mQ2"/);
  assert.match(result.stderr, /`jinshuju form edit Kp7mQ2 --help`/);
});

test('`--help entry list` is the help of entry list, as before', async () => {
  const result = await cli(['--help', 'entry', 'list']);
  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /Usage: jinshuju entry list/);
});

test('--offline is read before the command and after it', async () => {
  for (const args of [
    ['--offline', 'form', 'edit', '--help', 'setting'],
    ['form', 'edit', '--help', 'setting', '--offline']
  ]) {
    const result = await cli(args);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(
      result.stdout,
      /^source: bundled copy from \d{4}-\d{2}-\d{2} \(--offline was given; may be out of date\)\n/
    );
  }
});

test('a key inside a branch written out in place is found, and offered when misspelt', async () => {
  const found = await cli(['field', 'update-choices', '--help', 'remove[].api_code', '--offline']);
  assert.equal(found.exitCode, 0, found.stderr);
  assert.match(found.stdout, /^path: remove\[\]\.api_code$/m);
  const misspelt = await cli(['field', 'update-choices', '--help', 'remove[].api_cod', '--offline']);
  assert.equal(misspelt.exitCode, 2);
  assert.match(misspelt.stderr, /Nearest: remove\[\]\.api_code/);
});

test('--offline anywhere but with --help <key> is refused', async () => {
  const client: HttpClient = { request: async () => ({}) as never };
  const remote = await cli(['form', 'list', '--offline'], { client, env: { JINSHUJU_ACCESS_TOKEN: 'tok' } });
  assert.equal(remote.exitCode, 2);
  assert.match(remote.stderr, /--offline only goes with --help <key>/);
  const local = await cli(['auth', 'status', '--offline']);
  assert.equal(local.exitCode, 2);
  assert.match(local.stderr, /--offline only goes with --help <key>/);
});

test('a command that takes no JSON has no keys to look up', async () => {
  const result = await cli(['form', 'get', '--help', 'name', '--offline']);
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /does not take a JSON payload/);
});

test('--batch, --table and --replace pick the operation the command would send to', async () => {
  const operationFor = async (args: string[]) => {
    const result = await cli([...args, '--offline', '--output', 'json']);
    assert.equal(result.exitCode, 0, result.stderr);
    return (JSON.parse(result.stdout) as { operation: string }).operation;
  };
  assert.equal(await operationFor(['entry', 'create', '--help', '.']), 'createEntry');
  assert.equal(await operationFor(['entry', 'create', '--batch', '--help', '.']), 'createEntriesBatch');
  assert.equal(await operationFor(['entry', 'update', '--batch', '--help', '.']), 'patchEntriesBatch');
  assert.equal(
    await operationFor(['entry', 'update', '--table', 'Vn4xR8', '--replace', '--help', '.']),
    'replaceTableEntry'
  );
  assert.equal(await operationFor(['entry', 'update', '--replace', '--help', '.']), 'replaceEntry');
  assert.equal(await operationFor(['view', 'create', '--table', 'Vn4xR8', '--help', 'view_type']), 'createTableView');
  assert.equal(await operationFor(['field', 'add', '--table', 'Vn4xR8', '--help', '.']), 'updateTable');
  assert.equal(await operationFor(['form', 'edit', '--help', 'exam_setting']), 'updateExamSetting');
});

test('a failure under --output json is JSON on stderr', async () => {
  const result = await cli(['form', 'edit', '--help', 'nope', '--offline', '--output', 'json']);
  assert.equal(result.exitCode, 2);
  assert.equal((JSON.parse(result.stderr) as { error: { kind: string } }).error.kind, 'usage');
});

test('help asks the host in effect for its spec, with the token already there, and caches it beside the config', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jsj-param-help-'));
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

/**
 * The spec bundled with this build, edited, served as the API would serve it:
 * YAML (JSON is YAML) starting with `openapi:`.
 */
function servedSpec(edit: (document: Record<string, any>) => void): string {
  const document = JSON.parse(readFileSync(new URL('./spec/openapi.json', import.meta.url), 'utf8'));
  edit(document);
  const { openapi, ...rest } = document;
  const lines = [`openapi: ${JSON.stringify(openapi)}`];
  for (const [key, value] of Object.entries(rest)) lines.push(`${key}: ${JSON.stringify(value)}`);
  return `${lines.join('\n')}\n`;
}

function serving(text: string) {
  let calls = 0;
  const fetch = (async () => {
    calls += 1;
    return new Response(text, { status: 200, headers: { etag: 'W/"older"' } });
  }) as typeof globalThis.fetch;
  return { fetch, calls: () => calls };
}

function dropOperation(document: Record<string, any>, id: string): void {
  for (const item of Object.values(document.paths) as Record<string, any>[]) {
    for (const [method, operation] of Object.entries(item)) {
      if (operation?.operationId === id) delete item[method];
    }
  }
}

test('a served spec without the operation a command sends to answers from the bundled copy, and says to upgrade', async () => {
  const configPath = tempConfig();
  const server = serving(servedSpec((document) => dropOperation(document, 'updateForm')));
  const runtime = { env: {}, fetch: server.fetch };
  const args = ['form', 'edit', '--help', 'setting', '--config', configPath];

  const live = await runCli(args, runtime);
  assert.equal(live.exitCode, 0, live.stderr);
  assert.match(
    live.stdout,
    /^source: bundled copy from \S+\nnote: the API's openapi\.yaml no longer has this operation/
  );
  assert.match(live.stdout, /the CLI may need upgrading/);
  assert.match(live.stdout, /no operation updateForm/);
  assert.match(live.stdout, /operation: updateForm \(PATCH /);

  // The copy cached from it is the same spec, and answers the same way.
  const cached = await runCli([...args, '--output', 'json'], runtime);
  assert.equal(cached.exitCode, 0, cached.stderr);
  assert.equal(server.calls(), 1);
  const json = JSON.parse(cached.stdout);
  assert.match(json.source, /^bundled@/);
  assert.match(json.note, /the CLI may need upgrading/);
  assert.equal(json.operation, 'updateForm');

  // A key nobody has is still the caller's mistake.
  const wrong = await runCli(['form', 'edit', '--help', 'no_such_key', '--config', configPath], runtime);
  assert.equal(wrong.exitCode, 2);
  assert.match(wrong.stderr, /no key "no_such_key"/);
});

test('a served spec whose operation lost the part a command writes into answers from the bundled copy', async () => {
  const server = serving(
    servedSpec((document) => {
      for (const item of Object.values(document.paths) as Record<string, any>[]) {
        for (const operation of Object.values(item) as Record<string, any>[]) {
          if (operation?.operationId === 'updateForm') {
            operation.requestBody = {
              content: { 'application/json': { schema: { type: 'object', properties: { name: { type: 'string' } } } } }
            };
          }
        }
      }
    })
  );
  const result = await runCli(['field', 'add', '--help', 'label', '--config', tempConfig()], {
    env: {},
    fetch: server.fetch
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout, /^source: bundled copy from \S+\nnote: .*has no fields\.add\[\]/);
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

// --- every command that takes JSON says where it goes -------------------------------

test('every command that takes --json or --batch declares where its JSON goes, and each target is real', () => {
  for (const command of COMMANDS) {
    const label = command.path.join(' ');
    const names = new Set([
      ...(command.options ?? []).map((option) => option.name),
      ...GLOBAL_OPTIONS.map((o) => o.name)
    ]);
    const takesJson = names.has('--json') || names.has('--batch');
    assert.equal(
      Boolean(command.body),
      takesJson,
      `${label}: body declared ${Boolean(command.body)}, takes JSON ${takesJson}`
    );
    if (!command.body) continue;
    const cases = command.body.cases;
    assert.ok(cases.length > 0, label);
    assert.equal(cases[cases.length - 1]?.when, undefined, `${label}: the last case is the default and has no when`);
    for (const { when, target } of cases) {
      for (const flag of when ?? []) assert.ok(names.has(flag), `${label}: ${flag} is not one of its flags`);
      assert.ok(operation(target.operation), `${label}: no operation ${target.operation}`);
      assert.ok(
        targetSchema(target),
        `${label}: ${target.operation} ${target.param ?? 'body'} ${target.at ?? ''} does not resolve`
      );
    }
    for (const id of Object.values(command.body.keys ?? {}))
      assert.ok(targetSchema({ operation: id }), `${label}: ${id}`);
  }
});

/** An example as the shell would split it: words, with single- or double-quoted runs kept whole. */
function words(example: string): string[] {
  const out: string[] = [];
  const pattern = /'([^']*)'|"([^"]*)"|(\S+)/g;
  let current = '';
  let last = -1;
  for (const match of example.matchAll(pattern)) {
    const piece = match[1] ?? match[2] ?? match[3] ?? '';
    if (match.index === last) current += piece;
    else {
      if (last !== -1) out.push(current);
      current = piece;
    }
    last = (match.index ?? 0) + match[0].length;
  }
  if (last !== -1) out.push(current);
  return out[0] === 'jinshuju' ? out.slice(1) : out;
}

test('the case an example picks is the operation the example sends to', async () => {
  let checked = 0;
  for (const command of COMMANDS) {
    if (!command.body) continue;
    for (const example of command.examples ?? []) {
      const argv = words(example);
      if (argv.some((word) => word.startsWith('@') || word.startsWith('./'))) continue;
      const sent: HttpRequest[] = [];
      const client: HttpClient = {
        request: async (request) => {
          sent.push(request);
          return { token: 'Kp7mQ2', fields: [], data: [] } as never;
        }
      };
      await cli(argv, { client, env: { JINSHUJU_ACCESS_TOKEN: 'tok' }, stdin: () => '{}' });
      const writes = sent.filter((request) => request.method !== 'GET' || request.query?.checks !== undefined);
      if (writes.length === 0) continue;
      const { flags } = splitArgs(argv, [...(command.options ?? []), ...GLOBAL_OPTIONS]);
      const target = selectTarget(command.body, flags);
      const ops = writes.map((request) => operationOf(request));
      const allowed = [target.operation, ...Object.values(command.body.keys ?? {})];
      // A fill link picks its operation by its own path (/f, /v, /pf), which no
      // flag says; help describes the form's, and the three take the same JSON.
      const same = (id: OperationId) =>
        JSON.stringify(targetSchema({ ...target, operation: id })) === JSON.stringify(targetSchema(target));
      assert.ok(
        ops.some((id) => id !== undefined && (allowed.includes(id) || same(id))),
        `${example}: picks ${target.operation}, sent ${ops.join(', ')}`
      );
      checked += 1;
    }
  }
  assert.ok(checked >= 20, `only ${checked} examples checked`);
});
