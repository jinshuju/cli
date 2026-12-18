import assert from 'node:assert/strict';
import test from 'node:test';

import { COMMANDS } from './commands/index.js';
import { UsageError } from './errors.js';
import { MAX_OUTPUT_BYTES, locate, render } from './help/schema-doc.js';
import { bundled, type OpenApiDocument } from './spec-live.js';

const { document, source } = bundled();
const options = { command: 'jinshuju form edit', source };

test('a nested key brings the rules of the schema it belongs to that name it, and no others', () => {
  const doc = locate(document, { operation: 'updateForm' }, 'setting.success_message', options);
  assert.equal(doc.schema.type, 'string');
  assert.equal(doc.rules.length, 1);
  assert.equal(doc.rules[0]?.schema, 'FormSettingWriteInput');
  const entries = (doc.rules[0]?.description ?? '').split('\n');
  assert.ok(entries.length > 0);
  for (const entry of entries) assert.match(entry, /`success_message`/);
  assert.equal(doc.parentRules, undefined);
  const text = render(doc, 'text');
  assert.equal(
    text.split('\n')[0],
    `source: bundled copy from ${source.slice('bundled@'.length)} (the API's openapi.yaml was unreachable; may be out of date)`
  );
  assert.match(text, /rules \(FormSettingWriteInput\):/);
  assert.doesNotMatch(text, /Notification rules are set through/);
  assert.equal(JSON.parse(render(doc, 'json')).rules.length, 1);
});

test('a nested key no rule names points at the level above instead', () => {
  const doc = locate(document, { operation: 'updateForm' }, 'setting.weixin_limited', options);
  assert.deepEqual(doc.rules, []);
  assert.equal(doc.parentRules, 'jinshuju form edit --help setting');
  const text = render(doc, 'text');
  assert.match(text, /^parent rules: `jinshuju form edit --help setting`$/m);
  assert.doesNotMatch(text, /^rules /m);
  const json = JSON.parse(render(doc, 'json'));
  assert.deepEqual(json.rules, []);
  assert.equal(json.parent_rules, 'jinshuju form edit --help setting');
  assert.equal(json.source, source);
});

test('a top-level key brings every rule of the schema, unfiltered', () => {
  const top = locate(document, { operation: 'updateForm' }, 'setting', options);
  const nested = locate(document, { operation: 'updateForm' }, 'setting.success_message', options);
  assert.ok(top.rules.length > 0);
  assert.equal(top.parentRules, undefined);
  const settingSchema = (document.components as any).schemas.FormSettingWriteInput.description as string;
  assert.ok(settingSchema.length > (nested.rules[0]?.description.length ?? 0));
  const whole = locate(document, { operation: 'updateFormSetting' }, 'success_message', options);
  assert.match(whole.rules[0]?.description ?? '', /only the keys present are written/);
});

test("text from the API's own spec says nothing of its source; JSON always does", () => {
  const doc = locate(document, { operation: 'updateForm' }, 'setting', { ...options, source: 'live' });
  assert.match(render(doc, 'text'), /^command: /);
  assert.equal(JSON.parse(render(doc, 'json')).source, 'live');
});

test('`.` is the payload as a whole, with its keys and the ones sent elsewhere', () => {
  const doc = locate(document, { operation: 'updateForm' }, '.', {
    ...options,
    keys: { exam_setting: 'updateExamSetting' }
  });
  const names = doc.keys.map((key) => key.name);
  for (const name of ['name', 'fields', 'setting', 'field_rules', 'exam_setting'])
    assert.ok(names.includes(name), name);
  assert.equal(doc.rules[0]?.schema, 'operation');
});

test('a key sent elsewhere is read from the operation it goes to', () => {
  const doc = locate(document, { operation: 'updateForm' }, 'exam_setting.limited_time', {
    ...options,
    keys: { exam_setting: 'updateExamSetting' }
  });
  assert.equal(doc.operation, 'updateExamSetting');
  assert.match(String(doc.schema.type), /integer/);
});

test('[] steps into a list, and a oneOf lists its shapes with what picks each', () => {
  const doc = locate(document, { operation: 'createTable' }, 'fields[]', options);
  const variants = doc.schema.variants as { schema: string; when?: string }[];
  assert.ok(variants.length > 10);
  const text = variants.find((variant) => variant.schema === 'TextAreaColumnInput');
  assert.equal(text?.when, 'type: TextArea');
});

test('an enum is listed', () => {
  const doc = locate(document, { operation: 'createFormView' }, 'view_type', options);
  assert.ok(Array.isArray(doc.schema.enum) && doc.schema.enum.includes('kanban'));
});

test('`at` puts the path where the command puts its JSON', () => {
  const doc = locate(document, { operation: 'updateForm', at: 'fields.add[]' }, '.', options);
  assert.ok(Array.isArray(doc.schema.variants));
  const batch = locate(document, { operation: 'createEntriesBatch', at: 'entries[]' }, '.', options);
  assert.match(String(batch.schema.any_key), /field api_code/);
});

test('a key the object does not have is a usage error naming the nearest ones', () => {
  assert.throws(
    () => locate(document, { operation: 'updateForm' }, 'setting.sucess_message', options),
    (error: unknown) =>
      error instanceof UsageError &&
      /no key "sucess_message"/.test(error.message) &&
      /setting\.success_message/.test(error.message)
  );
});

test('a word meant as an argument says so', () => {
  assert.throws(
    () => locate(document, { operation: 'updateForm' }, 'Kp7mQ2', { ...options, takesArguments: true }),
    (error: unknown) => error instanceof UsageError && error.message.includes('`jinshuju form edit Kp7mQ2 --help`')
  );
});

test('any key of an object open to any key is taken, and says what it is', () => {
  const doc = locate(document, { operation: 'createEntry' }, 'field_7', options);
  assert.match(String(doc.schema.any_key), /api_code/);
});

test('a recursive schema stops instead of looping', () => {
  const recursive = {
    openapi: '3.1.0',
    paths: {
      '/n': {
        post: {
          operationId: 'n',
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
  const doc = locate(recursive, { operation: 'n' }, 'child.child.child', { command: 'x', source });
  assert.equal(doc.schema.name, 'Node');
  assert.throws(() => locate(recursive, { operation: 'n' }, 'child.nope', { command: 'x', source }), UsageError);
  render(doc, 'text');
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
          operationId: 'w',
          requestBody: { content: { 'application/json': { schema: { type: 'object', properties } } } }
        }
      }
    }
  } as unknown as OpenApiDocument;
  const doc = locate(wide, { operation: 'w' }, '.', { command: 'jinshuju x', source });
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
          operationId: 'd',
          requestBody: {
            content: { 'application/json': { schema: { type: 'string', description: 'a\u001b[31mred\u0007\tb' } } }
          }
        }
      }
    }
  } as unknown as OpenApiDocument;
  const text = render(locate(dirty, { operation: 'd' }, '.', { command: 'x', source }), 'text');
  // eslint-disable-next-line no-control-regex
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

test('the JSON answer has the fields the contract names', () => {
  const doc = locate(document, { operation: 'updateForm' }, 'setting', options);
  const parsed = JSON.parse(render(doc, 'json')) as Record<string, unknown>;
  assert.deepEqual(Object.keys(parsed), ['command', 'operation', 'path', 'source', 'schema', 'rules', 'keys']);
  assert.equal(parsed.operation, 'updateForm');
  assert.equal(parsed.path, 'setting');
});

/** The JSON objects a command's help shows: the payload block up to its first blank line, and each example's --json. */
function shownPayloads(command: (typeof COMMANDS)[number]): { where: string; value: Record<string, unknown> }[] {
  const shown: { where: string; value: Record<string, unknown> }[] = [];
  const block = (command.payload ?? []).join('\n').split('\n\n')[0] ?? '';
  try {
    const value = JSON.parse(block) as unknown;
    if (value && typeof value === 'object' && !Array.isArray(value))
      shown.push({ where: 'payload', value: value as Record<string, unknown> });
  } catch {
    // Prose, or an example with placeholders: nothing to check.
  }
  for (const example of command.examples ?? []) {
    const json = /--json '([^']*)'/.exec(example)?.[1];
    if (!json) continue;
    try {
      const value = JSON.parse(json) as unknown;
      if (value && typeof value === 'object' && !Array.isArray(value))
        shown.push({ where: example, value: value as Record<string, unknown> });
    } catch {
      // Not JSON as written in a shell line: skip.
    }
  }
  return shown;
}

test('every key a payload or an example shows is one --help can describe', () => {
  let checked = 0;
  for (const command of COMMANDS) {
    if (!command.body) continue;
    const label = `jinshuju ${command.path.join(' ')}`;
    const target = command.body.cases[command.body.cases.length - 1]?.target;
    if (!target) continue;
    for (const { where, value } of shownPayloads(command)) {
      for (const key of Object.keys(value)) {
        assert.doesNotThrow(
          () => locate(document, target, key, { command: label, source, keys: command.body?.keys }),
          `${label}: ${key} in ${where}`
        );
        checked += 1;
      }
    }
  }
  assert.ok(checked > 20, `only ${checked} keys checked`);
});

// --- branches without a name ------------------------------------------------------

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

const SYNTHETIC = {
  openapi: '3.1.0',
  paths: {
    '/x': {
      post: {
        operationId: 'postX',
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
  const doc = locate(SYNTHETIC, { operation: 'postX' }, 'value', { command: 'jinshuju x', source: 'live' });
  const [named, list, level, object, union] = doc.schema.variants as Record<string, any>[];
  assert.deepEqual(named, { schema: 'Named', summary: 'A shape with a name.' });
  assert.deepEqual(list, { type: 'array of string', summary: 'Several labels.' });
  assert.deepEqual(level, { type: 'string [low | high]', summary: 'A level.' });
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

// --- keys inside branches written out in place ------------------------------------

const INLINE = {
  openapi: '3.1.0',
  paths: {
    '/i': {
      post: {
        operationId: 'i',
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
  const doc = locate(INLINE, { operation: 'i' }, 'remove[].api_code', { command: 'x', source: 'live' });
  assert.equal(doc.schema.type, 'string');
});

test('a misspelt key is told the keys inside branches written out in place', () => {
  assert.throws(
    () => locate(INLINE, { operation: 'i' }, 'remove[].api_cod', { command: 'x', source: 'live' }),
    (error: unknown) => error instanceof UsageError && /Nearest: remove\[\]\.api_code/.test(error.message)
  );
});

test('a cycle through branches written in place and allOf ends, found or not', () => {
  const loop = {
    ...INLINE,
    paths: {
      '/l': {
        post: {
          operationId: 'l',
          requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Loop' } } } }
        }
      }
    }
  } as unknown as OpenApiDocument;
  const found = locate(loop, { operation: 'l' }, 'next.next.deep', { command: 'x', source: 'live' });
  assert.equal(found.schema.type, 'integer');
  assert.throws(
    () => locate(loop, { operation: 'l' }, 'next.nope', { command: 'x', source: 'live' }),
    (error: unknown) => error instanceof UsageError && /deep/.test(error.message)
  );
  render(found, 'text');
});
