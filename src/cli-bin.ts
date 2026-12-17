#!/usr/bin/env node
import { runCli } from './cli.js';
import { styleFor } from './style.js';

const result = await runCli(process.argv.slice(2), {
  stdout: (chunk) => void process.stdout.write(chunk),
  terminal: { stdout: styleFor(process.stdout), stderr: styleFor(process.stderr) }
});

/**
 * Resolves once everything written to the stream so far has been handed to
 * the OS. Writes go out in order, so the callback of this last one comes after
 * every chunk streamed while the command ran. A reader that went away (EPIPE)
 * has nothing left to wait for.
 */
function flushed(stream: NodeJS.WriteStream, text: string | undefined): Promise<void> {
  return new Promise((resolve) => {
    stream.once('error', () => resolve());
    stream.write(text ?? '', () => resolve());
  });
}

await Promise.all([flushed(process.stdout, result.stdout), flushed(process.stderr, result.stderr)]);
// Exit now rather than when the event loop drains: a fetch given up on while
// connecting (a host that drops packets) keeps undici's socket open until its
// own connect timeout, ten seconds on, long after the answer was printed.
process.exit(result.exitCode);
