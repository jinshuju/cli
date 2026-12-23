import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** A small document that parses the way the real one does. */
export const SPEC = JSON.stringify({
  openapi: '3.1.0',
  info: { title: 't' },
  paths: { '/x': { get: { operationId: 'getX', description: 'live' } } }
});

export type Call = { url: string; init: RequestInit };

/** A fetch that answers from a list, and remembers what it was asked. */
export function fakeFetch(...answers: (Response | Error | (() => Response | Promise<Response>))[]) {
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

export function ok(body = SPEC, etag = 'W/"v1"'): Response {
  return new Response(body, { status: 200, headers: { etag } });
}

export function clock(start = 1_000_000) {
  let now = start;
  return { now: () => now, advance: (ms: number) => (now += ms) };
}

/** The one cache file a config directory holds after a single origin was asked. */
export function cacheFile(dir: string): string {
  const files = readdirSync(join(dir, 'cache'));
  assert.equal(files.length, 1, files.join(', '));
  return join(dir, 'cache', files[0] as string);
}

export function headerOf(call: Call | undefined, name: string): string | undefined {
  return (call?.init.headers as Record<string, string> | undefined)?.[name];
}

/** The spec bundled with this build, edited, as the API would serve it. */
export function servedSpec(edit: (document: Record<string, any>) => void): string {
  const document = JSON.parse(readFileSync(new URL('../spec/openapi.json', import.meta.url), 'utf8'));
  edit(document);
  return JSON.stringify(document);
}

export function serving(text: string) {
  let calls = 0;
  const fetch = (async () => {
    calls += 1;
    return new Response(text, { status: 200, headers: { etag: 'W/"older"' } });
  }) as typeof globalThis.fetch;
  return { fetch, calls: () => calls };
}

/** The path, its method and the operation of an id in a document, to be edited in place. */
export function operationAt(document: Record<string, any>, id: string) {
  for (const [route, item] of Object.entries(document.paths) as [string, Record<string, any>][]) {
    for (const [method, operation] of Object.entries(item))
      if (operation?.operationId === id) return { route, item, method, operation };
  }
  throw new Error(`no operation ${id}`);
}

export function dropOperation(document: Record<string, any>, id: string): void {
  const { item, method } = operationAt(document, id);
  delete item[method];
}
