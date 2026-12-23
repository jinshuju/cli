import { PreflightError, type Refusal } from './errors.js';
import { OPERATIONS, SPEC_DATE } from './generated/operations.js';
import type { HttpClient, HttpRequest } from './http.js';
import { validate, type Issue } from './schema.js';
import { operationOf, targetSchema, type OperationId } from './spec.js';
import { isRecord } from './values.js';

/**
 * The one look the CLI takes at a body before sending it.
 *
 * API v1 validates every request against the openapi.yaml it runs, the only
 * copy never out of date, and its 400 says what is wrong. An installed CLI
 * keeps the spec it shipped with until someone upgrades it, so a check here
 * against that copy would refuse, from then on, each field type, key and
 * value the API learns: an old client would be stricter than the API it
 * talks to. So the look is a narrow one. It refuses what no newer spec could
 * have made right — a key that is required, a value of the wrong type, null
 * where nothing may be null — and sends everything else for the API to judge:
 * a key or a value this copy does not list may be one the API has learned
 * since. A field read with the API version the client asks for is in the
 * shape a write takes, null for a setting included, so it passes as it came.
 *
 * What the look finds is said at once, every reason at its pointer, and the
 * request is not sent. `--as-is` sends the body anyway, for when the API has
 * in fact learned what this copy refuses; the refusal names the day the copy
 * was fetched so that case can be told.
 */

/**
 * The client with the look on the way: a request whose body it refuses never
 * reaches the one wrapped. Its `check` is the same look without the sending,
 * for a command that has a second request ready before its first has written.
 */
export function checked(client: HttpClient, asIs: boolean): HttpClient {
  if (asIs) return client;
  const check = (request: HttpRequest): void => {
    const refusals = preflight(request);
    if (refusals.length > 0) throw new PreflightError(describe(refusals), refusals);
  };
  return {
    check,
    async request<T>(request: HttpRequest): Promise<T> {
      check(request);
      return client.request<T>(request);
    }
  };
}

/** What a request's body is refused for, each at its pointer; nothing when it may go. */
export function preflight(request: HttpRequest): Refusal[] {
  const id = operationOf(request);
  if (id === undefined || request.body === undefined) return [];
  const schema = OPERATIONS[id].body?.content['application/json'];
  if (schema === undefined) return [];

  // What the server reads is the JSON, where an undefined key is no key at all.
  const body: unknown = JSON.parse(JSON.stringify(request.body));
  const refusals: Refusal[] = [];
  const at = new Set<string>();
  const refuse = (refusal: Refusal | undefined) => {
    if (refusal === undefined || at.has(refusal.pointer)) return;
    at.add(refusal.pointer);
    refusals.push(refusal);
  };
  for (const issue of validate(schema, body)) refuse(refusalOf(issue, request.method));
  for (const refusal of ownRules(id, body)) refuse(refusal);
  return refusals;
}

/**
 * The most reasons `checkList` puts in front of a reader, as many as a refusal
 * from the API shows; `--output json` carries them all.
 */
const MAX_SHOWN = 20;

/**
 * Every item of a list that goes out in more than one request, held to all the
 * spec says of it before the first is sent.
 *
 * The look above lets through a key or a value this copy does not list: the API
 * may have learned it, and when it has not, the one request is refused and
 * nothing is lost. A list sent in parts has more to lose. An item the API
 * refuses in the third part leaves the first two written, and sending the list
 * again writes them twice. So here an unknown key, a value outside its list and
 * a length out of range are refused too, at the price of an old CLI refusing
 * what the API has learned since; `--as-is` is the way past it.
 *
 * An item is named by its position in the whole list, from 1, the way the API
 * counts, beside the pointer, which counts from 0.
 */
export function checkList(id: OperationId, list: string, items: readonly unknown[], noun: string): void {
  const schema = targetSchema({ operation: id, at: `${list}[]` });
  const { method } = OPERATIONS[id];
  const found = items.map((item, index) => {
    const pointer = `/${list}/${index}`;
    const refusals = new Map<string, Refusal>();
    for (const issue of schema ? validate(schema, item, pointer) : []) {
      const refusal = refusalOf(issue, method) ?? { pointer: issue.pointer, message: issue.message };
      if (!refusals.has(refusal.pointer)) refusals.set(refusal.pointer, refusal);
    }
    for (const refusal of id === 'createQuestions' ? questionRules(item, pointer) : []) {
      if (!refusals.has(refusal.pointer)) refusals.set(refusal.pointer, refusal);
    }
    return [...refusals.values()];
  });
  const refusals = found.flat();
  if (refusals.length === 0) return;

  const lines = found.flatMap((of, index) =>
    of.map(({ pointer, message }) => `  ${noun} ${index + 1} (${pointer}): ${message}`)
  );
  const shown = lines.slice(0, MAX_SHOWN);
  if (lines.length > shown.length) {
    shown.push(`  … and ${lines.length - shown.length} more; --output json carries them all`);
  }
  const bad = found.filter((of) => of.length > 0).length;
  throw new PreflightError(
    [
      `${bad} of ${items.length} ${noun}s would be refused, by ${specCopy()} this CLI shipped with:`,
      ...shown,
      `No ${noun} was sent. --as-is sends them anyway, for the API to judge by the spec it runs.`
    ].join('\n'),
    refusals
  );
}

/**
 * The issues a newer spec could not have made right, as refusals; the rest
 * as nothing. A key the schema does not list, a value outside its list, a
 * range or a length may all have grown since this copy was fetched, and a
 * shape guessed at (anyOf, oneOf) may have been the wrong guess. A required
 * key, a type and a null are not that kind of thing.
 */
function refusalOf(issue: Issue, method: string): Refusal | undefined {
  if (!issue.certain) return undefined;
  const { pointer, kind, value } = issue;
  if (kind === 'required') return { pointer, message: `${issue.message}${hint(pointer)}` };
  if (kind === 'type') {
    if (value === null) {
      const instead = method === 'PATCH' || method === 'PUT' ? 'to leave it unchanged' : 'instead';
      return { pointer, message: `is null; leave the key out ${instead}` };
    }
    return { pointer, message: `${issue.message}, got ${JSON.stringify(value)}` };
  }
  return undefined;
}

/** What to add to a refusal at this pointer, when the spec's own words would leave the caller guessing. */
function hint(pointer: string): string {
  if (/\/update_choices\/\d+\/update\/\d+\/api_code$/.test(pointer)) {
    return '; a choice to update is named by its api_code, which `jinshuju field list` shows';
  }
  return '';
}

/**
 * What the API refuses by a rule of its own rather than by the schema — kept
 * here only where the rule reads off the payload alone. `choices` on a field
 * update is refused by what the field is now, a CascadeDropDown or a text
 * field turning into a choice field taking them; that is the server's to
 * know, so it is the server's to refuse.
 */
function ownRules(id: OperationId, body: unknown): Refusal[] {
  const refusals: Refusal[] = [];
  if (id === 'createForm' && isRecord(body) && Array.isArray(body.fields)) {
    const first = body.fields[0];
    const typeOf = (field: unknown) => (isRecord(field) ? field.type : undefined);
    if (body.fields.some((field) => typeOf(field) === 'PageBreak') && typeOf(first) !== 'PageBreak') {
      refusals.push({
        pointer: '/fields/0',
        message: 'a form with page breaks starts with one; put a PageBreak first'
      });
    }
  }
  return refusals;
}

/**
 * What openapi.yaml says of a question only in words, since the schema types
 * `correct_answer` for every type at once: which types take `choices`, and what
 * the answer to each is. A type this copy does not list is held to nothing, and
 * how many blanks a label has is the API's to count.
 */
function questionRules(question: unknown, pointer: string): Refusal[] {
  if (!isRecord(question)) return [];
  const { type, choices, correct_answer: answer } = question;
  const picks = type === 'single_choice' || type === 'multiple_choice';
  if (!picks && type !== 'true_or_false' && type !== 'fill_in_blank' && type !== 'short_answer') return [];

  const refusals: Refusal[] = [];
  if (picks && choices === undefined) {
    refusals.push({ pointer: `${pointer}/choices`, message: `is required on ${type}` });
  }
  if (!picks && choices !== undefined) {
    refusals.push({ pointer: `${pointer}/choices`, message: 'goes only on single_choice and multiple_choice' });
  }

  const keys = Array.isArray(choices) ? choices.map((choice) => (isRecord(choice) ? choice.key : undefined)) : [];
  // Without the choices there is nothing to hold the key to, and that is said above.
  const isKey = (value: unknown) => typeof value === 'string' && (keys.length === 0 || keys.includes(value));
  const isList = (value: unknown, each: (item: unknown) => boolean) =>
    Array.isArray(value) && value.length > 0 && value.every(each);
  const wanted = {
    single_choice: { fits: isKey(answer), as: 'the key of one of its choices, "A"' },
    multiple_choice: { fits: isList(answer, isKey), as: 'a list of keys of its choices, ["A", "C"]' },
    true_or_false: { fits: typeof answer === 'boolean', as: 'true or false' },
    fill_in_blank: {
      fits: isList(answer, (blank) => isList(blank, (accepted) => typeof accepted === 'string')),
      as: 'a list per blank of the answers it accepts, [["119", "one one nine"], ["120"]]'
    },
    short_answer: { fits: answer === undefined || answer === null || typeof answer === 'string', as: 'text' }
  }[type];
  if (!wanted.fits) {
    const got = answer === undefined ? 'and is missing' : `got ${JSON.stringify(answer)}`;
    refusals.push({ pointer: `${pointer}/correct_answer`, message: `on ${type} must be ${wanted.as}, ${got}` });
  }
  return refusals;
}

function specCopy(): string {
  return SPEC_DATE === undefined ? 'the openapi.yaml' : `the openapi.yaml of ${SPEC_DATE}`;
}

function describe(refusals: readonly Refusal[]): string {
  return [
    `the payload would be refused, by ${specCopy()} this CLI shipped with:`,
    ...refusals.map(({ pointer, message }) => `  ${pointer || '/'}: ${message}`),
    'The request was not sent. --as-is sends it anyway, for the API to judge by the spec it runs.'
  ].join('\n');
}
