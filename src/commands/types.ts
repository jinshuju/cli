import type { HttpClient, HttpRequest } from '../http.js';
import type { OptionSpec } from '../options.js';
import type { TextHints } from '../render.js';
import type { OperationId, PayloadTarget } from '../spec.js';

/**
 * The payload a command takes, by the flags it was given. The cases are tried
 * in order and the first whose `when` flags are all on the line wins; the last
 * has no `when` and is what the command sends otherwise.
 */
export interface CommandBody {
  readonly cases: readonly { readonly when?: readonly string[]; readonly target: PayloadTarget }[];
  /**
   * The target an argument picks, where no flag can say: a fill link's own path
   * (`/f`, `/v`, `/pf`). The command's request must pick with the same function.
   * Undefined when the arguments do not tell, and the cases decide.
   */
  readonly pick?: (args: Readonly<Record<string, string | undefined>>) => PayloadTarget | undefined;
  /** Keys the command takes out of the payload and sends to an operation of their own. */
  readonly keys?: Readonly<Record<string, OperationId>>;
  /**
   * The schemas a list's items take, by the list's path, where openapi.yaml
   * names them only in prose (`fields` on form create). The spec's own `items`
   * win once it has them. A list the target itself writes into (`at`) goes by
   * its path there: `pseudo_forms`.
   */
  readonly items?: Readonly<Record<string, readonly string[]>>;
  /**
   * What fills a payload key when it is not JSON, by the key's path: `flag
   * --form`, `argument <api-code>`. An argument or flag named like a top-level
   * key needs no entry, unless the name is a coincidence.
   */
  readonly given?: Readonly<Record<string, string>>;
}

export interface ArgSpec {
  readonly name: string;
  readonly required: boolean;
  /** Takes the rest of the words; only the last argument may. */
  readonly variadic?: boolean;
  readonly description: string;
  /** Flags that may carry it instead, for the spellings a caller reaches for first. */
  readonly flags?: readonly string[];
}

/** How a listing returns its next page, which is what `--all` follows. */
export interface Pagination {
  readonly items: string;
  readonly cursor: string;
  /**
   * Keys of a page that count the whole listing rather than the page, so the
   * listing `--all` reads still answers them as the first page did.
   */
  readonly totals?: readonly string[];
}

export interface CommandInput {
  readonly args: Record<string, string>;
  /** The values of a variadic argument, in the order given. */
  readonly rest: readonly string[];
  readonly options: Record<string, unknown>;
}

export interface Command {
  /** The words that select it: `['entry', 'list']`. */
  readonly path: readonly string[];
  /** One line, shown under its resource in the root help. */
  readonly summary: string;
  readonly description?: string;
  readonly args?: readonly ArgSpec[];
  readonly options?: readonly OptionSpec[];
  /**
   * What `--json` expects, shown in help. A flag named `<json>` says nothing
   * about what goes in the file, and a caller with nothing to copy from cannot
   * guess it — so the commands that take a payload show one.
   */
  readonly payload?: readonly string[];
  /**
   * Where `--json` (or `--batch`) goes, for `--help <key>` and the payload keys
   * in help. Every command that takes JSON declares it; nothing else reads it.
   */
  readonly body?: CommandBody;
  readonly examples?: readonly string[];
  /** The one request the command is. Most commands are this and nothing else. */
  readonly request?: (input: CommandInput) => HttpRequest;
  /**
   * For the commands a single request cannot express, or that have to decide
   * how many they are: uploading a file and then acting on it. It gets the
   * client and returns whatever should be printed. A command has one of
   * `request` and `run`, never both.
   */
  readonly run?: (input: CommandInput, client: HttpClient) => Promise<unknown>;
  readonly paginate?: Pagination;
  /**
   * Reshapes each row of a listing, on every page `--all` reads as on the one a
   * plain call answers. `select` sees one response and so cannot reach the rows
   * of a listing read page by page; this is for a narrowing the API could not
   * do itself, which has to hold however the listing was read.
   */
  readonly row?: (row: unknown, input: CommandInput) => unknown;
  /**
   * Narrows the response to what the command is about. `field list` asks for a
   * form because that is where fields live, but a caller asked for the fields.
   * It gets the input too, because what a write touched is known from what was
   * sent: a field patch answers with the whole form, and only the caller's
   * api_code says which row of it the caller meant.
   */
  readonly select?: (body: unknown, input: CommandInput) => unknown;
  /**
   * Reshapes the response for reading, and only for reading: `--output json`
   * answers what the API answered. A command needs this when its payload is
   * built for indexing rather than for looking at, and no generic renderer
   * could know how to put it back together.
   */
  readonly render?: (body: unknown) => unknown;
  /**
   * What the text renderer cannot read off the payload: the key holding the
   * listing when it is not `data` or the paginated one, the lists inside a row
   * that are the answer rather than detail, and the columns no row goes without.
   */
  readonly text?: TextHints;
}

export interface Resource {
  readonly name: string;
  readonly summary: string;
  /**
   * Shown under the resource's verbs. For what a caller will look for here and
   * not find: a missing verb is indistinguishable from a verb named something
   * else unless the help says which it is.
   */
  readonly note?: string;
}
