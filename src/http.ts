import { bearerToken, loadConfig, type LoadedConfig } from './config.js';
import { refreshOAuthToken, shouldRefresh } from './auth.js';
import { AuthError, HttpError, TransportError } from './errors.js';

export { HttpError, TransportError } from './errors.js';
import { VERSION } from './version.js';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

/** A repeated parameter arrives as a list; everything else is one value. */
export type QueryValues = Record<string, string | readonly string[] | undefined>;

export type HttpRequest = {
  method: HttpMethod;
  path: string;
  /** The query string, as values; how they are spelled on the wire is this module's business. */
  query?: QueryValues;
  body?: unknown;
  /**
   * A multipart body, for the three endpoints that take a file. fetch sets its
   * own Content-Type here, boundary included, so the JSON one must not be sent.
   */
  form?: FormData;
};

export interface HttpClient {
  request<T>(request: HttpRequest): Promise<T>;
  /**
   * What `request` would be refused for before it was sent, thrown now and
   * nothing sent: a command with two requests to make asks about the second
   * before the first has written. A client that sends as given has none.
   */
  check?(request: HttpRequest): void;
}

/**
 * The path with its query string. A list value repeats its parameter as
 * `name[]=a&name[]=b`, which is how Rails reads a list. Joining them with a
 * comma would ask for one keyword containing a comma instead of two keywords.
 */
export function withQuery(path: string, query?: QueryValues): string {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query ?? {})) {
    if (value === undefined) continue;
    if (typeof value === 'string') {
      params.set(name, value);
    } else {
      for (const item of value) params.append(`${name}[]`, item);
    }
  }
  const search = params.toString();
  return search ? `${path}?${search}` : path;
}

export type HttpClientOptions = {
  /** How long one attempt may take. */
  timeoutMs?: number;
  /** How many times a retryable failure is tried again. */
  retries?: number;
  /** How to wait between attempts; tests replace it so nothing actually sleeps. */
  sleep?: (ms: number) => Promise<void>;
};

/**
 * A minute: long enough for an upload or a `--all` page on a slow link, short
 * enough that a connection the network dropped does not hold a script forever.
 */
export const DEFAULT_TIMEOUT_MS = 60_000;
export const DEFAULT_RETRIES = 3;

/** Backoff between attempts when the server does not say how long to wait. */
const BACKOFF_BASE_MS = 500;
const BACKOFF_CAP_MS = 8_000;

/**
 * A 429 and a 503 say "not now", whatever the request was; the server has not
 * acted on it. The other server-side failures are retried only for a read: a
 * POST that timed out at a gateway may well have landed, and sending it again
 * would create the entry twice.
 */
const RETRY_ANY = new Set([429, 503]);
const RETRY_READS = new Set([500, 502, 504]);

/**
 * The API version every request asks for, in `Jinshuju-Version`. In it a form
 * or table reads its fields in the shape a field write takes, so a field read
 * goes back as it came; without the header the API answers in 2013-07-03,
 * whose fields a write does not take. The commands are written against this
 * version's shapes, so it moves with them, by hand: a spec sync that carried
 * a newer version in would change what the CLI reads before its code did.
 */
export const API_VERSION = '2026-11-12';

/** How much of an unexpected body is worth putting in front of a reader. */
const MAX_SNIPPET = 200;

type ParsedBody = { json: true; value: unknown } | { json: false };

function parseBody(text: string): ParsedBody {
  if (!text) return { json: true, value: undefined };
  try {
    return { json: true, value: JSON.parse(text) as unknown };
  } catch {
    return { json: false };
  }
}

function snippet(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= MAX_SNIPPET ? flat : `${flat.slice(0, MAX_SNIPPET)}…`;
}

/**
 * What to say about a request the server refused.
 *
 * A server that stated a reason has it repeated verbatim, followed by the error
 * code the body names, if any: a caller reading text output, as Jiri does, acts
 * on the code (`paid_plan_required`) and cannot act on the prose. Everything
 * else falls back through what the body does carry rather than to the HTTP
 * status text: answering
 * "Unprocessable Entity" to a batch whose response named the offending row and
 * field is throwing away the only useful part of the answer.
 */
function describeFailure(response: Response, text: string, parsed: ParsedBody): string {
  const status = `${response.status} ${response.statusText}`.trim();
  if (!parsed.json) {
    return text.trim() ? `${status}, and the body is not JSON: ${snippet(text)}` : status;
  }
  if (parsed.value === undefined || parsed.value === null) return status;

  return reasonsOf(parsed.value as Record<string, unknown>) ?? `${status}: ${snippet(JSON.stringify(parsed.value))}`;
}

/**
 * What a refusal's body says, as text output shows it, or nothing when it says
 * nothing it is known to say things by. Exported for a command that sends a
 * list in parts: it corrects the positions in the body to the whole list's, and
 * says the reasons again from what it corrected.
 */
export function reasonsOf(body: Record<string, unknown>): string | undefined {
  const stated = body.message ?? body.error_description;
  if (typeof stated !== 'string' || !stated.trim()) return rowErrors(body);
  const reasons = everyReason(body, stated);
  const said = reasons
    ? [withCode(reasons.head, body.error), ...reasons.rest.map((line) => `  ${line}`)]
    : [withCode(stated, body.error)];
  return [...said, ...restOf(body)].join('\n');
}

/** What a refusal's lines above already say: the reason, the code and every reason in errors[]. */
const SAID = new Set(['message', 'error_description', 'error', 'errors']);

/**
 * What a refusal carries besides its reason, a line a field under it: the paid
 * features and the plan a plan refusal names, the balance a short VAS leaves. A
 * caller reading text output, as Jiri does, passes these on as much as it acts
 * on the code; `--output json` has them already, in `body`. Anything but a
 * string is JSON, not a table: a table keeps the scalar columns, and each paid
 * feature's lowest_plan would not reach the caller.
 */
function restOf(body: Record<string, unknown>): string[] {
  return Object.entries(body)
    .filter(([key]) => !SAID.has(key))
    .map(([key, value]) => `  ${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);
}

function withCode(reason: string, code: unknown): string {
  if (typeof code !== 'string' || !code.trim() || reason.includes(code)) return reason;
  return `${reason} (${code})`;
}

/** The most reasons worth putting in front of a reader; `--output json` carries them all. */
const MAX_REASONS = 20;

/**
 * A refusal with several reasons, each of them said.
 *
 * The server states a reason in error_description and lists every reason in
 * errors[]. The description repeats only the first: a routine against two of
 * the page's rules states one of them, and a request body validation states
 * three of what may be a hundred and counts the rest. A caller shown the
 * description alone corrects what it was told, sends again, and learns the
 * next. So every reason is a line of its own, under whatever the description
 * said ahead of the first ("Request body invalid:"). One line per entry of
 * errors[]: API v1 already says a mistake made in several places once, its
 * `pointers` naming them all and its message the first five, so splitting an
 * entry by place would print it again for each, and two reasons at one place
 * (a field that may be one of several shapes) are two things to fix. The
 * places go in front of a line only when its message names none of them; an
 * older server's single `pointer` counts as one place. An entry may also be the
 * reason itself, a string, as the exam endpoints answer. A list too long to
 * read is cut, and says how many it kept back.
 */
function everyReason(body: Record<string, unknown>, stated: string): { head: string; rest: string[] } | undefined {
  const errors = body.errors;
  if (!Array.isArray(errors) || errors.length === 0) return undefined;

  const lines: string[] = [];
  let first: string | undefined;
  for (const item of errors) {
    if (item === null || (typeof item !== 'object' && typeof item !== 'string')) continue;
    const message = typeof item === 'string' ? item : (item as { message?: unknown }).message;
    if (typeof message !== 'string' || !message.trim()) continue;
    const places = typeof item === 'string' ? [] : placesOf(item);
    const unplaced = places.length > 0 && !places.some((place) => message.includes(place));
    const line = unplaced ? `${placeList(places)}: ${message}` : message;
    if (lines.includes(line)) continue;
    lines.push(line);
    first ??= message;
  }
  if (first === undefined) return undefined;
  if (lines.length === 1 && stated.includes(first)) return undefined;

  const kept = lines.slice(0, MAX_REASONS);
  if (lines.length > kept.length) kept.push(`… and ${lines.length - kept.length} more; --output json carries them all`);
  const index = stated.indexOf(first);
  // The description's own words introduce the list; a description that does not
  // repeat the first reason is one more thing said, so it stays whole.
  const heading = index < 0 ? stated : stated.slice(0, index).trim();
  if (heading) return { head: heading, rest: kept };
  return { head: kept[0] as string, rest: kept.slice(1) };
}

/** The JSON Pointers an entry of errors[] names: API v1's `pointers`, or an older server's `pointer`. */
function placesOf(item: object): string[] {
  const { pointers, pointer } = item as { pointers?: unknown; pointer?: unknown };
  const named: unknown[] = Array.isArray(pointers) ? pointers : [pointer];
  return named.filter((place): place is string => typeof place === 'string' && place !== '');
}

/** The most places put in front of one line, as many as API v1 names in a message. */
const MAX_PLACES = 5;

function placeList(places: readonly string[]): string {
  const named = places.slice(0, MAX_PLACES).join(', ');
  return places.length > MAX_PLACES ? `${named} and ${places.length - MAX_PLACES} more` : named;
}

/**
 * A batch write answers per row: `{errors: [{index, reason}]}`. The index is the
 * caller's own array position, and is left as the server gave it so it lines up
 * with both the payload that was sent and what `--output json` shows.
 */
function rowErrors(body: Record<string, unknown>): string | undefined {
  const errors = body.errors;
  if (!Array.isArray(errors) || errors.length === 0) return undefined;

  const lines = errors.map((item) => {
    if (typeof item === 'string') return item;
    if (item === null || typeof item !== 'object') return String(item);
    const { index, reason, message } = item as { index?: unknown; reason?: unknown; message?: unknown };
    const said = [reason, message].find((value) => typeof value === 'string' && value.trim());
    const text = (said as string | undefined) ?? JSON.stringify(item);
    return typeof index === 'number' ? `row ${index}: ${text}` : text;
  });

  return `${lines.length} row${lines.length === 1 ? '' : 's'} rejected — ${lines.join('; ')}`;
}

/**
 * `Retry-After` is seconds or an HTTP date. Either becomes a wait in
 * milliseconds; anything else means the server gave no usable answer.
 */
function retryAfterMs(response: Response): number | undefined {
  const header = response.headers.get('retry-after');
  if (!header) return undefined;
  if (/^\d+$/.test(header)) return Number.parseInt(header, 10) * 1000;
  const at = Date.parse(header);
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
}

/** Doubling from half a second, with a little jitter so retries do not march in step. */
function backoffMs(attempt: number): number {
  const base = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * 2 ** attempt);
  return Math.round(base * (0.75 + Math.random() * 0.5));
}

function isTimeout(error: unknown): boolean {
  const name = (error as { name?: string } | null)?.name;
  return name === 'TimeoutError' || name === 'AbortError';
}

function describeTransport(error: unknown): string {
  const cause = (error as { cause?: { message?: string; code?: string } } | null)?.cause;
  const detail = cause?.code ?? cause?.message ?? (error as Error)?.message ?? String(error);
  return `could not reach the server: ${detail}`;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class JinshujuHttpClient implements HttpClient {
  private readonly timeoutMs: number;
  private readonly retries: number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    private config: LoadedConfig = loadConfig(),
    options: HttpClientOptions = {}
  ) {
    this.timeoutMs = options.timeoutMs ?? config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.retries = options.retries ?? DEFAULT_RETRIES;
    this.sleep = options.sleep ?? wait;
  }

  async request<T>(request: HttpRequest): Promise<T> {
    return this.requestWithAuth<T>(request, true);
  }

  private async requestWithAuth<T>(request: HttpRequest, allowRefresh: boolean): Promise<T> {
    const headers: Record<string, string> = {
      Authorization: await this.authorizationHeader(),
      Accept: 'application/json',
      'User-Agent': `jinshuju-cli/${VERSION} node/${process.versions.node}`,
      'Jinshuju-Version': API_VERSION
    };
    if (!request.form) headers['Content-Type'] = 'application/json';

    const response = await this.send(request, headers);

    // Only an OAuth session can be refreshed; an access token that stopped
    // working has to be replaced by whoever issued it.
    if (response.status === 401 && allowRefresh && !this.config.accessToken && this.config.auth?.refresh_token) {
      await response.text();
      this.config.auth = await refreshOAuthToken(this.config);
      return this.requestWithAuth<T>(request, false);
    }

    const text = await response.text();
    const parsed = parseBody(text);

    // Parsing is not allowed to decide whether the request failed. A 500 answers
    // with an HTML error page and a gateway with its own, and parsing first
    // turned both into "Unexpected token '<'", throwing away the status that was
    // the only thing that said what had happened.
    if (!response.ok) {
      throw new HttpError(describeFailure(response, text, parsed), response.status, parsed.json ? parsed.value : text);
    }
    if (!parsed.json) {
      throw new HttpError(
        `${response.status} ${response.statusText}, but the body is not JSON: ${snippet(text)}`,
        response.status,
        text
      );
    }
    return parsed.value as T;
  }

  /**
   * One request, tried again when trying again is safe and could help. Every
   * attempt has its own deadline; without one a connection the network quietly
   * dropped would hold the command open for as long as the caller waited.
   */
  private async send(request: HttpRequest, headers: Record<string, string>): Promise<Response> {
    const read = request.method === 'GET';
    for (let attempt = 0; ; attempt += 1) {
      const last = attempt >= this.retries;
      let response: Response;
      try {
        response = await fetch(`${this.config.host}${withQuery(request.path, request.query)}`, {
          method: request.method,
          headers,
          body: request.form ?? (request.body === undefined ? undefined : JSON.stringify(request.body)),
          signal: AbortSignal.timeout(this.timeoutMs)
        });
      } catch (error) {
        const timedOut = isTimeout(error);
        if (read && !last) {
          await this.sleep(backoffMs(attempt));
          continue;
        }
        throw new TransportError(
          timedOut ? `request timed out after ${this.timeoutMs}ms` : describeTransport(error),
          timedOut,
          error
        );
      }

      const again = RETRY_ANY.has(response.status) || (read && RETRY_READS.has(response.status));
      if (!again || last) return response;

      // The body is drained so the connection goes back to the pool.
      await response.text();
      await this.sleep(retryAfterMs(response) ?? backoffMs(attempt));
    }
  }

  /**
   * An explicitly configured credential outranks a stored session: someone who
   * set a token in the environment meant this request to use it, and finding a
   * login from last week used instead would be a surprise with no signal.
   * `auth status` says which one is in play and where it came from.
   */
  private async authorizationHeader(): Promise<string> {
    const { accessToken, auth } = this.config;
    if (!accessToken && auth?.access_token && auth.refresh_token && shouldRefresh(auth)) {
      this.config.auth = await refreshOAuthToken(this.config);
    }
    const token = bearerToken(this.config);
    if (token) return `Bearer ${token}`;

    throw new AuthError(
      'Missing authentication. Run `jinshuju auth login` or `jinshuju auth login --access-token <token>`, or set JINSHUJU_ACCESS_TOKEN.'
    );
  }
}
