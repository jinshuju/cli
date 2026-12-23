import type { OutputFormat } from '../options.js';
import { SCALAR_WORDS, minuteOf, type ParameterDoc } from './describe.js';

/** jiri's bash keeps the last 16KB of what a command prints; an answer must fit in it whole. */
export const MAX_OUTPUT_BYTES = 16 * 1024;

/** How much of an answer is printed: how many keys and branches, how many bytes of a description, how many values. */
interface Room {
  readonly keys: number;
  readonly text: number;
  readonly variants: number;
  readonly values: number;
}

/** What gives way when an answer is too big, first to last, and the least each is cut to. */
const GIVES_WAY: readonly (readonly [keyof Room, number])[] = [
  ['keys', 0],
  ['text', 6000],
  ['variants', 0],
  ['values', 0],
  ['text', 500]
];

/**
 * The answer as text or JSON, never past MAX_OUTPUT_BYTES: keys are dropped
 * from the end until it fits, then the long texts are cut, then branches and
 * values are dropped, each with a line saying how many are left out.
 */
export function render(doc: ParameterDoc, output: OutputFormat): string {
  const print = (room: Room) => (output === 'text' ? asText(doc, room) : asJson(doc, room));
  const fits = (room: Room) => bytes(print(room)) <= MAX_OUTPUT_BYTES;
  let room: Room = {
    keys: doc.keys.length,
    text: MAX_OUTPUT_BYTES,
    variants: listOf(doc.schema.variants).length,
    values: Math.max(0, ...[doc.schema, ...listOf(doc.schema.variants)].map((one) => valuesIn(one)))
  };
  for (const [what, least] of GIVES_WAY) {
    if (fits(room)) break;
    let low = Math.min(least, room[what]);
    let high = room[what];
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (fits({ ...room, [what]: middle })) low = middle;
      else high = middle - 1;
    }
    room = { ...room, [what]: low };
  }
  return print(room);
}

type Branch = Record<string, unknown>;

function listOf(variants: unknown): Branch[] {
  return Array.isArray(variants) ? (variants as Branch[]) : [];
}

function valuesIn(schema: Branch): number {
  const own = Array.isArray(schema.enum) ? schema.enum.length : 0;
  return Math.max(own, ...listOf(schema.variants).map(valuesIn));
}

function bytes(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

function moreKeys(doc: ParameterDoc, room: Room): string | undefined {
  const left = doc.keys.length - room.keys;
  if (left <= 0) return undefined;
  return `… ${left} more key${left === 1 ? '' : 's'}: \`${doc.ask} --help ${doc.childPath}\` shows one.`;
}

function moreVariants(doc: ParameterDoc, room: Room): string | undefined {
  const left = listOf(doc.schema.variants).length - room.variants;
  return left > 0 ? `… ${left} more left out to fit` : undefined;
}

function cut(text: string, budget: number): string {
  if (bytes(text) <= budget) return text;
  let end = Math.max(0, Math.floor(budget / 3));
  while (end > 0 && bytes(text.slice(0, end)) > budget - 20) end -= 1;
  return `${text.slice(0, end)}… (cut to fit)`;
}

/** The values there is room for, the last saying how many are not shown. */
function someValues(values: readonly unknown[], room: Room): readonly unknown[] {
  const left = values.length - room.values;
  return left > 0 ? [...values.slice(0, room.values), `… (${left} more left out to fit)`] : values;
}

/** A schema, or a branch, with only the values there is room for. */
function trimmed(schema: Branch, room: Room): Branch {
  const out = { ...schema };
  if (Array.isArray(schema.enum)) out.enum = someValues(schema.enum, room);
  if (Array.isArray(schema.variants)) out.variants = listOf(schema.variants).map((variant) => trimmed(variant, room));
  return out;
}

function asJson(doc: ParameterDoc, room: Room): string {
  const schema = trimmed(doc.schema, room);
  if (typeof schema.description === 'string') schema.description = cut(schema.description, room.text);
  if (Array.isArray(schema.variants)) schema.variants = schema.variants.slice(0, room.variants);
  const keysLeft = moreKeys(doc, room);
  if (keysLeft) schema.keys_omitted = keysLeft;
  const variantsLeft = moreVariants(doc, room);
  if (variantsLeft) schema.variants_omitted = variantsLeft;
  return `${JSON.stringify({
    command: doc.command,
    operation: doc.operation,
    path: doc.path,
    source: doc.source,
    ...(doc.staleSince === undefined ? {} : { checked_at: new Date(doc.staleSince).toISOString() }),
    schema,
    rules: doc.rules.map((rule) => ({ ...rule, description: cut(rule.description, room.text) })),
    ...(doc.parentRules ? { parent_rules: doc.parentRules } : {}),
    keys: doc.keys.slice(0, room.keys)
  })}\n`;
}

/** Control characters out of anything the spec wrote, but for newlines and tabs. */
function clean(text: string): string {
  // oxlint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');
}

function indent(text: string, by = '  '): string[] {
  return clean(text)
    .trimEnd()
    .split('\n')
    .map((line) => `${by}${line}`);
}

/** The values as `a | b | c`; cut to the first twelve only where a line sums a key up and its own help lists them all. */
function enumText(values: readonly unknown[], all = true): string {
  const text = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value));
  if (all || values.length <= 12) return values.map(text).join(' | ');
  return `${values.slice(0, 12).map(text).join(' | ')} | … (${values.length} in all)`;
}

/**
 * Text says where the answer came from only when it may be out of date: the
 * copy bundled at build time, or a cached one the API could not be asked
 * about again. JSON always says which, as `source`, with `checked_at` beside
 * a cached one that is past its time.
 */
function sourceLines(doc: ParameterDoc): string[] {
  const doubt = "(the API's openapi.json was unreachable; may be out of date)";
  if (doc.staleSince !== undefined) {
    return [`source: cached copy last checked ${minuteOf(doc.staleSince)} ${doubt}`];
  }
  if (!doc.source.startsWith('bundled@')) return [];
  return [`source: bundled copy from ${doc.source.slice('bundled@'.length)} ${doubt}`];
}

/** One line per branch, a union inside it indented under it. */
function branchLines(variants: readonly Branch[], by: string): string[] {
  return variants.flatMap((variant) => {
    const values = Array.isArray(variant.enum) ? ` [${enumText(variant.enum)}]` : '';
    const parts = [
      `${String(variant.schema ?? variant.type)}${values}`,
      variant.when ? `(${String(variant.when)})` : '',
      variant.summary ? `— ${String(variant.summary)}` : ''
    ];
    return [`${by}${clean(parts.filter(Boolean).join('  '))}`, ...branchLines(listOf(variant.variants), `${by}  `)];
  });
}

function asText(doc: ParameterDoc, room: Room): string {
  const schema = trimmed(doc.schema, room);
  const lines = [
    ...sourceLines(doc),
    `command: ${doc.command}`,
    `operation: ${doc.operation} (${doc.method} ${doc.route})`,
    `path: ${doc.path}`,
    `type: ${clean(String(schema.type))}`
  ];
  if (schema.required !== undefined) {
    const given = typeof schema.given_by === 'string' ? schema.given_by : undefined;
    const by = given?.startsWith('argument') ? ` (the ${given} gives it, not the JSON)` : '';
    lines.push(`required: ${schema.required ? 'yes' : 'no'}${schema.required ? by : ''}`);
  }
  if (typeof schema.given_by === 'string') {
    lines.push(
      schema.given_by.startsWith('argument')
        ? `given by: the ${schema.given_by}; leave it out of the JSON`
        : `given by: also the ${schema.given_by}, laid over the JSON`
    );
  }
  if (Array.isArray(schema.enum)) lines.push(`values: ${clean(enumText(schema.enum))}`);
  for (const word of SCALAR_WORDS) {
    if (Object.hasOwn(schema, word)) lines.push(`${word}: ${clean(JSON.stringify(schema[word]))}`);
  }
  if (typeof schema.any_key === 'string') lines.push(`any key: ${clean(schema.any_key)}`);
  if (typeof schema.description === 'string') {
    lines.push('description:', ...indent(cut(schema.description, room.text)));
  }
  if (doc.parentRules) lines.push(`parent rules: \`${clean(doc.parentRules)}\``);
  for (const rule of doc.rules) {
    lines.push(`rules (${rule.schema}):`, ...indent(cut(rule.description, room.text)));
  }
  if (Array.isArray(schema.variants)) {
    lines.push('one of:', ...branchLines(listOf(schema.variants).slice(0, room.variants), '  '));
    const left = moreVariants(doc, room);
    if (left) lines.push(`  ${left}`);
  }
  if (doc.keys.length > 0) {
    lines.push('keys:');
    const keys = doc.keys.slice(0, room.keys);
    const width = Math.min(28, Math.max(...keys.map((key) => key.name.length), 0)) + 2;
    for (const key of keys) {
      const parts = [
        key.name.padEnd(width),
        key.type,
        key.required ? 'required' : '',
        key.given_by ? `(${key.given_by})` : '',
        key.enum ? `[${enumText(key.enum, false)}]` : '',
        key.summary ? `— ${key.summary}` : ''
      ].filter(Boolean);
      lines.push(`  ${clean(parts.join(' '))}`);
    }
    const note = moreKeys(doc, room);
    if (note) lines.push(note);
    else lines.push(`\`${doc.ask} --help ${doc.childPath}\` shows one of them.`);
  }
  return `${lines.join('\n')}\n`;
}
