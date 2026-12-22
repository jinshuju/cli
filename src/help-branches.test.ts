import assert from 'node:assert/strict';
import test from 'node:test';

import { UsageError } from './errors.js';
import { locate } from './help/locate.js';
import { render } from './help/render.js';
import { bundled, type OpenApiDocument } from './spec-live.js';

const { document, source } = bundled();

const options = { command: 'jinshuju form edit', source };

const fieldAdd = { operation: 'updateForm', at: 'fields.add[]' } as const;

test('a key several shapes share lists each way to write it, once', () => {
  const doc = locate(document, { operation: 'updateForm' }, 'fields.add[].answers', options);
  const variants = doc.schema.variants as Record<string, unknown>[];
  assert.ok(variants.length >= 2);
  const types = variants.map((variant) => String(variant.type));
  for (const type of types) assert.match(type, /^array of .*AnswerInput/);
  assert.equal(new Set(variants.map((variant) => JSON.stringify(variant))).size, variants.length);
  assert.ok(variants.every((variant) => typeof variant.summary === 'string'));
  const text = render(doc, 'text');
  assert.doesNotMatch(text, /^ {2}one of several shapes$/m);
  assert.match(text, /^ {2}array of .*AnswerInput.*minItems 1.* — Correct answers/m);
});

test('a list several shapes share takes [] (choices[], answers[] under fields.add[])', () => {
  const value = locate(document, { operation: 'updateForm' }, 'fields.add[].choices[].value', options);
  assert.equal(value.schema.type, 'string');
  const score = locate(document, fieldAdd, 'answers[].score', options);
  assert.match(String(score.schema.type), /number/);
  assert.throws(() => locate(document, fieldAdd, 'label[]', options), /label is not a list/);
});

test('a key is required after merging only when every shape has it and requires it', () => {
  assert.equal(locate(document, fieldAdd, 'type', options).schema.required, true);
  assert.equal(locate(document, fieldAdd, 'answers', options).schema.required, false);
  const some = {
    openapi: '3.1.0',
    paths: {
      '/s': {
        post: {
          operationId: 'updateForm',
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  oneOf: [
                    { type: 'object', required: ['a'], properties: { a: { type: 'string' } } },
                    { type: 'object', properties: { b: { type: 'string' } } }
                  ]
                }
              }
            }
          }
        }
      }
    }
  } as unknown as OpenApiDocument;
  assert.equal(locate(some, { operation: 'updateForm' }, 'a', { command: 'x', source: 'live' }).schema.required, false);
});

test('the values a merged key takes are listed whole, in JSON and in text', () => {
  const doc = locate(document, fieldAdd, 'type', options);
  const variants = JSON.parse(render(doc, 'json')).schema.variants as { type: string; enum?: unknown[] }[];
  assert.ok(variants.some((variant) => (variant.enum?.length ?? 0) > 12));
  for (const variant of variants) assert.doesNotMatch(variant.type, /in all/);
  assert.doesNotMatch(render(doc, 'text'), /in all\)/);
});

const SYNTHETIC = {
  openapi: '3.1.0',
  paths: {
    '/x': {
      post: {
        operationId: 'updateForm',
        requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Body' } } } }
      }
    }
  },
  components: {
    schemas: {
      Named: { type: 'object', description: 'A shape with a name. More words.', properties: { a: { type: 'string' } } },
      Body: {
        type: 'object',
        properties: {
          value: {
            description: 'What to put.',
            oneOf: [
              { $ref: '#/components/schemas/Named' },
              { type: 'array', items: { type: 'string' }, description: 'Several labels. Each one a choice.' },
              { type: 'string', enum: ['low', 'high'], description: 'A level.' },
              {
                type: 'object',
                description: 'Spelt out.',
                properties: { k1: {}, k2: {}, k3: {}, k4: {}, k5: {}, k6: {}, k7: {}, k8: {} }
              },
              {
                description: 'Either of two.',
                anyOf: [
                  { type: 'integer', minimum: 0 },
                  { anyOf: [{ type: 'boolean' }, { type: 'null' }], description: 'Deeper still.' }
                ]
              }
            ]
          }
        }
      }
    }
  }
} as unknown as OpenApiDocument;

test('a branch with no name is summed up by its type and the first sentence of its description', () => {
  const doc = locate(SYNTHETIC, { operation: 'updateForm' }, 'value', { command: 'jinshuju x', source: 'live' });
  const [named, list, level, object, union] = doc.schema.variants as Record<string, any>[];
  assert.deepEqual(named, { schema: 'Named', summary: 'A shape with a name.' });
  assert.deepEqual(list, { type: 'array of string', summary: 'Several labels.' });
  assert.deepEqual(level, { type: 'string', enum: ['low', 'high'], summary: 'A level.' });
  assert.equal(object?.type, 'object: k1, k2, k3, k4, k5, k6, …');
  assert.equal(object?.summary, 'Spelt out.');
  // A union inside lists its branches, one level and no deeper.
  assert.equal(union?.summary, 'Either of two.');
  assert.deepEqual(
    union?.variants.map((variant: Record<string, unknown>) => variant.type),
    ['integer, minimum 0', 'one of several shapes']
  );
  assert.equal(union?.variants[1].variants, undefined);

  const text = render(doc, 'text');
  assert.match(text, /^ {2}Named {2}— A shape with a name\.$/m);
  assert.match(text, /^ {2}array of string {2}— Several labels\.$/m);
  assert.match(text, /^ {2}string \[low \| high\] {2}— A level\.$/m);
  assert.match(text, /^ {4}integer, minimum 0$/m);
  assert.match(text, /^ {4}one of several shapes {2}— Deeper still\.$/m);
  assert.doesNotMatch(text, /^ {6}/m);
});

const INLINE = {
  openapi: '3.1.0',
  paths: {
    '/i': {
      post: {
        operationId: 'updateForm',
        requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Body' } } } }
      }
    }
  },
  components: {
    schemas: {
      Body: {
        type: 'object',
        properties: {
          remove: {
            type: 'array',
            items: {
              oneOf: [{ type: 'string' }, { type: 'object', properties: { api_code: { type: 'string' } } }]
            }
          }
        }
      },
      // A cycle through branches written in place and through allOf, which
      // folds into a new object each time it is reached.
      Loop: {
        allOf: [{ $ref: '#/components/schemas/Loop' }],
        anyOf: [
          { anyOf: [{ $ref: '#/components/schemas/Loop' }, { properties: { deep: { type: 'integer' } } }] },
          { $ref: '#/components/schemas/Loop' }
        ],
        properties: { next: { $ref: '#/components/schemas/Loop' } }
      }
    }
  }
} as unknown as OpenApiDocument;

test('a key inside a branch written out in place is found', () => {
  const doc = locate(INLINE, { operation: 'updateForm' }, 'remove[].api_code', { command: 'x', source: 'live' });
  assert.equal(doc.schema.type, 'string');
});

test('a misspelt key is told the keys inside branches written out in place', () => {
  assert.throws(
    () => locate(INLINE, { operation: 'updateForm' }, 'remove[].api_cod', { command: 'x', source: 'live' }),
    (error: unknown) => error instanceof UsageError && /Nearest: remove\[\]\.api_code/.test(error.message)
  );
});

test('a cycle through branches written in place and allOf ends, found or not', () => {
  const loop = {
    ...INLINE,
    paths: {
      '/l': {
        post: {
          operationId: 'updateForm',
          requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Loop' } } } }
        }
      }
    }
  } as unknown as OpenApiDocument;
  const found = locate(loop, { operation: 'updateForm' }, 'next.next.deep', { command: 'x', source: 'live' });
  assert.equal(found.schema.type, 'integer');
  assert.throws(
    () => locate(loop, { operation: 'updateForm' }, 'next.nope', { command: 'x', source: 'live' }),
    (error: unknown) => error instanceof UsageError && /deep/.test(error.message)
  );
  render(found, 'text');
});

test('a recursive schema stops instead of looping', () => {
  const recursive = {
    openapi: '3.1.0',
    paths: {
      '/n': {
        post: {
          operationId: 'updateForm',
          requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Node' } } } }
        }
      }
    },
    components: {
      schemas: {
        Node: {
          description: 'a node',
          allOf: [{ $ref: '#/components/schemas/Node' }],
          oneOf: [{ $ref: '#/components/schemas/Node' }],
          properties: { child: { $ref: '#/components/schemas/Node' } }
        }
      }
    }
  } as unknown as OpenApiDocument;
  const doc = locate(recursive, { operation: 'updateForm' }, 'child.child.child', { command: 'x', source });
  assert.equal(doc.schema.name, 'Node');
  assert.throws(
    () => locate(recursive, { operation: 'updateForm' }, 'child.nope', { command: 'x', source }),
    UsageError
  );
  render(doc, 'text');
});
