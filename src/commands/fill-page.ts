import { UsageError } from '../errors.js';
import type { HttpRequest } from '../http.js';
import { JSON_OPTION } from '../options.js';
import { call, type CallParts, type OperationId } from '../spec.js';
import type { ArgSpec, Command, CommandInput } from './types.js';

/**
 * The kinds of fill page: `/f/<token>` for a form, `/v/<token>` for a table's
 * form view, `/pf/<token>` for a pseudo form, a form with some fields preset.
 * The API mirrors them as two operations each, so a link is all it takes to
 * know which.
 */
const ROUTES: Record<string, { token: string; page: OperationId; submit: OperationId }> = {
  f: { token: 'form_token', page: 'getFillFormPage', submit: 'createFillFormEntry' },
  v: { token: 'view_token', page: 'getFillViewPage', submit: 'createFillViewEntry' },
  pf: { token: 'pseudo_form_token', page: 'getFillPseudoFormPage', submit: 'createFillPseudoFormEntry' }
};

const PAGE_ARG: ArgSpec = {
  name: 'page',
  required: true,
  description: 'The fill link as shared, e.g. https://example.jinshuju.net/v/aB3dE9, or just its path: v/aB3dE9'
};

/** The kind of fill page a link is and its token, or a UsageError saying it is not one. */
function routeOf(link: string): { kind: (typeof ROUTES)[string]; token: string } {
  const page = link.trim();
  let path = page;
  if (/^https?:\/\//i.test(page)) {
    try {
      path = new URL(page).pathname;
    } catch {
      throw new UsageError(`Not a link: ${page}`);
    }
  }
  const [route, token] = path.split('/').filter(Boolean);
  const kind = route !== undefined && Object.hasOwn(ROUTES, route) ? ROUTES[route] : undefined;
  if (!kind || !token) {
    throw new UsageError(`Not a fill link: ${page}. A fill link ends in /f/<token>, /v/<token> or /pf/<token>.`);
  }
  return { kind, token };
}

/** The page's or the submit's request for a fill link, or for the `f/…` / `v/…` / `pf/…` path of one. */
function fillPage(input: CommandInput, what: 'page' | 'submit', parts: CallParts = {}): HttpRequest {
  const { kind, token } = routeOf(input.args.page);
  return call(kind[what], { ...parts, path: { [kind.token]: token } });
}

/** What `fill-page submit` sends to for a link, as fillPage picks it; nothing for a link that is not one. */
function submitTarget(args: Readonly<Record<string, string | undefined>>) {
  if (args.page === undefined) return undefined;
  try {
    return { operation: routeOf(args.page).kind.submit, at: 'entry' };
  } catch {
    return undefined;
  }
}

export const FILL_PAGE: readonly Command[] = [
  {
    path: ['fill-page', 'get'],
    summary: 'Show what a fill page asks for, and whether you can submit to it',
    description:
      'Reads the page as anyone with its link would: no role on the form or table is needed, and only what ' +
      'the page shows its fillers comes back. `status.key` is `open` when you can submit. `blockers` lists ' +
      'what only the person at the page can do — a captcha, an SMS code, WeChat, a payment — and while it is ' +
      'not empty the page has to be filled in a browser. `manageable` appears only when you could already ' +
      'read the form or table behind the page. A `/pf/` link answers `predefined_values`: the fields already ' +
      'filled in, which a submission keeps whatever it says.',
    args: [PAGE_ARG],
    request: (input) => fillPage(input, 'page'),
    examples: ['jinshuju fill-page get https://example.jinshuju.net/v/aB3dE9', 'jinshuju fill-page get f/Kp7mQ2']
  },
  {
    path: ['fill-page', 'submit'],
    body: { cases: [{ target: { operation: 'createFillFormEntry', at: 'entry' } }], pick: submitTarget },
    summary: 'Submit an entry through a fill page',
    description:
      'Submits as you, the way the page’s submit button does: only the fields the page shows are taken, the ' +
      'page’s required set applies, and the entry is recorded as yours. The payload is keyed by field ' +
      'api_code, as `fill-page get` lists them.',
    args: [PAGE_ARG],
    options: [
      JSON_OPTION,
      { name: '--password', type: 'string', placeholder: '<password>', description: 'The page’s access password' }
    ],
    payload: [
      '{ "field_1": "张三", "field_2": "Abc1" }',
      '',
      'Each type takes a value of its own shape — a choice by its code, as `fill-page get` lists them —',
      'and `jinshuju field types <Type>` shows it under `value`.'
    ],
    request: (input) => {
      const entry = input.options.json;
      if (entry === undefined) throw new UsageError('--json is required: the values to submit, keyed by api_code');
      const body: Record<string, unknown> = { entry };
      if (input.options.password !== undefined) body.password = input.options.password;
      return fillPage(input, 'submit', { body });
    },
    examples: ['jinshuju fill-page submit https://example.jinshuju.net/v/aB3dE9 --json \'{"field_1":"张三"}\'']
  }
];
