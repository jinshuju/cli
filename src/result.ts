import { EXIT_CODES, UsageError, classify } from './errors.js';
import { unknownCommandHelp, versionLine } from './help.js';
import type { HttpClient } from './http.js';
import type { OutputFormat } from './options.js';
import { json } from './render.js';
import type { Style } from './style.js';

export type CliResult = { exitCode: number; stdout: string; stderr: string };

export type CliRuntime = {
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>;
  client?: HttpClient;
  stdin?: () => string;
  /**
   * Where a streaming command writes as it goes. Without it, what would have
   * streamed is gathered into the result instead, which is what a test wants.
   */
  stdout?: (chunk: string) => void;
  /**
   * Whether what went to `stdout` was written, once it all has been: asked
   * after each page, since a listing nobody reads any more needs no other.
   */
  stdoutOpen?: () => Promise<boolean>;
  /** How wide a table may be. Defaults to the terminal, or 120 through a pipe. */
  width?: number;
  /**
   * How each stream is styled when it is a terminal; a stream left out is a
   * pipe, and gets neither colour nor the version line on an error.
   */
  terminal?: { stdout?: Style; stderr?: Style };
  /**
   * How `--help <key>` asks the API for its openapi.yaml, and what time it is,
   * for tests: the one request help makes, and the windows it is not repeated in.
   */
  fetch?: typeof fetch;
  now?: () => number;
};

export function ok(stdout: string): CliResult {
  return { exitCode: 0, stdout: stdout.endsWith('\n') ? stdout : `${stdout}\n`, stderr: '' };
}

/**
 * A failure, sorted into its kind. The exit code says which kind without
 * anything being parsed; with `--output json` stderr carries the same in
 * words, plus whatever status and body the server answered with, so a script
 * that reads JSON on the way in reads JSON on the way out as well.
 *
 * At a terminal a text failure opens with the version, since "which version"
 * is the first question about any error. Only there: JSON stays JSON.
 */
export function fail(error: unknown, output: OutputFormat, terminal?: Style): CliResult {
  const sorted = classify(error);
  if (output !== 'text') {
    const { exitCode, ...envelope } = sorted;
    return { exitCode, stdout: '', stderr: `${json({ error: envelope })}\n` };
  }
  const wait = sorted.retry_after === undefined ? '' : ` Retry after ${sorted.retry_after}s.`;
  return { exitCode: sorted.exitCode, stdout: '', stderr: `${banner(terminal)}Error: ${sorted.message}${wait}\n` };
}

/** An unknown command is a usage error, and in text mode the help is the message. */
export function unknown(words: readonly string[], output: OutputFormat, terminal?: Style): CliResult {
  if (output !== 'text') return fail(new UsageError(`Unknown command: jinshuju ${words.join(' ')}`), output);
  return {
    exitCode: EXIT_CODES.usage,
    stdout: '',
    stderr: banner(terminal) + unknownCommandHelp(words, undefined, terminal)
  };
}

function banner(terminal: Style | undefined): string {
  return terminal ? `${versionLine(terminal)}\n\n` : '';
}

/** What `--output` asked for, read before the flags are checked so a failure can honour it. */
export function outputOf(flags: Record<string, unknown>): OutputFormat {
  const asked = flags['--output'];
  return asked === 'json' || asked === 'jsonl' ? asked : 'text';
}

/**
 * The exit code once the output has been written: the command's own, unless
 * writing it failed. A reader that stopped reading (EPIPE: `| head`) chose to,
 * and the command still did what it did; any other failure (a full disk, a
 * closed descriptor) means the output is lost, so a command that succeeded
 * exits 1.
 */
export function exitCodeAfterWrites(code: number, errors: readonly (NodeJS.ErrnoException | undefined)[]): number {
  const lost = errors.some((error) => error !== undefined && error.code !== 'EPIPE');
  return lost && code === 0 ? 1 : code;
}
