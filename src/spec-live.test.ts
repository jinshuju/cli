import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { CACHE_FORMAT, FRESH_FOR_MS, MAX_BYTES, RETRY_AFTER_FAILURE_MS, loadSpec, specUrl } from './spec-live.js';

/** A small document that parses the way the real one does. */
const YAML =
  'openapi: 3.1.0\ninfo:\n  title: t\npaths:\n  /x:\n    get:\n      operationId: getX\n      description: live\n';

type Call = { url: string; init: RequestInit };

/** A fetch that answers from a list, and remembers what it was asked. */
function fakeFetch(...answers: (Response | Error | (() => Response | Promise<Response>))[]) {
  const calls: Call[] = [];
  const fn = (async (url: string | URL, init: RequestInit = {}) => {
    calls.push({ url: String(url), init });
    const next = answers.shift();
    if (next === undefined) throw new Error('unexpected request');
    if (next instanceof Error) throw next;
    return typeof next === 'function' ? next() : next;
  }) as typeof fetch;
  return { fn, calls };
}

function ok(body = YAML, etag = 'W/"v1"'): Response {
  return new Response(body, { status: 200, headers: { etag } });
}

/** A config directory of its own, so the five-minute window of one test never reaches another. */
function configDir(): string {
  return mkdtempSync(join(tmpdir(), 'jsj-spec-live-'));
}

function clock(start = 1_000_000) {
  let now = start;
  return { now: () => now, advance: (ms: number) => (now += ms) };
}

function headerOf(call: Call | undefined, name: string): string | undefined {
  return (call?.init.headers as Record<string, string> | undefined)?.[name];
}

test('a 200 is used and cached; within five minutes no request is made at all', async () => {
  const dir = configDir();
  const time = clock();
  const fetch = fakeFetch(ok());
  const first = await loadSpec({ host: 'https://a.example', configDir: dir, fetch: fetch.fn, now: time.now });
  assert.equal(first.source, 'live');
  assert.equal((first.document.paths['/x'] as { get: { description: string } }).get.description, 'live');
  assert.equal(fetch.calls[0]?.url, 'https://a.example/api/v1/openapi.yaml');
  assert.equal(fetch.calls[0]?.init.redirect, 'error');
  assert.ok(fetch.calls[0]?.init.signal instanceof AbortSignal);

  time.advance(FRESH_FOR_MS - 1);
  const second = await loadSpec({ host: 'https://a.example', configDir: dir, fetch: fetch.fn, now: time.now });
  assert.equal(second.source, 'cache');
  assert.equal(fetch.calls.length, 1);

  const files = readdirSync(join(dir, 'cache'));
  assert.equal(files.length, 2);
  for (const file of files) assert.equal(statSync(join(dir, 'cache', file)).mode & 0o777, 0o600);
  assert.equal(statSync(join(dir, 'cache')).mode & 0o777, 0o700);
});

test('after five minutes the ETag goes along, and a 304 keeps the cached copy as current', async () => {
  const dir = configDir();
  const time = clock();
  const fetch = fakeFetch(ok(), new Response(null, { status: 304 }));
  await loadSpec({ host: 'https://a.example', configDir: dir, fetch: fetch.fn, now: time.now });
  time.advance(FRESH_FOR_MS);
  const again = await loadSpec({ host: 'https://a.example', configDir: dir, fetch: fetch.fn, now: time.now });
  assert.equal(headerOf(fetch.calls[1], 'If-None-Match'), 'W/"v1"');
  assert.equal(again.source, 'live');
  assert.ok(again.document.paths['/x']);
});

test('a 200 with the same content is not parsed or written again', async () => {
  const dir = configDir();
  const time = clock();
  const fetch = fakeFetch(ok(), ok(YAML, 'W/"v2"'));
  await loadSpec({ host: 'https://a.example', configDir: dir, fetch: fetch.fn, now: time.now });
  const document = readdirSync(join(dir, 'cache')).find((file) => !file.endsWith('.meta.json')) as string;
  const before = statSync(join(dir, 'cache', document)).ino;
  time.advance(FRESH_FOR_MS);
  const again = await loadSpec({ host: 'https://a.example', configDir: dir, fetch: fetch.fn, now: time.now });
  assert.equal(again.source, 'live');
  assert.equal(statSync(join(dir, 'cache', document)).ino, before);
  const meta = readdirSync(join(dir, 'cache')).find((file) => file.endsWith('.meta.json')) as string;
  assert.equal(JSON.parse(readFileSync(join(dir, 'cache', meta), 'utf8')).etag, 'W/"v2"');
});

for (const [what, answer] of [
  ['a 500', () => new Response('oops', { status: 500 })],
  ['a page that is not openapi.yaml', () => ok('<html>login</html>')],
  ['a document that does not parse', () => ok('openapi: [unclosed\n')],
  ['a document without paths', () => ok('openapi: 3.1.0\ninfo: {}\n')],
  ['a refused connection', () => new Error('ECONNREFUSED')],
  ['a 401', () => new Response('no', { status: 401 })]
] as const) {
  test(`${what} falls back to the cache, or to the bundled copy without one`, async () => {
    const time = clock();
    const fresh = await loadSpec({
      host: 'https://a.example',
      configDir: configDir(),
      fetch: fakeFetch(answer()).fn,
      now: time.now
    });
    assert.match(fresh.source, /^bundled@/);

    const dir = configDir();
    const fetch = fakeFetch(ok(), answer());
    await loadSpec({ host: 'https://a.example', configDir: dir, fetch: fetch.fn, now: time.now });
    time.advance(FRESH_FOR_MS);
    const cached = await loadSpec({ host: 'https://a.example', configDir: dir, fetch: fetch.fn, now: time.now });
    assert.equal(cached.source, 'cache');
    assert.ok(cached.document.paths['/x']);
  });
}

test('a request that takes too long is given up on, and the bundled copy answers', async () => {
  const fetch = fakeFetch(
    () =>
      new Promise<Response>((_, reject) => {
        const signal = fetch.calls[0]?.init.signal as AbortSignal;
        // A real request holds a socket open meanwhile; AbortSignal.timeout's
        // own timer does not hold the event loop, and on Node 20 nothing else would.
        const socket = setTimeout(() => {}, 10_000);
        signal.addEventListener('abort', () => {
          clearTimeout(socket);
          reject(signal.reason);
        });
      })
  );
  const started = Date.now();
  const spec = await loadSpec({ host: 'https://a.example', configDir: configDir(), fetch: fetch.fn });
  assert.match(spec.source, /^bundled@/);
  assert.ok(Date.now() - started < 6000);
});

test('a body past 10MB, counted as read, is given up on', async () => {
  let sent = 0;
  const chunk = new TextEncoder().encode(`openapi: 3.1.0\n#${'x'.repeat(1024 * 1024)}\n`);
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent > MAX_BYTES + chunk.byteLength) return controller.close();
      sent += chunk.byteLength;
      controller.enqueue(chunk);
    }
  });
  const spec = await loadSpec({
    host: 'https://a.example',
    configDir: configDir(),
    fetch: fakeFetch(new Response(stream, { status: 200 })).fn
  });
  assert.match(spec.source, /^bundled@/);
  assert.ok(sent <= MAX_BYTES + 2 * chunk.byteLength);
});

test('within a minute of a failure no request is made; after it one is', async () => {
  const dir = configDir();
  const time = clock();
  const fetch = fakeFetch(new Error('down'), ok());
  await loadSpec({ host: 'https://a.example', configDir: dir, fetch: fetch.fn, now: time.now });
  time.advance(RETRY_AFTER_FAILURE_MS - 1);
  const quiet = await loadSpec({ host: 'https://a.example', configDir: dir, fetch: fetch.fn, now: time.now });
  assert.match(quiet.source, /^bundled@/);
  assert.equal(fetch.calls.length, 1);
  time.advance(1);
  const back = await loadSpec({ host: 'https://a.example', configDir: dir, fetch: fetch.fn, now: time.now });
  assert.equal(back.source, 'live');
  assert.equal(fetch.calls.length, 2);
});

test('one cache per origin: another path on the same origin shares it, another origin does not', async () => {
  const dir = configDir();
  const time = clock();
  const fetch = fakeFetch(ok(), ok());
  await loadSpec({ host: 'https://jiri.example/c/call-1', configDir: dir, fetch: fetch.fn, now: time.now });
  assert.equal(fetch.calls[0]?.url, 'https://jiri.example/c/call-1/api/v1/openapi.yaml');
  const sibling = await loadSpec({
    host: 'https://jiri.example/c/call-2/',
    configDir: dir,
    fetch: fetch.fn,
    now: time.now
  });
  assert.equal(sibling.source, 'cache');
  assert.equal(fetch.calls.length, 1);
  const other = await loadSpec({ host: 'https://other.example', configDir: dir, fetch: fetch.fn, now: time.now });
  assert.equal(other.source, 'live');
  assert.equal(fetch.calls.length, 2);
});

test('the token goes along when there is one, and nothing when there is not', async () => {
  const fetch = fakeFetch(ok(), ok());
  await loadSpec({ host: 'https://a.example', configDir: configDir(), fetch: fetch.fn });
  assert.equal(headerOf(fetch.calls[0], 'Authorization'), undefined);
  await loadSpec({ host: 'https://a.example', configDir: configDir(), token: 'tok', fetch: fetch.fn });
  assert.equal(headerOf(fetch.calls[1], 'Authorization'), 'Bearer tok');
});

test('offline never asks', async () => {
  const fetch = fakeFetch();
  const spec = await loadSpec({ host: 'https://a.example', configDir: configDir(), offline: true, fetch: fetch.fn });
  assert.match(spec.source, /^bundled@\d{4}-\d{2}-\d{2}$/);
  assert.equal(fetch.calls.length, 0);
});

test('a cache that does not read as one is dropped and asked again', async () => {
  const dir = configDir();
  const time = clock();
  const fetch = fakeFetch(ok(), ok());
  await loadSpec({ host: 'https://a.example', configDir: dir, fetch: fetch.fn, now: time.now });
  for (const file of readdirSync(join(dir, 'cache'))) writeFileSync(join(dir, 'cache', file), '{"origin": 1');
  const again = await loadSpec({ host: 'https://a.example', configDir: dir, fetch: fetch.fn, now: time.now });
  assert.equal(again.source, 'live');
  assert.equal(fetch.calls.length, 2);
  assert.equal(headerOf(fetch.calls[1], 'If-None-Match'), undefined);
});

function cacheFile(dir: string, meta: boolean): string {
  const name = readdirSync(join(dir, 'cache')).find((file) => file.endsWith('.meta.json') === meta) as string;
  return join(dir, 'cache', name);
}

function rewrite(file: string, edit: (value: Record<string, unknown>) => void): void {
  const value = JSON.parse(readFileSync(file, 'utf8'));
  edit(value);
  writeFileSync(file, JSON.stringify(value));
}

test('the cache files carry their format', async () => {
  const dir = configDir();
  await loadSpec({ host: 'https://a.example', configDir: dir, fetch: fakeFetch(ok()).fn, now: clock().now });
  const meta = JSON.parse(readFileSync(cacheFile(dir, true), 'utf8'));
  const document = JSON.parse(readFileSync(cacheFile(dir, false), 'utf8'));
  assert.equal(meta.format, CACHE_FORMAT);
  assert.equal(document.format, CACHE_FORMAT);
  assert.equal(document.sha256, meta.sha256);
  assert.ok(document.document.paths['/x']);
});

for (const [what, file, edit] of [
  ['a meta of a format this CLI does not know', true, (value: Record<string, unknown>) => (value.format = 2)],
  ['a meta without a format, as no released CLI wrote', true, (value: Record<string, unknown>) => delete value.format],
  ['a document of a format this CLI does not know', false, (value: Record<string, unknown>) => (value.format = 2)],
  ['a document that is not the one the meta describes', false, (value: Record<string, unknown>) => (value.sha256 = 'x')]
] as const) {
  test(`${what} is no cache: asked again without the ETag, and written over`, async () => {
    const dir = configDir();
    const time = clock();
    const fetch = fakeFetch(ok(), ok());
    await loadSpec({ host: 'https://a.example', configDir: dir, fetch: fetch.fn, now: time.now });
    rewrite(cacheFile(dir, file), edit);
    const again = await loadSpec({ host: 'https://a.example', configDir: dir, fetch: fetch.fn, now: time.now });
    assert.equal(again.source, 'live');
    assert.equal(fetch.calls.length, 2);
    assert.equal(headerOf(fetch.calls[1], 'If-None-Match'), undefined);
    assert.equal(JSON.parse(readFileSync(cacheFile(dir, true), 'utf8')).format, CACHE_FORMAT);
    assert.equal(JSON.parse(readFileSync(cacheFile(dir, false), 'utf8')).format, CACHE_FORMAT);
  });
}

test('against a real server: ETag, 304 and a redirect that is refused', async () => {
  const seen: (string | undefined)[] = [];
  const server = createServer((req, res) => {
    if (req.url?.startsWith('/moved')) {
      res.writeHead(302, { location: '/api/v1/openapi.yaml' }).end();
      return;
    }
    seen.push(req.headers['if-none-match']);
    if (req.headers['if-none-match'] === 'W/"abc"') res.writeHead(304).end();
    else res.writeHead(200, { etag: 'W/"abc"', 'content-type': 'application/yaml' }).end(YAML);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  try {
    const dir = configDir();
    const time = clock();
    const host = `http://127.0.0.1:${port}`;
    assert.equal((await loadSpec({ host, configDir: dir, now: time.now })).source, 'live');
    time.advance(FRESH_FOR_MS);
    assert.equal((await loadSpec({ host, configDir: dir, now: time.now })).source, 'live');
    assert.deepEqual(seen, [undefined, 'W/"abc"']);

    const moved = await loadSpec({ host: `${host}/moved`, configDir: configDir() });
    assert.match(moved.source, /^bundled@/);
  } finally {
    server.close();
  }
});

test('the spec is asked for under the host as given, path included', () => {
  assert.equal(specUrl('https://jinshuju.net/'), 'https://jinshuju.net/api/v1/openapi.yaml');
  assert.equal(specUrl('http://proxy/c/abc'), 'http://proxy/c/abc/api/v1/openapi.yaml');
});
