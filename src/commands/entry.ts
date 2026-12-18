import {
  CONTAINER_LIST_OPTIONS,
  CONTAINER_OPTIONS,
  FILTER_OPTION,
  FILTERS_OPTION,
  JSON_OPTION,
  MINE_OPTION,
  PAGINATION_OPTIONS,
  SORT_OPTION,
  TIME_BUCKETS,
  UsageError,
  parseDimension,
  parseFilter,
  parseMetric,
  namedContainers,
  resolveContainer,
  resolveContainers,
  type OptionSpec
} from '../options.js';
import {
  FORM_OPTION,
  LISTING,
  YES_OPTION,
  confirmed,
  filters,
  given,
  onContainer,
  paging,
  payload,
  refuseWithMine,
  requiredOption,
  sort
} from './shared.js';
import type { Command, CommandInput } from './types.js';
import { RefusedError } from '../errors.js';
import { progress } from '../progress.js';
import { TransportError, type HttpClient, type HttpRequest } from '../http.js';
import { bodyChoices, call, choices, type CallParts, type OperationId } from '../spec.js';
import { isRecord } from '../values.js';
import { basename } from 'node:path';
import { upload } from './upload.js';

/**
 * How many calls one `entry search` makes before handing the rest back. Each
 * call searches for as long as the API allows, so this bounds the command's own
 * time; a search still unfinished answers its next for the caller to go on.
 */
const SEARCH_ROUNDS = 6;

type SearchPage = { total?: number; forms?: unknown[]; unsearched_count?: number; next?: string | null };

/**
 * A search over every form in reach comes back a part at a time: each answer
 * names the forms it covered and, when time ran out, a cursor to the rest. The
 * parts are put together into one answer, so "absent" still means "searched,
 * no match" for every form the cursor walked past.
 */
async function searchAll(
  client: HttpClient,
  query: { keyword: string | undefined; form_tokens?: readonly string[]; filters?: string; next?: string }
): Promise<SearchPage> {
  let page = (await client.request(call('searchEntriesAcrossForms', { query }))) as SearchPage;
  const forms = [...(page.forms ?? [])];
  let total = page.total ?? 0;
  for (let round = 1; round < SEARCH_ROUNDS && page.next; round += 1) {
    page = (await client.request(
      call('searchEntriesAcrossForms', { query: { ...query, next: page.next } })
    )) as SearchPage;
    forms.push(...(page.forms ?? []));
    total += page.total ?? 0;
  }
  return { ...page, total, forms };
}

/** The api_codes a --fields named, for `call` to spell as the parameter says: comma-joined, as the spec has it. */
function list(value: unknown): readonly string[] | undefined {
  const values = value as string[] | undefined;
  return values && values.length > 0 ? values : undefined;
}

/**
 * A view's entries cut down to the fields named, which its endpoint cannot do:
 * it takes no field list, only the view's own columns. A caller asking for a few
 * columns out of habit is answered rather than refused. The two keys that say
 * which entry a row is stay, as they do when the API narrows a listing itself.
 */
function onlyFields(row: unknown, fields: readonly string[] | undefined): unknown {
  if (!fields || !isRecord(row)) return row;
  const kept = new Set(['token', 'serial_number', ...fields]);
  return Object.fromEntries(Object.entries(row).filter(([key]) => kept.has(key)));
}

/** How a serial number is reached for as a flag, which reads as the argument it means. */
const SERIAL_FLAGS = ['--serial', '--serial-number'] as const;

function labels(input: CommandInput): boolean | undefined {
  return input.options.labels ? true : undefined;
}

/**
 * The web host is not the API host on every environment, so the link is the
 * server's to spell; all a command can do is say it is there and what it is for.
 */
const DETAIL_URL =
  'One entry comes back with `url`, where it opens in the Jinshuju data page: hand it to the user ' +
  'so they can check it.';

const LABELS_OPTION: OptionSpec = {
  name: '--labels',
  type: 'boolean',
  description: "Pair each value with its field's label, saving a second read of the form"
};

/** The flows an entry's state moves through, and the events that move it, as the API names them. */
const STATE_FLOWS = choices('getEntryStateFlow', 'flow');
const STATE_FLOW_EVENTS = bodyChoices('updateEntryStateFlow', 'event');

const STATE_FLOW_OPTION: OptionSpec = {
  name: '--flow',
  type: 'string',
  choices: STATE_FLOWS,
  placeholder: '<flow>',
  description: STATE_FLOWS ? `Which flow: ${STATE_FLOWS.join(', ')}` : 'Which flow'
};

const TRIGGER_OPTION: OptionSpec = {
  name: '--yes',
  type: 'boolean',
  description: 'Confirm the event, which cannot be undone'
};

function stateFlowPath(input: CommandInput): Record<string, string> {
  return {
    form_token: requiredOption(input, 'form'),
    serial_number: input.args.serial as string,
    flow: requiredOption(input, 'flow')
  };
}

/**
 * `entry aggregate` answers a table taken apart: `columns` says what each
 * column is, `rows` holds one positional array per row and no names at all.
 * Nothing generic can put the two back together — a renderer given the rows
 * alone sees arrays of mixed things and prints them as JSON — so they are
 * zipped here, into the rows-of-objects every other listing already is.
 *
 * Only for reading. `--output json` keeps the positional shape: it is the one a
 * script can index by position without knowing what the labels say, and the
 * headings below are Chinese as often as not.
 */
function aggregateTable(body: unknown): unknown {
  const { columns, rows, ...rest } = (body ?? {}) as { columns?: unknown; rows?: unknown };
  if (!Array.isArray(columns) || !Array.isArray(rows)) return body;

  const headings = uniqueHeadings(columns.map(headingOf));
  return {
    ...rest,
    rows: rows.map((row) => {
      const cells = Array.isArray(row) ? row : [row];
      return Object.fromEntries(headings.map((heading, index) => [heading, cellOf(cells[index])]));
    })
  };
}

/** `count(姓名)`, because `姓名` alone does not say what was done to it. */
function headingOf(column: unknown, index: number): string {
  const { label, field, func } = (column ?? {}) as { label?: string; field?: string; func?: string };
  const name = label || field || `column_${index + 1}`;
  return func ? `${func}(${name})` : name;
}

/** A dimension cell is the choice it grouped by; a metric cell is the number. */
function cellOf(cell: unknown): unknown {
  if (cell === null || typeof cell !== 'object' || Array.isArray(cell)) return cell;
  const { label } = cell as { label?: unknown };
  return label ?? JSON.stringify(cell);
}

/**
 * Two columns heading the same object would leave one of them silently
 * overwriting the other, so a repeat is numbered rather than lost.
 */
function uniqueHeadings(headings: string[]): string[] {
  const seen = new Map<string, number>();
  return headings.map((heading) => {
    const count = (seen.get(heading) ?? 0) + 1;
    seen.set(heading, count);
    return count === 1 ? heading : `${heading} (${count})`;
  });
}

/** `field_3=名称` or `field_3=2`: a label if it is not a column number. */
function parseColumnMapping(input: string): Record<string, string | number> {
  const at = input.indexOf('=');
  if (at <= 0) throw new UsageError(`--map must be '<api-code>=<column>', got ${JSON.stringify(input)}`);
  const field_api_code = input.slice(0, at);
  const column = input.slice(at + 1);
  if (!column) throw new UsageError(`--map needs a column after '=', got ${JSON.stringify(input)}`);
  return /^\d+$/.test(column)
    ? { field_api_code, sheet_column_index: Number.parseInt(column, 10) }
    : { field_api_code, column_label: column };
}

type Attachment = { field: string; row: number; dimension?: string; file: string };

const ATTACH_OPTION: OptionSpec = {
  name: '--attach',
  type: 'string',
  repeatable: true,
  placeholder: '<api-code>[.<row>.<sub>]=<file>',
  description:
    'Upload a file into this attachment field, repeatable. A subtable column names the row it fills: field_5.0.field_2=<file>'
};

const ATTACH_SHAPE = "--attach must be '<api-code>=<file>', or '<api-code>.<row>.<sub>=<file>' for a subtable column";

// The write answers success for a value its field could not read and keeps
// nothing of it, so the only warning a caller gets is the one written here.
const VALUE_SHAPES =
  'Each type takes a value of its own shape — some choices only by code, a time as ' +
  '{hour, minute} — and `field types <Type>` shows it under `value`. A value in a shape its ' +
  'field cannot read is dropped without an error, as is a key naming no field, so read the ' +
  'entry back when it matters.';

/**
 * `field_5=/path/a.png`, or `field_5.0.field_2=/path/a.png` for one row of a
 * subtable column.
 *
 * A subtable answer is a list of rows, so the file belongs in one of them and
 * the row has to be named. Without a row it is the first, which is what a
 * subtable filled in one go almost always has.
 *
 * The row is a dot and not a bracket because zsh reads `field_5[0]` as a
 * pattern and refuses the command before the CLI sees it — a syntax that needs
 * quoting to be typed at all is the wrong one to hand somebody. `[0]` is still
 * accepted, for anyone who quotes it or arrives from another tool.
 */
function parseAttachment(input: string): Attachment {
  const at = input.indexOf('=');
  if (at <= 0) throw new UsageError(`${ATTACH_SHAPE}, got ${JSON.stringify(input)}`);

  const file = input.slice(at + 1);
  const target = /^([A-Za-z0-9_]+)(?:\[(\d+)\]|\.(\d+))?(?:\.([A-Za-z0-9_]+))?$/.exec(input.slice(0, at));
  if (!target || !file) throw new UsageError(`${ATTACH_SHAPE}, got ${JSON.stringify(input)}`);

  const [, field, bracketed, dotted, dimension] = target as unknown as [
    string,
    string,
    string | undefined,
    string | undefined,
    string | undefined
  ];
  const row = bracketed ?? dotted;
  if (row !== undefined && dimension === undefined) {
    throw new UsageError(`a row needs the subtable column it is a row of: ${field}.${row}.<sub>=<file>`);
  }
  return { field, row: row === undefined ? 0 : Number(row), dimension, file };
}

interface ImportJob {
  readonly job_id: string;
  readonly status: string;
  readonly total_rows?: number | null;
  readonly processed_rows?: number | null;
  readonly error_message?: string | null;
}

/** The states an import stops in; the rest mean it is still going. */
const IMPORT_SETTLED = new Set(['success', 'failed', 'cancelled']);

const IMPORT_POLL_MS = 1000;

/**
 * How long `--wait` waits before giving up. An import of any size the plan
 * allows finishes well inside this; one that has not is stuck, and a command
 * that never returns is worse than one that says so and names the job.
 */
export const IMPORT_WAIT_MS = 30 * 60 * 1000;

export type Waiting = {
  step(message: string): void;
  /** How long to wait in all; tests shorten it. */
  deadlineMs?: number;
  /** How to pause between polls, and what time it is; tests replace both. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

/**
 * Waits for the rows to be written. A failed import exits non-zero, because
 * the alternative — answering 0 for an import that wrote nothing — is how a
 * caller comes to believe data is there when it is not.
 */
export async function awaitImport(
  client: HttpClient,
  token: string,
  jobId: string,
  watching: Waiting
): Promise<ImportJob> {
  const deadlineMs = watching.deadlineMs ?? IMPORT_WAIT_MS;
  const sleep = watching.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = watching.now ?? Date.now;
  const started = now();
  // Every way out of this loop but the good one carries the job id. The rows are
  // already being written by the time the first poll happens, so an error that
  // drops the id leaves the caller unable to ask how it went and tempted to
  // import the file a second time.
  const recoverable = (reason: string, cause?: unknown): Error =>
    new (cause === undefined ? RefusedError : Error)(
      `${reason}. The import is job ${jobId} and may still be running: ` +
        `jinshuju entry import-status --form ${token} ${jobId}`,
      { cause }
    );
  const stillRunning = (): Error =>
    new TransportError(
      `gave up waiting after ${Math.round(deadlineMs / 60_000)} minutes. The import is job ${jobId} and is still running: ` +
        `jinshuju entry import-status --form ${token} ${jobId}`,
      true
    );

  for (;;) {
    let job: ImportJob;
    try {
      job = await client.request<ImportJob>(call('getEntryImport', { path: { form_token: token, id: jobId } }));
    } catch (error) {
      throw recoverable(`the import started, but asking how it is going failed: ${(error as Error).message}`, error);
    }
    if (IMPORT_SETTLED.has(job.status)) {
      if (job.status !== 'success') {
        throw recoverable(`import ${job.status}${job.error_message ? `: ${job.error_message}` : ''}`);
      }
      return job;
    }
    const seen = job.processed_rows ?? 0;
    const total = job.total_rows;
    watching.step(`importing ${seen}${total ? `/${total}` : ''} rows…`);
    if (now() - started >= deadlineMs) throw stillRunning();
    await sleep(IMPORT_POLL_MS);
  }
}

const BATCH_OPTION: OptionSpec = {
  name: '--batch',
  type: 'json',
  placeholder: '<json|@file|->',
  description: 'Several rows in one request'
};

/**
 * Uploads each file and puts its id where the payload wants it.
 *
 * Shared by creating an entry and updating one: the files go up the same way
 * either way, and an attachment field that could only be filled at creation
 * left an entry with no way to gain one afterwards.
 */
async function withUploads(
  input: CommandInput,
  client: HttpClient,
  attached: readonly Attachment[]
): Promise<Record<string, unknown>> {
  const { token } = resolveContainer(input.options);
  const body = { ...(input.options.json as Record<string, unknown> | undefined) };
  const watching = progress();
  try {
    for (const { field, row, dimension, file } of attached) {
      watching.step(`uploading ${basename(file)}…`);
      const uploaded = await client.request<{ id: string }>(
        upload(
          'uploadEntryAttachment',
          { form_token: token },
          file,
          dimension === undefined ? { field_api_code: field } : { field_api_code: field, dimension_api_code: dimension }
        )
      );
      // A field holds a list of attachments, so each upload appends rather
      // than replacing what an earlier --attach for the same field put there.
      if (dimension === undefined) {
        body[field] = append(body[field], uploaded.id);
        continue;
      }
      // A subtable column is a list of rows and the file lives inside one of
      // them: {"field_5": [{"field_2": ["<id>"]}]}. Writing "field_5.field_2"
      // at the top level named no field the form has, so the server dropped it
      // and answered with an entry created — without the file just uploaded.
      const rows = Array.isArray(body[field]) ? [...(body[field] as unknown[])] : [];
      while (rows.length <= row) rows.push({});
      const cells = { ...(isRecord(rows[row]) ? (rows[row] as Record<string, unknown>) : {}) };
      cells[dimension] = append(cells[dimension], uploaded.id);
      rows[row] = cells;
      body[field] = rows;
    }
    return body;
  } finally {
    watching.done();
  }
}

function attachments(input: CommandInput): Attachment[] {
  return ((input.options.attach as string[] | undefined) ?? []).map(parseAttachment);
}

/** An attachment slot holds a list, so a second file joins the first. */
function append(existing: unknown, id: string): string[] {
  return Array.isArray(existing) ? [...(existing as string[]), id] : [id];
}

function batchRows(input: CommandInput): unknown[] | undefined {
  const rows = input.options.batch;
  if (rows === undefined) return undefined;
  if (input.options.json !== undefined) throw new UsageError('--json and --batch are alternatives, not both');
  if (!Array.isArray(rows)) throw new UsageError('--batch must be a list');
  return rows;
}

const ANALYSIS_VIEW_OPTION: OptionSpec = {
  name: '--view',
  type: 'string',
  placeholder: '<view>',
  description: 'Only the entries this view shows; a filter narrows them further'
};

/** The four operations an analysis is: of a form or a table, whole or through one of its views. */
type Analysis = { form: OperationId; table: OperationId; formView: OperationId; tableView: OperationId };

const COUNT: Analysis = {
  form: 'countEntries',
  table: 'countTableEntries',
  formView: 'countFormViewEntries',
  tableView: 'countTableViewEntries'
};
const AGGREGATE: Analysis = {
  form: 'aggregateEntries',
  table: 'aggregateTableEntries',
  formView: 'aggregateFormViewEntries',
  tableView: 'aggregateTableViewEntries'
};
const SUMMARY: Analysis = {
  form: 'summarizeEntries',
  table: 'summarizeTableEntries',
  formView: 'summarizeFormViewEntries',
  tableView: 'summarizeTableViewEntries'
};

/** Through a view, an analysis covers only the entries that view shows. */
function analysis(input: CommandInput, ops: Analysis, query: CallParts['query']): HttpRequest {
  const view = input.options.view as string | undefined;
  return view
    ? onContainer(input, ops.formView, ops.tableView, { path: { view_token: view }, query })
    : onContainer(input, ops.form, ops.table, { query });
}

/**
 * Batch writes are served under the forms path alone, and it takes a table's
 * token just as well, so a table batches through the same operation.
 */
function batch(input: CommandInput, id: 'createEntriesBatch' | 'patchEntriesBatch', entries: unknown[]): HttpRequest {
  const { token } = resolveContainer(input.options);
  return call(id, { path: { form_token: token }, body: { entries } });
}

export const ENTRY: readonly Command[] = [
  {
    path: ['entry', 'list'],
    summary: 'List entries',
    description:
      'With --view the view carries its own filter and sort, so --filter, --keyword and --sort cannot be added on top; ' +
      'it also decides which columns come back, and --fields keeps only those of them it names.',
    options: [
      ...CONTAINER_OPTIONS,
      { name: '--view', type: 'string', placeholder: '<view>', description: 'Read the entries of this view' },
      { name: '--keyword', type: 'string', placeholder: '<kw>', description: 'Search every searchable field at once' },
      { name: '--fields', type: 'list', placeholder: '<api-code,...>', description: 'Return only these fields' },
      LABELS_OPTION,
      MINE_OPTION,
      FILTER_OPTION,
      FILTERS_OPTION,
      SORT_OPTION,
      ...PAGINATION_OPTIONS
    ],
    request: (input) => {
      if (input.options.mine) {
        refuseWithMine(input, ['view', 'sort']);
        const { token } = resolveContainer(input.options);
        return call('listMySubmittedEntries', {
          path: { form_token: token },
          query: {
            filters: filters(input),
            keyword: input.options.keyword as string | undefined,
            fields: list(input.options.fields),
            include_labels: labels(input),
            ...paging(input)
          }
        });
      }
      const view = input.options.view as string | undefined;
      if (view) {
        for (const flag of ['filter', 'filters', 'keyword', 'sort'] as const) {
          const value = input.options[flag];
          if (Array.isArray(value) ? value.length > 0 : value !== undefined) {
            throw new UsageError(`--${flag} cannot be combined with --view: the view carries its own filter and sort`);
          }
        }
        return onContainer(input, 'listFormViewEntries', 'listTableViewEntries', {
          path: { view_token: view },
          query: { include_labels: labels(input), ...paging(input) }
        });
      }
      return onContainer(input, 'listEntries', 'listTableEntries', {
        query: {
          filters: filters(input),
          keyword: input.options.keyword as string | undefined,
          fields: list(input.options.fields),
          include_labels: labels(input),
          sort: sort(input, 'api_code'),
          ...paging(input)
        }
      });
    },
    row: (row, input) => (input.options.view === undefined ? row : onlyFields(row, list(input.options.fields))),
    paginate: LISTING,
    examples: [
      'jinshuju entry list --form Kp7mQ2',
      "jinshuju entry list --form Kp7mQ2 --filter 'field_3 gte 80' --sort created_at:desc",
      'jinshuju entry list --form Kp7mQ2 --all',
      'jinshuju entry list --form Kp7mQ2 --mine'
    ]
  },
  {
    path: ['entry', 'count'],
    summary: 'Count the entries matching a filter',
    description:
      'The container is repeatable, up to 10. Counting several at once answers one row each plus the ' +
      'sum, and takes no --keyword; a filter then has to name created_at, updated_at or creator_id, ' +
      'because an api_code is a different field on every form.',
    options: [
      ...CONTAINER_LIST_OPTIONS,
      { name: '--keyword', type: 'string', placeholder: '<kw>', description: 'Search every searchable field at once' },
      ANALYSIS_VIEW_OPTION,
      FILTER_OPTION,
      FILTERS_OPTION
    ],
    request: (input) => {
      const { tokens } = resolveContainers(input.options);
      const keyword = input.options.keyword as string | undefined;
      if (tokens.length === 1) return analysis(input, COUNT, { filters: filters(input), keyword });
      if (input.options.view !== undefined) {
        throw new UsageError('--view belongs to one form or table, so it counts one container, not several');
      }
      if (keyword !== undefined) {
        throw new UsageError(
          '--keyword searches the fields of one form or table, so it counts one container, not several'
        );
      }
      return call('countEntriesAcrossForms', { query: { filters: filters(input), form_tokens: tokens } });
    },
    examples: [
      "jinshuju entry count --form Kp7mQ2 --filter 'field_3 gte 80'",
      'jinshuju entry count --form Kp7mQ2 --view aB3dE9',
      'jinshuju entry count --form Kp7mQ2 --form Vn4xR8 --form aB3dE9'
    ]
  },
  {
    path: ['entry', 'search'],
    summary: 'Search several forms for one keyword at once',
    description:
      'Answers, per form, how many entries matched and some of their serial numbers; values are ' +
      'never returned. Read what you need afterwards with `entry get` or `entry list --keyword`. ' +
      'A form that matched nothing is left out, so a token you named and cannot find was searched ' +
      'and matched nothing. A form that could not be searched is listed with a reason instead — ' +
      '"not searched" is not "no match". Name up to 10 containers, or name none and every form in ' +
      'reach is searched, narrowed by --scope-filter: the API searches as many as its time allows and ' +
      'this keeps calling it until all are done. If it still stops short, unsearched_count says how ' +
      'many forms were not searched (they may hold matches) and --next <next> carries on from there.',
    args: [{ name: 'keyword', required: true, description: 'The text to search for' }],
    options: [
      ...CONTAINER_LIST_OPTIONS,
      {
        name: '--scope-filter',
        type: 'string',
        repeatable: true,
        placeholder: "'<field> <op> [value]'",
        description:
          'Which forms to search, not which entries match. Takes form_name, created_at, ' +
          'last_entry_created_at, entries_count, folder_token. Empty forms are skipped unless you say otherwise'
      },
      {
        name: '--next',
        type: 'string',
        placeholder: '<next>',
        description: 'Carry on a search that stopped short, from the next it answered'
      },
      MINE_OPTION
    ],
    run: async (input, client) => {
      const { tokens } = namedContainers(input.options);
      if (input.options.mine) {
        refuseWithMine(input, ['table', 'scope_filter', 'next']);
        return client.request(
          call('searchMySubmittedEntries', {
            query: { keyword: input.args.keyword, form_tokens: tokens.length > 0 ? tokens : undefined }
          })
        );
      }
      if (tokens.length > 0 && input.options.next !== undefined) {
        throw new UsageError('--next carries on a search over every form in reach; it does not take --form or --table');
      }
      const scope = (input.options.scope_filter as string[] | undefined) ?? [];
      return searchAll(client, {
        keyword: input.args.keyword,
        form_tokens: tokens.length > 0 ? tokens : undefined,
        filters: scope.length > 0 ? JSON.stringify(scope.map(parseFilter)) : undefined,
        next: input.options.next as string | undefined
      });
    },
    examples: [
      'jinshuju entry search 某某公司',
      'jinshuju entry search 13800138000 --form Kp7mQ2 --form Vn4xR8',
      "jinshuju entry search 报修 --scope-filter 'entries_count gt 100'",
      'jinshuju entry search 某某公司 --mine'
    ]
  },
  {
    path: ['entry', 'stats'],
    summary: 'Count submissions per form over a date range',
    // Split, each bucket's forms are the answer; a table of bucket totals drops them.
    text: { essentialLists: ['data'] },
    description:
      'Not the question `entry count` answers. These are submissions as they happened: an import ' +
      'lands on the day it ran whatever dates its rows carry, and deletions are never subtracted, ' +
      'so this is how much arrived rather than how much is still there. A whole day is the ' +
      'smallest window; both ends are inclusive and days are cut in the reported time zone. For a ' +
      'day-by-day, weekly or monthly answer pass --by once rather than one call per period.',
    options: [
      { name: '--from', type: 'string', placeholder: '<YYYY-MM-DD>', description: 'First day to count, inclusive' },
      {
        name: '--to',
        type: 'string',
        placeholder: '<YYYY-MM-DD>',
        description: 'Last day to count, inclusive. Defaults to today'
      },
      {
        name: '--kind',
        type: 'string',
        choices: choices('getEntryStats', 'kind'),
        placeholder: '<kind>',
        description: 'Count only forms, or only tables'
      },
      {
        name: '--limit',
        type: 'integer',
        placeholder: '<n>',
        description: 'How many forms to list, most submissions first (default 100, or 10 per bucket with --by; max 100)'
      },
      {
        name: '--by',
        type: 'string',
        choices: choices('getEntryStats', 'by'),
        placeholder: '<unit>',
        description:
          'Also split the range into buckets: every one, empty ones with total 0, --limit per bucket. ' +
          'Weeks start on Monday; the first and last are clipped to the range. ' +
          'At most 92 days, 53 weeks or 24 months'
      }
    ],
    request: (input) =>
      call('getEntryStats', {
        query: {
          from: requiredOption(input, 'from'),
          to: input.options.to as string | undefined,
          kind: input.options.kind as string | undefined,
          limit: input.options.limit as number | undefined,
          by: input.options.by as string | undefined
        }
      }),
    examples: [
      'jinshuju entry stats --from 2026-09-01',
      'jinshuju entry stats --from 2026-09-01 --to 2026-09-07 --kind form --limit 10',
      'jinshuju entry stats --from 2026-09-28 --by day',
      'jinshuju entry stats --from 2026-01-01 --by month'
    ]
  },
  {
    path: ['entry', 'aggregate'],
    summary: 'Compute statistics over the entries matching a filter',
    description:
      'The response is as big as the metrics and groups asked for, never as big as the data. Which ' +
      "functions a field takes is the field's own answer: read analytics.agg_funcs from `form get`.",
    options: [
      ...CONTAINER_OPTIONS,
      {
        name: '--metric',
        type: 'string',
        repeatable: true,
        placeholder: '<func>:<field>',
        description: 'Statistic to compute, repeatable, 1 to 20. e.g. avg:field_3'
      },
      {
        name: '--by',
        type: 'string',
        repeatable: true,
        placeholder: `<field>[:${TIME_BUCKETS.join('|')}]`,
        description: 'Group by this field, repeatable, at most 2. A date field needs a bucket'
      },
      {
        name: '--limit',
        type: 'integer',
        placeholder: '<n>',
        description: 'How many groups, ranked by the first metric (default 20, max 200)'
      },
      ANALYSIS_VIEW_OPTION,
      FILTER_OPTION,
      FILTERS_OPTION
    ],
    request: (input) => {
      const metrics = (input.options.metric as string[] | undefined) ?? [];
      if (metrics.length === 0) throw new UsageError('--metric <func>:<field> is required, up to 20');
      const dimensions = (input.options.by as string[] | undefined) ?? [];
      return analysis(input, AGGREGATE, {
        metrics: JSON.stringify(metrics.map(parseMetric)),
        dimensions: dimensions.length > 0 ? JSON.stringify(dimensions.map(parseDimension)) : undefined,
        limit: input.options.limit as number | undefined,
        filters: filters(input)
      });
    },
    render: aggregateTable,
    examples: [
      'jinshuju entry aggregate --form Kp7mQ2 --metric avg:field_3',
      'jinshuju entry aggregate --form Kp7mQ2 --metric count:field_1 --by created_at:month',
      'jinshuju entry aggregate --form Kp7mQ2 --view aB3dE9 --metric sum:field_5',
      "jinshuju entry aggregate --form Kp7mQ2 --metric sum:field_5 --by field_7 --limit 5 --filter 'created_at within_last 30d'"
    ]
  },
  {
    path: ['entry', 'summary'],
    summary: 'Profile every analysable field at once',
    // The buckets are what a profile is; a table that drops them says nothing.
    text: { essentialLists: ['buckets'] },
    description:
      'One pass over the data describing each field in its own terms: choices by share, numbers by ' +
      'spread, dates by range. Submission metadata is left out — it describes the submitting, not the answer.',
    options: [
      ...CONTAINER_OPTIONS,
      {
        name: '--fields',
        type: 'list',
        placeholder: '<api-code,...>',
        description: 'Profile only these fields, at most 60'
      },
      { name: '--no-overview', type: 'boolean', description: 'Leave out the form-level totals' },
      ANALYSIS_VIEW_OPTION,
      FILTER_OPTION,
      FILTERS_OPTION
    ],
    request: (input) =>
      analysis(input, SUMMARY, {
        fields: list(input.options.fields),
        include_overview: input.options.no_overview ? false : undefined,
        filters: filters(input)
      }),
    examples: [
      'jinshuju entry summary --form Kp7mQ2',
      'jinshuju entry summary --form Kp7mQ2 --view aB3dE9',
      'jinshuju entry summary --form Kp7mQ2 --fields field_3,field_7 --no-overview'
    ]
  },
  {
    path: ['entry', 'create'],
    body: {
      cases: [
        { when: ['--batch'], target: { operation: 'createEntriesBatch', at: 'entries[]' } },
        { when: ['--table'], target: { operation: 'createTableEntry' } },
        { target: { operation: 'createEntry' } }
      ]
    },
    summary: 'Create entries',
    description:
      'The payload is keyed by field api_code, not by field label. --batch takes a list of them and ' +
      'writes them in one request, and answers without a `url` for each. ' +
      DETAIL_URL +
      ' ' +
      VALUE_SHAPES,
    options: [...CONTAINER_OPTIONS, JSON_OPTION, BATCH_OPTION, ATTACH_OPTION],
    run: async (input, client) => {
      const attached = attachments(input);
      const rows = batchRows(input);
      if (attached.length === 0) {
        if (rows) return client.request(batch(input, 'createEntriesBatch', rows));
        return client.request(onContainer(input, 'createEntry', 'createTableEntry', { body: payload(input) }));
      }
      if (rows !== undefined) throw new UsageError('--attach cannot be combined with --batch');

      const body = await withUploads(input, client, attached);
      return await client.request(onContainer(input, 'createEntry', 'createTableEntry', { body }));
    },
    examples: [
      'jinshuju entry create --form Kp7mQ2 --json \'{"field_1":"张三"}\'',
      'jinshuju entry create --form Kp7mQ2 --json @entry.json --attach field_5=./id-card.jpg',
      'jinshuju entry create --form Kp7mQ2 --json \'{"field_2":[{"field_1":"高铁票"}]}\' --attach field_2.0.field_2=./invoice.pdf',
      'jinshuju entry create --form Kp7mQ2 --batch @entries.json'
    ]
  },
  {
    path: ['entry', 'update'],
    body: {
      cases: [
        { when: ['--batch'], target: { operation: 'patchEntriesBatch', at: 'entries[]' } },
        { when: ['--table', '--replace'], target: { operation: 'replaceTableEntry' } },
        { when: ['--replace'], target: { operation: 'replaceEntry' } },
        { when: ['--table'], target: { operation: 'updateTableEntry' } },
        { target: { operation: 'updateEntry' } }
      ]
    },
    summary: 'Update entries',
    description:
      'The payload merges onto the entry, leaving the fields it does not name alone; --replace ' +
      'writes the entry as given, clearing the rest. --batch takes [{serial_number, entry}] and ' +
      'always merges. ' +
      DETAIL_URL +
      ' ' +
      VALUE_SHAPES,
    args: [
      {
        name: 'serial',
        required: false,
        description: 'Entry serial number; leave out with --batch',
        flags: SERIAL_FLAGS
      }
    ],
    options: [
      ...CONTAINER_OPTIONS,
      JSON_OPTION,
      BATCH_OPTION,
      ATTACH_OPTION,
      {
        name: '--replace',
        type: 'boolean',
        description: 'Write the entry as given, clearing fields the payload leaves out'
      }
    ],
    // An attachment could only be added while creating the entry, so an entry
    // that arrived without one had no way to gain one. The upload happens first
    // and its id joins the patch, exactly as it does on create.
    run: async (input, client) => {
      const rows = batchRows(input);
      const attached = attachments(input);
      if (rows) {
        if (input.args.serial) throw new UsageError('--batch carries its own serial numbers, so <serial> is not taken');
        if (input.options.replace) throw new UsageError('--replace cannot be combined with --batch');
        if (attached.length > 0) throw new UsageError('--attach cannot be combined with --batch');
        return client.request(batch(input, 'patchEntriesBatch', rows));
      }
      if (!input.args.serial) {
        throw new UsageError(
          attached.length > 0
            ? '<serial> is required to attach a file to an entry'
            : '<serial> is required, or pass --batch'
        );
      }
      const body = attached.length > 0 ? await withUploads(input, client, attached) : payload(input);
      const path = { serial_number: input.args.serial };
      return client.request(
        input.options.replace
          ? onContainer(input, 'replaceEntry', 'replaceTableEntry', { path, body })
          : onContainer(input, 'updateEntry', 'updateTableEntry', { path, body })
      );
    },
    examples: [
      'jinshuju entry update --form Kp7mQ2 12 --json \'{"field_1":"李四"}\'',
      'jinshuju entry update --form Kp7mQ2 --batch @rows.json'
    ]
  },
  {
    path: ['entry', 'import'],
    summary: 'Import a spreadsheet into a form or table',
    description:
      'Two requests underneath: the file goes up, then the mapping says which column feeds which ' +
      'field. Everything knowable up front — the file, the size your plan allows, the header row, ' +
      'the mapping — is checked before any row is written, so a refused import has changed nothing ' +
      "and the message names the sheet's real layout. Once accepted the rows are written in the " +
      'background: the answer means started, not finished.',
    args: [{ name: 'file', required: true, description: 'Path to an .xlsx, .xls or .csv file' }],
    options: [
      ...CONTAINER_OPTIONS,
      {
        name: '--map',
        type: 'string',
        repeatable: true,
        placeholder: '<api-code>=<column>',
        description: 'Which column feeds which field. A number is a column index, anything else a header label'
      },
      {
        name: '--header-row',
        type: 'integer',
        placeholder: '<n>',
        description: 'Which row holds the headers, when it is not the first'
      },
      {
        name: '--unique',
        type: 'string',
        placeholder: '<api-code>',
        description: 'Treat this field as the key: a row matching an existing one updates it'
      },
      {
        name: '--wait',
        type: 'boolean',
        description: 'Wait for the rows to be written and report what the import did, failing if it failed'
      }
    ],
    run: async (input, client) => {
      const { token } = resolveContainer(input.options);
      const mappings = (input.options.map as string[] | undefined) ?? [];
      if (mappings.length === 0) throw new UsageError('--map <api-code>=<column> is required, at least once');

      const watching = progress();
      try {
        watching.step(`uploading ${basename(input.args.file as string)}…`);
        const uploaded = await client.request<{ id: string }>(
          upload('uploadImportFile', { form_token: token }, input.args.file as string)
        );

        watching.step('starting the import…');
        const started = await client.request<ImportJob>(
          call('createEntryImport', {
            path: { form_token: token },
            body: given({
              attachment_id: uploaded.id,
              columns: mappings.map(parseColumnMapping),
              header_row_index: input.options.header_row,
              unique_field_code: input.options.unique
            })
          })
        );
        if (!input.options.wait) return started;

        return await awaitImport(client, token, started.job_id, watching);
      } finally {
        watching.done();
      }
    },
    examples: [
      'jinshuju entry import --form Kp7mQ2 ./报名.xlsx --map field_1=姓名 --map field_2=手机号',
      'jinshuju entry import --form Kp7mQ2 ./报名.xlsx --map field_1=姓名 --wait',
      'jinshuju entry import --table Vn4xR8 ./rows.csv --map field_1=1 --map field_2=2 --header-row 2'
    ]
  },
  {
    path: ['entry', 'import-status'],
    summary: 'Show what an import did, or how far it has got',
    description:
      'The id `entry import` answered with. A finished import reports how many rows it wrote, ' +
      'skipped and rejected; one still running reports how far it has got.',
    args: [{ name: 'job', required: true, description: 'Job id from `entry import`' }],
    options: [...CONTAINER_OPTIONS],
    request: (input) => {
      const { token } = resolveContainer(input.options);
      return call('getEntryImport', { path: { form_token: token, id: input.args.job } });
    },
    examples: ['jinshuju entry import-status --form Kp7mQ2 6ab12edb3134316548d106a9']
  },
  {
    path: ['entry', 'delete'],
    summary: 'Delete one entry',
    args: [{ name: 'serial', required: true, description: 'Entry serial number', flags: SERIAL_FLAGS }],
    options: [...CONTAINER_OPTIONS, YES_OPTION],
    request: (input) => {
      confirmed(input, `Deleting entry ${input.args.serial}`);
      return onContainer(input, 'deleteEntry', 'deleteTableEntry', { path: { serial_number: input.args.serial } });
    },
    examples: ['jinshuju entry delete --form Kp7mQ2 12 --yes']
  },
  {
    path: ['entry', 'get'],
    summary: 'Show one entry',
    description: DETAIL_URL,
    args: [{ name: 'serial', required: true, description: 'Entry serial number', flags: SERIAL_FLAGS }],
    options: [
      ...CONTAINER_OPTIONS,
      { name: '--fields', type: 'list', placeholder: '<api-code,...>', description: 'Return only these fields' },
      LABELS_OPTION
    ],
    request: (input) =>
      onContainer(input, 'getEntry', 'getTableEntry', {
        path: { serial_number: input.args.serial },
        query: { fields: list(input.options.fields), include_labels: labels(input) }
      })
  },
  {
    path: ['entry', 'state-flow', 'get'],
    summary: "Show an entry's state in a flow, and the events it can take now",
    description:
      "red_envelope_audit_state is the review of an entry's red envelope, reservation_status its " +
      "reservation, and wheel_fortune_prize_audit_state the lucky wheel's winners, each with the id " +
      '`entry state-flow trigger --target` takes. Forms only; takes the form creator, admin or data maintainer role.',
    args: [{ name: 'serial', required: true, description: 'Entry serial number', flags: SERIAL_FLAGS }],
    options: [FORM_OPTION, STATE_FLOW_OPTION],
    request: (input) => call('getEntryStateFlow', { path: stateFlowPath(input) }),
    examples: [
      'jinshuju entry state-flow get --form Kp7mQ2 12 --flow red_envelope_audit_state',
      'jinshuju entry state-flow get --form Kp7mQ2 12 --flow wheel_fortune_prize_audit_state'
    ]
  },
  {
    path: ['entry', 'state-flow', 'trigger'],
    summary: 'Approve a red envelope, cancel a reservation or redeem a prize',
    description:
      'The event must be one `entry state-flow get` lists on the target now, and answers with the flow ' +
      "afterwards. None can be undone: reda_confirm pays the red envelope out of the form's balance " +
      'and reda_refuse rejects it, cancel_all frees the reserved slots without refunding a paid entry, ' +
      'winner_confirm redeems a winner, and delete_winner removes one for good: its prize and voucher ' +
      'code do not go back to the pool. A winner is named by --target.',
    args: [{ name: 'serial', required: true, description: 'Entry serial number', flags: SERIAL_FLAGS }],
    options: [
      FORM_OPTION,
      STATE_FLOW_OPTION,
      {
        name: '--event',
        type: 'string',
        choices: STATE_FLOW_EVENTS,
        placeholder: '<event>',
        description: STATE_FLOW_EVENTS ? `Event to trigger: ${STATE_FLOW_EVENTS.join(', ')}` : 'Event to trigger'
      },
      {
        name: '--target',
        type: 'string',
        placeholder: '<id>',
        description: 'Winner id, from `entry state-flow get`; wheel_fortune_prize_audit_state only'
      },
      TRIGGER_OPTION
    ],
    request: (input) => {
      const path = stateFlowPath(input);
      const event = requiredOption(input, 'event');
      confirmed(input, `Triggering ${event} on entry ${input.args.serial}`);
      return call('updateEntryStateFlow', {
        path,
        body: given({ event, target_id: input.options.target as string | undefined })
      });
    },
    examples: [
      'jinshuju entry state-flow trigger --form Kp7mQ2 12 --flow red_envelope_audit_state --event reda_confirm --yes',
      'jinshuju entry state-flow trigger --form Kp7mQ2 12 --flow reservation_status --event cancel_all --yes',
      'jinshuju entry state-flow trigger --form Kp7mQ2 12 --flow wheel_fortune_prize_audit_state --event winner_confirm --target 6af1381d114fae12e40e44eb --yes'
    ]
  }
];
