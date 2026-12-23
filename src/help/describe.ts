import type { OpenApiDocument, SpecSource } from '../spec-live.js';
import { isRecord } from '../values.js';
import type { Rule } from './rules.js';
import { fold, isOpen, refName, variantsOf, type Folded, type Node } from './walk.js';

interface KeyLine {
  readonly name: string;
  readonly type: string;
  readonly required?: boolean;
  readonly enum?: readonly unknown[];
  readonly summary?: string;
  /** Filled by the command from an argument, or also taken as a flag: `argument <api-code>`, `flag --title`. */
  readonly given_by?: string;
}

export interface ParameterDoc {
  readonly command: string;
  /** The line that asks again for the same payload: the command, and what on the line picked the operation. */
  readonly ask: string;
  readonly operation: string;
  readonly method: string;
  readonly route: string;
  readonly path: string;
  readonly source: SpecSource;
  /** When the cached spec was last checked, set only when it is past its time and the API did not answer. */
  readonly staleSince?: number;
  readonly schema: Record<string, unknown>;
  readonly rules: readonly Rule[];
  /**
   * Set when the rules of the schema a nested key belongs to were left out,
   * none of them naming it: the help that shows them all.
   */
  readonly parentRules?: string;
  readonly keys: readonly KeyLine[];
  /** How a key under this one is written: `setting.<key>`. */
  readonly childPath: string;
}

export const SCALAR_WORDS = [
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

/** What a schema says of itself: its type, values, limits, description and branches. */
export function describe(
  document: OpenApiDocument,
  folded: Folded,
  required: boolean | undefined,
  additional: boolean
) {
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
    if (!name && Array.isArray(folded.schema.enum)) line.enum = folded.schema.enum;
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
  if (Array.isArray(schema.enum)) return type;
  const keys = isRecord(schema.properties) ? Object.keys(schema.properties) : [];
  if (keys.length > 0) {
    const shown = keys.slice(0, SHAPE_KEYS).join(', ');
    return `${type.split(' (')[0]}: ${shown}${keys.length > SHAPE_KEYS ? ', …' : ''}`;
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

/**
 * The keys one level down, a list's being its items'. `below` is the path they
 * hang under as `given` writes it: `` at the top, `prizes[].` in a list.
 */
export function keysOf(
  document: OpenApiDocument,
  schema: Node,
  given: Readonly<Record<string, string>>,
  below: string
): KeyLine[] {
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
      if (Object.hasOwn(given, `${below}${name}`)) line.given_by = given[`${below}${name}`];
      return line;
    });
}

/** The keys the command sends to an operation of their own (`evaluation_setting`). */
export function extraKeys(keys: Readonly<Record<string, string>> | undefined): KeyLine[] {
  return Object.entries(keys ?? {}).map(([name, operation]) => ({
    name,
    type: 'object',
    summary: `Sent on its own to ${operation}; \`--help ${name}\` shows it.`
  }));
}

export function firstSentence(text: unknown): string | undefined {
  if (typeof text !== 'string' || text.trim() === '') return undefined;
  const line = text.trim().split('\n')[0] as string;
  const match = /^(.+?[.。!?！？])(\s|$)/.exec(line);
  const sentence = match ? (match[1] as string) : line;
  return sentence.length > 200 ? `${sentence.slice(0, 199)}…` : sentence;
}

/** A time as people are told it: `2026-12-22 03:10 UTC`. */
export function minuteOf(time: number): string {
  return `${new Date(time).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}
