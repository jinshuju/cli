import { dirname } from 'node:path';

import { leadingWordIndexes } from '../args.js';
import type { Command, CommandBody } from '../commands/types.js';
import { bearerToken, defaultConfigPath, loadConfig, pickHost } from '../config.js';
import { UsageError } from '../errors.js';
import type { CliRuntime } from '../result.js';
import { outputOf } from '../result.js';
import type { PayloadTarget } from '../spec.js';
import { loadSpec, type LoadedSpec } from '../spec-live.js';
import { locate } from './locate.js';
import { render } from './render.js';

/**
 * `jinshuju form edit --help setting.fill_frequency`: one key of a command's
 * payload, described from the openapi.yaml the API serves. The only help that
 * goes to the network; the command help and the root help never do.
 */

/**
 * The key asked about: the word right after `--help` (or `-h`), when that comes
 * after the words naming the command. `form edit Kp7mQ2 --help` is the
 * command's help, Kp7mQ2 being its argument; `--help entry list` is the help
 * of entry list. The line has to be read as typed, because splitting it into
 * words and flags loses what followed what.
 */
export function helpPath(argv: readonly string[], command: Command | undefined): string | undefined {
  if (!command) return undefined;
  const help = argv.findIndex((token) => token === '--help' || token === '-h');
  if (help === -1) return undefined;
  const words = leadingWordIndexes(argv);
  const lastOfCommand = words[command.path.length - 1];
  if (lastOfCommand === undefined || help < lastOfCommand) return undefined;
  const next = argv[help + 1];
  if (next === undefined || next === '--' || (next.startsWith('-') && next !== '-')) return undefined;
  return next;
}

/**
 * The case of a command's payload the line picks: what its arguments say, when
 * the command picks by them (a fill link), or else the first case whose flags
 * are all there.
 */
export function selectTarget(
  body: CommandBody,
  flags: Record<string, unknown>,
  args: Readonly<Record<string, string | undefined>> = {}
): PayloadTarget {
  const picked = body.pick?.(args);
  if (picked) return picked;
  const on = (flag: string) => flags[flag] !== undefined && flags[flag] !== false && flags[flag] !== 'false';
  const found = body.cases.find((entry) => (entry.when ?? []).every(on)) ?? body.cases[body.cases.length - 1];
  if (!found) throw new Error('a command body declares no case');
  return found.target;
}

/** The last value a flag was given on the raw line, when it was given one. */
function rawString(value: unknown): string | undefined {
  const last = Array.isArray(value) ? value[value.length - 1] : value;
  return typeof last === 'string' ? last : undefined;
}

/**
 * The command's arguments by name, from the words after its path, leaving out
 * the key itself: `fill-page submit v/aB3dE9 --help .` has page `v/aB3dE9`.
 */
function argsOf(command: Command, words: readonly string[], path: string): Record<string, string | undefined> {
  const rest = words.slice(command.path.length);
  const key = rest.lastIndexOf(path);
  if (key !== -1) rest.splice(key, 1);
  const args: Record<string, string | undefined> = {};
  for (const [index, arg] of (command.args ?? []).entries()) args[arg.name] = rest[index];
  return args;
}

/**
 * The payload keys the command fills from elsewhere: what its body says, then
 * an argument (`field update <api-code>` writes api_code) or a flag laid over
 * --json that is named like the key, `-` read as `_`. A flag the body names is
 * not matched by name as well, and a whole list given by a flag (`--batch`)
 * takes its items as they are.
 */
function givenBy(command: Command, target: PayloadTarget): Record<string, string> {
  const whole = command.body?.cases.find((entry) => entry.target === target)?.when ?? [];
  if ((command.options ?? []).some((option) => option.type === 'json' && whole.includes(option.name))) return {};
  const declared = command.body?.given ?? {};
  const named = Object.values(declared).join(' ').split(' ');
  const given: Record<string, string> = {};
  const key = (name: string) => name.replace(/^--/, '').replace(/-/g, '_');
  for (const { name } of command.options ?? []) if (!named.includes(name)) given[key(name)] = `flag ${name}`;
  for (const { name } of command.args ?? []) if (!named.includes(`<${name}>`)) given[key(name)] = `argument <${name}>`;
  return { ...given, ...declared };
}

/**
 * The line that asks again for the same payload. What picked the operation
 * goes along: without `--batch` the next key would be looked up in another
 * one. A flag's value is repeated when it is plainly a token.
 */
function askAgain(
  command: Command,
  target: PayloadTarget,
  flags: Record<string, unknown>,
  args: Readonly<Record<string, string | undefined>>
): string {
  const plain = (value: string | undefined) => value !== undefined && /^\w[\w./:-]*$/.test(value);
  const picked = command.body?.cases.find((entry) => entry.target === target);
  const words = picked
    ? (picked.when ?? []).flatMap((flag) => {
        const value = rawString(flags[flag]);
        return plain(value) ? [flag, value] : [flag];
      })
    : Object.values(args).filter(plain);
  return ['jinshuju', ...command.path, ...words].join(' ');
}

export async function parameterHelp(
  command: Command,
  path: string,
  flags: Record<string, unknown>,
  runtime: CliRuntime,
  words: readonly string[] = []
): Promise<string> {
  const label = `jinshuju ${command.path.join(' ')}`;
  if (!command.body) {
    throw new UsageError(
      `${label} does not take a JSON payload, so it has no keys for --help to describe. ` +
        `\`${label} --help\` shows its arguments and flags.`
    );
  }
  return keyHelp(command, command.body, path, flags, words, await specFor(flags, runtime));
}

/** The answer for one key, once there is a spec to read it from. */
export function keyHelp(
  command: Command,
  body: CommandBody,
  path: string,
  flags: Record<string, unknown>,
  words: readonly string[],
  spec: LoadedSpec
): string {
  const args = argsOf(command, words, path);
  const target = selectTarget(body, flags, args);
  const doc = locate(spec.document, target, path, {
    command: `jinshuju ${command.path.join(' ')}`,
    ask: askAgain(command, target, flags, args),
    source: spec.source,
    staleSince: spec.staleSince,
    keys: body.keys,
    items: body.items,
    given: givenBy(command, target),
    takesArguments: (command.args?.length ?? 0) > 0
  });
  return render(doc, outputOf(flags));
}

/**
 * The spec to answer from, asked of the host the command would have sent to:
 * `--host`, JINSHUJU_HOST or the config's. The credential is whatever token is
 * already there, sent as it is — no OAuth refresh for help — and a config that
 * will not read only means asking without one.
 */
async function specFor(flags: Record<string, unknown>, runtime: CliRuntime): Promise<LoadedSpec> {
  const configPath = rawString(flags['--config']) ?? defaultConfigPath;
  const cliHost = rawString(flags['--host']);
  let host: string;
  let token: string | undefined;
  try {
    const config = loadConfig({ configPath, env: runtime.env, cli: { host: cliHost } });
    host = config.host;
    token = bearerToken(config);
  } catch {
    host = pickHost(cliHost, runtime.env ?? process.env).value;
  }
  return loadSpec({
    host,
    token,
    configDir: dirname(configPath),
    fetch: runtime.fetch,
    now: runtime.now
  });
}
