import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { splitArgs } from './args.js';
import { COMMANDS, type Command } from './commands/index.js';
import { keyHelp } from './help/parameter-help.js';
import type { HttpClient, HttpRequest } from './http.js';
import { CONTAINER_OPTIONS, GLOBAL_OPTIONS, type OptionSpec } from './options.js';
import { operationOf, type PayloadTarget } from './spec.js';
import { bundled } from './spec-live.js';
import { cli, tempDir } from './testing/cli.js';
import { isRecord } from './values.js';

/**
 * `given_by`, held to what the commands send: each flag and argument is given
 * in turn beside a --json without its key, and the keys that turn up in the
 * request are the ones help must mark, and the only ones.
 */

const spec = bundled();
const image = join(tempDir(), 'image.png');
writeFileSync(image, 'png');

/** A value for each flag that does not take just any word. */
const VALUES: Record<string, string> = {
  '--schedule': 'daily 09:00',
  '--object': 'form:Kp7mQ2',
  '--filter': 'field_1 eq 1',
  '--filters': '[{"field":"field_1","operator":"eq","value":"1"}]',
  '--sort': 'created_at:desc',
  '--prize-image': `一等奖=${image}`,
  '--deliverable-file': `一等奖=${image}`,
  '--share-icon': image,
  '--wallpaper': image,
  '--header': image,
  '--trigger': 'all_new'
};

/** What a command refuses to go without: flags, and the JSON its file flags write into. */
const NEEDS: Record<string, { flags?: readonly string[]; json?: string }> = {
  'form create': { json: '{"name":"x","fields":[{"type":"TextField","label":"y"}]}' },
  'table create': { json: '{"name":"x","fields":[{"type":"TextArea","label":"y"}]}' },
  'data-enhancement create': { json: '{"type":"company","trigger_field_api_code":"field_1","outputs":["tax_number"]}' },
  'notification create': { flags: ['--approach', 'SMS'] },
  'exam question add': { flags: ['--bank', 'aB3dE5'], json: '[{"x_other":1}]' },
  'form wheel-fortune edit': { json: '{"prizes":[{"title":"一等奖"}]}' },
  'form quickpay edit': { json: '{"deliverables":[{"name":"一等奖"}]}' }
};

/** Commands with nothing for help to mark, though an argument or a flag adds to what they send, and why. */
const UNMARKED: Record<string, string> = {
  'field check': 'its arguments are items of their own, beside the ones in --json',
  'field preview-convert': 'its arguments are items of their own, beside the ones in --json',
  'entry create': '--attach names the field it fills, any api_code',
  'entry update': '--attach names the field it fills, any api_code'
};

/** The paths of the values in a payload, as --help writes them: `prizes[].prize_image_id`. */
function pathsIn(value: unknown, at = ''): string[] {
  if (Array.isArray(value)) return value.flatMap((item) => (isRecord(item) ? pathsIn(item, `${at}[]`) : []));
  if (!isRecord(value)) return [];
  return Object.entries(value).flatMap(([key, inner]) => {
    const path = at ? `${at}.${key}` : key;
    return [path, ...pathsIn(inner, path)];
  });
}

/** The payload as sent to the target, at the place the command's JSON goes. */
function sentTo(target: PayloadTarget, requests: readonly HttpRequest[]): unknown {
  const request = requests.filter((one) => operationOf(one) === target.operation).at(-1);
  let at: any = request?.body;
  for (const step of (target.at ?? '').split('.').filter(Boolean)) {
    at = at?.[step.replace('[]', '')];
    if (step.endsWith('[]')) at = at?.[0];
  }
  return at;
}

async function pathsSent(command: Command, target: PayloadTarget, extra: readonly string[]): Promise<string[]> {
  const name = command.path.join(' ');
  const requests: HttpRequest[] = [];
  const client: HttpClient = {
    request: async (request) => {
      requests.push(request);
      return { token: 'Kp7mQ2', attachment_id: 'img_1', id: 'att_1', fields: [], data: [] } as never;
    }
  };
  const options = command.options ?? [];
  const has = (flag: string) => options.some((option) => option.name === flag) && !extra.includes(flag);
  const result = await cli(
    [
      ...command.path,
      ...(command.args ?? []).map((arg) => (arg.name === 'page' ? 'f/Kp7mQ2' : '42')),
      ...(has('--form') && !extra.includes('--table') ? ['--form', 'Kp7mQ2'] : []),
      ...(has('--json') && !extra.includes('--batch') ? ['--json', NEEDS[name]?.json ?? '{"x_other":1}'] : []),
      ...(extra.includes(NEEDS[name]?.flags?.[0] ?? '') ? [] : (NEEDS[name]?.flags ?? [])),
      '--as-is',
      ...extra
    ],
    { client, env: { JINSHUJU_ACCESS_TOKEN: 'tok' } }
  );
  assert.equal(result.exitCode, 0, `${name} ${extra.join(' ')}: ${result.stderr}`);
  return pathsIn(sentTo(target, requests));
}

function argvFor(option: OptionSpec): string[] {
  if (option.type === 'boolean') return [option.name];
  return [option.name, VALUES[option.name] ?? option.choices?.[0] ?? 'field_1'];
}

/** What help marks at each path the command's arguments and flags write to. */
function markOf(command: Command, line: readonly string[], path: string): string | undefined {
  const { words, flags } = splitArgs([...command.path, ...line], [...(command.options ?? []), ...GLOBAL_OPTIONS]);
  assert.ok(command.body);
  const answer = keyHelp(command, command.body, path, { ...flags, '--output': 'json' }, words, spec);
  return JSON.parse(answer).schema.given_by;
}

test('the keys help marks as given are the ones an argument or a flag puts in the request', async (t) => {
  let filled = 0;
  for (const command of COMMANDS) {
    const name = command.path.join(' ');
    if (!command.body || Object.hasOwn(UNMARKED, name)) continue;
    const container = new Set(CONTAINER_OPTIONS.map((option) => option.name));
    const flags = (command.options ?? []).filter((option) => !['--json', '--batch', '--yes'].includes(option.name));
    const json: unknown = JSON.parse(NEEDS[name]?.json ?? '{"x_other":1}');
    for (const { when, target } of command.body.cases) {
      if (when?.includes('--batch') || when?.includes('--replace')) continue;
      const line = when?.includes('--table') ? ['--table', 'Vn4xR8'] : [];
      // Of a list, the first item: `sentTo` reads the one a target ending in [] is about.
      const own = new Set(pathsIn(Array.isArray(json) ? json[0] : json));
      const byWhat = new Map<string, Set<string>>();
      const note = (path: string, what: string) => byWhat.set(path, (byWhat.get(path) ?? new Set()).add(what));
      const plain = await pathsSent(command, target, line);
      for (const path of plain) if (!own.has(path)) note(path, 'always');
      for (const option of flags.filter((one) => !container.has(one.name) && !line.includes(one.name))) {
        for (const path of await pathsSent(command, target, [...line, ...argvFor(option)]))
          if (!own.has(path) && !plain.includes(path)) note(path, option.name);
      }
      // The mark may be on the key, on what holds it (`schedule`), or on what it holds (`wallpaper`).
      const holds = (outer: string, inner: string) =>
        inner === outer || (/^[.[]/.test(inner.slice(outer.length)) && inner.startsWith(outer));
      const near = (path: string, other: string) => holds(path, other) || holds(other, path);
      for (const [path, by] of byWhat) {
        const marks = [...byWhat.keys()]
          .filter((other) => near(path, other))
          .map((other) => markOf(command, line, other));
        for (const what of by)
          assert.ok(
            marks.some((mark) => (what === 'always' ? mark : mark?.includes(what))),
            `${name}: ${path} is filled by ${what}, help says ${JSON.stringify(marks)}`
          );
        filled += 1;
      }
      const whole = keyHelp(command, command.body, '.', { '--output': 'json' }, [...command.path], spec);
      for (const key of JSON.parse(whole).keys as { name: string; given_by?: string }[]) {
        assert.equal(key.given_by, markOf(command, line, key.name), `${name}: ${key.name} in the list of keys`);
        if (key.given_by)
          assert.ok(byWhat.has(key.name), `${name}: ${key.name} is marked ${key.given_by}, and nothing fills it`);
      }
    }
  }
  t.diagnostic(`${filled} keys filled by an argument or a flag`);
  assert.ok(filled > 50, `only ${filled}`);
});
