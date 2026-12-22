import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';

import { runCli, type CliResult, type CliRuntime } from '../cli.js';

/** What the tests share for calling the CLI: a config apart from the developer's, no network, and a shell's way with words. */

const made: string[] = [];

after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** A directory of its own under the system's, removed when the test file is done. */
export function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jsj-test-'));
  made.push(dir);
  return dir;
}

/**
 * A path with no file behind it, so a test never reads the config of whoever is
 * running it. Without this the suite passes or fails by what is in the
 * developer's ~/.jinshuju/config.json, and CI — which has none — would never
 * show it.
 */
export function tempConfig(): string {
  return join(tempDir(), 'config.json');
}

/**
 * `--help <key>` is the one help that reaches the network; nothing here means
 * to, so a fetch that fails is the default and a test that asks gets an error
 * rather than quietly reading the live spec.
 */
const NO_FETCH = (async () => {
  throw new Error('a test reached for the network');
}) as typeof fetch;

/** A config of its own for each call: nothing one leaves beside it (a cache, a failure) reaches another. */
export function cli(args: string[], runtime: CliRuntime = {}): Promise<CliResult> {
  return runCli([...args, '--config', tempConfig()], { fetch: NO_FETCH, ...runtime });
}

/** A command line split the way a shell splits it, as far as the examples quote. */
export function shellWords(line: string): string[] {
  const words: string[] = [];
  let word: string | undefined;
  let quote: string | undefined;
  for (const char of line) {
    if (quote) {
      if (char === quote) quote = undefined;
      else word = (word ?? '') + char;
    } else if (char === "'" || char === '"') {
      quote = char;
      word ??= '';
    } else if (/\s/.test(char)) {
      if (word !== undefined) words.push(word);
      word = undefined;
    } else {
      word = (word ?? '') + char;
    }
  }
  if (word !== undefined) words.push(word);
  return words;
}
