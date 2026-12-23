#!/usr/bin/env node
import { runCli } from './cli.js';
import { exitCodeAfterWrites } from './result.js';
import { styleFor } from './style.js';

// The first write error on each stream, from the start: a streamed listing
// writes while the command runs, before the end is known.
const failed = new Map<NodeJS.WriteStream, NodeJS.ErrnoException>();
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (error: NodeJS.ErrnoException) => {
    if (!failed.has(stream)) failed.set(stream, error);
  });
}

/**
 * Resolves once everything written to the stream so far has been handed to
 * the OS, or has failed to be. Writes go out in order, so the callback of this
 * last one comes after every chunk streamed while the command ran.
 */
function flushed(stream: NodeJS.WriteStream, text: string | undefined): Promise<void> {
  if (failed.has(stream)) return Promise.resolve();
  return new Promise((resolve) => {
    stream.write(text ?? '', (error) => {
      if (error && !failed.has(stream)) failed.set(stream, error);
      resolve();
    });
  });
}

const result = await runCli(process.argv.slice(2), {
  stdout: (chunk) => void process.stdout.write(chunk),
  stdoutOpen: async () => {
    await flushed(process.stdout, '');
    return !failed.has(process.stdout);
  },
  terminal: { stdout: styleFor(process.stdout), stderr: styleFor(process.stderr) }
});

await Promise.all([flushed(process.stdout, result.stdout), flushed(process.stderr, result.stderr)]);
// Exit now rather than when the event loop drains: a fetch given up on while
// connecting (a host that drops packets) keeps undici's socket open until its
// own connect timeout, ten seconds on, long after the answer was printed.
process.exit(exitCodeAfterWrites(result.exitCode, [...failed.values()]));
