import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { CACHE_FORMAT, FRESH_FOR_MS, RETRY_AFTER_FAILURE_MS, loadSpec } from './spec-live.js';
import { tempDir } from './testing/cli.js';
import { cacheFile, clock, fakeFetch, headerOf, ok } from './testing/spec-server.js';

test('a cache that does not read as one is dropped and asked again', async () => {
  const dir = tempDir();
  const time = clock();
  const fetch = fakeFetch(ok(), ok());
  await loadSpec({ host: 'https://a.example', configDir: dir, fetch: fetch.fn, now: time.now });
  for (const file of readdirSync(join(dir, 'cache'))) writeFileSync(join(dir, 'cache', file), '{"origin": 1');
  const again = await loadSpec({ host: 'https://a.example', configDir: dir, fetch: fetch.fn, now: time.now });
  assert.equal(again.source, 'live');
  assert.equal(fetch.calls.length, 2);
  assert.equal(headerOf(fetch.calls[1], 'If-None-Match'), undefined);
});

function rewrite(file: string, edit: (value: Record<string, unknown>) => void): void {
  const value = JSON.parse(readFileSync(file, 'utf8'));
  edit(value);
  writeFileSync(file, JSON.stringify(value));
}

test('the cache is one file: its format, origin, ETag, when it was checked, and the document', async () => {
  const dir = tempDir();
  await loadSpec({ host: 'https://a.example', configDir: dir, fetch: fakeFetch(ok()).fn, now: clock().now });
  const entry = JSON.parse(readFileSync(cacheFile(dir), 'utf8'));
  assert.equal(entry.format, CACHE_FORMAT);
  assert.equal(entry.origin, 'https://a.example');
  assert.equal(entry.etag, 'W/"v1"');
  assert.equal(typeof entry.checked_at, 'number');
  assert.ok(entry.document.paths['/x']);
});

for (const [what, spoil] of [
  [
    'a file of a format this CLI does not know',
    (file: string) => rewrite(file, (value) => (value.format = CACHE_FORMAT + 1))
  ],
  [
    'a file as the two-file cache wrote its document',
    (file: string) =>
      rewrite(file, (value) => {
        for (const key of Object.keys(value)) if (key !== 'document') delete value[key];
        Object.assign(value, { format: 1, sha256: 'x' });
      })
  ],
  [
    'a file whose document is not an OpenAPI document',
    (file: string) => rewrite(file, (value) => (value.document = {}))
  ]
] as const) {
  test(`${what} is no cache: asked again without the ETag, and written over`, async () => {
    const dir = tempDir();
    const time = clock();
    const fetch = fakeFetch(ok(), ok());
    await loadSpec({ host: 'https://a.example', configDir: dir, fetch: fetch.fn, now: time.now });
    spoil(cacheFile(dir));
    const again = await loadSpec({ host: 'https://a.example', configDir: dir, fetch: fetch.fn, now: time.now });
    assert.equal(again.source, 'live');
    assert.equal(fetch.calls.length, 2);
    assert.equal(headerOf(fetch.calls[1], 'If-None-Match'), undefined);
    assert.equal(JSON.parse(readFileSync(cacheFile(dir), 'utf8')).format, CACHE_FORMAT);
  });
}

test('what 0.40.0 cached from openapi.yaml is no cache: its ETag is not sent, and it answers for nothing', async () => {
  for (const [answer, source] of [
    [ok(), /^live$/],
    [new Response('', { status: 404 }), /^bundled@/]
  ] as const) {
    const dir = tempDir();
    const time = clock();
    const host = 'https://a.example';
    await loadSpec({ host, configDir: dir, fetch: fakeFetch(ok()).fn, now: time.now });
    // The same file name, as 0.40.0 left it a moment ago: current, and of format 2.
    rewrite(cacheFile(dir), (value) => {
      Object.assign(value, { format: 2, etag: 'W/"yaml"', document: { openapi: '3.1.0', paths: { '/old': {} } } });
    });
    const fetch = fakeFetch(answer);
    const spec = await loadSpec({ host, configDir: dir, fetch: fetch.fn, now: time.now });
    assert.match(spec.source, source);
    assert.equal(spec.document.paths['/old'], undefined);
    assert.equal(fetch.calls.length, 1);
    assert.equal(headerOf(fetch.calls[0], 'If-None-Match'), undefined);
    const entry = JSON.parse(readFileSync(cacheFile(dir), 'utf8'));
    assert.equal(entry.format, CACHE_FORMAT);
    assert.notEqual(entry.etag, 'W/"yaml"');
  }
});

test('a cache past its time that could not be checked again says when it last was; a current one does not', async () => {
  const dir = tempDir();
  const time = clock();
  const fetch = fakeFetch(ok(), new Error('down'));
  const load = () => loadSpec({ host: 'https://a.example', configDir: dir, fetch: fetch.fn, now: time.now });
  const checked = time.now();
  await load();
  time.advance(FRESH_FOR_MS - 1);
  assert.equal((await load()).staleSince, undefined);
  time.advance(1);
  assert.deepEqual(await load().then(({ source, staleSince }) => ({ source, staleSince })), {
    source: 'cache',
    staleSince: checked
  });
  // Still so while the failure keeps the API from being asked again.
  time.advance(RETRY_AFTER_FAILURE_MS - 1);
  assert.equal((await load()).staleSince, checked);
  assert.equal(fetch.calls.length, 2);
});
