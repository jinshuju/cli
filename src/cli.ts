import { argumentFlags, bindArgs, bindOptions, leadingWords, placedArgs, readStdin, splitArgs } from './args.js';
import { findCommand, withCurrentResource, type Command } from './commands/index.js';
import { defaultConfigPath, loadConfig } from './config.js';
import { helpFor, rootHelp } from './help.js';
import { helpPath, parameterHelp } from './help/parameter-help.js';
import { HttpError, JinshujuHttpClient, type HttpClient, type HttpRequest } from './http.js';
import { runLocal } from './local.js';
import { GLOBAL_OPTIONS, LOCAL_OPTIONS, UsageError, type OutputFormat } from './options.js';
import { checked } from './preflight.js';
import { progress, type Progress } from './progress.js';
import { format, terminalWidth } from './render.js';
import { fail, ok, outputOf, unknown, type CliResult, type CliRuntime } from './result.js';
import { isRecord } from './values.js';
import { VERSION } from './version.js';

export type { CliResult, CliRuntime } from './result.js';

export async function runCli(args: string[] = [], runtime: CliRuntime = {}): Promise<CliResult> {
  // The command has to be found before the line can be split, because only it
  // says which flags take a value. Its own words come first and hold no flags,
  // so they are readable without knowing anything.
  const command = findCommand(withCurrentResource(leadingWords(args)));
  const specs = [...(command?.options ?? []), ...argumentFlags(command), ...GLOBAL_OPTIONS, ...LOCAL_OPTIONS];
  const { words: typed, flags } = splitArgs(args, specs);
  const words = withCurrentResource(typed);
  const stdin = runtime.stdin ?? readStdin;

  if (flags['--version'] || flags['-V']) return ok(VERSION);
  const terminal = runtime.terminal ?? {};
  if (args.length === 0) return ok(rootHelp(undefined, terminal.stdout));
  if (flags['--help'] || flags['-h']) {
    // `--help <key>` describes one key of the payload, from the spec the API
    // serves; everything else is the help the command table renders.
    const path = helpPath(args, command);
    if (path === undefined || !command) return ok(helpFor(words, undefined, terminal.stdout));
    try {
      return ok(await parameterHelp(command, path, flags, runtime, words));
    } catch (error) {
      return fail(error, outputOf(flags), terminal.stderr);
    }
  }

  const resource = words[0] as string;
  try {
    if (resource === 'auth' || resource === 'config') return await runLocal(words, flags, runtime, stdin);

    if (!command) return unknown(words, outputOf(flags), terminal.stderr);

    return await runRemote(command, words, flags, runtime, stdin);
  } catch (error) {
    return fail(error, outputOf(flags), terminal.stderr);
  }
}

async function runRemote(
  command: Command,
  words: readonly string[],
  flags: Record<string, unknown>,
  runtime: CliRuntime,
  stdin: () => string
): Promise<CliResult> {
  const label = `jinshuju ${command.path.join(' ')}`;
  const specs = [...(command.options ?? []), ...argumentFlags(command), ...GLOBAL_OPTIONS, ...LOCAL_OPTIONS];
  const placed = placedArgs(command, words, bindOptions(specs, flags, label, stdin));
  const options = placed.options;
  const input = { ...bindArgs(command, placed.words), options };
  const output = (options.output as OutputFormat) ?? 'text';
  const width = runtime.width ?? terminalWidth();

  // Every request leaves through the preflight, a test's mock client's too:
  // a body is looked at once, on its way to the wire, whichever command built it.
  const client = checked(
    runtime.client ??
      new JinshujuHttpClient(
        loadConfig({
          configPath: (options.config as string) ?? defaultConfigPath,
          env: runtime.env,
          cli: { host: options.host as string | undefined }
        })
      ),
    options.as_is === true
  );

  // A command that needs more than one round trip, or has to decide how many,
  // runs itself and answers with what should be printed.
  const hints = { list: command.text?.list ?? command.paginate?.items, essentialLists: command.text?.essentialLists };

  if (command.run) {
    const payload = await command.run(input, client);
    return ok(format(payload, output, width, hints));
  }

  const request = command.request?.(input);
  if (!request) throw new UsageError(`${label} is not available yet`);
  const eachRow = (rows: unknown[]): unknown[] => (command.row ? rows.map((row) => command.row!(row, input)) : rows);

  if (options.all && command.paginate) {
    // jsonl is the one format that can be written before the end is known,
    // so each page goes out as it arrives and nothing is kept. The other two
    // need the whole listing first: json to close its brackets, text to know
    // how wide its columns are.
    if (output === 'jsonl') {
      let gathered = '';
      const write = runtime.stdout ?? ((chunk: string) => (gathered += chunk));
      await readAllPages(client, request, command.paginate, progress(), async (rows) => {
        for (const row of eachRow(rows)) write(`${JSON.stringify(row)}\n`);
        return (await runtime.stdoutOpen?.()) ?? true;
      });
      return { exitCode: 0, stdout: gathered, stderr: '' };
    }
    const rows: unknown[] = [];
    let totals: Record<string, unknown> | undefined;
    await readAllPages(client, request, command.paginate, progress(), (page, body) => {
      totals ??= Object.fromEntries((command.paginate?.totals ?? []).map((key) => [key, body?.[key]]));
      rows.push(...eachRow(page));
    });
    const listing = { ...totals, count: rows.length, data: rows };
    // Every page read is still one listing, and reads the way a single page does.
    if (output === 'text' && command.render) return ok(format(command.render(listing), output, width, hints));
    return ok(format(listing, output, width, hints));
  }

  let result = await client.request(request);
  const items = command.paginate?.items;
  if (command.row && items && isRecord(result) && Array.isArray(result[items])) {
    result = { ...result, [items]: eachRow(result[items]) };
  }
  const selected = command.select ? command.select(result, input) : result;
  if (output === 'text') return ok(format(command.render ? command.render(selected) : selected, output, width, hints));
  return ok(format(selected, output, width, hints));
}

/**
 * The most pages one `--all` reads. Past it the listing goes on with `--next`,
 * and a cursor that never runs out cannot read forever.
 */
const MAX_PAGES = 200;

/**
 * Every page of a listing, handed on a page at a time. A cursor is opaque: it
 * goes back exactly as it came. No more are read once `onPage` answers false.
 * Answers how many rows there were.
 */
async function readAllPages(
  client: HttpClient,
  request: HttpRequest,
  paginate: { items: string; cursor: string },
  watching: Progress,
  onPage: (rows: unknown[], body: Record<string, unknown> | undefined) => void | Promise<boolean>
): Promise<number> {
  let count = 0;
  let cursor: string | undefined;
  let page = 0;
  for (;;) {
    const body = await client.request<Record<string, unknown>>({
      ...request,
      query: { ...request.query, ...(cursor ? { next: cursor } : {}) }
    });
    const rows = (body?.[paginate.items] as unknown[] | undefined) ?? [];
    count += rows.length;
    const wanted = await onPage(rows, body);
    page += 1;
    watching.step(`read ${page} page${page === 1 ? '' : 's'}, ${count} rows…`);
    if (wanted === false) break;
    const next = body?.[paginate.cursor];
    if (next === undefined || next === null || next === '') break;
    // A server answering the cursor it was just given would be read forever.
    if (String(next) === cursor) {
      throw new HttpError(
        `the server answered page ${page} with the cursor it was asked for; stopping rather than looping`,
        200,
        body
      );
    }
    cursor = String(next);
    if (page >= MAX_PAGES)
      throw new Error(`stopped after ${MAX_PAGES} pages and ${count} rows; carry on with --next ${cursor}`);
  }
  watching.done();
  return count;
}
