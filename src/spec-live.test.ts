import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';

import { FRESH_FOR_MS, MAX_BYTES, RETRY_AFTER_FAILURE_MS, loadSpec, specUrl } from './spec-live.js';
import { tempDir } from './testing/cli.js';
import { SPEC, cacheFile, clock, fakeFetch, headerOf, ok } from './testing/spec-server.js';

test('a 200 is used and cached; within five minutes no request is made at all', async () => {
  const dir = tempDir();
  const time = clock();
  const fetch = fakeFetch(ok());
  const first = await loadSpec({ host: 'https://a.example', configDir: dir, fetch: fetch.fn, now: time.now });
  assert.equal(first.source, 'live');
  assert.equal((first.document.paths['/x'] as { get: { description: string } }).get.description, 'live');
  assert.equal(fetch.calls[0]?.url, 'https://a.example/api/v1/openapi.json');
  assert.equal(fetch.calls[0]?.init.redirect, 'error');
  assert.ok(fetch.calls[0]?.init.signal instanceof AbortSignal);

  time.advance(FRESH_FOR_MS - 1);
  const second = await loadSpec({ host: 'https://a.example', configDir: dir, fetch: fetch.fn, now: time.now });
  assert.equal(second.source, 'cache');
  assert.equal(fetch.calls.length, 1);

  const files = readdirSync(join(dir, 'cache'));
  assert.equal(files.length, 1);
  for (const file of files) assert.equal(statSync(join(dir, 'cache', file)).mode & 0o777, 0o600);
  assert.equal(statSync(join(dir, 'cache')).mode & 0o777, 0o700);
});

test('after five minutes the ETag goes along, and a 304 keeps the cached copy as current', async () => {
  const dir = tempDir();
  const time = clock();
  const fetch = fakeFetch(ok(), new Response(null, { status: 304 }));
  await loadSpec({ host: 'https://a.example', configDir: dir, fetch: fetch.fn, now: time.now });
  time.advance(FRESH_FOR_MS);
  const again = await loadSpec({ host: 'https://a.example', configDir: dir, fetch: fetch.fn, now: time.now });
  assert.equal(headerOf(fetch.calls[1], 'If-None-Match'), 'W/"v1"');
  assert.equal(again.source, 'live');
  assert.ok(again.document.paths['/x']);
});

test('a 200 after five minutes replaces the cached copy and its ETag', async () => {
  const dir = tempDir();
  const time = clock();
  const changed = SPEC.replace('live', 'newer');
  const fetch = fakeFetch(ok(), ok(changed, 'W/"v2"'));
  await loadSpec({ host: 'https://a.example', configDir: dir, fetch: fetch.fn, now: time.now });
  time.advance(FRESH_FOR_MS);
  const again = await loadSpec({ host: 'https://a.example', configDir: dir, fetch: fetch.fn, now: time.now });
  assert.equal(again.source, 'live');
  assert.equal((again.document.paths['/x'] as { get: { description: string } }).get.description, 'newer');
  const entry = JSON.parse(readFileSync(cacheFile(dir), 'utf8'));
  assert.equal(entry.etag, 'W/"v2"');
  assert.equal(entry.document.paths['/x'].get.description, 'newer');
});

for (const [what, answer] of [
  ['a 500', () => new Response('oops', { status: 500 })],
  ['a 404, from an API that has no openapi.json yet', () => new Response('{"error":"Not Found"}', { status: 404 })],
  ['a page that is not JSON', () => ok('<html>login</html>')],
  ['the spec as YAML', () => ok('openapi: 3.1.0\ninfo: {}\npaths: {}\n')],
  ['a document cut short', () => ok(SPEC.slice(0, -1))],
  ['JSON that is not an OpenAPI document', () => ok('{"paths":{"/x":{}}}')],
  ['JSON that is not an object', () => ok('null')],
  ['a document without paths', () => ok('{"openapi":"3.1.0","info":{}}')],
  ['a refused connection', () => new Error('ECONNREFUSED')],
  ['a 401', () => new Response('no', { status: 401 })]
] as const) {
  test(`${what} falls back to the cache, or to the bundled copy without one`, async () => {
    const time = clock();
    const fresh = await loadSpec({
      host: 'https://a.example',
      configDir: tempDir(),
      fetch: fakeFetch(answer()).fn,
      now: time.now
    });
    assert.match(fresh.source, /^bundled@/);

    const dir = tempDir();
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
  const spec = await loadSpec({ host: 'https://a.example', configDir: tempDir(), fetch: fetch.fn });
  assert.match(spec.source, /^bundled@/);
  assert.ok(Date.now() - started < 6000);
});

test('a body past 10MB, counted as read, is given up on', async () => {
  let sent = 0;
  const chunk = new TextEncoder().encode(' '.repeat(1024 * 1024));
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent > MAX_BYTES + chunk.byteLength) return controller.close();
      sent += chunk.byteLength;
      controller.enqueue(chunk);
    }
  });
  const spec = await loadSpec({
    host: 'https://a.example',
    configDir: tempDir(),
    fetch: fakeFetch(new Response(stream, { status: 200 })).fn
  });
  assert.match(spec.source, /^bundled@/);
  assert.ok(sent <= MAX_BYTES + 2 * chunk.byteLength);
});

test('within a minute of a failure no request is made; after it one is', async () => {
  const dir = tempDir();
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
  const dir = tempDir();
  const time = clock();
  const fetch = fakeFetch(ok(), ok());
  await loadSpec({ host: 'https://jiri.example/c/call-1', configDir: dir, fetch: fetch.fn, now: time.now });
  assert.equal(fetch.calls[0]?.url, 'https://jiri.example/c/call-1/api/v1/openapi.json');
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
  await loadSpec({ host: 'https://a.example', configDir: tempDir(), fetch: fetch.fn });
  assert.equal(headerOf(fetch.calls[0], 'Authorization'), undefined);
  await loadSpec({ host: 'https://a.example', configDir: tempDir(), token: 'tok', fetch: fetch.fn });
  assert.equal(headerOf(fetch.calls[1], 'Authorization'), 'Bearer tok');
});

test('a host that is not a URL never asks, and answers from the bundled copy', async () => {
  const fetch = fakeFetch();
  const spec = await loadSpec({ host: 'not a url', configDir: tempDir(), fetch: fetch.fn });
  assert.match(spec.source, /^bundled@\d{4}-\d{2}-\d{2}$/);
  assert.equal(fetch.calls.length, 0);
});

test('against a real server: ETag, 304 and a redirect that is refused', async () => {
  const seen: (string | undefined)[] = [];
  const server = createServer((req, res) => {
    if (req.url?.startsWith('/moved')) {
      res.writeHead(302, { location: '/api/v1/openapi.json' }).end();
      return;
    }
    seen.push(req.headers['if-none-match']);
    if (req.headers['if-none-match'] === 'W/"abc"') res.writeHead(304).end();
    else res.writeHead(200, { etag: 'W/"abc"', 'content-type': 'application/json' }).end(SPEC);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  try {
    const dir = tempDir();
    const time = clock();
    const host = `http://127.0.0.1:${port}`;
    assert.equal((await loadSpec({ host, configDir: dir, now: time.now })).source, 'live');
    time.advance(FRESH_FOR_MS);
    assert.equal((await loadSpec({ host, configDir: dir, now: time.now })).source, 'live');
    assert.deepEqual(seen, [undefined, 'W/"abc"']);

    const moved = await loadSpec({ host: `${host}/moved`, configDir: tempDir() });
    assert.match(moved.source, /^bundled@/);
  } finally {
    server.close();
  }
});

test('the spec is asked for under the host as given, path included', () => {
  assert.equal(specUrl('https://jinshuju.net/'), 'https://jinshuju.net/api/v1/openapi.json');
  assert.equal(specUrl('http://proxy/c/abc'), 'http://proxy/c/abc/api/v1/openapi.json');
});
