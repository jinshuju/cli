/** The command line itself was wrong: a flag, an argument, an input file. */
export class UsageError extends Error {
  override name = 'UsageError';
}

/** One thing a body was refused for before it was sent, at the value a JSON Pointer names. */
export interface Refusal {
  readonly pointer: string;
  readonly message: string;
}

/** A reason as API v1's 400 gives it in errors[]: every place it occurs, as JSON Pointers. */
export interface Reason {
  readonly pointers: readonly string[];
  readonly message: string;
}

/**
 * A body refused here, before it was sent, by the openapi.yaml this CLI
 * shipped with (src/preflight.ts). Usage, like any input the CLI could not
 * take, and the reasons are kept apart from the words so `--output json`
 * can carry them the way a server's 400 carries its errors[].
 */
export class PreflightError extends UsageError {
  constructor(
    message: string,
    readonly errors: readonly Refusal[]
  ) {
    super(message);
    this.name = 'PreflightError';
  }
}

/** No credential, or one the server would not take. */
export class AuthError extends Error {
  override name = 'AuthError';
}

/** A response the server sent and refused with. `status` and `body` are what it said. */
export class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: unknown
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

/** What a command sends to is no longer there, known from what the API publishes and before anything is sent. */
export class NotFoundError extends Error {
  override name = 'NotFoundError';
}

/** No response at all: the connection failed, or the request ran out of time. */
export class TransportError extends Error {
  constructor(
    message: string,
    readonly timedOut: boolean,
    cause?: unknown
  ) {
    super(message, { cause });
    this.name = 'TransportError';
  }
}

/**
 * The server took the request and turned down what it carried: an import
 * whose rows it would not write, say. Exits as a refused 4xx would.
 */
export class RefusedError extends Error {
  override name = 'RefusedError';
}

/**
 * Nothing went wrong yet, but the thing waited for has not happened: a device
 * login nobody has approved. Running the same command again is the remedy.
 */
export class PendingError extends Error {
  override name = 'PendingError';
}

/**
 * What kind of failure it was, which is what a script branches on. The exit
 * code says it without parsing anything; `--output json` also says it in
 * words, alongside the status and body the server answered with.
 */
export type ErrorKind =
  | 'unexpected'
  | 'usage'
  | 'auth'
  | 'not_found'
  | 'refused'
  | 'server'
  | 'transport'
  | 'rate_limited'
  | 'pending';

export const EXIT_CODES: Readonly<Record<ErrorKind, number>> = {
  unexpected: 1,
  usage: 2,
  auth: 3,
  not_found: 4,
  refused: 5,
  server: 6,
  transport: 7,
  // Neither the caller's fault nor permanent: it wants waiting, not a corrected request.
  rate_limited: 8,
  // Not a failure of anything: a device login still waits for someone to approve it.
  pending: 9
};

export type ClassifiedError = {
  kind: ErrorKind;
  exitCode: number;
  message: string;
  status?: number;
  body?: unknown;
  /** Seconds the server asked for before trying again, when it said. */
  retry_after?: number;
  /**
   * What a body was refused for before it was sent, in the shape of a server's
   * 400 so a caller reads both the same way.
   */
  errors?: readonly Reason[];
};

function kindOfStatus(status: number): ErrorKind {
  if (status === 429) return 'rate_limited';
  if (status === 401 || status === 403) return 'auth';
  if (status === 404) return 'not_found';
  if (status >= 500) return 'server';
  if (status >= 400) return 'refused';
  // A 2xx that reached here carried a body nobody could read.
  return 'server';
}

/** A rate limit's body carries how long to wait; it is the one number worth lifting out. */
function retryAfterIn(body: unknown): number | undefined {
  const value = (body as { retry_after?: unknown } | null)?.retry_after;
  return typeof value === 'number' ? value : undefined;
}

/**
 * Sorts a failure into its kind. An error that wraps another — "the form was
 * created, but its settings were refused" — is sorted by what it wraps, so a
 * partial failure exits the way its refused half would have.
 */
export function classify(error: unknown): ClassifiedError {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof PreflightError) {
    const errors = error.errors.map(({ pointer, message }) => ({ pointers: [pointer], message }));
    return { kind: 'usage', exitCode: EXIT_CODES.usage, message, errors };
  }
  if (error instanceof UsageError) return { kind: 'usage', exitCode: EXIT_CODES.usage, message };
  if (error instanceof NotFoundError) return { kind: 'not_found', exitCode: EXIT_CODES.not_found, message };
  if (error instanceof AuthError) return { kind: 'auth', exitCode: EXIT_CODES.auth, message };
  if (error instanceof RefusedError) return { kind: 'refused', exitCode: EXIT_CODES.refused, message };
  if (error instanceof TransportError) return { kind: 'transport', exitCode: EXIT_CODES.transport, message };
  if (error instanceof PendingError) return { kind: 'pending', exitCode: EXIT_CODES.pending, message };
  if (error instanceof HttpError) {
    const kind = kindOfStatus(error.status);
    const retry_after = retryAfterIn(error.body);
    return {
      kind,
      exitCode: EXIT_CODES[kind],
      message,
      status: error.status,
      body: error.body,
      ...(retry_after === undefined ? {} : { retry_after })
    };
  }
  const cause = (error as { cause?: unknown } | null)?.cause;
  if (cause instanceof Error && cause !== error) {
    const inner = classify(cause);
    return { ...inner, message };
  }
  return { kind: 'unexpected', exitCode: EXIT_CODES.unexpected, message };
}
