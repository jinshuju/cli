import assert from 'node:assert/strict';
import test from 'node:test';

import { runCli } from './cli.js';
import { COMMANDS } from './commands/index.js';
import { keyHelp } from './help/parameter-help.js';
import { FRESH_FOR_MS, bundled } from './spec-live.js';
import { tempConfig } from './testing/cli.js';
import { dropOperation, operationAt, servedSpec, serving } from './testing/spec-server.js';

/** The API moved on and this CLI did not: what help says when the served spec is not the one it was written against. */

type Edit = (document: Record<string, any>) => void;

const DOWN = (async () => {
  throw new Error('down');
}) as typeof fetch;

const SETTING = ['form', 'edit', '--help', 'setting'];

function served(edit: Edit) {
  const server = serving(servedSpec(edit));
  const config = tempConfig();
  let at = Date.UTC(2026, 11, 22, 3, 10);
  let { fetch } = server;
  return {
    calls: server.calls,
    /** Later, with the API out of reach. */
    lose: () => {
      at += FRESH_FOR_MS;
      fetch = DOWN;
    },
    ask: (args: string[]) => runCli([...args, '--config', config], { env: {}, fetch, now: () => at })
  };
}

/** What it says when it is gone, held to the contract in text and in JSON: exit 4, not_found, nothing on stdout. */
async function gone(api: ReturnType<typeof served>, args: string[]): Promise<string> {
  const text = await api.ask(args);
  const json = await api.ask([...args, '--output', 'json']);
  for (const result of [text, json]) {
    assert.equal(result.exitCode, 4, result.stderr);
    assert.equal(result.stdout, '');
  }
  const { error } = JSON.parse(json.stderr) as { error: { kind: string; message: string } };
  assert.deepEqual(Object.keys(error), ['kind', 'message']);
  assert.equal(error.kind, 'not_found');
  assert.equal(text.stderr, `Error: ${error.message}\n`);
  assert.doesNotMatch(error.message, /Nearest|bundled|npm|unreachable/);
  assert.match(error.message, /A newer version of the CLI may support it\.$/);
  return error.message;
}

for (const [what, edit] of [
  ['its operationId', (document) => (operationAt(document, 'updateForm').operation.operationId = 'patchForm')],
  [
    'its operationId and the name of its path parameter',
    (document) => {
      const { route, item, method, operation } = operationAt(document, 'updateForm');
      delete item[method];
      document.paths[route.replace('{form_token}', '{token}')] = {
        [method]: { ...operation, operationId: 'patchForm', description: 'Renamed `setting`.' }
      };
    }
  ]
] as [string, Edit][]) {
  test(`an operation that only changed ${what} is still the one, and answers from the served spec`, async () => {
    const api = served(edit);
    const text = await api.ask(SETTING);
    assert.equal(text.exitCode, 0, text.stderr);
    assert.match(text.stdout, /^command: jinshuju form edit\noperation: updateForm \(PATCH \/forms\/\{\w+\}\)\n/);
    const json = await api.ask([...SETTING, '--output', 'json']);
    assert.equal(json.exitCode, 0, json.stderr);
    assert.equal(JSON.parse(json.stdout).source, 'cache');
    assert.equal(api.calls(), 1);
  });
}

test('an operation the API no longer has is not described from an older copy, whatever key is asked for', async () => {
  const api = served((document) => dropOperation(document, 'updateForm'));
  const said = await gone(api, SETTING);
  assert.equal(
    said,
    'The API no longer has updateForm (PATCH /forms/{form_token}). `jinshuju form edit` sends its JSON there, ' +
      'so the command cannot be used for now. A newer version of the CLI may support it.'
  );
  assert.equal(await gone(api, ['form', 'edit', '--help', 'no_such_key']), said);
  assert.equal(await gone(api, ['form', 'edit', '--help', '.']), said);
  // All but the first were answered from the cache it left.
  assert.equal(api.calls(), 1);
  api.lose();
  assert.match(await gone(api, SETTING), /\(PATCH \/forms\/\{form_token\}\), as last checked 2026-12-22 03:10 UTC\. /);
});

test('another method on the same path, or another path, is not the operation', async () => {
  const api = served((document) => {
    const { item, method, operation } = operationAt(document, 'updateForm');
    delete item[method];
    item.put = { ...operation, operationId: 'putForm' };
    document.paths['/forms/{form_token}/all'] = { patch: { ...operation, operationId: 'patchAll' } };
  });
  await gone(api, SETTING);
});

test('an operation that lost the part a command writes into is as gone for that command, and no other', async () => {
  const schema = { type: 'object', properties: { name: { type: 'string' } } };
  const api = served((document) => {
    operationAt(document, 'updateForm').operation.requestBody = { content: { 'application/json': { schema } } };
  });
  assert.match(
    await gone(api, ['field', 'add', '--help', 'label']),
    /^The API no longer has fields\.add\[\] in updateForm \(PATCH \S+\)\. `jinshuju field add` sends its JSON there/
  );
  const name = await api.ask(['form', 'edit', '--help', 'name']);
  assert.equal(name.exitCode, 0, name.stderr);
});

test('a key sent to an operation of its own is all that is lost with it', async () => {
  const api = served((document) => dropOperation(document, 'updateEvaluationSetting'));
  assert.match(
    await gone(api, ['form', 'edit', '--help', 'evaluation_setting']),
    /no longer has updateEvaluationSetting .*`jinshuju form edit` sends evaluation_setting there, so evaluation_setting cannot be set for now/
  );
  assert.equal((await api.ask(SETTING)).exitCode, 0);
});

test('an operation missing from the bundled copy is the fault of the CLI, not news of the API', () => {
  const spec = bundled();
  dropOperation(spec.document, 'updateForm');
  const command = COMMANDS.find((one) => one.path.join(' ') === 'form edit');
  assert.ok(command?.body);
  const { body } = command;
  assert.throws(
    () => keyHelp(command, body, 'setting', {}, command.path, spec),
    (error: unknown) =>
      error instanceof Error &&
      error.name === 'Error' &&
      /bundled with this CLI does not have updateForm .*a fault in the CLI itself/.test(error.message)
  );
});
