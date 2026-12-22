import assert from 'node:assert/strict';
import test from 'node:test';

import { runCli } from './cli.js';
import { FRESH_FOR_MS } from './spec-live.js';
import { tempConfig } from './testing/cli.js';
import { servedSpec, serving } from './testing/spec-server.js';

/** A key looked for in a copy that may be out of date may exist all the same, and the error has to say so. */

const DOWN = (async () => {
  throw new Error('down');
}) as typeof fetch;

/** What asking for a key nobody has says, as text and as JSON. */
async function missing(config: string, runtime: { fetch: typeof fetch; now?: () => number }): Promise<string[]> {
  const args = ['form', 'edit', '--help', 'setting.brand_new', '--config', config];
  const text = await runCli(args, { env: {}, ...runtime });
  const json = await runCli([...args, '--output', 'json'], { env: {}, ...runtime });
  for (const result of [text, json]) assert.equal(result.exitCode, 2, result.stderr);
  const { error } = JSON.parse(json.stderr) as { error: { kind: string; message: string } };
  assert.equal(error.kind, 'usage');
  for (const said of [text.stderr, error.message]) assert.match(said, /setting has no key "brand_new"\./);
  return [text.stderr, error.message];
}

test('a key not in the bundled copy, the API out of reach, may have been added since', async () => {
  for (const said of await missing(tempConfig(), { fetch: DOWN })) {
    assert.match(
      said,
      /looked up in the bundled copy from \d{4}-\d{2}-\d{2}, because the API's openapi\.yaml was unreachable; the key may have been added since\./
    );
  }
});

test('a key not in the spec the API serves, or a cache of it in its time, is just not there; past it, it may be', async () => {
  const config = tempConfig();
  let at = Date.UTC(2026, 11, 22, 3, 10);
  const server = serving(servedSpec(() => {}));
  // The first is asked of the API, the second of the cache it left.
  for (const said of await missing(config, { fetch: server.fetch, now: () => at }))
    assert.doesNotMatch(said, /looked up in|unreachable|added since/);
  assert.equal(server.calls(), 1);

  at += FRESH_FOR_MS;
  for (const said of await missing(config, { fetch: DOWN, now: () => at })) {
    assert.match(
      said,
      /looked up in a cached copy last checked 2026-12-22 03:10 UTC, because the API's openapi\.yaml was unreachable; the key may have been added since\./
    );
  }
});
