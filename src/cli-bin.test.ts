import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { tempConfig } from './testing/cli.js';

/** The program itself, in a process and on a pipe of its own: what runCli cannot show. */

const BIN = fileURLToPath(new URL('./cli-bin.js', import.meta.url));
const ROWS = 2000;
const PAGE = 50;

/** Answers `entry list` a page at a time, holding every page but the first until `released`. */
async function listing(released: Promise<unknown>) {
  let requests = 0;
  const server = createServer(async (req, res) => {
    requests += 1;
    const from = Number(new URL(req.url ?? '', 'http://localhost').searchParams.get('next') ?? 0);
    if (from > 0) await released;
    const data = Array.from({ length: PAGE }, (_, index) => ({ serial_number: from + index + 1 }));
    const next = from + PAGE < ROWS ? from + PAGE : null;
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data, next }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  return { host: `http://127.0.0.1:${port}`, requests: () => requests, close: () => server.close() };
}

/** Runs a shell line with the program as "$@", its output on fd 1 and 2, its exit code on fd 3. */
function shell(line: string, host: string) {
  const args = ['entry', 'list', 'Kp7mQ2', '--all', '--output', 'jsonl', '--host', host, '--config', tempConfig()];
  const child = spawn('sh', ['-c', line, 'sh', process.execPath, BIN, ...args], {
    env: { PATH: process.env.PATH, JINSHUJU_ACCESS_TOKEN: 'tok' },
    stdio: ['ignore', 'pipe', 'pipe', 'pipe']
  });
  const said = ['', '', '', ''];
  for (const fd of [1, 2, 3]) child.stdio[fd]?.on('data', (chunk: Buffer) => (said[fd] += chunk.toString()));
  const done = new Promise<void>((resolve) => child.on('close', () => resolve()));
  return { child, said, done };
}

test('--all --output jsonl asks for no more pages once the reader of its pipe is gone', async () => {
  let release = () => {};
  const server = await listing(new Promise<void>((resolve) => (release = resolve)));
  try {
    // `gone` is said when head has exited and nothing else holds the reading
    // end, so the second page is always written to a pipe nobody reads.
    const { child, said, done } = shell(
      '{ "$@"; echo $? >&3; } | { head -n 1; exec 0<&-; echo gone >&2; }',
      server.host
    );
    child.stderr?.once('data', () => release());
    await done;
    assert.equal(said[1], '{"serial_number":1}\n');
    assert.equal(said[2], 'gone\n');
    assert.equal(said[3], '0\n');
    assert.equal(server.requests(), 2);
  } finally {
    release();
    server.close();
  }
});

test('--all --output jsonl reads every page while its pipe is read', async () => {
  const server = await listing(Promise.resolve());
  try {
    const { said, done } = shell('{ "$@"; echo $? >&3; } | cat', server.host);
    await done;
    assert.equal(said[1]?.trimEnd().split('\n').length, ROWS);
    assert.equal(said[2], '');
    assert.equal(said[3], '0\n');
    assert.equal(server.requests(), ROWS / PAGE);
  } finally {
    server.close();
  }
});
