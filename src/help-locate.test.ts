import assert from 'node:assert/strict';
import test from 'node:test';

import { COMMANDS } from './commands/index.js';
import { UsageError } from './errors.js';
import { locate } from './help/locate.js';
import { render } from './help/render.js';
import { bundled } from './spec-live.js';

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

test('`.` is the payload as a whole, with its keys and the ones sent elsewhere', () => {
  const doc = locate(document, { operation: 'updateForm' }, '.', {
    ...options,
    keys: { evaluation_setting: 'updateEvaluationSetting' }
  });
  const names = doc.keys.map((key) => key.name);
  for (const name of ['name', 'fields', 'setting', 'field_rules', 'evaluation_setting'])
    assert.ok(names.includes(name), name);
  assert.equal(doc.rules[0]?.schema, 'operation');
});

test('a key sent elsewhere is read from the operation it goes to', () => {
  const doc = locate(document, { operation: 'updateForm' }, 'evaluation_setting.limited_time', {
    ...options,
    keys: { evaluation_setting: 'updateEvaluationSetting' }
  });
  assert.equal(doc.operation, 'updateEvaluationSetting');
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

test("the operation's own rules come along: what it refuses, how many it takes", () => {
  const table = locate(document, { operation: 'updateTable' }, 'redirect_rules', options);
  assert.ok(
    table.rules.some((rule) => rule.schema === 'operation' && /`redirect_rules`.*refused/.test(rule.description))
  );
  const batch = locate(document, { operation: 'patchEntriesBatch', at: 'entries[]' }, '.', options);
  const operation = batch.rules.find((rule) => rule.schema === 'operation')?.description ?? '';
  assert.match(operation, /up to 200 rows/);
  assert.match(operation, /`entries\[\]`: 1 to 200 items/);
  // A key the operation does not name brings none of it.
  const name = locate(document, { operation: 'updateTable' }, 'name', options);
  assert.ok(!name.rules.some((rule) => rule.schema === 'operation'));
});

test('the next step under a list goes through its items', () => {
  const doc = locate(document, { operation: 'updateForm' }, 'redirect_rules.add', options);
  assert.equal(doc.childPath, 'redirect_rules.add[].<key>');
  const key = doc.keys[0]?.name ?? '';
  const next = doc.childPath.replace('<key>', key);
  assert.equal(locate(document, { operation: 'updateForm' }, next, options).path, next);
});

test('a list openapi.yaml gives no items for takes the schemas the command names, until the spec has its own', () => {
  const items = { fields: ['FieldInput', 'EvaluationFieldInput'] };
  assert.throws(() => locate(document, { operation: 'createForm' }, 'fields[].type', options), UsageError);
  const doc = locate(document, { operation: 'createForm' }, 'fields[].type', { ...options, items });
  assert.equal(doc.schema.required, true);
  // Names that are not in the document are not made up.
  assert.throws(
    () => locate(document, { operation: 'createForm' }, 'fields[].type', { ...options, items: { fields: ['Nope'] } }),
    UsageError
  );
});

test('a key the command fills from an argument or a flag says so', () => {
  const given = { api_code: 'argument <api-code>', label: 'flag --label' };
  const at = { operation: 'updateForm', at: 'fields.update[]' } as const;
  const code = locate(document, at, 'api_code', { ...options, given });
  assert.equal(code.schema.given_by, 'argument <api-code>');
  const text = render(code, 'text');
  assert.match(text, /^required: yes \(the argument <api-code> gives it, not the JSON\)$/m);
  assert.match(text, /^given by: the argument <api-code>; leave it out of the JSON$/m);
  const whole = locate(document, at, '.', { ...options, given });
  assert.equal(whole.keys.find((key) => key.name === 'api_code')?.given_by, 'argument <api-code>');
  // Only the payload's own top-level keys: the same name further down is not the argument's.
  assert.equal(
    locate(document, { operation: 'updateForm' }, 'fields.update[].api_code', { ...options, given }).schema.given_by,
    undefined
  );
});
