import type { OpenApiDocument } from '../spec-live.js';
import { fold, itemsOf, propertyOf, type Folded, type Node, type Step } from './walk.js';

/** A description that bears on the key, and the schema (or `operation`) it comes from. */
export type Rule = { schema: string; description: string };

/**
 * The description of the schema the key belongs to: the rules about it as a
 * whole (one of these, not both; only with that switch on) that the key's own
 * description leaves to its parent. At the top of a payload, the operation's.
 */
export function rulesOf(container: Folded | undefined, target: Folded): Rule[] {
  const rules: Rule[] = [];
  if (container && typeof container.schema.description === 'string') {
    if (container.schema.description !== target.schema.description) {
      rules.push({
        schema: container.names[container.names.length - 1] ?? 'parent',
        description: container.schema.description
      });
    }
  }
  return rules;
}

/**
 * What the operation says on top of its schemas: what it refuses, how many it
 * takes (`table edit` takes no redirect_rules, a batch takes 200 entries). For
 * the payload as a whole, all of it, and the size of the list the command
 * writes into; for one key, the paragraphs that name it.
 */
export function operationRules(operation: Node, walked: readonly Step[], limits: string | undefined): Rule[] {
  const text = [operation.summary, operation.description].filter((part) => typeof part === 'string').join('\n');
  if (walked.length === 0) {
    const description = [text, limits].filter(Boolean).join('\n');
    return description ? [{ schema: 'operation', description }] : [];
  }
  const last = walked[walked.length - 1];
  if (!text || !last) return [];
  const named = entriesOf(text).filter((entry) => entry.includes(`\`${last.name}\``));
  return named.length > 0 ? [{ schema: 'operation', description: named.join('\n') }] : [];
}

/** The size limits of the lists on the way to where the command writes: `entries[]: 1 to 200 items`. */
export function limitsOf(document: OpenApiDocument, root: Node, prefix: readonly Step[]): string | undefined {
  const lines: string[] = [];
  let current: Node | undefined = root;
  const trail: string[] = [];
  for (const step of prefix) {
    if (!current) break;
    const here: Node = current;
    const property = step.name === '' ? undefined : propertyOf(document, fold(document, here), step.name);
    if (step.name !== '') trail.push(step.name);
    const next: Node = property?.schema ?? here;
    current = next;
    if (!step.items) continue;
    const list = fold(document, next).schema;
    const min = typeof list.minItems === 'number' ? list.minItems : undefined;
    const max = typeof list.maxItems === 'number' ? list.maxItems : undefined;
    if (min !== undefined || max !== undefined) {
      const size =
        min !== undefined && max !== undefined
          ? `${min} to ${max}`
          : min !== undefined
            ? `at least ${min}`
            : `at most ${max}`;
      lines.push(`\`${trail.join('.')}[]\`: ${size} items`);
    }
    current = itemsOf(document, list);
  }
  return lines.length > 0 ? lines.join('\n') : undefined;
}

/**
 * The rules of the schema a key belongs to, as many as are about that key. On
 * a top-level key (or `.`) all of them: they are the payload's own rules. On a
 * nested key (`setting.fill_frequency`) only the entries naming it as
 * `` `fill_frequency` ``; the rest are about its siblings, and the help of the
 * level above shows them. An entry is a paragraph, or an item of a `- ` list
 * with the lines under it.
 */
export function rulesFor(
  rules: Rule[],
  steps: readonly Step[],
  shown: string,
  ask: string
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
  return { rules: [], parentRules: `${ask} --help ${parent}` };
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
