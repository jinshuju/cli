import assert from 'node:assert/strict';
import test from 'node:test';

import { splitArgs } from './args.js';
import { COMMANDS } from './commands/index.js';
import { selectTarget } from './help/parameter-help.js';
import type { HttpClient, HttpRequest } from './http.js';
import { GLOBAL_OPTIONS } from './options.js';
import { operation, operationOf, targetSchema } from './spec.js';
import { cli, shellWords } from './testing/cli.js';

test('--batch, --table and --replace pick the operation the command would send to', async () => {
  const operationFor = async (args: string[]) => {
    const result = await cli([...args, '--output', 'json']);
    assert.equal(result.exitCode, 0, result.stderr);
    return (JSON.parse(result.stdout) as { operation: string }).operation;
  };
  assert.equal(await operationFor(['entry', 'create', '--help', '.']), 'createEntry');
  assert.equal(await operationFor(['entry', 'create', '--batch', '--help', '.']), 'createEntriesBatch');
  assert.equal(await operationFor(['entry', 'update', '--batch', '--help', '.']), 'patchEntriesBatch');
  assert.equal(
    await operationFor(['entry', 'update', '--table', 'Vn4xR8', '--replace', '--help', '.']),
    'replaceTableEntry'
  );
  assert.equal(await operationFor(['entry', 'update', '--replace', '--help', '.']), 'replaceEntry');
  assert.equal(await operationFor(['view', 'create', '--table', 'Vn4xR8', '--help', 'view_type']), 'createTableView');
  assert.equal(await operationFor(['field', 'add', '--table', 'Vn4xR8', '--help', '.']), 'updateTable');
  assert.equal(await operationFor(['form', 'edit', '--help', 'evaluation_setting']), 'updateEvaluationSetting');
});

test('a fill link picks what help describes as it picks what is sent: /f, /v or /pf', async () => {
  for (const [link, operation] of [
    ['f/Kp7mQ2', 'createFillFormEntry'],
    ['https://example.jinshuju.net/v/aB3dE9', 'createFillViewEntry'],
    ['pf/Zz9yX8', 'createFillPseudoFormEntry']
  ]) {
    const result = await cli(['fill-page', 'submit', link as string, '--help', '.', '--output', 'json']);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal((JSON.parse(result.stdout) as { operation: string }).operation, operation);
  }
});

test('every command that takes --json or --batch declares where its JSON goes, and each target is real', () => {
  for (const command of COMMANDS) {
    const label = command.path.join(' ');
    const names = new Set([
      ...(command.options ?? []).map((option) => option.name),
      ...GLOBAL_OPTIONS.map((o) => o.name)
    ]);
    const takesJson = names.has('--json') || names.has('--batch');
    assert.equal(
      Boolean(command.body),
      takesJson,
      `${label}: body declared ${Boolean(command.body)}, takes JSON ${takesJson}`
    );
    if (!command.body) continue;
    const cases = command.body.cases;
    assert.ok(cases.length > 0, label);
    assert.equal(cases[cases.length - 1]?.when, undefined, `${label}: the last case is the default and has no when`);
    for (const { when, target } of cases) {
      for (const flag of when ?? []) assert.ok(names.has(flag), `${label}: ${flag} is not one of its flags`);
      assert.ok(operation(target.operation), `${label}: no operation ${target.operation}`);
      assert.ok(
        targetSchema(target),
        `${label}: ${target.operation} ${target.param ?? 'body'} ${target.at ?? ''} does not resolve`
      );
    }
    for (const id of Object.values(command.body.keys ?? {}))
      assert.ok(targetSchema({ operation: id }), `${label}: ${id}`);
  }
});

test('the case an example picks is the operation the example sends to', async () => {
  let checked = 0;
  for (const command of COMMANDS) {
    if (!command.body) continue;
    for (const example of command.examples ?? []) {
      const argv = shellWords(example).slice(1);
      if (argv.some((word) => word.startsWith('@') || word.startsWith('./'))) continue;
      const sent: HttpRequest[] = [];
      const client: HttpClient = {
        request: async (request) => {
          sent.push(request);
          return { token: 'Kp7mQ2', fields: [], data: [] } as never;
        }
      };
      await cli(argv, { client, env: { JINSHUJU_ACCESS_TOKEN: 'tok' }, stdin: () => '{}' });
      const writes = sent.filter((request) => request.method !== 'GET' || request.query?.checks !== undefined);
      if (writes.length === 0) continue;
      const { words: given, flags } = splitArgs(argv, [...(command.options ?? []), ...GLOBAL_OPTIONS]);
      const positional = given.slice(command.path.length);
      const args = Object.fromEntries((command.args ?? []).map((arg, index) => [arg.name, positional[index]]));
      const target = selectTarget(command.body, flags, args);
      const ops = writes.map((request) => operationOf(request));
      const allowed = [target.operation, ...Object.values(command.body.keys ?? {})];
      assert.ok(
        ops.some((id) => id !== undefined && allowed.includes(id)),
        `${example}: picks ${target.operation}, sent ${ops.join(', ')}`
      );
      checked += 1;
    }
  }
  assert.ok(checked >= 20, `only ${checked} examples checked`);
});
