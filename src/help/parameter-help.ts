import { dirname } from 'node:path';

import { leadingWordIndexes } from '../args.js';
import type { BodyTarget, Command, CommandBody } from '../commands/types.js';
import { defaultConfigPath, defaultHost, loadConfig } from '../config.js';
import { UsageError } from '../errors.js';
import type { CliRuntime } from '../result.js';
import { outputOf } from '../result.js';
import { bundled, loadSpec, type LoadedSpec } from '../spec-live.js';
import { locate, render, SpecMismatchError } from './schema-doc.js';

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

/** The case of a command's payload the flags on the line pick: the first whose flags are all there. */
export function selectTarget(body: CommandBody, flags: Record<string, unknown>): BodyTarget {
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

/** Said when the API's spec no longer has what this command sends to. */
export const UPGRADE_NOTE =
  "the API's openapi.yaml no longer has this operation, so this is the copy bundled with the CLI; " +
  'the CLI may need upgrading: npm install -g @jinshuju/cli';

export async function parameterHelp(
  command: Command,
  path: string,
  flags: Record<string, unknown>,
  runtime: CliRuntime
): Promise<string> {
  const label = `jinshuju ${command.path.join(' ')}`;
  if (!command.body) {
    throw new UsageError(
      `${label} does not take a JSON payload, so it has no keys for --help to describe. ` +
        `\`${label} --help\` shows its arguments and flags.`
    );
  }
  const target = selectTarget(command.body, flags);
  const offline = flags['--offline'] !== undefined && rawString(flags['--offline']) !== 'false';
  const spec = await specFor(flags, offline, runtime);
  const options = {
    command: label,
    source: spec.source,
    offline,
    keys: command.body.keys,
    takesArguments: (command.args?.length ?? 0) > 0
  };
  let doc;
  try {
    doc = locate(spec.document, target, path, options);
  } catch (error) {
    // The API's spec (or the copy cached from it) has dropped or renamed what
    // this command sends to: the API moved on and this CLI did not. The copy it
    // shipped with still describes what it will send, so answer from that, and
    // say so. A key the user got wrong is still theirs to fix, exit 2.
    if (!(error instanceof SpecMismatchError) || spec.source.startsWith('bundled@')) throw error;
    const fallback = bundled();
    doc = locate(fallback.document, target, path, {
      ...options,
      source: fallback.source,
      note: `${UPGRADE_NOTE} (${error.message})`
    });
  }
  return render(doc, outputOf(flags));
}

/**
 * The spec to answer from, asked of the host the command would have sent to:
 * `--host`, JINSHUJU_HOST or the config's. The credential is whatever token is
 * already there, sent as it is — no OAuth refresh for help — and a config that
 * will not read only means asking without one.
 */
async function specFor(flags: Record<string, unknown>, offline: boolean, runtime: CliRuntime): Promise<LoadedSpec> {
  const configPath = rawString(flags['--config']) ?? defaultConfigPath;
  const cliHost = rawString(flags['--host']);
  let host: string;
  let token: string | undefined;
  try {
    const config = loadConfig({ configPath, env: runtime.env, cli: { host: cliHost } });
    host = config.host;
    token = config.accessToken ?? config.auth?.access_token;
  } catch {
    host = cliHost ?? (runtime.env ?? process.env).JINSHUJU_HOST ?? defaultHost;
  }
  return loadSpec({
    host,
    token,
    configDir: dirname(configPath),
    offline,
    fetch: runtime.fetch,
    now: runtime.now
  });
}
