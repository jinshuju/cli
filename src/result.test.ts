import assert from 'node:assert/strict';
import test from 'node:test';

import { exitCodeAfterWrites } from './result.js';

const error = (code: string) => Object.assign(new Error(code), { code });

test('a write that failed makes a command that succeeded exit 1', () => {
  assert.equal(exitCodeAfterWrites(0, []), 0);
  assert.equal(exitCodeAfterWrites(0, [undefined, error('ENOSPC')]), 1);
  assert.equal(exitCodeAfterWrites(0, [error('EBADF')]), 1);
  // A command that failed keeps its own code.
  assert.equal(exitCodeAfterWrites(2, [error('ENOSPC')]), 2);
});

test('a reader that stopped reading (EPIPE) leaves the exit code as it was', () => {
  assert.equal(exitCodeAfterWrites(0, [error('EPIPE')]), 0);
  assert.equal(exitCodeAfterWrites(3, [error('EPIPE')]), 3);
});
