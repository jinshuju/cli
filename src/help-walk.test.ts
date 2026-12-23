import assert from 'node:assert/strict';
import test from 'node:test';

import { splitArgs } from './args.js';
import { COMMANDS, findCommand, type Command } from './commands/index.js';
import { helpPath, keyHelp, selectTarget } from './help/parameter-help.js';
import { GLOBAL_OPTIONS } from './options.js';
import type { PayloadTarget } from './spec.js';
import { bundled } from './spec-live.js';
import { shellWords } from './testing/cli.js';
import { specOracle, type Place } from './testing/spec-oracle.js';

/**
 * Every key of every payload, asked about the way a caller goes: from `.` down
 * through objects, lists and branches, in the spec bundled with this build. What
 * help answers is held to a second reading of the same spec.
 */

const spec = bundled();
const oracle = specOracle(spec.document);

/** Deeper than any payload goes; a walk that gets here is going round in a circle. */
const MAX_DEPTH = 16;

/** Arguments that pick each operation of a command no flag picks for. */
const PICKED_BY_ARGUMENT: Record<string, readonly string[]> = {
  'fill-page submit': ['f/Kp7mQ2', 'v/aB3dE9', 'pf/Zz9yX8']
};

/**
 * Lists the spec types no items for, so `[]` under them is refused, each with
 * why it stays so. A list whose items a schema does describe belongs in the
 * command's `body.items` instead.
 */
const UNTYPED_LISTS: Record<string, string> = {
  'createQuestions correct_answer': 'what it holds turns on the question type, which its description spells out',
  'updateQuestion correct_answer': 'what it holds turns on the question type, which its description spells out'
};

interface Answer {
  readonly operation: string;
  readonly schema: Record<string, any>;
  readonly keys: readonly { name: string; required?: boolean; enum?: unknown[] }[];
}

/** What `jinshuju <argv>` answers, by the same steps cli.ts takes, short of asking the API. */
function help(argv: readonly string[]): string {
  const command = findCommand(argv.filter((word) => !word.startsWith('-')));
  assert.ok(command?.body, argv.join(' '));
  const { words, flags } = splitArgs(argv, [...(command.options ?? []), ...GLOBAL_OPTIONS]);
  const path = helpPath(argv, command);
  assert.ok(path !== undefined, `${argv.join(' ')}: no key after --help`);
  return keyHelp(command, command.body, path, flags, words, spec);
}

/** The lines that reach each operation a command may send its JSON to. */
function linesOf(command: Command): { line: string[]; target: PayloadTarget }[] {
  const body = command.body;
  if (!body) return [];
  const args = PICKED_BY_ARGUMENT[command.path.join(' ')];
  assert.equal(Boolean(body.pick), Boolean(args), `${command.path.join(' ')}: PICKED_BY_ARGUMENT`);
  if (args) {
    return args.map((arg) => ({
      line: [...command.path, arg],
      target: selectTarget(body, {}, { [command.args?.[0]?.name ?? '']: arg })
    }));
  }
  return body.cases.map(({ when, target }) => ({
    line: [...command.path, ...(when ?? []).flatMap((flag) => (flag === '--table' ? [flag, 'Vn4xR8'] : [flag]))],
    target
  }));
}

function valuesShown(schema: Record<string, any>): Set<string> {
  const own = (schema.enum ?? []).map((value: unknown) => JSON.stringify(value));
  return new Set([...own, ...(schema.variants ?? []).flatMap((variant: any) => [...valuesShown(variant)])]);
}

/** Every line help says to type next, taken: it answers, and about the same operation. */
function followNextSteps(text: string, answer: Answer, label: string): number {
  let followed = 0;
  for (const [, line] of text.matchAll(/`(jinshuju [^`]* --help [^`]+)`/g)) {
    const argv = shellWords(String(line).replace('<key>', answer.keys[0]?.name ?? '<key>')).slice(1);
    let next: Answer | undefined;
    assert.doesNotThrow(() => (next = JSON.parse(help([...argv, '--output', 'json']))), `${label} says: ${line}`);
    assert.equal(next?.operation, answer.operation, `${label} says: ${line}`);
    followed += 1;
  }
  return followed;
}

test('every key of every payload can be asked about, and is answered as the spec has it', (t) => {
  const problems = new Set<string>();
  const untyped = new Set<string>();
  let paths = 0;
  let followed = 0;
  for (const command of COMMANDS) {
    for (const { line, target } of linesOf(command)) {
      const items = command.body?.items ?? {};
      const intoList = (place: Place, at: string) => {
        const found = oracle.items(place);
        return found.length === 0 && items[at] ? oracle.named(items[at]) : found;
      };
      let start = oracle.root(target);
      const trail: string[] = [];
      for (const step of (target.at ?? '').split('.').filter(Boolean)) {
        const name = step.replace('[]', '');
        if (name) start = oracle.keys(start).get(name) ?? [];
        trail.push(name);
        if (step.endsWith('[]')) start = intoList(start, trail.join('.'));
      }
      if (start.length === 0) untyped.add(`${target.operation} ${target.at}`);

      const seen = new Set<string>();
      const queue: { path: string; place: Place; required?: boolean; depth: number }[] = [
        { path: '.', place: start, depth: 0 },
        ...Object.entries(command.body?.keys ?? {}).map(([path, operation]) => ({
          path,
          place: oracle.root({ operation }),
          depth: 1
        }))
      ];
      for (let at = queue.shift(); at; at = queue.shift()) {
        const { path, place, required, depth } = at;
        const label = `jinshuju ${line.join(' ')} --help ${path}`;
        assert.ok(depth <= MAX_DEPTH, `${label}: still going at depth ${depth}`);
        paths += 1;
        let answer: Answer;
        try {
          answer = JSON.parse(help([...line, '--help', path, '--output', 'json']));
          followed += followNextSteps(help([...line, '--help', path]), answer, label);
        } catch (error) {
          problems.add(`${label}: ${(error as Error).message}`);
          continue;
        }
        if (required !== undefined && answer.schema.required !== required)
          problems.add(`${label}: required ${answer.schema.required}, the spec says ${required}`);
        const values = oracle.values(place);
        const shown = valuesShown(answer.schema);
        if (shown.size !== values.size || [...values].some((value) => !shown.has(value)))
          problems.add(`${label}: shows ${shown.size} values of ${values.size}`);

        // The key itself is asked about each time it is met; what is under it, once.
        const identity = oracle.identity(place);
        if (seen.has(identity)) continue;
        seen.add(identity);
        const base = path === '.' ? '' : `${path}.`;
        const keys = oracle.keys(place);
        for (const [name, under] of keys)
          queue.push({
            path: `${base}${name}`,
            place: under,
            required: oracle.requires(place, name),
            depth: depth + 1
          });
        if (!oracle.isList(place)) continue;
        const under = intoList(place, path);
        if (under.length > 0) queue.push({ path: `${path === '.' ? '' : path}[]`, place: under, depth: depth + 1 });
        else untyped.add(`${answer.operation} ${path}`);
      }
    }
  }
  t.diagnostic(`${paths} paths asked about, ${followed} next steps followed`);
  assert.deepEqual([...problems], []);
  assert.deepEqual([...untyped].sort(), Object.keys(UNTYPED_LISTS).sort(), 'lists the spec types no items for');
  assert.ok(paths > 4000, `only ${paths} paths`);
});
