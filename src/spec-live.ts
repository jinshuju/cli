import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { writePrivateFile } from './config.js';
import { SPEC_DATE } from './generated/operations.js';
import { isRecord } from './values.js';
import { VERSION } from './version.js';

/**
 * The openapi.yaml the API serves right now, for parameter help and nothing
 * else: requests are still checked against the generated table this CLI
 * shipped with (src/generated/operations.ts).
 *
 * Help answers from the first of these that works: the API's own copy, the
 * copy cached beside the config file, the copy bundled at build time. Asking
 * the API is cheap — nginx answers a 304 to the ETag kept from last time — but
 * it is a request all the same, so it is made at most once in five minutes,
 * and not again within a minute of one that failed.
 *
 * This is its own request path, not the client's: the client wants JSON,
 * retries, refreshes an OAuth session and turns a 304 into an error, and none
 * of that is right for a document that help can always do without.
 */

/** An OpenAPI document as parsed: nothing about it is trusted beyond being an object with paths. */
export type OpenApiDocument = Record<string, unknown> & { paths: Record<string, unknown> };

export type SpecSource = 'live' | 'cache' | `bundled@${string}`;

export interface LoadedSpec {
  readonly document: OpenApiDocument;
  readonly source: SpecSource;
  /** When a cached copy was last checked, set only when it was due another look and the API did not answer. */
  readonly staleSince?: number;
}

interface SpecLiveOptions {
  /** The host requests go to, path and all: jiri's is `<base>/c/<callId>`. */
  readonly host: string;
  /** A bearer token already stored or in the environment; never refreshed here. */
  readonly token?: string;
  /** The directory of the config file in effect; the cache lives in `cache/` under it. */
  readonly configDir: string;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

export const FRESH_FOR_MS = 5 * 60 * 1000;
export const RETRY_AFTER_FAILURE_MS = 60 * 1000;
const TIMEOUT_MS = 3000;
export const MAX_BYTES = 10 * 1024 * 1024;

/**
 * The shape of the file in cache/. A CLI that finds a format it does not know
 * (a newer CLI wrote it, or an older one) treats it as no cache, and writes its
 * own over it. 1 kept the document and what was known about it in two files.
 */
export const CACHE_FORMAT = 2;

/** One origin's spec and the last look at it, in one file. */
interface CacheEntry {
  format: typeof CACHE_FORMAT;
  origin: string;
  etag?: string;
  checked_at?: number;
  failed_at?: number;
  document?: OpenApiDocument;
}

export async function loadSpec(options: SpecLiveOptions): Promise<LoadedSpec> {
  const now = options.now ?? Date.now;
  const origin = originOf(options.host);
  if (origin === undefined) return bundled();

  const file = cacheFile(options.configDir, origin);
  const entry = readEntry(file, origin);
  const cached = entry?.document;
  const fallback = (): LoadedSpec =>
    cached ? { document: cached, source: 'cache', staleSince: entry?.checked_at } : bundled();

  const at = now();
  if (cached && entry?.checked_at !== undefined && at - entry.checked_at < FRESH_FOR_MS) {
    return { document: cached, source: 'cache' };
  }
  if (entry?.failed_at !== undefined && at - entry.failed_at < RETRY_AFTER_FAILURE_MS) return fallback();

  try {
    const answer = await fetchSpec(options, cached ? entry?.etag : undefined);
    if (answer.status === 304) {
      if (!cached) throw new Error('304 without a cached copy');
      writeEntry(file, { format: CACHE_FORMAT, origin, etag: entry?.etag, checked_at: at, document: cached });
      return { document: cached, source: 'live' };
    }
    const document = await parseDocument(answer.text);
    writeEntry(file, { format: CACHE_FORMAT, origin, etag: answer.etag, checked_at: at, document });
    return { document, source: 'live' };
  } catch {
    writeEntry(file, { ...entry, format: CACHE_FORMAT, origin, failed_at: at });
    return fallback();
  }
}

/** The copy bundled at build time: dist/spec/openapi.json, descriptions kept. */
export function bundled(): LoadedSpec {
  const text = readFileSync(new URL('./spec/openapi.json', import.meta.url), 'utf8');
  const document = JSON.parse(text) as unknown;
  if (!isDocument(document)) throw new Error('dist/spec/openapi.json is not an OpenAPI document');
  return { document, source: `bundled@${SPEC_DATE ?? 'unknown'}` };
}

/**
 * Protocol, host and port: jiri gives every call a host of its own path
 * (`<base>/c/<callId>`), and those all share one spec, so one cache.
 */
function originOf(host: string): string | undefined {
  try {
    return new URL(host).origin;
  } catch {
    return undefined;
  }
}

export function specUrl(host: string): string {
  return `${host.replace(/\/+$/, '')}/api/v1/openapi.yaml`;
}

interface Answer {
  status: 200 | 304;
  text: string;
  etag?: string;
}

async function fetchSpec(options: SpecLiveOptions, etag: string | undefined): Promise<Answer> {
  const headers: Record<string, string> = {
    Accept: 'application/yaml, text/yaml, */*',
    'User-Agent': `jinshuju-cli/${VERSION} node/${process.versions.node}`
  };
  if (etag) headers['If-None-Match'] = etag;
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  const response = await (options.fetch ?? fetch)(specUrl(options.host), {
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  if (response.status === 304) {
    await response.body?.cancel();
    return { status: 304, text: '' };
  }
  if (response.status !== 200) {
    await response.body?.cancel();
    throw new Error(`GET openapi.yaml answered ${response.status}`);
  }
  const text = await readCapped(response);
  if (!text.startsWith('openapi:')) throw new Error('not an OpenAPI document');
  return { status: 200, text, etag: response.headers.get('etag') ?? undefined };
}

/** The body as text, given up on past MAX_BYTES as read: decompressed bytes, not what the wire said. */
async function readCapped(response: Response): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      throw new Error(`openapi.yaml is over ${MAX_BYTES} bytes`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

interface YamlModule {
  parse(text: string, options: Record<string, unknown>): unknown;
}

/**
 * The yaml package's browser build, copied into dist/vendor at build time, so
 * the CLI still installs with no dependency. No aliases (a billion-laughs
 * document stops at the first), and the core schema, so nothing turns into a
 * type JSON does not have.
 */
async function parseDocument(text: string): Promise<OpenApiDocument> {
  const yaml = (await import(new URL('./vendor/yaml/index.js', import.meta.url).href)) as YamlModule;
  const document = yaml.parse(text, { maxAliasCount: 0, schema: 'core' });
  if (!isDocument(document)) throw new Error('openapi.yaml did not parse into an OpenAPI document');
  return document;
}

function isDocument(value: unknown): value is OpenApiDocument {
  return isRecord(value) && Object.hasOwn(value, 'paths') && isRecord(value.paths);
}

// --- the cache ----------------------------------------------------------------

function cacheFile(configDir: string, origin: string): string {
  return join(configDir, 'cache', `openapi-${createHash('sha256').update(origin).digest('hex').slice(0, 16)}.json`);
}

/**
 * What was kept for this origin. A file that is missing, does not parse, is of
 * another format or origin, or holds no OpenAPI document as its document is no
 * cache: the spec is asked for again, without the ETag.
 */
function readEntry(file: string, origin: string): CacheEntry | undefined {
  try {
    const value = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    if (!isRecord(value) || value.format !== CACHE_FORMAT || value.origin !== origin) return undefined;
    if (value.document !== undefined && !isDocument(value.document)) return undefined;
    if (value.checked_at !== undefined && !Number.isInteger(value.checked_at)) return undefined;
    return value as unknown as CacheEntry;
  } catch {
    return undefined;
  }
}

/** A cache that cannot be written is only a cache: help goes on without it. */
function writeEntry(file: string, entry: CacheEntry): void {
  try {
    writePrivateFile(file, JSON.stringify(entry), 0o700);
  } catch {
    // Read-only home, full disk: the next call asks again.
  }
}
