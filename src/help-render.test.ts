import assert from 'node:assert/strict';
import test from 'node:test';

import { COMMANDS } from './commands/index.js';
import { locate } from './help/locate.js';
import { MAX_OUTPUT_BYTES, render } from './help/render.js';
import { bundled, type OpenApiDocument } from './spec-live.js';

const { document, source } = bundled();

const options = { command: 'jinshuju form edit', source };

test("text from the API's own spec says nothing of its source; JSON always does", () => {
  const doc = locate(document, { operation: 'updateForm' }, 'setting', { ...options, source: 'live' });
  assert.match(render(doc, 'text'), /^command: /);
  assert.equal(JSON.parse(render(doc, 'json')).source, 'live');
});

test('the JSON answer has the fields the contract names', () => {
  const doc = locate(document, { operation: 'updateForm' }, 'setting', options);
  const parsed = JSON.parse(render(doc, 'json')) as Record<string, unknown>;
  assert.deepEqual(Object.keys(parsed), ['command', 'operation', 'path', 'source', 'schema', 'rules', 'keys']);
  assert.equal(parsed.operation, 'updateForm');
  assert.equal(parsed.path, 'setting');
});

test('an answer too big for 16KB drops keys from the end and says how many', () => {
  const properties = Object.fromEntries(
    Array.from({ length: 3000 }, (_, index) => [
      `key_${index}`,
      { type: 'string', description: `Key number ${index}. More.` }
    ])
  );
  const wide = {
    openapi: '3.1.0',
    paths: {
      '/w': {
        post: {
          operationId: 'updateForm',
          requestBody: { content: { 'application/json': { schema: { type: 'object', properties } } } }
        }
      }
    }
  } as unknown as OpenApiDocument;
  const doc = locate(wide, { operation: 'updateForm' }, '.', { command: 'jinshuju x', source });
  for (const output of ['text', 'json'] as const) {
    const printed = render(doc, output);
    assert.ok(Buffer.byteLength(printed) <= MAX_OUTPUT_BYTES, `${output}: ${Buffer.byteLength(printed)}`);
    assert.match(printed, /more keys: `jinshuju x --help <key>` shows one/);
  }
});

test('control characters in the spec do not reach a terminal', () => {
  const dirty = {
    openapi: '3.1.0',
    paths: {
      '/d': {
        post: {
          operationId: 'updateForm',
          requestBody: {
            content: { 'application/json': { schema: { type: 'string', description: 'a\u001b[31mred\u0007\tb' } } }
          }
        }
      }
    }
  } as unknown as OpenApiDocument;
  const text = render(locate(dirty, { operation: 'updateForm' }, '.', { command: 'x', source }), 'text');
  // oxlint-disable-next-line no-control-regex
  assert.ok(!/[\u0000-\u0008\u001b\u007f]/.test(text));
  assert.match(text, /a\[31mred\tb/);
});

test('every top-level key of every command payload fits in 16KB, as text and as JSON', () => {
  let checked = 0;
  for (const command of COMMANDS) {
    if (!command.body) continue;
    const label = `jinshuju ${command.path.join(' ')}`;
    for (const { target } of command.body.cases) {
      const keys = command.body.keys;
      const root = locate(document, target, '.', { command: label, source, keys });
      for (const path of ['.', ...root.keys.map((key) => key.name)]) {
        const doc = locate(document, target, path, { command: label, source, keys });
        for (const output of ['text', 'json'] as const) {
          const size = Buffer.byteLength(render(doc, output));
          assert.ok(size <= MAX_OUTPUT_BYTES, `${label} --help ${path} (${output}) is ${size} bytes`);
        }
        checked += 1;
      }
    }
  }
  assert.ok(checked > 100, `only ${checked} keys checked`);
});

test('branches and values too many for 16KB are left out with a line saying how many', () => {
  const branches = (count: number, values: number) => ({
    description: 'long '.repeat(4000),
    oneOf: Array.from({ length: count }, (_, index) => ({
      type: 'string',
      description: `Branch ${index}, ${'said at some length '.repeat(8)}.`,
      enum: Array.from({ length: values }, (_unused, value) => `value_${index}_${value}`)
    }))
  });
  for (const [what, schema, left] of [
    ['branches', branches(400, 3), /… \d+ more left out to fit/],
    ['values of a branch', { oneOf: branches(1, 5000).oneOf }, /more left out to fit/],
    [
      'values',
      { type: 'string', enum: Array.from({ length: 5000 }, (_, index) => `v${index}`) },
      /… \(\d+ more left out/
    ]
  ] as const) {
    const big = {
      paths: {
        '/b': { post: { operationId: 'updateForm', requestBody: { content: { 'application/json': { schema } } } } }
      }
    } as unknown as OpenApiDocument;
    const doc = locate(big, { operation: 'updateForm' }, '.', { command: 'jinshuju x', source });
    for (const output of ['text', 'json'] as const) {
      const printed = render(doc, output);
      assert.ok(Buffer.byteLength(printed) <= MAX_OUTPUT_BYTES, `${what}, ${output}: ${Buffer.byteLength(printed)}`);
      assert.match(printed, left, `${what}, ${output}`);
    }
  }
});
