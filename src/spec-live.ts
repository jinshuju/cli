import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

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
}

export interface SpecLiveOptions {
  /** The host requests go to, path and all: jiri's is `<base>/c/<callId>`. */
  readonly host: string;
  /** A bearer token already stored or in the environment; never refreshed here. */
  readonly token?: string;
  /** The directory of the config file in effect; the cache lives in `cache/` under it. */
  readonly configDir: string;
  readonly offline?: boolean;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
}

export const FRESH_FOR_MS = 5 * 60 * 1000;
export const RETRY_AFTER_FAILURE_MS = 60 * 1000;
export const TIMEOUT_MS = 3000;
export const MAX_BYTES = 10 * 1024 * 1024;

/**
 * The shape of the files in cache/. A CLI that finds a format it does not know
 * (a newer CLI wrote it, or an older one) treats it as no cache, and writes its
 * own over it.
 */
export const CACHE_FORMAT = 1;

/** What is remembered about the last look at one origin's spec. */
interface CacheMeta {
  format: typeof CACHE_FORMAT;
  origin: string;
  etag?: string;
  sha256?: string;
  checked_at?: number;
  failed_at?: number;
}

export async function loadSpec(options: SpecLiveOptions): Promise<LoadedSpec> {
  if (options.offline) return bundled();
  const now = options.now ?? Date.now;
  const origin = originOf(options.host);
  if (origin === undefined) return bundled();

  const files = cacheFiles(options.configDir, origin);
  const meta = readMeta(files.meta, origin);
  // A document that will not read is no cache at all, and neither is its ETag.
  let cached: OpenApiDocument | undefined = meta ? readDocument(files.document, meta.sha256) : undefined;
  const fallback = (): LoadedSpec => (cached ? { document: cached, source: 'cache' } : bundled());

  const at = now();
  if (cached && meta?.checked_at !== undefined && at - meta.checked_at < FRESH_FOR_MS) {
    return { document: cached, source: 'cache' };
  }
  if (meta?.failed_at !== undefined && at - meta.failed_at < RETRY_AFTER_FAILURE_MS) return fallback();

  const next: CacheMeta = { ...meta, format: CACHE_FORMAT, origin };
  try {
    const answer = await fetchSpec(options, cached ? meta?.etag : undefined);
    if (answer.status === 304) {
      if (!cached) throw new Error('304 without a cached copy');
      writeMeta(files, { ...next, checked_at: at, failed_at: undefined });
      return { document: cached, source: 'live' };
    }
    const sha256 = createHash('sha256').update(answer.text).digest('hex');
    if (!(cached && meta?.sha256 === sha256)) {
      cached = await parseDocument(answer.text);
      writeDocument(files.document, cached, sha256);
    }
    writeMeta(files, { format: CACHE_FORMAT, origin, etag: answer.etag, sha256, checked_at: at });
    return { document: cached, source: 'live' };
  } catch {
    writeMeta(files, { ...next, failed_at: at });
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
export function originOf(host: string): string | undefined {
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

function cacheFiles(configDir: string, origin: string) {
  const dir = join(configDir, 'cache');
  const name = `openapi-${createHash('sha256').update(origin).digest('hex').slice(0, 16)}`;
  return { dir, meta: join(dir, `${name}.meta.json`), document: join(dir, `${name}.json`) };
}

/** What was kept about this origin, or nothing when the file is missing, unreadable or not what this wrote. */
function readMeta(file: string, origin: string): CacheMeta | undefined {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
  if (!isRecord(value) || value.format !== CACHE_FORMAT || value.origin !== origin) return undefined;
  const optional = (key: string, type: 'string' | 'number') =>
    !Object.hasOwn(value, key) || value[key] === undefined || typeof value[key] === type;
  if (!optional('etag', 'string') || !optional('sha256', 'string')) return undefined;
  if (!optional('checked_at', 'number') || !optional('failed_at', 'number')) return undefined;
  return value as unknown as CacheMeta;
}

/**
 * The document kept beside the meta, when it is the one the meta describes:
 * same format, same hash of the text it was parsed from. Two CLIs writing the
 * same cache at once can leave one's document beside the other's meta.
 */
function readDocument(file: string, sha256: string | undefined): OpenApiDocument | undefined {
  try {
    const value = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    if (!isRecord(value) || value.format !== CACHE_FORMAT || value.sha256 !== sha256) return undefined;
    return isDocument(value.document) ? value.document : undefined;
  } catch {
    return undefined;
  }
}

function writeMeta(files: ReturnType<typeof cacheFiles>, meta: CacheMeta): void {
  writeAtomically(files.dir, files.meta, `${JSON.stringify(meta)}\n`);
}

function writeDocument(file: string, document: OpenApiDocument, sha256: string): void {
  writeAtomically(join(file, '..'), file, JSON.stringify({ format: CACHE_FORMAT, sha256, document }));
}

/**
 * Written whole or not at all, as config.ts writes the config: beside the
 * target, then renamed over it, mode 600 in a directory of mode 700. A cache
 * that cannot be written is only a cache: help goes on without it.
 */
function writeAtomically(dir: string, file: string, text: string): void {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const draft = `${file}.${process.pid}.tmp`;
    writeFileSync(draft, text, { mode: 0o600 });
    chmodSync(draft, 0o600);
    renameSync(draft, file);
  } catch {
    // Read-only home, full disk: the next call asks again.
  }
}
