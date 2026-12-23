import test from 'node:test';
import assert from 'node:assert/strict';

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runCli } from './cli.js';
import { SPEC_DATE } from './generated/operations.js';
import type { HttpRequest } from './http.js';
import { preflight } from './preflight.js';
import { call } from './spec.js';

const NO_CONFIG = join(mkdtempSync(join(tmpdir(), 'jsj-preflight-')), 'config.json');
const ENV = { JINSHUJU_ACCESS_TOKEN: 'tok' };

/** A client that answers everything and keeps what reached it. */
function recording() {
  const requests: HttpRequest[] = [];
  return {
    requests,
    client: {
      async request<T>(request: HttpRequest): Promise<T> {
        requests.push(request);
        return { ok: true } as T;
      }
    }
  };
}

function field(json: string, verb = 'update') {
  const words = verb === 'add' ? ['field', 'add', '--form', 'Kp7mQ2'] : ['field', verb, '--form', 'Kp7mQ2', 'field_3'];
  return [...words, '--json', json, '--config', NO_CONFIG];
}

// A field reads in the shape a write takes: every key of its type, null where
// it has no value, its choices with the keys no write changes beside the rest.
// What `field list` answers goes back through `field update` as it came.
test('a field read back goes back as it came, null settings and choices included', async () => {
  const read = {
    api_code: 'field_3',
    type: 'RadioButton',
    label: '会员等级',
    notes: null,
    private: false,
    required: true,
    other_choice_required: false,
    calculable: false,
    choices_layout: null,
    random_choices: false,
    hide_choice_when_quota_empty: false,
    grids_to_occupy: null,
    start_new_row: false,
    choices: [
      {
        api_code: 'Vn4x',
        value: '金卡',
        quota: 10,
        quota_left: 4,
        operand_value: null,
        selected: false,
        is_other: false,
        hidden: false,
        allow_extended_text: false,
        extended_text_required: false
      }
    ],
    api_code_alias: null,
    analytics: null
  };
  const requests: HttpRequest[] = [];
  const client = {
    async request<T>(request: HttpRequest): Promise<T> {
      requests.push(request);
      return { fields: [read] } as T;
    }
  };

  const listed = await runCli(['field', 'list', '--form', 'Kp7mQ2', '--output', 'json', '--config', NO_CONFIG], {
    env: ENV,
    client
  });
  assert.equal(listed.exitCode, 0, listed.stderr);
  const [listedField] = (JSON.parse(listed.stdout) as { data: Record<string, unknown>[] }).data;
  assert.deepEqual(listedField, read);

  // Choices as read are the choices the field has, so they change nothing and stay off the wire.
  const written = await runCli(field(JSON.stringify(listedField)), { env: ENV, client });
  assert.equal(written.exitCode, 0, written.stderr);
  const { choices: _choices, ...rest } = read;
  assert.deepEqual(requests.at(-1)?.body, { fields: { update: [rest] } });
});

// `validation` is how a field read before the API version the client asks for.
// Whether a write takes it is the API's to say, as for any key this copy of
// the spec does not list.
test('validation is sent for the API to judge, like any key this copy does not list', async () => {
  const mock = recording();
  const result = await runCli(field('{"validation":{"required":true}}'), { env: ENV, client: mock.client });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(mock.requests.length, 1);
});

test('null for a key the spec does not let be null is refused, and the key read as null is named', async () => {
  const mock = recording();
  const patched = await runCli(field('{"required":null,"unique":null,"label":"ok"}'), {
    env: ENV,
    client: mock.client
  });
  assert.equal(patched.exitCode, 2);
  assert.match(patched.stderr, new RegExp(`by the openapi.yaml of ${SPEC_DATE} this CLI shipped with:`));
  assert.match(patched.stderr, /\/fields\/update\/0\/required: is null; leave the key out to leave it unchanged/);
  assert.match(patched.stderr, /\/fields\/update\/0\/unique: is null; leave the key out to leave it unchanged/);
  assert.match(patched.stderr, /The request was not sent\. --as-is sends it anyway/);

  // null for a setting clears it, or puts it back to its default: it goes.
  const cleared = await runCli(field('{"range_min":null,"placeholder":null,"label":null}'), {
    env: ENV,
    client: mock.client
  });
  assert.equal(cleared.exitCode, 0, cleared.stderr);
  assert.equal(mock.requests.length, 1);
  mock.requests.length = 0;

  // A choice's quota, which null takes off, goes too.
  const nullable = await runCli(field('{"update":[{"api_code":"c1","quota":null}]}', 'update-choices'), {
    env: ENV,
    client: mock.client
  });
  assert.equal(nullable.exitCode, 0, nullable.stderr);
  assert.equal(mock.requests.length, 1);
  assert.deepEqual(mock.requests[0]?.body, {
    fields: { update_choices: [{ update: [{ api_code: 'c1', quota: null }], field_api_code: 'field_3' }] }
  });
});

test('a choice to update without its api_code is refused with the way in; choices on a field update go', async () => {
  const mock = recording();
  const choices = await runCli(
    field('{"update":[{"value":"a","quota":3}],"add":[{"name":"c","position":1}]}', 'update-choices'),
    { env: ENV, client: mock.client }
  );
  assert.equal(choices.exitCode, 2);
  assert.match(
    choices.stderr,
    /\/fields\/update_choices\/0\/update\/0\/api_code: is required; a choice to update is named by its api_code/
  );
  // position is a key this copy of the spec does not list, which the API may have learned: not this check's to refuse.
  assert.doesNotMatch(choices.stderr, /position/);
  assert.equal(mock.requests.length, 0);

  // Whether an update takes choices is decided by what the field is now — a
  // CascadeDropDown does, a text field turning into a choice field does — which
  // only the server knows, so both go to it.
  const cascade = await runCli(field('{"choices":[{"value":"x","sub_choices":[{"value":"y"}]}]}'), {
    env: ENV,
    client: mock.client
  });
  assert.equal(cascade.exitCode, 0, cascade.stderr);
  const turning = await runCli(field('{"type":"RadioButton","choices":[{"value":"x"}]}'), {
    env: ENV,
    client: mock.client
  });
  assert.equal(turning.exitCode, 0, turning.stderr);
  assert.equal(mock.requests.filter((request) => request.method === 'PATCH').length, 2);
});

test('what a newer spec may take is sent: an unknown key, an unknown value, an unknown field type, a longer list', async () => {
  const mock = recording();
  const sent = await Promise.all([
    runCli(field('{"label":"x","future_option":true}'), { env: ENV, client: mock.client }),
    runCli(field('{"type":"LikertField","label":"x","likert_choice_style":"future"}', 'add'), {
      env: ENV,
      client: mock.client
    }),
    runCli(field('{"type":"HologramField","label":"h","depth":3}', 'add'), { env: ENV, client: mock.client }),
    runCli(['comment', 'create', '--form', 'Kp7mQ2', '--entry', '12', 'x'.repeat(2001), '--config', NO_CONFIG], {
      env: ENV,
      client: mock.client
    })
  ]);
  assert.deepEqual(
    sent.map((result) => result.exitCode),
    [0, 0, 0, 0]
  );
  assert.equal(mock.requests.length, 4);
});

test('a field of a known type is held to that type alone, as its own `type` names it', () => {
  // The server's validation told a LikertField with a stray key about the
  // table's field types as well, and the caller went off to change a type
  // that was right. Here the discriminator picks the shape: what is wrong
  // with the value under it is said for certain, and a stray key, being a
  // key a newer spec may take, is not refused.
  const likert = call('updateForm', {
    path: { form_token: 'Kp7mQ2' },
    body: { fields: { add: [{ type: 'LikertField', label: 'x', required: 'yes', validation: { required: true } }] } }
  });
  assert.deepEqual(preflight(likert), [{ pointer: '/fields/add/0/required', message: 'must be boolean, got "yes"' }]);

  // A required key of the shape the type names is refused; the same key under a type this copy does not know is not.
  const noLabel = call('updateForm', {
    path: { form_token: 'Kp7mQ2' },
    body: { fields: { add: [{ type: 'TextField' }] } }
  });
  assert.deepEqual(preflight(noLabel), [{ pointer: '/fields/add/0/label', message: 'is required' }]);
  const unknown = call('updateForm', {
    path: { form_token: 'Kp7mQ2' },
    body: { fields: { add: [{ type: 'HologramField' }] } }
  });
  assert.deepEqual(preflight(unknown), []);

  // A shape guessed at (anyOf) is not certain enough to refuse on: a choice naming neither value nor name goes.
  const neither = call('updateForm', {
    path: { form_token: 'Kp7mQ2' },
    body: { fields: { update_choices: [{ field_api_code: 'field_3', add: [{ quota: 2 }] }] } }
  });
  assert.deepEqual(preflight(neither), []);
});

test('a form with page breaks that does not start with one is refused, as the API would refuse it', async () => {
  const mock = recording();
  const result = await runCli(
    [
      'form',
      'create',
      '--json',
      '{"name":"x","fields":[{"type":"TextField","label":"a"},{"type":"PageBreak","label":"p"}]}',
      '--config',
      NO_CONFIG
    ],
    { env: ENV, client: mock.client }
  );
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /\/fields\/0: a form with page breaks starts with one; put a PageBreak first/);
  assert.equal(mock.requests.length, 0);
});

test('a command with two requests to make is refused for the second before the first has written', async () => {
  const mock = recording();
  const result = await runCli(
    [
      'form',
      'create',
      '--json',
      '{"name":"x","fields":[{"type":"TextField","label":"a"}],"evaluation_setting":{"limited_time":"30"}}',
      '--config',
      NO_CONFIG
    ],
    { env: ENV, client: mock.client }
  );
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /\/limited_time: must be integer, got "30"/);
  assert.match(result.stderr, /The request was not sent\./);
  assert.doesNotMatch(result.stderr, /was created/);
  assert.equal(mock.requests.length, 0);
});

test('--as-is sends the body anyway, and --output json carries each refusal the way API v1 gives its errors', async () => {
  const mock = recording();
  const asIs = await runCli([...field('{"required":null}'), '--as-is'], { env: ENV, client: mock.client });
  assert.equal(asIs.exitCode, 0, asIs.stderr);
  assert.equal(mock.requests.length, 1);
  assert.deepEqual(mock.requests[0]?.body, { fields: { update: [{ required: null, api_code: 'field_3' }] } });

  const json = await runCli([...field('{"required":null,"unique":"no"}'), '--output', 'json'], {
    env: ENV,
    client: mock.client
  });
  assert.equal(json.exitCode, 2);
  const envelope = JSON.parse(json.stderr) as {
    error: { kind: string; errors: Record<string, unknown>[] };
  };
  assert.equal(envelope.error.kind, 'usage');
  assert.deepEqual(
    envelope.error.errors.map((refusal) => Object.keys(refusal).sort()),
    [
      ['message', 'pointers'],
      ['message', 'pointers']
    ]
  );
  assert.deepEqual(
    envelope.error.errors.map((refusal) => refusal.pointers),
    [['/fields/update/0/required'], ['/fields/update/0/unique']]
  );
});
