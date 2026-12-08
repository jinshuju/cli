import assert from 'node:assert/strict';
import test from 'node:test';
import { runCli } from './cli.js';
import type { HttpRequest } from './http.js';
import { nonconformities } from './testing/conformance.js';

function harness() {
  const requests: HttpRequest[] = [];
  const answer = {
    id: 'lookup1',
    type: 'company',
    outputs: [{ output: 'tax_number', field_api_code: 'field_6' }],
    points: 1
  };
  return {
    requests,
    answer,
    run: (args: string[]) =>
      runCli([...args, '--config', '/dev/null', '--output', 'json'], {
        env: { JINSHUJU_ACCESS_TOKEN: 'test' },
        client: {
          request: async <T>(request: HttpRequest): Promise<T> => {
            assert.deepEqual(nonconformities(request), []);
            requests.push(request);
            return answer as T;
          }
        }
      })
  };
}

test('company and express lookups use the form endpoint for both forms and tables', async () => {
  for (const container of ['--form', '--table']) {
    const h = harness();
    assert.equal((await h.run(['data-enhancement', 'list', container, 'Kp7mQ2'])).exitCode, 0);
    assert.equal(h.requests[0].path, '/api/v1/forms/Kp7mQ2/data_enhancements');
    const company = await h.run([
      'data-enhancement',
      'create',
      container,
      'Kp7mQ2',
      '--type',
      'company',
      '--trigger-field',
      'field_1',
      '--outputs',
      'tax_number,legal_person,invoice_address'
    ]);
    assert.equal(company.exitCode, 0, company.stderr);
    assert.deepEqual(h.requests[1].body, {
      type: 'company',
      trigger_field_api_code: 'field_1',
      outputs: ['tax_number', 'legal_person', 'invoice_address']
    });
    assert.deepEqual(JSON.parse(company.stdout), h.answer);
    const express = await h.run([
      'data-enhancement',
      'create',
      container,
      'Kp7mQ2',
      '--type',
      'express',
      '--trigger-field',
      'field_2',
      '--phone-field',
      'field_3',
      '--outputs',
      'state,company,latest_trace,updated_at'
    ]);
    assert.equal(express.exitCode, 0, express.stderr);
    assert.deepEqual(h.requests[2].body, {
      type: 'express',
      trigger_field_api_code: 'field_2',
      phone_field_api_code: 'field_3',
      outputs: ['state', 'company', 'latest_trace', 'updated_at']
    });
  }
});

test('JSON creates and partial edits keep omitted outputs out and allow clearing the phone field', async () => {
  const h = harness();
  const payload = { type: 'company', trigger_field_api_code: 'field_1', outputs: ['tax_number'] };
  assert.equal(
    (await h.run(['data-enhancement', 'create', '--form', 'Kp7mQ2', '--json', JSON.stringify(payload)])).exitCode,
    0
  );
  assert.deepEqual(h.requests[0].body, payload);
  assert.equal(
    (
      await h.run([
        'data-enhancement',
        'edit',
        'lookup1',
        '--form',
        'Kp7mQ2',
        '--json',
        '{"phone_field_api_code":null}'
      ])
    ).exitCode,
    0
  );
  assert.equal(h.requests[1].method, 'PATCH');
  assert.equal(h.requests[1].path, '/api/v1/forms/Kp7mQ2/data_enhancements/lookup1');
  assert.deepEqual(h.requests[1].body, { phone_field_api_code: null });
  assert.equal(
    (await h.run(['data-enhancement', 'edit', 'lookup1', '--table', 'Kp7mQ2', '--outputs', 'tax_number,legal_person']))
      .exitCode,
    0
  );
  assert.deepEqual(h.requests[2].body, { outputs: ['tax_number', 'legal_person'] });
});

test('a deletion requires --yes and sends only the chosen lookup', async () => {
  const h = harness();
  const args = ['data-enhancement', 'delete', 'lookup1', '--form', 'Kp7mQ2'];
  const refused = await h.run(args);
  assert.equal(refused.exitCode, 2);
  assert.match(refused.stderr, /output fields and their data/);
  assert.equal(h.requests.length, 0);
  assert.equal((await h.run([...args, '--yes'])).exitCode, 0);
  assert.equal(h.requests[0].method, 'DELETE');
  assert.equal(h.requests[0].path, '/api/v1/forms/Kp7mQ2/data_enhancements/lookup1');
});

test('incomplete commands fail before any request', async () => {
  const h = harness();
  for (const args of [
    ['create', '--form', 'Kp7mQ2', '--type', 'company'],
    ['create', '--form', 'Kp7mQ2', '--type', 'company', '--trigger-field', 'field_1'],
    ['edit', 'lookup1', '--form', 'Kp7mQ2'],
    ['list'],
    ['list', '--form', 'Kp7mQ2', '--table', 'Vn4xR8']
  ])
    assert.equal((await h.run(['data-enhancement', ...args])).exitCode, 2);
  assert.equal(h.requests.length, 0);
});

test('help alone exposes discovery, prerequisites, supported outputs and destructive effects', async () => {
  const help = async (args: string[]) => (await runCli([...args, '--help'], { env: {} })).stdout;
  assert.match(await help([]), /data-enhancement.*工商信息/);
  const resource = await help(['data-enhancement']);
  assert.match(resource, /bank_account/);
  assert.match(resource, /latest_trace/);
  assert.match(resource, /AI points/);
  const create = await help(['data-enhancement', 'create']);
  assert.match(create, /suggestions shown while typing, abbreviations included/);
  assert.match(create, /full name or tax number only/);
  assert.match(create, /within 24 hours costs nothing/);
  assert.match(create, /SF and ZTO/);
  assert.match(create, /does not itself fill existing entries/);
  assert.match(await help(['data-enhancement', 'edit']), /replaces the whole selection/);
  assert.match(await help(['data-enhancement', 'delete']), /output fields and their data/);
});
