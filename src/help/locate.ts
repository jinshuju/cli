import { NotFoundError, UsageError } from '../errors.js';
import { operation, type PayloadTarget } from '../spec.js';
import type { OpenApiDocument, SpecSource } from '../spec-live.js';
import { editDistance, isRecord } from '../values.js';
import { describe, extraKeys, firstSentence, keysOf, minuteOf, type ParameterDoc } from './describe.js';
import { limitsOf, operationRules, rulesFor, rulesOf } from './rules.js';
import {
  fold,
  isBlank,
  isList,
  itemsOf,
  namedItems,
  operationIn,
  propertyOf,
  rootSchema,
  siblingNames,
  stepsOf,
  type Folded,
  type Node
} from './walk.js';

/**
 * One key of a payload, found in the openapi.yaml the API serves and described:
 * its type, the values it takes, the description goldendata wrote for it, the
 * rules of the schema it belongs to, and one level of the keys under it.
 */

interface LocateOptions {
  readonly command: string;
  /** The line that asks again for the same payload, when that takes more than the command: `… entry update --batch`. */
  readonly ask?: string;
  readonly source: SpecSource;
  readonly staleSince?: number;
  /** Keys the command sends to another operation instead: `evaluation_setting` on form edit. */
  readonly keys?: Readonly<Record<string, PayloadTarget['operation']>>;
  /** The command takes positional arguments, so a word after --help may have been meant as one. */
  readonly takesArguments?: boolean;
  /** The schemas a list's items take, by the list's path, where openapi.yaml names them only in prose. */
  readonly items?: Readonly<Record<string, readonly string[]>>;
  /** Payload keys the command fills from an argument or a flag, by path: `api_code` from `argument <api-code>`. */
  readonly given?: Readonly<Record<string, string>>;
}

export function locate(
  document: OpenApiDocument,
  target: PayloadTarget,
  path: string,
  options: LocateOptions
): ParameterDoc {
  const ask = options.ask ?? options.command;
  const steps = stepsOf(path);
  const first = steps[0];
  const sentTo = first && !first.items && Object.hasOwn(options.keys ?? {}, first.name) && options.keys?.[first.name];
  const effective: PayloadTarget = sentTo ? { operation: sentTo } : target;
  const walked = sentTo ? steps.slice(1) : steps;

  const gone = (part?: string) => noLongerThere(effective.operation, part, sentTo ? first.name : undefined, options);
  const found = operationIn(document, effective.operation, operation(effective.operation));
  if (!found) throw gone();
  const root = rootSchema(document, found.operation, effective);
  if (!root) {
    throw gone(effective.param ?? 'a JSON body');
  }

  const prefix = effective.at ? stepsOf(effective.at) : [];
  let current: Node = root;
  let container: Folded | undefined;
  let requiredHere: boolean | undefined;
  let additional = false;
  const trail: string[] = [];
  const prefixTrail: string[] = [];
  // The items a command names stand in where the spec types none.
  const itemsAt = (list: Node, at: readonly string[]) => {
    const items = itemsOf(document, list);
    if (items && !isBlank(fold(document, items).schema)) return items;
    return (isList(document, list) ? namedItems(document, options.items?.[at.join('.')]) : undefined) ?? items;
  };

  for (const [index, step] of [...prefix, ...walked].entries()) {
    const own = index >= prefix.length;
    const here = own ? trail : prefixTrail;
    const folded = fold(document, current);
    if (step.name !== '') {
      const property = propertyOf(document, folded, step.name);
      if (!property) {
        if (!own) throw gone(effective.at);
        throw notFound(document, folded, step.name, trail, path, options);
      }
      container = folded;
      requiredHere = property.required;
      additional = property.additional;
      current = property.schema;
      here.push(step.name);
    }
    if (step.items) {
      const list = fold(document, current).schema;
      const items = itemsAt(list, here);
      if (!items) {
        if (!own) throw gone(effective.at);
        const name = trail.join('.') || 'The payload';
        if (!isList(document, list)) throw new UsageError(`${name} is not a list, so it takes no []`);
        const said = firstSentence(list.description);
        throw new UsageError(
          `${name} is a list openapi.yaml gives no item schema for here${said ? `: ${said}` : ''}. ` +
            `\`${ask} --help ${name}\` shows what it says about it.`
        );
      }
      current = items;
      requiredHere = undefined;
      additional = false;
      here[Math.max(here.length - 1, 0)] = `${here[here.length - 1] ?? ''}[]`;
    }
  }

  const reached = fold(document, current);
  const items = isRecord(reached.schema.properties) ? undefined : itemsAt(reached.schema, trail);
  // A list the command names the items of is described as if the spec had.
  const final =
    items && !itemsOf(document, reached.schema)
      ? { names: reached.names, schema: { ...reached.schema, items } }
      : reached;
  const shown = path === '' ? '.' : path;

  // An entry's key is a field's api_code, never one the command fills.
  const given = sentTo || additional ? {} : (options.given ?? {});
  const at = trail.join('.');
  const schema = describe(document, final, requiredHere, additional);
  if (Object.hasOwn(given, at)) schema.given_by = given[at];
  const under = items ? `${shown === '.' ? '' : shown}[].` : shown === '.' ? '' : `${shown}.`;
  return {
    command: options.command,
    ask,
    operation: effective.operation,
    method: found.method.toUpperCase(),
    route: found.route,
    path: shown,
    source: options.source,
    ...(options.staleSince === undefined ? {} : { staleSince: options.staleSince }),
    schema,
    ...rulesFor(
      [
        ...operationRules(found.operation, walked, limitsOf(document, root, prefix)),
        ...rulesOf(walked.length > 0 || effective.at ? container : undefined, final)
      ],
      steps,
      shown,
      ask
    ),
    keys: [
      ...keysOf(document, items ? fold(document, items).schema : final.schema, given, under),
      ...extraKeys(sentTo || steps.length > 0 ? undefined : options.keys)
    ],
    childPath: `${under}<key>`
  };
}

/**
 * The API moved on and this CLI did not: the operation a command sends to, or
 * the part of it the command writes into, is not in the spec the API serves.
 * The bundled copy still describes it, but what it describes cannot be sent, so
 * it is not offered. Missing from the bundled copy itself, it is this CLI that
 * is wrong, and nothing is known of the API.
 */
function noLongerThere(
  id: PayloadTarget['operation'],
  part: string | undefined,
  key: string | undefined,
  options: LocateOptions
): Error {
  const { method, path } = operation(id);
  const what = part ? `${part} in ${id} (${method} ${path})` : `${id} (${method} ${path})`;
  if (options.source.startsWith('bundled@'))
    return new Error(`The openapi.yaml bundled with this CLI does not have ${what}, a fault in the CLI itself.`);
  const command = `\`${options.ask ?? options.command}\``;
  const seen = options.staleSince === undefined ? '' : `, as last checked ${minuteOf(options.staleSince)}`;
  return new NotFoundError(
    `The API no longer has ${what}${seen}. ` +
      (key
        ? `${command} sends ${key} there, so ${key} cannot be set for now. `
        : `${command} sends its JSON there, so the command cannot be used for now. `) +
      'A newer version of the CLI may support it.'
  );
}

/**
 * Why a key may exist all the same: the spec it was looked for in is a copy
 * the API could not be asked about. Nothing for the API's own, or a cache of it
 * still in its time.
 */
function doubtOf({ source, staleSince }: LocateOptions): string[] {
  const missed = "because the API's openapi.yaml was unreachable; the key may have been added since.";
  if (staleSince !== undefined)
    return [`This was looked up in a cached copy last checked ${minuteOf(staleSince)}, ${missed}`];
  if (!source.startsWith('bundled@')) return [];
  return [`This was looked up in the bundled copy from ${source.slice('bundled@'.length)}, ${missed}`];
}

function notFound(
  document: OpenApiDocument,
  folded: Folded,
  name: string,
  trail: readonly string[],
  path: string,
  options: LocateOptions
): UsageError {
  const ask = options.ask ?? options.command;
  const where = trail.length > 0 ? trail.join('.') : 'the payload';
  const nearest = siblingNames(document, folded)
    .map((candidate) => ({ candidate, distance: editDistance(name, candidate) }))
    .sort((a, b) => a.distance - b.distance || a.candidate.localeCompare(b.candidate))
    .slice(0, 5)
    .map(({ candidate }) => (trail.length > 0 ? `${trail.join('.')}.${candidate}` : candidate));
  const lines = [`${where} has no key ${JSON.stringify(name)}.`, ...doubtOf(options)];
  if (nearest.length > 0) lines.push(`Nearest: ${nearest.join(', ')}.`);
  if (options.takesArguments && trail.length === 0 && !path.includes('.')) {
    lines.push(
      `Only the word right after --help is read as a payload key. Did you mean \`${options.command} ${path} --help\`?`
    );
  }
  lines.push(`\`${ask} --help .\` lists the payload's keys.`);
  return new UsageError(lines.join(' '));
}
