import { UsageError } from '../errors.js';
import { editDistance } from '../help.js';
import type { OutputFormat } from '../options.js';
import type { OpenApiDocument, SpecSource } from '../spec-live.js';
import { isRecord } from '../values.js';

/**
 * One key of a payload, read off the openapi.yaml the API serves: its type,
 * the values it takes, the description goldendata wrote for it, the rules of
 * the schema it belongs to, and one level of the keys under it.
 *
 * This walks the whole document, descriptions and all, rather than the
 * generated table src/spec.ts walks, which keeps only constraints. The path is
 * written as src/spec.ts writes one: properties joined by dots, `[]` stepping
 * into a list's items (`fields[].choices`), and `.` alone for the payload as a
 * whole.
 *
 * Nothing is expanded past one level, and a `$ref` that points back at a schema
 * already on the way is followed no further, so a recursive schema stops.
 */

/**
 * The operation a command declares, or where in it the command puts its JSON
 * (`at`), is not in this document: the spec is not the one the command was
 * written against. Not the caller's mistake, so not a UsageError.
 */
export class SpecMismatchError extends Error {}

/** Where the JSON a command takes goes: an operation's body, or the document one of its query parameters carries. */
export interface DocTarget {
  readonly operation: string;
  /** A query parameter carrying the JSON as a document (`checks=[…]`), instead of the body. */
  readonly param?: string;
  /** Where in it the command puts what it was given: `field_rules`, `fields.add[]`, `entries[]`. */
  readonly at?: string;
}

export interface KeyLine {
  readonly name: string;
  readonly type: string;
  readonly required?: boolean;
  readonly enum?: readonly unknown[];
  readonly summary?: string;
}

export interface ParameterDoc {
  readonly command: string;
  readonly operation: string;
  readonly method: string;
  readonly route: string;
  readonly path: string;
  readonly source: SpecSource;
  /** Said under the source: why the answer is not from the spec the API serves. */
  readonly note?: string;
  /** The bundled copy was asked for (--offline), not fallen back to. */
  readonly offline?: boolean;
  readonly schema: Record<string, unknown>;
  readonly rules: readonly { readonly schema: string; readonly description: string }[];
  /**
   * Set when the rules of the schema a nested key belongs to were left out,
   * none of them naming it: the help that shows them all.
   */
  readonly parentRules?: string;
  readonly keys: readonly KeyLine[];
  /** How a key under this one is written: `setting.<key>`. */
  readonly childPath: string;
}

/** jiri's bash keeps the last 16KB of what a command prints; an answer must fit in it whole. */
export const MAX_OUTPUT_BYTES = 16 * 1024;

type Node = Record<string, unknown>;

/** A schema with its `$ref`s followed and its `allOf` parts folded in, and the names it was reached by. */
interface Folded {
  readonly schema: Node;
  readonly names: readonly string[];
}

const SCHEMA_REF = '#/components/schemas/';

export interface LocateOptions {
  readonly command: string;
  readonly source: SpecSource;
  readonly note?: string;
  readonly offline?: boolean;
  /** Keys the command sends to another operation instead: `exam_setting` on form edit. */
  readonly keys?: Readonly<Record<string, string>>;
  /** The command takes positional arguments, so a word after --help may have been meant as one. */
  readonly takesArguments?: boolean;
}

export function locate(
  document: OpenApiDocument,
  target: DocTarget,
  path: string,
  options: LocateOptions
): ParameterDoc {
  const steps = stepsOf(path);
  const first = steps[0];
  const elsewhere = first && !first.items && options.keys && Object.hasOwn(options.keys, first.name);
  const effective: DocTarget = elsewhere ? { operation: options.keys?.[first.name] as string } : target;
  const walked = elsewhere ? steps.slice(1) : steps;

  const found = operationIn(document, effective.operation);
  const root = rootSchema(document, found.operation, effective);
  if (!root) {
    throw new SpecMismatchError(`${effective.operation} in openapi.yaml takes no JSON ${effective.param ?? 'body'}`);
  }

  const prefix = effective.at ? stepsOf(effective.at) : [];
  let current: Node = root;
  let container: Folded | undefined;
  let requiredHere: boolean | undefined;
  let additional = false;
  const trail: string[] = [];

  for (const [index, step] of [...prefix, ...walked].entries()) {
    const own = index >= prefix.length;
    const folded = fold(document, current);
    if (step.name !== '') {
      const property = propertyOf(document, folded, step.name);
      if (!property) {
        if (!own) throw new SpecMismatchError(`${effective.operation} has no ${effective.at} in openapi.yaml`);
        throw notFound(document, folded, step.name, trail, path, options);
      }
      container = folded;
      requiredHere = property.required;
      additional = property.additional;
      current = property.schema;
      if (own) trail.push(step.name);
    }
    if (step.items) {
      const list = fold(document, current).schema;
      const items = list.items;
      if (!isRecord(items)) {
        if (!own) throw new SpecMismatchError(`${effective.operation} ${effective.at} is not a list in openapi.yaml`);
        const name = trail.join('.') || 'The payload';
        const isList = list.type === 'array' || (Array.isArray(list.type) && list.type.includes('array'));
        if (!isList) throw new UsageError(`${name} is not a list, so it takes no []`);
        const said = firstSentence(list.description);
        throw new UsageError(
          `${name} is a list openapi.yaml gives no item schema for here${said ? `: ${said}` : ''}. ` +
            `\`${options.command} --help ${name}\` shows what it says about it.`
        );
      }
      current = items;
      requiredHere = undefined;
      additional = false;
      if (own) trail[trail.length - 1] = `${trail[trail.length - 1] ?? ''}[]`;
    }
  }

  const final = fold(document, current);
  const shown = path === '.' || path === '' ? '.' : path;
  const extra = elsewhere || steps.length > 0 ? undefined : options.keys;
  return {
    command: options.command,
    operation: effective.operation,
    method: found.method.toUpperCase(),
    route: found.route,
    path: shown,
    source: options.source,
    ...(options.note ? { note: options.note } : {}),
    ...(options.offline ? { offline: true } : {}),
    schema: describe(document, final, requiredHere, additional),
    ...rulesFor(
      rulesOf(walked.length === 0 && !effective.at ? found.operation : undefined, container, final),
      steps,
      shown,
      options.command
    ),
    keys: [...keysOf(document, final), ...extraKeys(extra)],
    childPath: shown === '.' ? '<key>' : `${shown}.<key>`
  };
}

interface Step {
  readonly name: string;
  readonly items: boolean;
}

function stepsOf(path: string): Step[] {
  if (path === '.' || path === '') return [];
  return path.split('.').map((part) => {
    const items = part.endsWith('[]');
    return { name: items ? part.slice(0, -2) : part, items };
  });
}

// --- finding things in the document ----------------------------------------------

interface FoundOperation {
  readonly operation: Node;
  readonly method: string;
  readonly route: string;
}

function operationIn(document: OpenApiDocument, id: string): FoundOperation {
  for (const [route, item] of Object.entries(document.paths)) {
    if (!isRecord(item)) continue;
    for (const [method, operation] of Object.entries(item)) {
      if (isRecord(operation) && operation.operationId === id) return { operation, method, route };
    }
  }
  throw new SpecMismatchError(`The openapi.yaml in use has no operation ${id}`);
}

function rootSchema(document: OpenApiDocument, operation: Node, target: DocTarget): Node | undefined {
  if (target.param !== undefined) {
    const params = Array.isArray(operation.parameters) ? operation.parameters : [];
    for (const raw of params) {
      const param = isRecord(raw) ? deref(document, raw) : undefined;
      if (!param || param.name !== target.param) continue;
      const content = isRecord(param.content) ? param.content['application/json'] : undefined;
      const schema = isRecord(content) ? content.schema : param.schema;
      return isRecord(schema) ? schema : undefined;
    }
    return undefined;
  }
  const body = isRecord(operation.requestBody) ? deref(document, operation.requestBody) : undefined;
  const content = body && isRecord(body.content) ? body.content['application/json'] : undefined;
  return isRecord(content) && isRecord(content.schema) ? content.schema : undefined;
}

/** A `$ref` inside the document, followed once. */
function deref(document: OpenApiDocument, node: Node): Node | undefined {
  if (typeof node.$ref !== 'string') return node;
  if (!node.$ref.startsWith('#/')) return undefined;
  let here: unknown = document;
  for (const part of node.$ref.slice(2).split('/')) {
    const key = part.replace(/~1/g, '/').replace(/~0/g, '~');
    if (!isRecord(here) || !Object.hasOwn(here, key)) return undefined;
    here = here[key];
  }
  return isRecord(here) ? here : undefined;
}

function refName(ref: unknown): string | undefined {
  return typeof ref === 'string' && ref.startsWith(SCHEMA_REF) ? ref.slice(SCHEMA_REF.length) : undefined;
}

/**
 * The schema as one object: `$ref`s followed, `allOf` parts merged in. A
 * schema already on the way is not entered again, which is what stops a
 * recursive one.
 */
function fold(document: OpenApiDocument, node: Node, seen: Set<Node> = new Set()): Folded {
  const names: string[] = [];
  let here: Node | undefined = node;
  while (here && typeof here.$ref === 'string') {
    if (seen.has(here)) return { schema: {}, names };
    seen.add(here);
    const name = refName(here.$ref);
    if (name) names.push(name);
    here = deref(document, here);
  }
  if (!here || seen.has(here)) return { schema: {}, names };
  seen.add(here);
  const parts = Array.isArray(here.allOf) ? here.allOf.filter(isRecord) : [];
  if (parts.length === 0) return { schema: here, names };

  const merged: Node = { ...here };
  delete merged.allOf;
  const properties: Node = isRecord(here.properties) ? { ...here.properties } : {};
  const required = new Set(Array.isArray(here.required) ? here.required : []);
  for (const part of parts) {
    const inner = fold(document, part, seen);
    for (const [key, value] of Object.entries(inner.schema)) {
      if (key === 'properties' && isRecord(value)) {
        for (const [name, schema] of Object.entries(value))
          if (!Object.hasOwn(properties, name)) properties[name] = schema;
      } else if (key === 'required' && Array.isArray(value)) {
        for (const name of value) required.add(name);
      } else if (!Object.hasOwn(merged, key)) {
        merged[key] = value;
      }
    }
    if (names.length === 0) names.push(...inner.names);
  }
  if (Object.keys(properties).length > 0) merged.properties = properties;
  if (required.size > 0) merged.required = [...required];
  return { schema: merged, names };
}

interface Property {
  readonly schema: Node;
  readonly required: boolean;
  /** Reached through additionalProperties: any key is taken here. */
  readonly additional: boolean;
}

/**
 * What a walk through the shapes of a schema has been through, kept apart:
 * the schemas it read (as folded), and the branches it took (as written in
 * the document). One set for both would stop at every branch written out in
 * place, which folds to itself. A branch is a node of the document, the same
 * object each time it is reached, so a `$ref` that leads back is taken once
 * and the walk ends, even through an `allOf` that folds anew each time.
 */
interface Visited {
  readonly schemas: Set<Node>;
  readonly branches: Set<Node>;
}

function visited(): Visited {
  return { schemas: new Set(), branches: new Set() };
}

/** A property as the object declares it, or as any of the shapes it may take (oneOf, anyOf) does. */
function propertyOf(
  document: OpenApiDocument,
  folded: Folded,
  name: string,
  seen: Visited = visited()
): Property | undefined {
  const schema = folded.schema;
  if (seen.schemas.has(schema)) return undefined;
  seen.schemas.add(schema);
  const properties = isRecord(schema.properties) ? schema.properties : {};
  if (Object.hasOwn(properties, name) && isRecord(properties[name])) {
    const required = Array.isArray(schema.required) && schema.required.includes(name);
    return { schema: properties[name] as Node, required, additional: false };
  }
  const shapes = variantsOf(schema).flatMap((variant) => {
    if (seen.branches.has(variant)) return [];
    seen.branches.add(variant);
    const found = propertyOf(document, fold(document, variant), name, seen);
    return found ? [found] : [];
  });
  const merged = mergeShapes(shapes.map((shape) => shape.schema));
  if (merged.length === 1 && shapes.length === 1) return shapes[0];
  if (merged.length === 1) return { schema: merged[0] as Node, required: false, additional: false };
  if (merged.length > 1) {
    const union: Node = { anyOf: merged };
    MERGED.add(union);
    return { schema: union, required: false, additional: false };
  }
  // An object open to any key (an entry, keyed by field api_code) takes this
  // one too: what it takes is what additionalProperties says.
  if (isOpen(schema)) {
    const open = schema.additionalProperties;
    return { schema: isRecord(open) ? open : {}, required: false, additional: true };
  }
  return undefined;
}

/** The unions this file made up, one key's schema from each shape that has it, as opposed to the spec's own. */
const MERGED = new WeakSet<Node>();

/**
 * The schemas a key has across shapes, as one flat list: a union made up
 * here for a nested shape is spread into it, and a schema written out the
 * same way twice (`answers` on a dozen question types) is kept once.
 */
function mergeShapes(schemas: readonly Node[]): Node[] {
  const out: Node[] = [];
  const seen = new Set<string>();
  for (const schema of schemas) {
    for (const one of MERGED.has(schema) ? variantsOf(schema) : [schema]) {
      const key = JSON.stringify(one);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(one);
    }
  }
  return out;
}

/**
 * Whether an object takes keys it does not list: it says so, or it lists none
 * and does not forbid them (`entry: {type: object}` on a fill, keyed by
 * api_code). An object that lists its keys and says nothing more is read as
 * taking those, so a misspelt one is caught.
 */
function isOpen(schema: Node): boolean {
  const open = schema.additionalProperties;
  if (open === true || isRecord(open)) return true;
  if (open === false) return false;
  const typed = schema.type === 'object' || (Array.isArray(schema.type) && schema.type.includes('object'));
  return typed && !isRecord(schema.properties) && variantsOf(schema).length === 0;
}

function variantsOf(schema: Node): Node[] {
  return [
    ...(Array.isArray(schema.oneOf) ? schema.oneOf : []),
    ...(Array.isArray(schema.anyOf) ? schema.anyOf : [])
  ].filter(isRecord);
}

/** The keys one level down, as their names: what a typo is compared against. */
function siblingNames(document: OpenApiDocument, folded: Folded, seen: Visited = visited()): string[] {
  if (seen.schemas.has(folded.schema)) return [];
  seen.schemas.add(folded.schema);
  const names = new Set(Object.keys(isRecord(folded.schema.properties) ? folded.schema.properties : {}));
  for (const variant of variantsOf(folded.schema)) {
    if (seen.branches.has(variant)) continue;
    seen.branches.add(variant);
    for (const name of siblingNames(document, fold(document, variant), seen)) names.add(name);
  }
  return [...names];
}

function notFound(
  document: OpenApiDocument,
  folded: Folded,
  name: string,
  trail: readonly string[],
  path: string,
  options: LocateOptions
): UsageError {
  const where = trail.length > 0 ? trail.join('.') : 'the payload';
  const nearest = siblingNames(document, folded)
    .map((candidate) => ({ candidate, distance: editDistance(name, candidate) }))
    .sort((a, b) => a.distance - b.distance || a.candidate.localeCompare(b.candidate))
    .slice(0, 5)
    .map(({ candidate }) => (trail.length > 0 ? `${trail.join('.')}.${candidate}` : candidate));
  const lines = [`${where} has no key ${JSON.stringify(name)}.`];
  if (nearest.length > 0) lines.push(`Nearest: ${nearest.join(', ')}.`);
  if (options.takesArguments && trail.length === 0 && !path.includes('.')) {
    lines.push(
      `Only the word right after --help is read as a payload key. Did you mean \`${options.command} ${path} --help\`?`
    );
  }
  lines.push(`\`${options.command} --help .\` lists the payload's keys.`);
  return new UsageError(lines.join(' '));
}

// --- describing it ----------------------------------------------------------------

const SCALAR_WORDS = [
  'const',
  'default',
  'format',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
  'minProperties',
  'maxProperties',
  'uniqueItems',
  'pattern',
  'deprecated',
  'nullable'
] as const;

function describe(document: OpenApiDocument, folded: Folded, required: boolean | undefined, additional: boolean) {
  const schema = folded.schema;
  const out: Record<string, unknown> = {};
  if (folded.names.length > 0) out.name = folded.names[folded.names.length - 1];
  out.type = typeOf(document, schema, folded.names);
  if (required !== undefined) out.required = required;
  if (Array.isArray(schema.enum)) out.enum = schema.enum;
  for (const word of SCALAR_WORDS) if (Object.hasOwn(schema, word)) out[word] = schema[word];
  if (typeof schema.description === 'string') out.description = schema.description;
  if (isRecord(schema.items)) out.items = typeOf(document, schema.items, []);
  const variants = variantsOf(schema);
  if (variants.length > 0) out.variants = variantLines(document, schema, variants);
  if (additional) {
    out.any_key =
      'This object takes any key, not a fixed list: an entry is keyed by field api_code. `jinshuju form get <form>` lists the api_codes.';
  } else if (isOpen(schema)) {
    out.any_key =
      'Takes keys beyond any listed here: an entry is keyed by field api_code. `jinshuju form get <form>` lists the api_codes.';
  }
  return out;
}

/**
 * One line per branch of a oneOf / anyOf. A branch that is a `$ref` is
 * named by its schema; one written out in place has no name, so it is
 * summed up instead (`array of AnswerInput`, `object: label, type, …`,
 * `string [a | b]`), with the first sentence of its description. A branch
 * that is itself a union lists its own branches, one level and no deeper.
 */
function variantLines(document: OpenApiDocument, schema: Node, variants: readonly Node[], depth = 0) {
  const discriminator = isRecord(schema.discriminator) ? schema.discriminator : undefined;
  const mapping = discriminator && isRecord(discriminator.mapping) ? discriminator.mapping : {};
  return variants.map((variant) => {
    const name = refName(variant.$ref);
    const tags = Object.entries(mapping)
      .filter(([, ref]) => ref === variant.$ref)
      .map(([tag]) => tag);
    const folded = fold(document, variant);
    const line: Record<string, unknown> = name ? { schema: name } : { type: shapeOf(document, folded.schema) };
    if (discriminator && typeof discriminator.propertyName === 'string' && tags.length > 0) {
      line.when = `${discriminator.propertyName}: ${tags.join(' | ')}`;
    }
    const summary = firstSentence(folded.schema.description);
    if (summary) line.summary = summary;
    const inner = name ? [] : variantsOf(folded.schema);
    if (inner.length > 0 && depth === 0) line.variants = variantLines(document, folded.schema, inner, depth + 1);
    return line;
  });
}

const SHAPE_KEYS = 6;

/** A branch with no name, in a few words: what it is and what it holds. */
function shapeOf(document: OpenApiDocument, schema: Node): string {
  const type = typeOf(document, schema, []);
  if (Array.isArray(schema.enum)) return `${type} [${enumText(schema.enum)}]`;
  const keys = isRecord(schema.properties) ? Object.keys(schema.properties) : [];
  if (keys.length > 0) {
    const shown = keys.slice(0, SHAPE_KEYS).join(', ');
    return `${type.replace(/^object\b/, 'object').split(' (')[0]}: ${shown}${keys.length > SHAPE_KEYS ? ', …' : ''}`;
  }
  const limits = ['minItems', 'maxItems', 'minLength', 'maxLength', 'minimum', 'maximum']
    .filter((word) => typeof schema[word] === 'number')
    .map((word) => `${word} ${String(schema[word])}`);
  return limits.length > 0 ? `${type}, ${limits.join(', ')}` : type;
}

/** A type in a word or two: `string`, `object (FormSettingWriteInput)`, `array of FieldInput`. */
function typeOf(document: OpenApiDocument, node: Node, names: readonly string[]): string {
  const folded = fold(document, node);
  const name = refName(node.$ref) ?? names[names.length - 1] ?? folded.names[folded.names.length - 1];
  const schema = folded.schema;
  const raw = schema.type;
  let type = Array.isArray(raw) ? raw.join(' | ') : typeof raw === 'string' ? raw : '';
  if (type === 'array' || (Array.isArray(raw) && raw.includes('array'))) {
    const items = isRecord(schema.items) ? typeOf(document, schema.items, []) : 'any';
    type = type.replace('array', `array of ${items}`);
  }
  if (!type)
    type = variantsOf(schema).length > 0 ? 'one of several shapes' : Object.hasOwn(schema, 'const') ? 'const' : 'any';
  return name && !type.includes(name) ? `${type} (${name})` : type;
}

function keysOf(document: OpenApiDocument, folded: Folded): KeyLine[] {
  let schema = folded.schema;
  // A list's keys are its items' keys.
  if (isRecord(schema.items) && !isRecord(schema.properties)) schema = fold(document, schema.items).schema;
  const properties = isRecord(schema.properties) ? schema.properties : {};
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  return Object.entries(properties)
    .filter((entry): entry is [string, Node] => isRecord(entry[1]))
    .map(([name, property]) => {
      const inner = fold(document, property).schema;
      const line: { -readonly [K in keyof KeyLine]: KeyLine[K] } = { name, type: typeOf(document, property, []) };
      if (required.has(name)) line.required = true;
      if (Array.isArray(inner.enum)) line.enum = inner.enum;
      const summary = firstSentence(inner.description ?? property.description);
      if (summary) line.summary = summary;
      return line;
    });
}

function extraKeys(keys: Readonly<Record<string, string>> | undefined): KeyLine[] {
  return Object.entries(keys ?? {}).map(([name, operation]) => ({
    name,
    type: 'object',
    summary: `Sent on its own to ${operation}; \`--help ${name}\` shows it.`
  }));
}

/**
 * The description of the schema the key belongs to: the rules about it as a
 * whole (one of these, not both; only with that switch on) that the key's own
 * description leaves to its parent. At the top of a payload, the operation's.
 */
function rulesOf(operation: Node | undefined, container: Folded | undefined, target: Folded) {
  const rules: { schema: string; description: string }[] = [];
  if (operation) {
    const text = [operation.summary, operation.description].filter((part) => typeof part === 'string').join('\n');
    if (text) rules.push({ schema: 'operation', description: text });
  } else if (container && typeof container.schema.description === 'string') {
    if (container.schema.description !== target.schema.description) {
      rules.push({
        schema: container.names[container.names.length - 1] ?? 'parent',
        description: container.schema.description
      });
    }
  }
  return rules;
}

type Rule = { schema: string; description: string };

/**
 * The rules of the schema a key belongs to, as many as are about that key. On
 * a top-level key (or `.`) all of them: they are the payload's own rules. On a
 * nested key (`setting.fill_frequency`) only the entries naming it as
 * `` `fill_frequency` ``; the rest are about its siblings, and the help of the
 * level above shows them. An entry is a paragraph, or an item of a `- ` list
 * with the lines under it.
 */
function rulesFor(
  rules: Rule[],
  steps: readonly Step[],
  shown: string,
  command: string
): { rules: Rule[]; parentRules?: string } {
  const last = steps[steps.length - 1];
  if (steps.length < 2 || !last || rules.length === 0) return { rules };
  const mark = `\`${last.name}\``;
  const kept: Rule[] = [];
  for (const rule of rules) {
    const entries = entriesOf(rule.description).filter((entry) => entry.includes(mark));
    if (entries.length > 0) kept.push({ schema: rule.schema, description: entries.join('\n') });
  }
  if (kept.length > 0) return { rules: kept };
  const parent = shown.split('.').slice(0, -1).join('.');
  return { rules: [], parentRules: `${command} --help ${parent}` };
}

function entriesOf(text: string): string[] {
  const entries: string[] = [];
  let open = false;
  for (const line of text.split('\n')) {
    if (line.trim() === '') {
      open = false;
    } else if (open && !/^\s*[-*] /.test(line)) {
      entries[entries.length - 1] += `\n${line}`;
    } else {
      entries.push(line);
      open = true;
    }
  }
  return entries;
}

function firstSentence(text: unknown): string | undefined {
  if (typeof text !== 'string' || text.trim() === '') return undefined;
  const line = text.trim().split('\n')[0] as string;
  const match = /^(.+?[.。!?！？])(\s|$)/.exec(line);
  const sentence = match ? (match[1] as string) : line;
  return sentence.length > 200 ? `${sentence.slice(0, 199)}…` : sentence;
}

// --- printing it ------------------------------------------------------------------

/**
 * The answer as text or JSON, never past MAX_OUTPUT_BYTES: keys are dropped
 * from the end until it fits, with a line saying how many and how to see
 * them, and only when no key is left are the long texts cut.
 */
export function render(doc: ParameterDoc, output: OutputFormat): string {
  const print = output === 'text' ? asText : asJson;
  let keys = doc.keys.length;
  let text = print(doc, keys, false);
  if (bytes(text) <= MAX_OUTPUT_BYTES) return text;
  let low = 0;
  let high = keys;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (bytes(print(doc, middle, false)) <= MAX_OUTPUT_BYTES) low = middle;
    else high = middle - 1;
  }
  keys = low;
  text = print(doc, keys, false);
  if (bytes(text) <= MAX_OUTPUT_BYTES) return text;
  return print(doc, keys, true);
}

function bytes(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

function omittedNote(doc: ParameterDoc, shown: number): string | undefined {
  const left = doc.keys.length - shown;
  if (left <= 0) return undefined;
  return `… ${left} more key${left === 1 ? '' : 's'}: \`${doc.command} --help ${doc.childPath}\` shows one.`;
}

/** Cuts the long texts so the rest fits; only reached when no key is left to drop. */
function cut(text: string, budget: number): string {
  if (bytes(text) <= budget) return text;
  let end = Math.max(0, Math.floor(budget / 3));
  while (end > 0 && bytes(text.slice(0, end)) > budget - 20) end -= 1;
  return `${text.slice(0, end)}… (cut to fit)`;
}

function asJson(doc: ParameterDoc, shown: number, cutting: boolean): string {
  const schema: Record<string, unknown> = { ...doc.schema };
  const note = omittedNote(doc, shown);
  if (note) schema.keys_omitted = note;
  let rules = doc.rules;
  if (cutting) {
    if (typeof schema.description === 'string') schema.description = cut(schema.description, 6000);
    rules = rules.map((rule) => ({ ...rule, description: cut(rule.description, 6000) }));
    if (Array.isArray(schema.variants)) schema.variants = schema.variants.slice(0, 40);
  }
  return `${JSON.stringify({
    command: doc.command,
    operation: doc.operation,
    path: doc.path,
    source: doc.source,
    ...(doc.note ? { note: doc.note } : {}),
    schema,
    rules,
    ...(doc.parentRules ? { parent_rules: doc.parentRules } : {}),
    keys: doc.keys.slice(0, shown)
  })}\n`;
}

/** Control characters out of anything the spec wrote, but for newlines and tabs. */
function clean(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');
}

function indent(text: string, by = '  '): string[] {
  return clean(text)
    .trimEnd()
    .split('\n')
    .map((line) => `${by}${line}`);
}

function enumText(values: readonly unknown[]): string {
  const shown = values.slice(0, 12).map((value) => (typeof value === 'string' ? value : JSON.stringify(value)));
  return values.length > 12 ? `${shown.join(' | ')} | … (${values.length} in all)` : shown.join(' | ');
}

/**
 * Text says where the answer came from only when it is not the API's own
 * spec: a copy bundled at build time may be out of date. JSON always says.
 */
function sourceLines(doc: ParameterDoc): string[] {
  if (!doc.source.startsWith('bundled@')) return [];
  const copy = `source: bundled copy from ${doc.source.slice('bundled@'.length)}`;
  if (doc.note) return [copy, `note: ${clean(doc.note)}`];
  const why = doc.offline ? '--offline was given' : "the API's openapi.yaml was unreachable";
  return [`${copy} (${why}; may be out of date)`];
}

function asText(doc: ParameterDoc, shown: number, cutting: boolean): string {
  const schema = doc.schema;
  const lines = [
    ...sourceLines(doc),
    `command: ${doc.command}`,
    `operation: ${doc.operation} (${doc.method} ${doc.route})`,
    `path: ${doc.path}`,
    `type: ${clean(String(schema.type))}`
  ];
  if (schema.required !== undefined) lines.push(`required: ${schema.required ? 'yes' : 'no'}`);
  if (Array.isArray(schema.enum)) lines.push(`values: ${clean(enumText(schema.enum))}`);
  for (const word of SCALAR_WORDS) {
    if (Object.hasOwn(schema, word)) lines.push(`${word}: ${clean(JSON.stringify(schema[word]))}`);
  }
  if (typeof schema.any_key === 'string') lines.push(`any key: ${clean(schema.any_key)}`);
  if (typeof schema.description === 'string') {
    lines.push('description:', ...indent(cutting ? cut(schema.description, 6000) : schema.description));
  }
  if (doc.parentRules) lines.push(`parent rules: \`${clean(doc.parentRules)}\``);
  for (const rule of doc.rules) {
    lines.push(`rules (${rule.schema}):`, ...indent(cutting ? cut(rule.description, 6000) : rule.description));
  }
  if (Array.isArray(schema.variants)) {
    const variants = (cutting ? schema.variants.slice(0, 40) : schema.variants) as Record<string, unknown>[];
    lines.push('one of:');
    const print = (list: readonly Record<string, unknown>[], by: string) => {
      for (const variant of list) {
        const parts = [
          variant.schema ?? variant.type,
          variant.when ? `(${String(variant.when)})` : '',
          variant.summary ? `— ${String(variant.summary)}` : ''
        ]
          .filter(Boolean)
          .join('  ');
        lines.push(`${by}${clean(parts)}`);
        if (Array.isArray(variant.variants)) print(variant.variants as Record<string, unknown>[], `${by}  `);
      }
    };
    print(variants, '  ');
  }
  if (doc.keys.length > 0) {
    lines.push('keys:');
    const keys = doc.keys.slice(0, shown);
    const width = Math.min(28, Math.max(...keys.map((key) => key.name.length), 0)) + 2;
    for (const key of keys) {
      const parts = [
        key.name.padEnd(width),
        key.type,
        key.required ? 'required' : '',
        key.enum ? `[${enumText(key.enum)}]` : '',
        key.summary ? `— ${key.summary}` : ''
      ].filter(Boolean);
      lines.push(`  ${clean(parts.join(' '))}`);
    }
    const note = omittedNote(doc, shown);
    if (note) lines.push(note);
    else lines.push(`\`${doc.command} --help ${doc.childPath}\` shows one of them.`);
  }
  return `${lines.join('\n')}\n`;
}
