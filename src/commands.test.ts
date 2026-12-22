import test, { after } from 'node:test';
import assert from 'node:assert/strict';

import { existsSync, mkdtempSync, readFileSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runCli, type CliRuntime } from './cli.js';
import { awaitImport } from './commands/entry.js';
import { HttpError, TransportError, withQuery, type HttpRequest } from './http.js';
import { unansweredLookups } from './spec.js';
import { nonconformities } from './testing/conformance.js';
import { VERSION } from './version.js';

/** What the client would have put on the wire: the path with its query. */
const url = (request: HttpRequest): string => withQuery(request.path, request.query);

/**
 * A path with no file behind it, so a test never reads the config of whoever is
 * running it. Without this the suite passes or fails by what is in the
 * developer's ~/.jinshuju/config.json, and CI — which has none — would never
 * show it.
 */
const NO_CONFIG = join(mkdtempSync(join(tmpdir(), 'jsj-test-')), 'config.json');

function cli(args: string[], runtime: CliRuntime = {}) {
  return runCli([...args, '--config', NO_CONFIG], runtime);
}

/**
 * What the suite sent that openapi.yaml would not take. `call` checks every
 * request it builds; this catches one that was built some other way — a path
 * written out by hand, a body added after — and so never was.
 */
const nonconforming: string[] = [];

function conform(request: HttpRequest): void {
  nonconforming.push(...nonconformities(request));
}

after(() => assert.deepEqual(nonconforming, [], 'requests openapi.yaml would refuse'));

/**
 * A client that answers every request, and keeps it. `lenient` is for the tests
 * whose point is a request this copy of the spec does not describe, sent anyway
 * because the API may have learned it since.
 */
function createMockClient({ lenient = false }: { lenient?: boolean } = {}) {
  const requests: HttpRequest[] = [];
  return {
    requests,
    client: {
      async request<T>(request: HttpRequest): Promise<T> {
        requests.push(request);
        if (!lenient) conform(request);
        return { ok: true, request } as T;
      }
    }
  };
}

test('form create posts API v1 payload without injecting api_code', async () => {
  const mock = createMockClient();
  const payload = {
    name: '活动报名表',
    fields: [
      { type: 'TextField', label: '姓名', required: true },
      { type: 'MobileField', label: '手机号', required: true }
    ]
  };

  const result = await cli(['form', 'create', '--json', JSON.stringify(payload), '--output', 'json'], {
    env: { JINSHUJU_ACCESS_TOKEN: 'tok' },
    client: mock.client
  });

  assert.equal(result.exitCode, 0);
  assert.equal(mock.requests[0].method, 'POST');
  assert.equal(mock.requests[0].path, '/api/v1/forms');
  assert.deepEqual(mock.requests[0].body, payload);
  assert.equal(JSON.stringify(mock.requests[0].body).includes('api_code'), false);
});

test('form and table create check the shape of the payload, and leave the type vocabulary to the server', async () => {
  const env = { JINSHUJU_ACCESS_TOKEN: 'tok' };

  // A type this CLI's copy of the spec does not list goes through: the server
  // may have learned it since this CLI was installed, and `field types`, which
  // asks the server, would already be listing it.
  const unknownType = createMockClient({ lenient: true });
  const sent = await cli(['form', 'create', '--json', '{"name":"x","fields":[{"type":"HologramField","label":"h"}]}'], {
    env,
    client: unknownType.client
  });
  assert.equal(sent.exitCode, 0);
  assert.equal(unknownType.requests.length, 1);

  const noName = await cli(['form', 'create', '--json', '{"fields":[]}'], { env, client: createMockClient().client });
  assert.equal(noName.exitCode, 2);
  assert.match(noName.stderr, /needs a non-empty "name"/);

  const noType = await cli(['table', 'create', '--json', '{"name":"t","fields":[{"label":"a"}]}'], {
    env,
    client: createMockClient().client
  });
  assert.equal(noType.exitCode, 2);
  assert.match(noType.stderr, /fields\[0\] needs a "type"/);

  const withCode = await cli(
    ['table', 'create', '--json', '{"name":"t","fields":[{"type":"TextArea","api_code":"field_1"}]}'],
    {
      env,
      client: createMockClient().client
    }
  );
  assert.equal(withCode.exitCode, 2);
  assert.match(withCode.stderr, /api_code/);
});

test('text output for API commands prints a human-readable response instead of JSON or placeholders', async () => {
  const client = {
    async request<T>(): Promise<T> {
      return {
        total: 2,
        count: 2,
        data: [
          { token: 'BaLZpn', name: '报名表', status: 'active', fields: [{ type: 'TextField' }] },
          { token: 'Cx9Kq2', name: '反馈表', status: 'archived', fields: [] }
        ]
      } as T;
    }
  };

  const result = await cli(['entry', 'list', '--form', 'BaLZpn', '--view', 'Mixqc1', '--output', 'text'], {
    env: { JINSHUJU_ACCESS_TOKEN: 'tok' },
    client
  });

  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /total: 2/);
  assert.match(result.stdout, /token\s+name\s+status/);
  assert.match(result.stdout, /BaLZpn\s+报名表\s+active/);
  assert.doesNotMatch(result.stdout, /"total": 2/);
  assert.doesNotMatch(result.stdout, /Entries fetched/);
});

test('form get renders its fields as a table in text output', async () => {
  const client = {
    async request<T>(): Promise<T> {
      return {
        name: '活动报名表',
        token: 'Kp7mQ2',
        fields: [
          { api_code: 'field_1', label: '序号', type: 'NumberField', private: false, required: false },
          {
            api_code: 'field_2',
            label: '会员等级',
            type: 'RadioButton',
            private: false,
            choices: [{ api_code: 'Vn4x', value: '金卡' }]
          }
        ]
      } as T;
    }
  };

  const result = await cli(['form', 'get', 'Kp7mQ2', '--output', 'text'], {
    env: { JINSHUJU_ACCESS_TOKEN: 'tok' },
    client
  });

  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /name: 活动报名表/);
  assert.match(result.stdout, /fields:\n/);
  assert.match(result.stdout, /api_code\s+label\s+type/);
  assert.match(result.stdout, /field_1\s+序号\s+NumberField/);
  assert.match(result.stdout, /field_2\s+会员等级\s+RadioButton/);
  assert.doesNotMatch(result.stdout, /"label"/);
});

test('nested objects are indented instead of dumped as JSON, and long strings are clipped', async () => {
  const richText = `<figure>${'x'.repeat(400)}</figure>`;
  const client = {
    async request<T>(): Promise<T> {
      return {
        token: 'Kp7mQ2',
        setting: {
          success_message: '提交成功',
          success_message_rich_text: richText,
          success_redirect_fields: [],
          fill_frequency: { fill_type: 'unlimited', cycles_per_period: 1 }
        }
      } as T;
    }
  };

  const result = await cli(['form', 'get', 'Kp7mQ2', '--output', 'text'], {
    env: { JINSHUJU_ACCESS_TOKEN: 'tok' },
    client
  });

  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /^setting:$/m);
  assert.match(result.stdout, /^ {2}success_message: 提交成功$/m);
  assert.match(result.stdout, /^ {2}success_redirect_fields: \(empty\)$/m);
  assert.match(result.stdout, /^ {2}fill_frequency:$/m);
  assert.match(result.stdout, /^ {4}fill_type: unlimited$/m);
  assert.doesNotMatch(result.stdout, /"fill_type"/);
  assert.match(result.stdout, new RegExp(`… \\(${richText.length} chars\\)`));
  assert.equal(result.stdout.includes(richText), false);
});

test('table columns line up when cells hold full-width characters', async () => {
  const client = {
    async request<T>(): Promise<T> {
      return {
        data: [
          { token: 'BaLZpn', name: '报名表' },
          { token: 'Cx9Kq2', name: 'feedback' }
        ]
      } as T;
    }
  };

  const result = await cli(['entry', 'list', '--form', 'BaLZpn', '--output', 'text'], {
    env: { JINSHUJU_ACCESS_TOKEN: 'tok' },
    client
  });

  const lines = result.stdout.trimEnd().split('\n');
  assert.equal(result.exitCode, 0);
  // 报名表 is three characters and eight terminal cells wide, same as feedback.
  // Found by content, not by line number: what precedes the rows is the
  // response envelope, and asserting its height tests the wrong thing.
  const row = (token: string) => lines.find((line) => line.startsWith(token));
  assert.equal(row('BaLZpn'), 'BaLZpn  报名表  ');
  assert.equal(row('Cx9Kq2'), 'Cx9Kq2  feedback');
});

test('--labels heads each column with the field label instead of losing the column', async () => {
  const client = {
    async request<T>(): Promise<T> {
      return {
        data: [
          {
            token: 'qGJ3LC',
            serial_number: 1,
            field_1: { label: '姓名', value: '张春明' },
            field_2: { label: '手机号', value: '13800138000' }
          }
        ]
      } as T;
    }
  };

  const result = await cli(['entry', 'list', '--form', 'Kp7mQ2', '--labels', '--output', 'text'], {
    env: { JINSHUJU_ACCESS_TOKEN: 'tok' },
    client
  });

  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /token\s+serial_number\s+姓名\s+手机号/);
  assert.match(result.stdout, /qGJ3LC\s+1\s+张春明\s+13800138000/);
  // The pair itself never reaches the page: the label is the heading, the value the cell.
  assert.doesNotMatch(result.stdout, /"label"/);
});

test('a summary keeps its buckets, by giving up the table for the rows that carry one', async () => {
  const client = {
    async request<T>(): Promise<T> {
      return {
        fields: [
          {
            api_code: 'field_4',
            label: '骑行水平',
            kind: 'choice',
            answered: 3,
            buckets: [
              { label: '新手', count: 1, ratio: 0.3333 },
              { label: '老炮', count: 2, ratio: 0.6667 }
            ]
          }
        ],
        tz: 'Asia/Shanghai'
      } as T;
    }
  };

  const result = await cli(['entry', 'summary', '--form', 'Kp7mQ2', '--output', 'text'], {
    env: { JINSHUJU_ACCESS_TOKEN: 'tok' },
    client
  });

  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /^ {2}label: 骑行水平$/m);
  assert.match(result.stdout, /^ {2}buckets:$/m);
  assert.match(result.stdout, /^ {4}label\s+count\s+ratio\s*$/m);
  assert.match(result.stdout, /^ {4}新手\s+1\s+0\.3333$/m);
  assert.match(result.stdout, /^tz: Asia\/Shanghai$/m);
});

test("split stats keep each bucket's forms in text output", async () => {
  const row = { token: 'Kp7mQ2', name: '报修单', kind: 'form', fill_count: 8 };
  const client = {
    async request<T>(): Promise<T> {
      return {
        total: 8,
        data: [row],
        buckets: [
          { from: '2026-09-28', to: '2026-09-28', total: 8, data: [row] },
          { from: '2026-09-29', to: '2026-09-29', total: 0, data: [] }
        ]
      } as T;
    }
  };

  const result = await cli(['entry', 'stats', '--from', '2026-09-28', '--to', '2026-09-29', '--by', 'day'], {
    env: { JINSHUJU_API_KEY: 'key', JINSHUJU_API_SECRET: 'secret' },
    client
  });

  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /^ {2}from: 2026-09-28$/m);
  assert.match(result.stdout, /^ {2}Kp7mQ2\s+报修单\s+form\s+8\s*$/m);
});

test('an empty bucket list is no reason to give up the table', async () => {
  const client = {
    async request<T>(): Promise<T> {
      return {
        fields: [
          { api_code: 'field_4', label: '骑行水平', answered: 0, buckets: [] },
          { api_code: 'field_6', label: '交通方式', answered: 0, buckets: [] }
        ]
      } as T;
    }
  };

  const result = await cli(['entry', 'summary', '--form', 'Kp7mQ2', '--output', 'text'], {
    env: { JINSHUJU_ACCESS_TOKEN: 'tok' },
    client
  });

  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /^ {2}api_code\s+label\s+answered$/m);
  assert.match(result.stdout, /^ {2}field_4\s+骑行水平\s+0\s*$/m);
});

test('a listing spends its width on the values, and on timestamps only if they still fit', async () => {
  const rows = [
    {
      token: 'BaLZpn',
      serial_number: 1,
      created_at: '2026-09-22',
      updated_at: '2026-09-22',
      field_1: '张三',
      field_2: '13800138000'
    }
  ];
  const client = {
    async request<T>(): Promise<T> {
      return { data: rows } as T;
    }
  };
  const args = ['entry', 'list', '--form', 'Kp7mQ2', '--output', 'text'];
  const env = { JINSHUJU_ACCESS_TOKEN: 'tok' };

  const wide = await cli(args, { env, client, width: 200 });
  assert.equal(wide.exitCode, 0);
  // Payload order puts the timestamps third; the reader wants them last.
  assert.match(wide.stdout, /token\s+serial_number\s+field_1\s+field_2\s+created_at\s+updated_at/);

  const narrow = await cli(args, { env, client, width: 40 });
  assert.equal(narrow.exitCode, 0);
  assert.match(narrow.stdout, /token\s+serial_number\s+field_1\n/);
  assert.doesNotMatch(narrow.stdout, /created_at/);
});

test('API command errors are returned as CLI errors instead of uncaught promise rejections', async () => {
  const result = await cli(['form', 'list'], { env: {} });

  assert.equal(result.exitCode, 3);
  assert.match(result.stderr, /Missing authentication/);
});

test('entry list forwards the cursor back verbatim', async () => {
  const mock = createMockClient();

  const result = await cli(['entry', 'list', '--form', 'BaLZpn', '--next', '51'], {
    env: { JINSHUJU_ACCESS_TOKEN: 'tok' },
    client: mock.client
  });

  assert.equal(result.exitCode, 0);
  assert.equal(mock.requests[0].method, 'GET');
  assert.equal(url(mock.requests[0]), '/api/v1/forms/BaLZpn/entries?next=51');
});

test('form list and a view listing also forward the cursor', async () => {
  const formList = createMockClient();
  const viewEntries = createMockClient();

  await cli(['form', 'list', '--next', '60cc514761936ced06123456'], {
    env: { JINSHUJU_ACCESS_TOKEN: 'tok' },
    client: formList.client
  });
  await cli(['entry', 'list', '--form', 'BaLZpn', '--view', 'Mixqc1', '--next', '51'], {
    env: { JINSHUJU_ACCESS_TOKEN: 'tok' },
    client: viewEntries.client
  });

  assert.equal(url(formList.requests[0]), '/api/v1/forms?next=60cc514761936ced06123456');
  assert.equal(url(viewEntries.requests[0]), '/api/v1/forms/BaLZpn/views/Mixqc1/entries?next=51');
});

test('--limit rides along on listings, including the two without a cursor', async () => {
  const entries = createMockClient();
  const folders = createMockClient();
  const members = createMockClient();
  const env = { JINSHUJU_ACCESS_TOKEN: 'tok' };

  await cli(['entry', 'list', '--form', 'BaLZpn', '--limit', '5'], { env, client: entries.client });
  await cli(['folder', 'list', '--limit', '5'], { env, client: folders.client });
  await cli(['account', 'member', 'list', '--limit', '5'], { env, client: members.client });

  assert.equal(url(entries.requests[0]), '/api/v1/forms/BaLZpn/entries?limit=5');
  assert.equal(url(folders.requests[0]), '/api/v1/folders?limit=5');
  assert.equal(url(members.requests[0]), '/api/v1/billing_account/users?limit=5');
});

test('folder get reads the one folder a folder_token names', async () => {
  const mock = createMockClient();

  await cli(['folder', 'get', 'Fd2xK8'], { env: { JINSHUJU_ACCESS_TOKEN: 'tok' }, client: mock.client });

  assert.equal(mock.requests[0].method, 'GET');
  assert.equal(url(mock.requests[0]), '/api/v1/folders/Fd2xK8');
});

test('account me asks who is signed in, not what the account holds', async () => {
  const mock = createMockClient();
  await cli(['account', 'me'], {
    env: { JINSHUJU_ACCESS_TOKEN: 'tok' },
    client: mock.client
  });

  assert.equal(mock.requests[0]?.method, 'GET');
  assert.equal(url(mock.requests[0]), '/api/v1/me');
});

test('merchant, transaction, refund and payout ask the 小金商户 endpoints, a list of statuses comma-joined as the spec spells it', async () => {
  const mock = createMockClient();
  const env = { JINSHUJU_API_KEY: 'key', JINSHUJU_API_SECRET: 'secret' };

  await cli(['merchant', 'get'], { env, client: mock.client });
  await cli(
    [
      'transaction',
      'list',
      '--from',
      '2026-09-01',
      '--to',
      '2026-09-28',
      '--status',
      'refunded',
      '--status',
      'partial_refunded',
      '--form',
      'Kp7mQ2',
      '--limit',
      '20'
    ],
    { env, client: mock.client }
  );
  await cli(['transaction', 'aggregate', '--group-by', 'channel'], { env, client: mock.client });
  await cli(['refund', 'list', '--status', 'success', '--include', 'stats'], { env, client: mock.client });
  await cli(['payout', 'list', '--next', '2'], { env, client: mock.client });

  assert.deepEqual(mock.requests.map(url), [
    '/api/v1/trade/merchant',
    '/api/v1/trade/transactions?start_date=2026-09-01&end_date=2026-09-28' +
      '&paid_status=refunded%2Cpartial_refunded&form_token=Kp7mQ2&limit=20',
    '/api/v1/trade/transactions/aggregate?group_by=payment_channel',
    '/api/v1/trade/refunds?status=success&include=stats',
    '/api/v1/trade/payouts?next=2'
  ]);
});

test('transaction list refuses a status the API does not have', async () => {
  const result = await cli(['transaction', 'list', '--status', 'gone'], {
    env: { JINSHUJU_API_KEY: 'key', JINSHUJU_API_SECRET: 'secret' },
    client: createMockClient().client
  });

  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /--status must be one of/);
});

test('transaction list --all follows the page the API hands back', async () => {
  const requests: HttpRequest[] = [];
  const client = {
    async request<T>(request: HttpRequest): Promise<T> {
      requests.push(request);
      const next = request.query?.next;
      return (next ? { transactions: [{ trade_no: 'T2' }] } : { transactions: [{ trade_no: 'T1' }], next: '2' }) as T;
    }
  };
  const result = await cli(['transaction', 'list', '--all', '--output', 'json'], {
    env: { JINSHUJU_API_KEY: 'key', JINSHUJU_API_SECRET: 'secret' },
    client
  });

  assert.equal(result.exitCode, 0);
  assert.deepEqual(requests.map(url), ['/api/v1/trade/transactions', '/api/v1/trade/transactions?next=2']);
  assert.match(result.stdout, /T1[\s\S]*T2/);
});

test('account paid-feature, account invoice, account payment and sms status read their own endpoints', async () => {
  const mock = createMockClient();
  const env = { JINSHUJU_API_KEY: 'key', JINSHUJU_API_SECRET: 'secret' };

  await cli(['account', 'paid-feature', 'list'], { env, client: mock.client });
  await cli(['account', 'invoice', 'list'], { env, client: mock.client });
  await cli(['account', 'payment', 'list', '--verb', 'sms_charge', '--limit', '10', '--with-balance'], {
    env,
    client: mock.client
  });
  await cli(['sms', 'status'], { env, client: mock.client });

  assert.deepEqual(mock.requests.map(url), [
    '/api/v1/billing_account/paid_features',
    '/api/v1/billing_account/invoices',
    '/api/v1/billing_account/payment_histories?verb=sms_charge&limit=10&include_balance=true',
    '/api/v1/sms/audit_statuses'
  ]);
});

const LICENSE_IMAGE = join(mkdtempSync(join(tmpdir(), 'jsj-')), 'license.bmp');
writeFileSync(LICENSE_IMAGE, 'BM');

function licenseUploadingClient() {
  let uploads = 0;
  const requests: HttpRequest[] = [];
  return {
    requests,
    client: {
      async request<T>(request: HttpRequest): Promise<T> {
        requests.push(request);
        conform(request);
        return (request.form ? { attachment_id: `ul_${++uploads}` } : { status: 'CHECKING' }) as T;
      }
    }
  };
}

test('sms signature create uploads each license image, then applies with their ids', async () => {
  const mock = licenseUploadingClient();

  const result = await cli(
    [
      'sms',
      'signature',
      'create',
      '小金培训',
      '--license',
      LICENSE_IMAGE,
      '--company-name',
      '小金培训有限公司',
      '--company-id',
      '91110000MA00000000',
      '--id-card-front',
      LICENSE_IMAGE,
      '--id-card-back',
      LICENSE_IMAGE,
      '--id-card-name',
      '张三',
      '--id-card-number',
      '110101199001011234',
      '--mobile',
      '13800000000'
    ],
    { env: WRITE_ENV, client: mock.client }
  );

  assert.equal(result.exitCode, 0);
  assert.deepEqual(
    mock.requests.map((request) => request.path),
    [
      '/api/v1/user/license_attachments',
      '/api/v1/user/license_attachments',
      '/api/v1/user/license_attachments',
      '/api/v1/sms/signatures'
    ]
  );
  assert.deepEqual(mock.requests[3].body, {
    signature: '小金培训',
    company_name: '小金培训有限公司',
    company_id: '91110000MA00000000',
    id_card_name: '张三',
    id_card_number: '110101199001011234',
    identity_mobile: '13800000000',
    license_attachment_ids: ['ul_1'],
    id_card_front_attachment_id: 'ul_2',
    id_card_back_attachment_id: 'ul_3'
  });
  assert.equal(((mock.requests[0].form as FormData).get('file') as File).type, 'image/bmp');
});

test('sms signature create uploads nothing when any of its images cannot go up', async () => {
  const signature = (back: string) => [
    'sms',
    'signature',
    'create',
    '小金培训',
    '--license',
    LICENSE_IMAGE,
    '--company-name',
    '小金培训有限公司',
    '--company-id',
    '91110000MA00000000',
    '--id-card-front',
    LICENSE_IMAGE,
    '--id-card-back',
    back,
    '--id-card-name',
    '张三',
    '--id-card-number',
    '110101199001011234',
    '--mobile',
    '13800000000'
  ];
  const tooLarge = join(mkdtempSync(join(tmpdir(), 'jsj-')), 'back.jpg');
  writeFileSync(tooLarge, Buffer.alloc(5 * 1024 * 1024 + 1));

  for (const [back, reason] of [
    ['./missing.jpg', /could not read \.\/missing\.jpg/],
    ['package.json', /package\.json is not a jpg, jpeg, png or bmp image/],
    [tooLarge, /back\.jpg is over 5 MB/]
  ] as const) {
    const mock = licenseUploadingClient();
    const result = await cli(signature(back), { env: WRITE_ENV, client: mock.client });

    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, reason);
    assert.equal(mock.requests.length, 0);
  }
});

test('sms signature create uploads nothing until every required flag is there', async () => {
  const mock = createMockClient();

  const result = await cli(['sms', 'signature', 'create', '小金培训', '--license', LICENSE_IMAGE], {
    env: WRITE_ENV,
    client: mock.client
  });

  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /--company-name <name> is required/);
  assert.equal(mock.requests.length, 0);
});

test('sms signature create sends the type it is given', async () => {
  const mock = licenseUploadingClient();

  await cli(
    [
      'sms',
      'signature',
      'create',
      '小金验证',
      '--type',
      'verification',
      '--license',
      LICENSE_IMAGE,
      '--company-name',
      '小金培训有限公司',
      '--company-id',
      '91110000MA00000000',
      '--id-card-front',
      LICENSE_IMAGE,
      '--id-card-back',
      LICENSE_IMAGE,
      '--id-card-name',
      '张三',
      '--id-card-number',
      '110101199001011234',
      '--mobile',
      '13800000000'
    ],
    { env: WRITE_ENV, client: mock.client }
  );

  assert.equal((mock.requests[3].body as Record<string, unknown>).type, 'verification');
});

test('sms signature update sends only what its flags give, uploading the files among them', async () => {
  const mock = licenseUploadingClient();

  const result = await cli(
    ['sms', 'signature', 'update', '6512a1c2d3e4f5a6b7c8d9d3', '--signature', '小金课堂', '--license', LICENSE_IMAGE],
    { env: WRITE_ENV, client: mock.client }
  );

  assert.equal(result.exitCode, 0);
  assert.equal(mock.requests[1].method, 'PATCH');
  assert.equal(mock.requests[1].path, '/api/v1/sms/signatures/6512a1c2d3e4f5a6b7c8d9d3');
  assert.deepEqual(mock.requests[1].body, { license_attachment_ids: ['ul_1'], signature: '小金课堂' });
});

test('sms signature delete and sms template delete want --yes before they send anything', async () => {
  const mock = createMockClient();
  const run = (args: string[]) => cli(['sms', ...args], { env: WRITE_ENV, client: mock.client });

  const unconfirmed = await run(['signature', 'delete', '6512a1c2d3e4f5a6b7c8d9d3']);
  assert.notEqual(unconfirmed.exitCode, 0);
  assert.match(unconfirmed.stderr, /pass --yes/);
  assert.equal(mock.requests.length, 0);

  await run(['signature', 'delete', '6512a1c2d3e4f5a6b7c8d9d3', '--yes']);
  await run(['template', 'delete', '6512a1c2d3e4f5a6b7c8d9e0', '--yes']);

  assert.deepEqual(
    mock.requests.map((request) => `${request.method} ${request.path}`),
    ['DELETE /api/v1/sms/signatures/6512a1c2d3e4f5a6b7c8d9d3', 'DELETE /api/v1/sms/templates/6512a1c2d3e4f5a6b7c8d9e0']
  );
});

test('sms signature list and sms template list send their filters and page with next', async () => {
  const mock = createMockClient();
  const run = (args: string[]) => cli(['sms', ...args], { env: WRITE_ENV, client: mock.client });

  await run(['signature', 'list', '--status', 'FAIL', '--limit', '10']);
  await run(['template', 'list', '--keyword', '开课', '--scope', 'shared', '--signature-id', 'sig_1', '--next', '50']);

  assert.deepEqual(mock.requests.map(url), [
    '/api/v1/sms/signatures?status=FAIL&limit=10',
    `/api/v1/sms/templates?q=${encodeURIComponent('开课')}&scope=shared&signature_id=sig_1&next=50`
  ]);
});

test('sms template create and update send what their flags say', async () => {
  const mock = createMockClient();
  const run = (args: string[]) => cli(['sms', 'template', ...args], { env: WRITE_ENV, client: mock.client });

  await run(['create', '--signature', '小金培训', '--content', '明天开课', '--description', '课程提醒']);
  await run(['update', '6512a1c2d3e4f5a6b7c8d9e0', '--content', '后天开课']);

  assert.deepEqual(mock.requests[0].body, {
    signature: '小金培训',
    content: '明天开课',
    apply_description: '课程提醒'
  });
  assert.equal(mock.requests[1].path, '/api/v1/sms/templates/6512a1c2d3e4f5a6b7c8d9e0');
  assert.deepEqual(mock.requests[1].body, { content: '后天开课' });
});

test('sms template create sends each --variable in order, keeping the colons of its example', async () => {
  const mock = createMockClient();
  const run = (args: string[]) => cli(['sms', 'template', ...args], { env: WRITE_ENV, client: mock.client });

  await run([
    'create',
    '--signature',
    '小金培训',
    '--content',
    '$(var_1)，课程 $(var_2) 开课',
    '--variable',
    '姓名:name:姓名，示例：张三',
    '--variable',
    '开课时间:time:2026-10-27 09:00'
  ]);
  const malformed = await run(['create', '--signature', '小金培训', '--content', '$(var_1)', '--variable', '姓名']);

  assert.deepEqual(mock.requests[0].body, {
    signature: '小金培训',
    content: '$(var_1)，课程 $(var_2) 开课',
    variables: [
      { label: '姓名', type: 'name', example: '姓名，示例：张三' },
      { label: '开课时间', type: 'time', example: '2026-10-27 09:00' }
    ]
  });
  assert.match(malformed.stderr, /--variable must be '<label>:<type>:<example>', got "姓名"/);
  assert.equal(mock.requests.length, 1);
});

test('sms send estimates with --estimate, sends with --yes, and sends nothing with neither', async () => {
  const mock = createMockClient();
  const run = (args: string[]) =>
    cli(['sms', 'send', '--form', 'Kp7mQ2', '--field', 'field_2', '--template-id', 'tpl_1', ...args], {
      env: WRITE_ENV,
      client: mock.client
    });

  const unconfirmed = await run(['--select-all']);
  assert.notEqual(unconfirmed.exitCode, 0);
  assert.match(unconfirmed.stderr, /pass --estimate to see what it takes, or --yes to send/);
  const both = await run(['--select-all', '--estimate', '--yes']);
  assert.match(both.stderr, /--estimate and --yes are alternatives/);
  assert.equal(mock.requests.length, 0);

  await run(['--filter', 'field_5 eq 已报名', '--placeholder', 'field_1', '--estimate']);
  await run([
    '--select-all',
    '--placeholder',
    '',
    '--placeholder',
    'field_1',
    '--send-at',
    '2026-10-24T09:00:00+08:00',
    '--manual',
    '--yes'
  ]);

  assert.equal(mock.requests[0].method, 'GET');
  assert.equal(mock.requests[0].path, '/api/v1/forms/Kp7mQ2/sms_tasks/estimate');
  assert.deepEqual(mock.requests[0].query, {
    entry_field: 'field_2',
    filters: JSON.stringify([{ field: 'field_5', operator: 'eq', value: '已报名' }]),
    sms_template_id: 'tpl_1',
    placeholder_keys: ['field_1']
  });
  assert.equal(mock.requests[1].method, 'POST');
  assert.equal(mock.requests[1].path, '/api/v1/forms/Kp7mQ2/sms_tasks');
  assert.deepEqual(mock.requests[1].body, {
    entry_field: 'field_2',
    select_all: true,
    sms_template_id: 'tpl_1',
    placeholder_keys: ['', 'field_1'],
    send_at: '2026-10-24T09:00:00+08:00',
    auto_send: false
  });
});

test('sms task change and resend estimate or send by their flags, and revoke and send act on the task', async () => {
  const mock = createMockClient();
  const run = (args: string[]) =>
    cli(['sms', 'task', ...args, '--form', 'Kp7mQ2'], { env: WRITE_ENV, client: mock.client });

  const unconfirmed = await run(['send', 'task_1']);
  assert.match(unconfirmed.stderr, /pass --yes to send/);
  assert.equal(mock.requests.length, 0);

  await run(['change', 'task_1', '--template-id', 'tpl_2', '--estimate']);
  await run(['change', 'task_1', '--template-id', 'tpl_2', '--field', 'field_3', '--yes']);
  await run(['resend', 'task_1', '--status', 'FAILED', '--filter', 'serial_number none_in 3,8', '--estimate']);
  await run(['resend', 'task_1', '--status', 'FAILED', '--filter', 'serial_number none_in 3,8', '--yes']);
  await run(['revoke', 'task_1']);
  await run(['send', 'task_1', '--yes']);
  await run(['activities', 'task_1', '--status', 'FAILED', '--mobile', '13800000001']);

  assert.deepEqual(
    mock.requests.map((request) => `${request.method} ${request.path}`),
    [
      'GET /api/v1/forms/Kp7mQ2/sms_tasks/task_1/estimate',
      'PATCH /api/v1/forms/Kp7mQ2/sms_tasks/task_1',
      'GET /api/v1/forms/Kp7mQ2/sms_tasks/task_1/resend/estimate',
      'POST /api/v1/forms/Kp7mQ2/sms_tasks/task_1/resend',
      'PATCH /api/v1/forms/Kp7mQ2/sms_tasks/task_1',
      'PATCH /api/v1/forms/Kp7mQ2/sms_tasks/task_1/auto_send',
      'GET /api/v1/forms/Kp7mQ2/sms_tasks/task_1/activities'
    ]
  );
  assert.deepEqual(mock.requests[0].query, { sms_template_id: 'tpl_2' });
  assert.deepEqual(mock.requests[1].body, { entry_field: 'field_3', sms_template_id: 'tpl_2' });
  assert.deepEqual(mock.requests[3].body, {
    status: 'FAILED',
    filters: [{ field: 'serial_number', operator: 'none_in', value: ['3', '8'] }]
  });
  assert.deepEqual(mock.requests[4].body, { revoked: true });
  assert.deepEqual(mock.requests[6].query, { status: 'FAILED', mobile: '13800000001' });
});

test('email send wants a subject and content only to send, and lists the SMTP accounts to send through', async () => {
  const mock = createMockClient();
  const run = (args: string[]) => cli(['email', ...args], { env: WRITE_ENV, client: mock.client });

  await run([
    'send',
    '--form',
    'Kp7mQ2',
    '--field',
    'field_3',
    '--select-all',
    '--smtp-account-id',
    'smtp_1',
    '--estimate'
  ]);
  const untitled = await run(['send', '--form', 'Kp7mQ2', '--field', 'field_3', '--select-all', '--yes']);
  assert.match(untitled.stderr, /--subject is required/);
  await run([
    'send',
    '--form',
    'Kp7mQ2',
    '--field',
    'field_3',
    '--keyword',
    '张三',
    '--subject',
    '上课提醒',
    '--content',
    '<p>明天见</p>',
    '--yes'
  ]);
  await run(['task', 'resend', 'task_1', '--form', 'Kp7mQ2', '--status', 'ALL', '--yes']);
  await run(['smtp-account', 'list']);

  assert.deepEqual(
    mock.requests.map((request) => `${request.method} ${request.path}`),
    [
      'GET /api/v1/forms/Kp7mQ2/email_tasks/estimate',
      'POST /api/v1/forms/Kp7mQ2/email_tasks',
      'POST /api/v1/forms/Kp7mQ2/email_tasks/task_1/resend',
      'GET /api/v1/smtp_accounts'
    ]
  );
  assert.deepEqual(mock.requests[0].query, { entry_field: 'field_3', select_all: 'true', smtp_account_id: 'smtp_1' });
  assert.deepEqual(mock.requests[1].body, {
    entry_field: 'field_3',
    keyword: '张三',
    subject: '上课提醒',
    content: '<p>明天见</p>'
  });
  assert.deepEqual(mock.requests[2].body, { status: 'ALL' });
});

test('message send wants --yes, and sends what the flags give', async () => {
  const mock = createMockClient();
  const run = (args: string[]) => cli(['message', 'send', ...args], { env: WRITE_ENV, client: mock.client });

  const unconfirmed = await run(['--type', 'wxwork', '--channel', 'ch_1', '--content', '吃饭啦']);
  assert.match(unconfirmed.stderr, /pass --estimate to see what it takes, or --yes to send/);
  await run([
    '--type',
    'wxwork',
    '--channel',
    'ch_1',
    '--content',
    '今天是星期三，吃饭啦',
    '--mention',
    '13800000000',
    '--mention',
    '@all',
    '--idempotency-key',
    'run-1',
    '--yes'
  ]);
  await run([
    '--type',
    'email',
    '--to',
    'a@example.com',
    '--to',
    'b@example.com',
    '--title',
    '上课提醒',
    '--content',
    '明天见',
    '--yes'
  ]);
  await run([
    '--type',
    'sms',
    '--channel',
    'ch_2',
    '--to',
    '13800000000',
    '--variable',
    'var_1=张三',
    '--variable',
    'var_2=a=b',
    '--yes'
  ]);
  await run([
    '--type',
    'webhook',
    '--channel',
    'ch_3',
    '--form',
    'Kp7mQ2',
    '--entry',
    '1282',
    '--entry',
    '1283',
    '--yes'
  ]);
  await run(['--type', 'webhook', '--channel', 'ch_3', '--body', '{"report": "orders",  "order_count":1 }', '--yes']);
  const malformed = await run([
    '--type',
    'sms',
    '--channel',
    'ch_2',
    '--to',
    '13800000000',
    '--variable',
    '张三',
    '--yes'
  ]);
  assert.match(malformed.stderr, /--variable must be '<name>=<value>'/);

  assert.deepEqual(
    mock.requests.map((request) => `${request.method} ${request.path}`),
    [
      'POST /api/v1/messages',
      'POST /api/v1/messages',
      'POST /api/v1/messages',
      'POST /api/v1/messages',
      'POST /api/v1/messages'
    ]
  );
  assert.deepEqual(mock.requests[0].body, {
    type: 'wxwork',
    channel_id: 'ch_1',
    content: '今天是星期三，吃饭啦',
    mentioned_mobile_list: ['13800000000', '@all'],
    idempotency_key: 'run-1'
  });
  assert.deepEqual(mock.requests[1].body, {
    type: 'email',
    to: ['a@example.com', 'b@example.com'],
    title: '上课提醒',
    content: '明天见'
  });
  assert.deepEqual(mock.requests[2].body, {
    type: 'sms',
    channel_id: 'ch_2',
    to: ['13800000000'],
    variables: { var_1: '张三', var_2: 'a=b' }
  });
  assert.deepEqual(mock.requests[3].body, {
    type: 'webhook',
    channel_id: 'ch_3',
    form_token: 'Kp7mQ2',
    entries: [1282, 1283]
  });
  assert.deepEqual(mock.requests[4].body, {
    type: 'webhook',
    channel_id: 'ch_3',
    body: '{"report": "orders",  "order_count":1 }'
  });
});

test('message send --estimate asks what the send would take and sends nothing, and does not go with --yes', async () => {
  const mock = createMockClient();
  const sms = ['--type', 'sms', '--channel', 'ch_2', '--to', '13800000000', '--variable', 'var_1=张三'];
  const run = (args: string[]) => cli(['message', 'send', ...sms, ...args], { env: WRITE_ENV, client: mock.client });

  const both = await run(['--estimate', '--yes']);
  assert.equal(both.exitCode, 2);
  assert.match(both.stderr, /--estimate and --yes are alternatives/);
  await run(['--estimate']);

  assert.deepEqual(
    mock.requests.map((request) => `${request.method} ${request.path}`),
    ['POST /api/v1/messages/estimate']
  );
  assert.deepEqual(mock.requests[0].body, {
    type: 'sms',
    channel_id: 'ch_2',
    to: ['13800000000'],
    variables: { var_1: '张三' }
  });
});

test('message send --body is the whole request of a webhook, so it takes no title, content or entries', async () => {
  const mock = createMockClient();
  const run = (args: string[]) =>
    cli(['message', 'send', '--channel', 'ch_3', '--body', '{"order_count":1}', ...args, '--yes'], {
      env: WRITE_ENV,
      client: mock.client
    });

  const wxwork = await run(['--type', 'wxwork']);
  const titled = await run(['--type', 'webhook', '--title', '订单日报']);
  const withContent = await run(['--type', 'webhook', '--content', '今日订单 1 笔']);
  const withForm = await run(['--type', 'webhook', '--form', 'Kp7mQ2']);
  const withEntry = await run(['--type', 'webhook', '--entry', '1282']);

  assert.equal(wxwork.exitCode, 2);
  assert.match(wxwork.stderr, /--body is for --type webhook only, not wxwork/);
  assert.equal(titled.exitCode, 2);
  assert.match(titled.stderr, /--title cannot be combined with --body/);
  assert.equal(withContent.exitCode, 2);
  assert.match(withContent.stderr, /--content cannot be combined with --body/);
  assert.equal(withForm.exitCode, 2);
  assert.match(withForm.stderr, /--form cannot be combined with --body/);
  assert.equal(withEntry.exitCode, 2);
  assert.match(withEntry.stderr, /--entry cannot be combined with --body/);
  assert.equal(mock.requests.length, 0);
});

test('message channel list filters by type and pages by row offset, and get shows one channel', async () => {
  const mock = createMockClient();
  const run = (args: string[]) => cli(['message', 'channel', ...args], { env: WRITE_ENV, client: mock.client });

  await run(['list']);
  await run(['list', '--type', 'sms', '--limit', '20', '--next', '20']);
  await run(['get', 'ch_1']);
  const wrong = await run(['list', '--type', 'telegram']);

  assert.deepEqual(
    mock.requests.map((request) => `${request.method} ${url(request)}`),
    [
      'GET /api/v1/message_channels',
      'GET /api/v1/message_channels?type=sms&limit=20&next=20',
      'GET /api/v1/message_channels/ch_1'
    ]
  );
  assert.equal(wrong.exitCode, 2);
  assert.match(wrong.stderr, /--type must be one of email, sms, ding_talk, wxwork, webhook/);
});

test('form copy takes the notification rules along only when asked', async () => {
  const mock = createMockClient();
  const run = (args: string[]) => cli(['form', 'copy', 'Kp7mQ2', ...args], { env: WRITE_ENV, client: mock.client });

  await run(['--name', '第二期']);
  await run(['--name', '第二期', '--with-notification-rules']);

  assert.deepEqual(mock.requests[0].body, { name: '第二期' });
  assert.deepEqual(mock.requests[1].body, { name: '第二期', with_notification_rules: true });
});

test('artifact list searches titles with --name, lists one source with --source and pages by row offset', async () => {
  const mock = createMockClient();
  const run = (args: string[]) => cli(['artifact', 'list', ...args], { env: WRITE_ENV, client: mock.client });

  await run([]);
  await run(['--name', '周报', '--limit', '5', '--next', '50']);
  await run(['--source', 'shared']);
  await run(['--source', 'created', '--name', '周报']);
  const cursor = await run(['--next', 'abc']);
  const source = await run(['--source', 'mine']);

  assert.deepEqual(mock.requests.map(url), [
    '/api/v1/artifacts',
    '/api/v1/artifacts?q=%E5%91%A8%E6%8A%A5&limit=5&next=50',
    '/api/v1/artifacts?source=shared',
    '/api/v1/artifacts?q=%E5%91%A8%E6%8A%A5&source=created'
  ]);
  // The cursor is a row offset, which is what openapi.yaml says it is.
  assert.equal(cursor.exitCode, 2);
  assert.match(cursor.stderr, /next must be an integer/);
  assert.equal(source.exitCode, 2);
  assert.match(source.stderr, /--source must be one of created, shared/);
  assert.equal(mock.requests.length, 4);
});

test('artifact list reads as title, the version id to share, your role, audience, the conversation that changed it last and delivery time; json keeps every key', async () => {
  const published = {
    id: '6512a1c2d3e4f5a6b7c8d9a1',
    title: '八月报告.html',
    role: 'creator',
    versions_count: 2,
    latest_version: {
      id: '6512a1c2d3e4f5a6b7c8d9d3',
      version: 2,
      media_type: 'text/html',
      url: 'https://next.jinshuju.net/artifacts/Xy7Qm2PaLk9W',
      banned: false,
      created_at: '2026-10-20T10:00:00+08:00',
      conversation_url: 'https://next.jinshuju.net/jiri/c0ffee',
      download_url: 'https://up.jinshuju.net/f/8a2c?attname=%E5%85%AB%E6%9C%88%E6%8A%A5%E5%91%8A.html'
    },
    created_conversation_url: 'https://next.jinshuju.net/jiri/0dd',
    published_artifact: {
      allowed_audience: 'public',
      published_version: { id: '6512a1c2d3e4f5a6b7c8d9d3', version: 2, title: '八月报告.html' }
    }
  };
  const unpublished = {
    ...published,
    id: '6512a1c2d3e4f5a6b7c8d9a2',
    title: '名单.csv',
    role: 'manager',
    versions_count: 1,
    latest_version: {
      ...published.latest_version,
      id: '6512a1c2d3e4f5a6b7c8d9d4',
      version: 1,
      media_type: 'text/csv',
      created_at: '2026-10-19T09:00:00+08:00',
      conversation_url: 'https://next.jinshuju.net/jiri/beef'
    },
    published_artifact: null
  };
  // Shared by a colleague: the conversations are theirs, so the API answers null for both.
  const sharedWithYou = {
    ...published,
    id: '6512a1c2d3e4f5a6b7c8d9a3',
    title: '九月看板.html',
    role: 'viewer',
    versions_count: 1,
    latest_version: {
      ...published.latest_version,
      id: '6512a1c2d3e4f5a6b7c8d9d5',
      version: 1,
      created_at: '2026-10-18T08:00:00+08:00',
      conversation_url: null
    },
    created_conversation_url: null,
    published_artifact: null
  };
  const listing = { total: 3, count: 3, data: [published, unpublished, sharedWithYou], next: null };
  const client = {
    async request<T>(): Promise<T> {
      return listing as T;
    }
  };

  const text = await cli(['artifact', 'list'], { env: WRITE_ENV, client, width: 240 });
  const json = await cli(['artifact', 'list', '--output', 'json'], { env: WRITE_ENV, client });

  assert.match(
    text.stdout,
    /title\s+version_id\s+role\s+media_type\s+versions\s+audience\s+conversation_url\s+updated_at/
  );
  assert.match(
    text.stdout,
    /八月报告\.html\s+6512a1c2d3e4f5a6b7c8d9d3\s+creator\s+text\/html\s+2\s+public\s+https:\/\/next\.jinshuju\.net\/jiri\/c0ffee\s+2026-10-20/
  );
  assert.match(
    text.stdout,
    /名单\.csv\s+6512a1c2d3e4f5a6b7c8d9d4\s+manager\s+text\/csv\s+1\s+https:\/\/next\.jinshuju\.net\/jiri\/beef\s+2026-10-19/
  );
  assert.match(text.stdout, /九月看板\.html\s+6512a1c2d3e4f5a6b7c8d9d5\s+viewer\s+text\/html\s+1\s+2026-10-18/);
  assert.deepEqual(JSON.parse(json.stdout), listing);
});

test('artifact list --all follows the offset the API hands back', async () => {
  const requests: HttpRequest[] = [];
  const client = {
    async request<T>(request: HttpRequest): Promise<T> {
      requests.push(request);
      const page = requests.length;
      return { total: 2, count: 1, data: [{ id: `a${page}` }], next: page < 2 ? page : null } as T;
    }
  };

  const result = await cli(['artifact', 'list', '--name', '报告', '--all', '--output', 'json'], {
    env: WRITE_ENV,
    client
  });

  assert.equal(result.exitCode, 0);
  assert.deepEqual(
    requests.map((request) => request.query),
    [{ q: '报告' }, { q: '报告', next: '1' }]
  );
  assert.deepEqual(
    JSON.parse(result.stdout).data.map((row: { id: string }) => row.id),
    ['a1', 'a2']
  );
});

test('artifact share get reads the published artifact of what an artifact id, a version id, a token or an address names', async () => {
  const mock = createMockClient();
  const run = (artifact: string) =>
    cli(['artifact', 'share', 'get', artifact], { env: { JINSHUJU_ACCESS_TOKEN: 'tok' }, client: mock.client });

  await run('6512a1c2d3e4f5a6b7c8d9a1');
  await run('6512a1c2d3e4f5a6b7c8d9d3');
  await run('Xy7Qm2PaLk9W');
  await run('https://next.jinshuju.net/artifacts/Xy7Qm2PaLk9W?from=chat#top');
  await run('next.jinshuju.net/artifacts/Xy7Qm2PaLk9W/');
  await run('https://next.jinshuju.net/artifacts/Xy7Qm2%5FPaLk9W');

  assert.deepEqual(
    mock.requests.map((request) => `${request.method} ${url(request)}`),
    [
      'GET /api/v1/artifacts/6512a1c2d3e4f5a6b7c8d9a1/published_artifact',
      'GET /api/v1/artifacts/6512a1c2d3e4f5a6b7c8d9d3/published_artifact',
      'GET /api/v1/artifacts/Xy7Qm2PaLk9W/published_artifact',
      'GET /api/v1/artifacts/Xy7Qm2PaLk9W/published_artifact',
      'GET /api/v1/artifacts/Xy7Qm2PaLk9W/published_artifact',
      'GET /api/v1/artifacts/Xy7Qm2_PaLk9W/published_artifact'
    ]
  );
});

test('artifact share get refuses an address that names no artifact version, before sending anything', async () => {
  const mock = createMockClient();
  const run = (artifact: string) =>
    cli(['artifact', 'share', 'get', artifact], { env: WRITE_ENV, client: mock.client });

  const share = await run('https://k3x9ab-acme.jinapp.net/Xy7Qm2PaLk9W');
  assert.equal(share.exitCode, 2);
  assert.match(share.stderr, /not an artifact address: expected https:\/\/…\/artifacts\/<token>/);

  for (const address of [
    'https://next.jinshuju.net/artifacts/',
    'https://next.jinshuju.net/artifacts/Xy7Qm2PaLk9W/extra',
    'https://next.jinshuju.net/not-an-artifact/artifacts/Xy7Qm2PaLk9W',
    'https://next.jinshuju.net/artifacts//Xy7Qm2PaLk9W',
    'https://next.jinshuju.net/artifacts/%FF'
  ]) {
    const refused = await run(address);
    assert.equal(refused.exitCode, 2, address);
    assert.match(refused.stderr, /not an artifact address/, address);
  }
  assert.equal(mock.requests.length, 0);
});

test('artifact share set shares the version <artifact> names, except private, which keeps the one the link shows', async () => {
  const mock = createMockClient();
  const run = (args: string[]) => cli(['artifact', 'share', 'set', ...args], { env: WRITE_ENV, client: mock.client });

  await run(['https://next.jinshuju.net/artifacts/Xy7Qm2PaLk9W', '--audience', 'public']);
  await run(['Pq4nR8sT2vWx', '--audience', 'internal']);
  await run(['Xy7Qm2PaLk9W', '--audience', 'private']);
  await run(['6512a1c2d3e4f5a6b7c8d9a1', '--audience', 'private']);

  assert.deepEqual(
    mock.requests.map((request) => `${request.method} ${request.path}`),
    [
      'PATCH /api/v1/artifacts/Xy7Qm2PaLk9W/published_artifact',
      'PATCH /api/v1/artifacts/Pq4nR8sT2vWx/published_artifact',
      'PATCH /api/v1/artifacts/Xy7Qm2PaLk9W/published_artifact',
      'PATCH /api/v1/artifacts/6512a1c2d3e4f5a6b7c8d9a1/published_artifact'
    ]
  );
  assert.deepEqual(
    mock.requests.map((request) => request.body),
    [
      { allowed_audience: 'public', version_id: 'Xy7Qm2PaLk9W' },
      { allowed_audience: 'internal', version_id: 'Pq4nR8sT2vWx' },
      { allowed_audience: 'private' },
      { allowed_audience: 'private' }
    ]
  );
});

test('artifact share set wants an audience the spec lists, and sends nothing without one', async () => {
  const mock = createMockClient();
  const run = (args: string[]) => cli(['artifact', 'share', 'set', ...args], { env: WRITE_ENV, client: mock.client });

  const missing = await run(['Xy7Qm2PaLk9W']);
  assert.equal(missing.exitCode, 2);
  assert.match(missing.stderr, /--audience is required/);

  const unknown = await run(['Xy7Qm2PaLk9W', '--audience', 'everyone']);
  assert.equal(unknown.exitCode, 2);
  assert.match(unknown.stderr, /--audience must be one of private, internal, public/);

  assert.equal(mock.requests.length, 0);
});

test('artifact share set has no --version of its own; the flag still shows the CLI version', async () => {
  const mock = createMockClient();
  const result = await cli(['artifact', 'share', 'set', 'Xy7Qm2PaLk9W', '--audience', 'public', '--version'], {
    env: WRITE_ENV,
    client: mock.client
  });
  assert.equal(result.stdout.trim(), VERSION);
  assert.equal(mock.requests.length, 0);
});

test('artifact share answers what the API answered, and a 404 exits 4', async () => {
  const publishedArtifact = {
    allowed_audience: 'public',
    url: 'https://k3x9ab-acme.jinapp.net/Xy7Qm2PaLk9W',
    published_version: { id: '6512a1c2d3e4f5a6b7c8d9d3', version: 2, title: '八月报告.html' },
    banned: false,
    can_use_internal: true,
    account_name: '小金培训',
    can_use_artifact_url: true
  };
  const answering = {
    async request<T>(): Promise<T> {
      return publishedArtifact as T;
    }
  };
  const shown = await cli(['artifact', 'share', 'get', 'Xy7Qm2PaLk9W', '--output', 'json'], {
    env: WRITE_ENV,
    client: answering
  });
  assert.equal(shown.exitCode, 0);
  assert.deepEqual(JSON.parse(shown.stdout), publishedArtifact);

  const missing = {
    async request<T>(): Promise<T> {
      throw new HttpError('artifact cannot be found', 404, undefined);
    }
  };
  const notFound = await cli(['artifact', 'share', 'get', 'Xy7Qm2PaLk9W'], { env: WRITE_ENV, client: missing });
  assert.equal(notFound.exitCode, 4);
});

test('page and per-page options are not exposed as CLI options', async () => {
  const result = await cli(['entry', 'list', '--form', 'BaLZpn', '--output', 'text', '--per-page', '100'], {
    env: { JINSHUJU_ACCESS_TOKEN: 'tok' },
    client: createMockClient().client
  });

  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /does not take --per-page/);
});

test('view get names its container flags and its token argument', async () => {
  const result = await cli(['view', 'get', '--help']);

  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /Usage: jinshuju view get <view>/);
  assert.match(result.stdout, /--form/);
  assert.match(result.stdout, /--table/);
});

test('an access token is sent as a bearer, and an API key pair is never sent', async () => {
  const seen: (string | undefined)[] = [];
  const fetchMock = async (_url: unknown, init: { headers: Record<string, string> }) => {
    seen.push(init.headers.Authorization);
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const original = globalThis.fetch;
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  try {
    await cli(['form', 'list'], { env: { JINSHUJU_ACCESS_TOKEN: 'tok_abc' } });
    const keyOnly = await cli(['form', 'list'], { env: { JINSHUJU_API_KEY: 'key', JINSHUJU_API_SECRET: 'secret' } });
    assert.equal(keyOnly.exitCode, 3);
  } finally {
    globalThis.fetch = original;
  }

  assert.deepEqual(seen, ['Bearer tok_abc']);
});

test('auth status names the access token and where it came from', async () => {
  const result = await cli(['auth', 'status', '--output', 'json'], { env: { JINSHUJU_ACCESS_TOKEN: 'tok_abc' } });

  const body = JSON.parse(result.stdout);
  assert.equal(body.authenticated, true);
  assert.equal(body.mode, 'access_token');
  assert.equal(body.source, 'env');
});

test('config holds no credentials: setting one is a usage error', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'jsj-')), 'config.json');
  for (const key of ['access_token', 'api_key', 'api_secret']) {
    const result = await runCli(['config', 'set', key, 'x', '--config', path], { env: {} });
    assert.equal(result.exitCode, 2, key);
  }
});

/** A client answering the account lookup `auth login --access-token` spends, or refusing it with 401. */
function accountClient(status = 200) {
  const requests: HttpRequest[] = [];
  return {
    requests,
    client: {
      async request<T>(request: HttpRequest): Promise<T> {
        requests.push(request);
        if (status !== 200) throw new HttpError('Unauthorized', status, {});
        return { id: 'acc1', name: 'Acme', plan: { name: 'Pro' } } as T;
      }
    }
  };
}

test('auth login --access-token checks the token, stores it in place of an OAuth session, and says whose it is', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'jsj-')), 'config.json');
  writeFileSync(
    path,
    JSON.stringify({
      host: 'https://h',
      auth: { type: 'oauth', auth_host: 'https://a', client_id: 'c', access_token: 'o' }
    })
  );
  const { requests, client } = accountClient();

  const result = await runCli(['auth', 'login', '--access-token', 'tok_new', '--config', path], { env: {}, client });

  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /Account: Acme \(Pro\)/);
  assert.equal(requests[0].path, '/api/v1/billing_account');
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), {
    host: 'https://h',
    auth: { type: 'access_token', access_token: 'tok_new' }
  });

  const status = await runCli(['auth', 'status', '--output', 'json', '--config', path], { env: {} });
  const body = JSON.parse(status.stdout);
  assert.equal(body.mode, 'access_token');
  assert.equal(body.source, 'file');
});

test('auth login --access-token stores nothing when the token is refused', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'jsj-')), 'config.json');
  const result = await runCli(['auth', 'login', '--access-token', 'tok_bad', '--config', path], {
    env: {},
    client: accountClient(401).client
  });

  assert.equal(result.exitCode, 3);
  assert.equal(existsSync(path), false);
});

test(
  'auth login --no-open prints the URL to log in with, instead of waiting in silence',
  { timeout: 5_000 },
  async () => {
    let written = '';
    const original = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string) => {
      written += chunk;
      return true;
    }) as typeof process.stderr.write;
    try {
      const login = cli(['auth', 'login', '--no-open'], { env: {} });
      while (!/https?:\/\/\S+/.test(written)) await new Promise((resolve) => setTimeout(resolve, 10));
      // Refusing at the authorization server ends the login without a token exchange.
      const authorize = new URL((written.match(/https?:\/\/\S+/) as RegExpMatchArray)[0]);
      const redirect = new URL(authorize.searchParams.get('redirect_uri') ?? '');
      redirect.searchParams.set('state', authorize.searchParams.get('state') ?? '');
      redirect.searchParams.set('error', 'access_denied');
      await fetch(redirect);
      const result = await login;

      assert.match(written, /^Open this URL in a browser to log in:\n/);
      assert.equal(authorize.pathname, '/oauth/authorize');
      assert.match(result.stderr, /access_denied/);
    } finally {
      process.stderr.write = original;
    }
  }
);

test('auth logout forgets a stored access token, and refresh says a token cannot be renewed', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'jsj-')), 'config.json');
  writeFileSync(path, JSON.stringify({ host: 'https://h', auth: { type: 'access_token', access_token: 'tok' } }));

  const refresh = await runCli(['auth', 'refresh', '--config', path], { env: {} });
  assert.equal(refresh.exitCode, 3);
  assert.match(refresh.stderr, /cannot be refreshed/);

  const result = await runCli(['auth', 'logout', '--config', path], { env: {} });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { host: 'https://h' });
});

test('entry count takes one container, or several through the batch endpoint', async () => {
  const one = createMockClient();
  const many = createMockClient();
  const env = { JINSHUJU_ACCESS_TOKEN: 'tok' };

  await cli(['entry', 'count', '--table', 'Vn4xR8', '--keyword', '张三'], { env, client: one.client });
  await cli(['entry', 'count', '--form', 'Kp7mQ2', '--form', 'aB3dE9'], { env, client: many.client });

  assert.equal(url(one.requests[0]), '/api/v1/tables/Vn4xR8/entries/count?keyword=%E5%BC%A0%E4%B8%89');
  assert.equal(url(many.requests[0]), '/api/v1/entries/count?form_tokens=Kp7mQ2%2CaB3dE9');
});

test('entry count leaves how many containers it may name to the API', async () => {
  // The API says 10 in its prose, not its schema, and answers more with a 400
  // that says so; a CLI refusing an eleventh would go on refusing after the
  // API took more.
  const mock = createMockClient();
  const tokens = Array.from({ length: 11 }, (_, index) => ['--form', `Kp7mQ${index}`]).flat();
  const result = await cli(['entry', 'count', ...tokens], {
    env: { JINSHUJU_ACCESS_TOKEN: 'tok' },
    client: mock.client
  });

  assert.equal(result.exitCode, 0);
  assert.equal(
    mock.requests[0]?.query?.form_tokens,
    Array.from({ length: 11 }, (_, index) => `Kp7mQ${index}`).join(',')
  );
});

test('entry count, aggregate and summary read through a view when given one', async () => {
  const mock = createMockClient();
  const env = { JINSHUJU_ACCESS_TOKEN: 'tok' };

  await cli(['entry', 'count', '--table', 'Vn4xR8', '--view', 'aB3dE9', '--filter', 'field_3 gte 80'], {
    env,
    client: mock.client
  });
  await cli(['entry', 'aggregate', '--form', 'Kp7mQ2', '--view', 'aB3dE9', '--metric', 'sum:field_5'], {
    env,
    client: mock.client
  });
  await cli(['entry', 'summary', '--form', 'Kp7mQ2', '--view', 'aB3dE9'], { env, client: mock.client });

  assert.deepEqual(mock.requests.map(url), [
    '/api/v1/tables/Vn4xR8/views/aB3dE9/entries/count?filters=%5B%7B%22field%22%3A%22field_3%22%2C%22operator%22%3A%22gte%22%2C%22value%22%3A%2280%22%7D%5D',
    '/api/v1/forms/Kp7mQ2/views/aB3dE9/entries/aggregate?metrics=%5B%7B%22func%22%3A%22sum%22%2C%22field%22%3A%22field_5%22%7D%5D',
    '/api/v1/forms/Kp7mQ2/views/aB3dE9/entries/summary'
  ]);
});

test('entry count refuses a view across several containers', async () => {
  const result = await cli(['entry', 'count', '--form', 'Kp7mQ2', '--form', 'Vn4xR8', '--view', 'aB3dE9'], {
    env: { JINSHUJU_ACCESS_TOKEN: 'tok' },
    client: createMockClient().client
  });

  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /--view belongs to one form or table/);
});

test('entry stats splits the range by day, week or month in one request', async () => {
  const mock = createMockClient();
  const env = { JINSHUJU_API_KEY: 'key', JINSHUJU_API_SECRET: 'secret' };

  await cli(['entry', 'stats', '--from', '2026-09-28', '--to', '2026-09-30', '--by', 'day'], {
    env,
    client: mock.client
  });
  await cli(['entry', 'stats', '--from', '2026-01-01', '--by', 'month'], { env, client: mock.client });

  assert.deepEqual(mock.requests.map(url), [
    '/api/v1/entries/stats?from=2026-09-28&to=2026-09-30&by=day',
    '/api/v1/entries/stats?from=2026-01-01&by=month'
  ]);
});

test('entry aggregate turns --metric and --by into the JSON the API reads', async () => {
  const mock = createMockClient();

  const result = await cli(
    [
      'entry',
      'aggregate',
      '--form',
      'Kp7mQ2',
      '--metric',
      'avg:field_3',
      '--metric',
      'sum:field_5',
      '--by',
      'field_7',
      '--by',
      'created_at:month',
      '--limit',
      '5'
    ],
    { env: { JINSHUJU_ACCESS_TOKEN: 'tok' }, client: mock.client }
  );

  assert.equal(result.exitCode, 0);
  const query = new URL(url(mock.requests[0]), 'https://x').searchParams;
  assert.equal(query.get('metrics'), '[{"func":"avg","field":"field_3"},{"func":"sum","field":"field_5"}]');
  assert.equal(query.get('dimensions'), '[{"field":"field_7"},{"field":"created_at","bucket":"month"}]');
  assert.equal(query.get('limit'), '5');
});

test('sms status shows each template id with its signature, while --output json keeps the API shape', async () => {
  const body = {
    signatures: [
      {
        id: 'sig1',
        signature: '小金金',
        status: 'SUCCESS',
        reason: null,
        templates: [{ id: '6650a1', content: '报名成功', status: 'SUCCESS', reason: null }]
      },
      { id: 'sig2', signature: '新签名', status: 'CHECKING', reason: null, templates: [] }
    ]
  };
  const client = {
    async request<T>(): Promise<T> {
      return body as T;
    }
  };
  const env = { JINSHUJU_ACCESS_TOKEN: 'tok' };

  const asText = await cli(['sms', 'status', '--output', 'text'], { env, client });
  assert.equal(asText.exitCode, 0);
  assert.match(asText.stdout, /6650a1/);
  assert.match(asText.stdout, /新签名/);

  const asJson = await cli(['sms', 'status', '--output', 'json'], { env, client });
  assert.deepEqual(JSON.parse(asJson.stdout), body);
});

test('entry aggregate reads as a table, while --output json keeps the shape a script indexes', async () => {
  const body = {
    columns: [
      { kind: 'dimension', field: 'field_5', label: '车型' },
      { kind: 'metric', func: 'count', field: 'field_1', label: '姓名' }
    ],
    rows: [
      [{ api_code: 'H4Xs', label: '公路车' }, 2],
      [{ api_code: '6SU7', label: '山地车' }, 1]
    ],
    matched_entries: 3
  };
  const client = {
    async request<T>(): Promise<T> {
      return body as T;
    }
  };
  const args = ['entry', 'aggregate', '--form', 'Kp7mQ2', '--metric', 'count:field_1', '--by', 'field_5'];
  const env = { JINSHUJU_ACCESS_TOKEN: 'tok' };

  const asText = await cli([...args, '--output', 'text'], { env, client });
  assert.equal(asText.exitCode, 0);
  assert.match(asText.stdout, /^ {2}车型\s+count\(姓名\)\s*$/m);
  assert.match(asText.stdout, /^ {2}公路车\s+2\s*$/m);
  assert.match(asText.stdout, /^matched_entries: 3$/m);
  // The point of the change: no JSON left where a table belongs.
  assert.doesNotMatch(asText.stdout, /"api_code"/);

  const asJson = await cli([...args, '--output', 'json'], { env, client });
  assert.equal(asJson.exitCode, 0);
  assert.deepEqual(JSON.parse(asJson.stdout), body);
});

test('an aggregate naming one column twice numbers the repeat instead of dropping it', async () => {
  const client = {
    async request<T>(): Promise<T> {
      return {
        columns: [
          { kind: 'metric', func: 'count', field: 'field_1', label: '姓名' },
          { kind: 'metric', func: 'count', field: 'field_1', label: '姓名' }
        ],
        rows: [[2, 3]]
      } as T;
    }
  };

  const result = await cli(
    ['entry', 'aggregate', '--form', 'Kp7mQ2', '--metric', 'count:field_1', '--output', 'text'],
    { env: { JINSHUJU_ACCESS_TOKEN: 'tok' }, client }
  );

  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /count\(姓名\)\s+count\(姓名\) \(2\)/);
  assert.match(result.stdout, /^ {2}2\s+3\s*$/m);
});

test('entry aggregate needs a metric, and names the buckets a dimension may take', async () => {
  const env = { JINSHUJU_ACCESS_TOKEN: 'tok' };
  const noMetric = await cli(['entry', 'aggregate', '--form', 'Kp7mQ2'], { env, client: createMockClient().client });
  const badBucket = await cli(
    ['entry', 'aggregate', '--form', 'Kp7mQ2', '--metric', 'avg:field_3', '--by', 'created_at:quarter'],
    { env, client: createMockClient().client }
  );

  assert.equal(noMetric.exitCode, 2);
  assert.match(noMetric.stderr, /--metric <func>:<field> is required/);
  assert.equal(badBucket.exitCode, 2);
  assert.match(badBucket.stderr, /bucket must be day, week, month/);
});

test('entry summary asks for named fields and can drop the overview', async () => {
  const mock = createMockClient();

  await cli(['entry', 'summary', '--form', 'Kp7mQ2', '--fields', 'field_3,field_7', '--no-overview'], {
    env: { JINSHUJU_ACCESS_TOKEN: 'tok' },
    client: mock.client
  });

  assert.equal(
    url(mock.requests[0]),
    '/api/v1/forms/Kp7mQ2/entries/summary?fields=field_3%2Cfield_7&include_overview=false'
  );
});

const WRITE_ENV = { JINSHUJU_ACCESS_TOKEN: 'tok' };

test('form delete and table delete want --yes, then move each one named to the trash', async () => {
  const mock = createMockClient();

  const unconfirmed = await cli(['form', 'delete', 'Kp7mQ2'], { env: WRITE_ENV, client: mock.client });
  assert.equal(unconfirmed.exitCode, 2);
  assert.match(unconfirmed.stderr, /Deleting form Kp7mQ2 moves it to the trash; pass --yes/);
  assert.equal(mock.requests.length, 0);

  const forms = await cli(['form', 'delete', 'Kp7mQ2', 'Hx3pL9', '--yes', '--output', 'json'], {
    env: WRITE_ENV,
    client: mock.client
  });
  const tables = await cli(['table', 'delete', 'Vn4xR8', '--yes'], { env: WRITE_ENV, client: mock.client });

  assert.equal(forms.exitCode, 0);
  assert.deepEqual(JSON.parse(forms.stdout), { deleted: ['Kp7mQ2', 'Hx3pL9'] });
  assert.equal(tables.exitCode, 0);
  assert.deepEqual(
    mock.requests.map((request) => `${request.method} ${request.path}`),
    ['DELETE /api/v1/forms/Kp7mQ2', 'DELETE /api/v1/forms/Hx3pL9', 'DELETE /api/v1/tables/Vn4xR8']
  );
});

test('form delete tries every form, and says which went to the trash and which did not', async () => {
  const requests: HttpRequest[] = [];
  const client = {
    async request<T>(request: HttpRequest): Promise<T> {
      requests.push(request);
      if (request.path.endsWith('/Hx3pL9')) {
        throw new HttpError('抱歉！因表单内有红包余额，该表单不能删除', 403, {
          error_description: '抱歉！因表单内有红包余额，该表单不能删除'
        });
      }
      if (request.path.endsWith('/Qm5tW2')) throw new TransportError('the request timed out', true);
      return { token: request.path.split('/').pop() } as T;
    }
  };

  const result = await cli(['form', 'delete', 'Kp7mQ2', 'Hx3pL9', 'Qm5tW2', 'Zr8nB4', '--yes'], {
    env: WRITE_ENV,
    client
  });

  assert.equal(requests.length, 4);
  assert.equal(result.exitCode, 3);
  assert.match(result.stderr, /moved to the trash: Kp7mQ2, Zr8nB4/);
  assert.match(result.stderr, /Hx3pL9 not deleted: 抱歉！因表单内有红包余额，该表单不能删除/);
  assert.match(result.stderr, /Qm5tW2 may or may not be deleted: the request timed out/);

  const json = await cli(['form', 'delete', 'Kp7mQ2', 'Hx3pL9', 'Qm5tW2', '--yes', '--output', 'json'], {
    env: WRITE_ENV,
    client
  });
  assert.equal(json.exitCode, 3);
  assert.deepEqual(JSON.parse(json.stderr).error.body, {
    deleted: ['Kp7mQ2'],
    failures: [
      { token: 'Hx3pL9', status: 403, body: { error_description: '抱歉！因表单内有红包余额，该表单不能删除' } },
      { token: 'Qm5tW2', message: 'the request timed out' }
    ]
  });
});

test('form delete --preview reads what deleting each would take with it, and deletes nothing', async () => {
  const requests: HttpRequest[] = [];
  const client = {
    async request<T>(request: HttpRequest): Promise<T> {
      requests.push(request);
      conform(request);
      if (request.path.includes('/Hx3pL9/'))
        throw new HttpError('Form not found', 404, { error_description: 'Form not found' });
      return { token: request.path.split('/')[4], entries_count: 3 } as T;
    }
  };

  const result = await cli(['form', 'delete', 'Kp7mQ2', 'Hx3pL9', '--preview', '--output', 'json'], {
    env: WRITE_ENV,
    client
  });
  const tables = await cli(['table', 'delete', 'Vn4xR8', '--preview', '--output', 'json'], { env: WRITE_ENV, client });
  const both = await cli(['form', 'delete', 'Kp7mQ2', '--preview', '--yes'], { env: WRITE_ENV, client });

  assert.equal(result.exitCode, 0);
  assert.deepEqual(JSON.parse(result.stdout), {
    previews: [{ token: 'Kp7mQ2', entries_count: 3 }],
    failures: [{ token: 'Hx3pL9', status: 404, message: 'Form not found' }]
  });
  assert.equal(tables.exitCode, 0);
  assert.equal(both.exitCode, 2);
  assert.match(both.stderr, /--preview and --yes are alternatives/);
  assert.deepEqual(
    requests.map((request) => `${request.method} ${request.path}`),
    [
      'GET /api/v1/forms/Kp7mQ2/deletion_preview',
      'GET /api/v1/forms/Hx3pL9/deletion_preview',
      'GET /api/v1/tables/Vn4xR8/deletion_preview'
    ]
  );
});

test('form delete --preview reads the first alone, then at most 5 at a time, keeping the order given', async () => {
  let inFlight = 0;
  let most = 0;
  let firstDone = false;
  const early: string[] = [];
  const client = {
    async request<T>(request: HttpRequest): Promise<T> {
      const token = request.path.split('/')[4]!;
      if (token !== 't00' && !firstDone) early.push(token);
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 20 - Number(token.slice(1))));
      inFlight -= 1;
      if (token === 't00') firstDone = true;
      return { token } as T;
    }
  };
  const tokens = Array.from({ length: 12 }, (_, index) => `t${String(index).padStart(2, '0')}`);

  const result = await cli(['form', 'delete', ...tokens, '--preview', '--output', 'json'], { env: WRITE_ENV, client });

  assert.equal(result.exitCode, 0);
  assert.deepEqual(
    (JSON.parse(result.stdout).previews as { token: string }[]).map((preview) => preview.token),
    tokens
  );
  assert.deepEqual(early, []);
  assert.equal(most, 5);
});

test('form delete deletes the first alone, then at most 5 at a time, and reports in the order given', async () => {
  let inFlight = 0;
  let most = 0;
  let firstDone = false;
  const early: string[] = [];
  const client = {
    async request<T>(request: HttpRequest): Promise<T> {
      const token = request.path.split('/')[4]!;
      if (token !== 't00' && !firstDone) early.push(token);
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 20 - Number(token.slice(1))));
      inFlight -= 1;
      if (token === 't00') firstDone = true;
      if (token === 't07') throw new HttpError('no grant', 403, { error_description: 'no grant' });
      return { token } as T;
    }
  };
  const tokens = Array.from({ length: 12 }, (_, index) => `t${String(index).padStart(2, '0')}`);

  const result = await cli(['form', 'delete', ...tokens, '--yes', '--output', 'json'], { env: WRITE_ENV, client });

  assert.equal(result.exitCode, 3);
  const body = JSON.parse(result.stderr).error.body;
  assert.deepEqual(
    body.deleted,
    tokens.filter((token) => token !== 't07')
  );
  assert.deepEqual(
    body.failures.map((failure: { token: string }) => failure.token),
    ['t07']
  );
  assert.deepEqual(early, []);
  assert.equal(most, 5);
});

test('form delete --preview fails as its first failure does when none can be read', async () => {
  const client = {
    async request<T>(): Promise<T> {
      throw new HttpError('Form not found', 404, { error_description: 'Form not found' });
    }
  };
  const result = await cli(['form', 'delete', 'Kp7mQ2', '--preview'], { env: WRITE_ENV, client });
  assert.equal(result.exitCode, 4);
  assert.match(result.stderr, /Form not found/);
});

test('form delete takes 20 forms at a time and sends nothing for more', async () => {
  const mock = createMockClient();
  const tokens = Array.from({ length: 21 }, (_, index) => `Kp7m${String(index).padStart(2, '0')}`);
  const result = await cli(['form', 'delete', ...tokens, '--yes'], { env: WRITE_ENV, client: mock.client });
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /form delete takes at most 20 forms at a time, got 21/);
  assert.equal(mock.requests.length, 0);
});

test('form delete names every form it was not told to go ahead with', async () => {
  const mock = createMockClient();
  const unconfirmed = await cli(['form', 'delete', 'Kp7mQ2', 'Hx3pL9'], { env: WRITE_ENV, client: mock.client });
  assert.match(unconfirmed.stderr, /Deleting forms Kp7mQ2, Hx3pL9 moves them to the trash; pass --yes/);
  assert.equal(mock.requests.length, 0);
});

test('field verbs all ride on the container PATCH, each in its own operation', async () => {
  const add = createMockClient();
  const update = createMockClient();
  const choices = createMockClient();
  const remove = createMockClient();

  await cli(['field', 'add', '--form', 'Kp7mQ2', '--json', '{"type":"TextField","label":"备注"}'], {
    env: WRITE_ENV,
    client: add.client
  });
  await cli(['field', 'update', '--table', 'Vn4xR8', 'field_3', '--json', '{"required":true}'], {
    env: WRITE_ENV,
    client: update.client
  });
  await cli(['field', 'update-choices', '--form', 'Kp7mQ2', 'field_7', '--json', '{"add":[{"name":"丙"}]}'], {
    env: WRITE_ENV,
    client: choices.client
  });
  await cli(['field', 'remove', '--form', 'Kp7mQ2', 'field_9', '--yes'], { env: WRITE_ENV, client: remove.client });

  assert.equal(add.requests[0].method, 'PATCH');
  assert.equal(add.requests[0].path, '/api/v1/forms/Kp7mQ2');
  assert.deepEqual(add.requests[0].body, { fields: { add: [{ type: 'TextField', label: '备注' }] } });
  assert.equal(update.requests[0].path, '/api/v1/tables/Vn4xR8');
  assert.deepEqual(update.requests[0].body, { fields: { update: [{ required: true, api_code: 'field_3' }] } });
  assert.deepEqual(choices.requests[0].body, {
    fields: { update_choices: [{ add: [{ name: '丙' }], field_api_code: 'field_7' }] }
  });
  assert.deepEqual(remove.requests[0].body, { fields: { remove: ['field_9'] } });
});

test('a delete refuses until it is confirmed', async () => {
  const mock = createMockClient();
  const guarded = await cli(['entry', 'delete', '--form', 'Kp7mQ2', '12'], { env: WRITE_ENV, client: mock.client });
  const gone = await cli(['entry', 'delete', '--form', 'Kp7mQ2', '12', '--yes'], {
    env: WRITE_ENV,
    client: mock.client
  });

  assert.equal(guarded.exitCode, 2);
  assert.match(guarded.stderr, /pass --yes/);
  assert.equal(mock.requests.length, 1);
  assert.equal(gone.exitCode, 0);
  assert.equal(mock.requests[0].method, 'DELETE');
  assert.equal(mock.requests[0].path, '/api/v1/forms/Kp7mQ2/entries/12');
});

test('entry state-flow get reads one flow of an entry', async () => {
  const mock = createMockClient();

  await cli(['entry', 'state-flow', 'get', '--form', 'Kp7mQ2', '12', '--flow', 'reservation_status'], {
    env: WRITE_ENV,
    client: mock.client
  });

  assert.equal(mock.requests[0].method, 'GET');
  assert.equal(mock.requests[0].path, '/api/v1/forms/Kp7mQ2/entries/12/state_flows/reservation_status');
});

test('entry state-flow trigger sends nothing until confirmed, then the event and the winner it acts on', async () => {
  const mock = createMockClient();
  const trigger = ['entry', 'state-flow', 'trigger', '--form', 'Kp7mQ2', '12', '--flow'];

  const guarded = await cli([...trigger, 'reservation_status', '--event', 'cancel_all'], {
    env: WRITE_ENV,
    client: mock.client
  });
  const formless = await cli(
    ['entry', 'state-flow', 'trigger', '12', '--flow', 'reservation_status', '--event', 'cancel_all'],
    {
      env: WRITE_ENV,
      client: mock.client
    }
  );
  const cancelled = await cli([...trigger, 'reservation_status', '--event', 'cancel_all', '--yes'], {
    env: WRITE_ENV,
    client: mock.client
  });
  const redeemed = await cli(
    [...trigger, 'wheel_fortune_prize_audit_state', '--event', 'winner_confirm', '--target', 'w_1', '--yes'],
    { env: WRITE_ENV, client: mock.client }
  );

  assert.equal(guarded.exitCode, 2);
  assert.match(guarded.stderr, /cancel_all on entry 12 is permanent; pass --yes/);
  assert.equal(formless.exitCode, 2);
  assert.match(formless.stderr, /--form is required/);
  assert.equal(cancelled.exitCode, 0);
  assert.equal(redeemed.exitCode, 0);
  assert.equal(mock.requests.length, 2);
  assert.equal(mock.requests[0].method, 'PATCH');
  assert.equal(mock.requests[0].path, '/api/v1/forms/Kp7mQ2/entries/12/state_flows/reservation_status');
  assert.deepEqual(mock.requests[0].body, { event: 'cancel_all' });
  assert.deepEqual(mock.requests[1].body, { event: 'winner_confirm', target_id: 'w_1' });
});

test('entry state-flow takes only the flows and events the spec lists', async () => {
  const mock = createMockClient();

  const flow = await cli(['entry', 'state-flow', 'get', '--form', 'Kp7mQ2', '12', '--flow', 'red_envelope'], {
    env: WRITE_ENV,
    client: mock.client
  });
  const event = await cli(
    ['entry', 'state-flow', 'trigger', '--form', 'Kp7mQ2', '12', '--flow', 'reservation_status', '--event', 'cancel'],
    { env: WRITE_ENV, client: mock.client }
  );

  assert.equal(flow.exitCode, 2);
  assert.match(flow.stderr, /--flow must be one of red_envelope_audit_state, reservation_status/);
  assert.equal(event.exitCode, 2);
  assert.match(event.stderr, /--event must be one of reda_confirm/);
  assert.equal(mock.requests.length, 0);
});

test('entry update merges, --replace writes the whole entry, --batch does neither alone', async () => {
  const patch = createMockClient();
  const put = createMockClient();
  const batch = createMockClient();

  await cli(['entry', 'update', '--form', 'Kp7mQ2', '12', '--json', '{"field_1":"李四"}'], {
    env: WRITE_ENV,
    client: patch.client
  });
  await cli(['entry', 'update', '--form', 'Kp7mQ2', '12', '--replace', '--json', '{"field_1":"李四"}'], {
    env: WRITE_ENV,
    client: put.client
  });
  await cli(['entry', 'update', '--table', 'Vn4xR8', '--batch', '[{"serial_number":1,"entry":{"field_1":"甲"}}]'], {
    env: WRITE_ENV,
    client: batch.client
  });

  assert.equal(patch.requests[0].method, 'PATCH');
  assert.equal(put.requests[0].method, 'PUT');
  // A table batches through the forms path, the only one that serves it.
  assert.equal(batch.requests[0].path, '/api/v1/forms/Vn4xR8/entries/batch');
  assert.deepEqual(batch.requests[0].body, { entries: [{ serial_number: 1, entry: { field_1: '甲' } }] });
});

test('entry update refuses a serial and --replace alongside --batch', async () => {
  const withSerial = await cli(['entry', 'update', '--form', 'Kp7mQ2', '12', '--batch', '[]'], {
    env: WRITE_ENV,
    client: createMockClient().client
  });
  const withReplace = await cli(['entry', 'update', '--form', 'Kp7mQ2', '--replace', '--batch', '[]'], {
    env: WRITE_ENV,
    client: createMockClient().client
  });

  assert.equal(withSerial.exitCode, 2);
  assert.match(withSerial.stderr, /carries its own serial numbers/);
  assert.equal(withReplace.exitCode, 2);
  assert.match(withReplace.stderr, /--replace cannot be combined with --batch/);
});

test('view create turns its flags into the body the API reads', async () => {
  const mock = createMockClient();

  await cli(
    [
      'view',
      'create',
      '--form',
      'Kp7mQ2',
      '高分',
      '--type',
      'grid',
      '--columns',
      'field_1,field_3',
      '--sort',
      'created_at:desc',
      '--filter',
      'field_3 gte 80'
    ],
    { env: WRITE_ENV, client: mock.client }
  );

  assert.equal(mock.requests[0].method, 'POST');
  assert.equal(mock.requests[0].path, '/api/v1/forms/Kp7mQ2/views');
  assert.deepEqual(mock.requests[0].body, {
    view_type: 'grid',
    prefer_columns: ['field_1', 'field_3'],
    sort: [{ api_code: 'created_at', order: 'desc' }],
    filter: [{ field: 'field_3', operator: 'gte', value: '80' }],
    name: '高分'
  });
});

test('a comment is addressed through its entry, and a reply names its parent', async () => {
  const create = createMockClient();
  const noEntry = await cli(['comment', 'update', '--form', 'Kp7mQ2', 'c1', '改一下'], {
    env: WRITE_ENV,
    client: createMockClient().client
  });

  await cli(['comment', 'create', '--form', 'Kp7mQ2', '--entry', '12', '收到', '--reply-to', 'c1'], {
    env: WRITE_ENV,
    client: create.client
  });

  assert.equal(create.requests[0].path, '/api/v1/forms/Kp7mQ2/entries/12/comments');
  assert.deepEqual(create.requests[0].body, { content: '收到', parent_id: 'c1' });
  assert.equal(noEntry.exitCode, 2);
  assert.match(noEntry.stderr, /--entry <serial> is required/);
});

test('form move sends an empty folder when none is named, which is how it leaves one', async () => {
  const into = createMockClient();
  const out = createMockClient();

  await cli(['form', 'move', 'Kp7mQ2', '--folder', 'Fd2xK8'], { env: WRITE_ENV, client: into.client });
  await cli(['form', 'move', 'Kp7mQ2'], { env: WRITE_ENV, client: out.client });

  assert.deepEqual(into.requests[0].body, { folder_token: 'Fd2xK8' });
  assert.deepEqual(out.requests[0].body, { folder_token: '' });
});

test('opensearch edit turns a query on or off, but not both', async () => {
  const off = createMockClient();
  await cli(['opensearch', 'edit', 'Qy7nR3', '--disable'], { env: WRITE_ENV, client: off.client });
  const both = await cli(['opensearch', 'edit', 'Qy7nR3', '--enable', '--disable'], {
    env: WRITE_ENV,
    client: createMockClient().client
  });

  assert.deepEqual(off.requests[0].body, { enabled: false });
  assert.equal(both.exitCode, 2);
  assert.match(both.stderr, /--enable and --disable are opposites/);
});

test('opensearch delete wants --yes before it deletes the query', async () => {
  const mock = createMockClient();
  const run = (args: string[]) =>
    cli(['opensearch', 'delete', 'Qy7nR3', ...args], { env: WRITE_ENV, client: mock.client });

  const unconfirmed = await run([]);
  assert.notEqual(unconfirmed.exitCode, 0);
  assert.match(unconfirmed.stderr, /Deleting public query Qy7nR3 is permanent; pass --yes/);
  assert.equal(mock.requests.length, 0);

  await run(['--yes']);
  assert.deepEqual(
    mock.requests.map((request) => `${request.method} ${request.path}`),
    ['DELETE /api/v1/opensearch/queries/Qy7nR3']
  );
});

test('checkin create turns check-in on for a form, sending only what was named', async () => {
  const plain = createMockClient();
  const named = createMockClient();
  const missing = await cli(['checkin', 'create'], { env: WRITE_ENV, client: createMockClient().client });

  await cli(['checkin', 'create', '--form', 'Kp7mQ2'], { env: WRITE_ENV, client: plain.client });
  await cli(
    [
      'checkin',
      'create',
      '--form',
      'Kp7mQ2',
      '--name',
      '年会签到',
      '--check-in-field',
      'field_2',
      '--display-field',
      'field_1',
      '--no-check-in-code',
      '--unique-check-in-field',
      '--json',
      '{"geo_location":{"longitude":108.9,"latitude":34.2,"range":500}}'
    ],
    { env: WRITE_ENV, client: named.client }
  );

  assert.equal(plain.requests[0].method, 'POST');
  assert.equal(plain.requests[0].path, '/api/v1/plugins/checkin/campaigns');
  assert.deepEqual(plain.requests[0].body, { form_token: 'Kp7mQ2' });
  assert.deepEqual(named.requests[0].body, {
    geo_location: { longitude: 108.9, latitude: 34.2, range: 500 },
    form_token: 'Kp7mQ2',
    name: '年会签到',
    checkin_field_api_code: 'field_2',
    display_field_api_code: 'field_1',
    enable_checkin_code: false,
    checkin_field_required_unique: true
  });
  assert.equal(missing.exitCode, 2);
  assert.match(missing.stderr, /--form is required/);
});

test('checkin list, get, edit and delete address the campaign', async () => {
  const list = createMockClient();
  const get = createMockClient();
  const edit = createMockClient();
  const remove = createMockClient();

  await cli(['checkin', 'list', '--form', 'Kp7mQ2', '--limit', '5'], { env: WRITE_ENV, client: list.client });
  await cli(['checkin', 'get', '42'], { env: WRITE_ENV, client: get.client });
  await cli(['checkin', 'edit', '42', '--disable', '--name', '暂停'], { env: WRITE_ENV, client: edit.client });
  const guarded = await cli(['checkin', 'delete', '42'], { env: WRITE_ENV, client: createMockClient().client });
  await cli(['checkin', 'delete', '42', '--yes'], { env: WRITE_ENV, client: remove.client });
  const both = await cli(['checkin', 'edit', '42', '--enable', '--disable'], {
    env: WRITE_ENV,
    client: createMockClient().client
  });

  assert.equal(url(list.requests[0]), '/api/v1/plugins/checkin/campaigns?limit=5&form_token=Kp7mQ2');
  assert.equal(get.requests[0].path, '/api/v1/plugins/checkin/campaigns/42');
  assert.equal(edit.requests[0].method, 'PATCH');
  assert.deepEqual(edit.requests[0].body, { name: '暂停', enabled: false });
  assert.match(guarded.stderr, /pass --yes/);
  assert.equal(remove.requests[0].method, 'DELETE');
  assert.equal(remove.requests[0].path, '/api/v1/plugins/checkin/campaigns/42');
  assert.equal(both.exitCode, 2);
});

test('checkin create and edit carry --success-message, the message registrants see once checked in', async () => {
  const mock = createMockClient();
  const message = '签到成功，$(field_1)';

  await cli(['checkin', 'create', '--form', 'Kp7mQ2', '--success-message', message], {
    env: WRITE_ENV,
    client: mock.client
  });
  await cli(['checkin', 'edit', '42', '--success-message', message], { env: WRITE_ENV, client: mock.client });

  assert.deepEqual(mock.requests[0].body, { form_token: 'Kp7mQ2', success_message: message });
  assert.deepEqual(mock.requests[1].body, { success_message: message });
});

test('checkin delete answers with the campaign id in every format, though the API answered an empty body', async () => {
  const client = {
    async request<T>(): Promise<T> {
      return undefined as T;
    }
  };

  for (const [output, stdout] of [
    ['text', 'id: 42\n'],
    ['json', '{\n  "id": 42\n}\n'],
    ['jsonl', '{"id":42}\n']
  ]) {
    const result = await cli(['checkin', 'delete', '42', '--yes', '--output', output], { env: WRITE_ENV, client });
    assert.deepEqual(result, { exitCode: 0, stdout, stderr: '' });
  }
});

test('an empty body prints null as JSON instead of failing a request that went through', async () => {
  const client = {
    async request<T>(): Promise<T> {
      return undefined as T;
    }
  };

  for (const output of ['json', 'jsonl']) {
    const result = await cli(['form', 'get', 'Kp7mQ2', '--output', output], { env: WRITE_ENV, client });
    assert.deepEqual(result, { exitCode: 0, stdout: 'null\n', stderr: '' });
  }
});

test('notification create sends the named keys for the approach, with --json for the rest', async () => {
  const sms = createMockClient();
  const missing = await cli(['notification', 'create', '--form', 'Kp7mQ2'], {
    env: WRITE_ENV,
    client: createMockClient().client
  });

  await cli(
    [
      'notification',
      'create',
      '--form',
      'Kp7mQ2',
      '--approach',
      'SMS',
      '--recipients',
      'field_2',
      '--template-id',
      '6650a1',
      '--placeholder',
      'field_1',
      '--placeholder',
      'field_4',
      '--trigger',
      'schedule_time',
      '--disable',
      '--json',
      '{"schedule_time_rule":{"date_key":"field_5","date_offset_action":"before","date_offset_number":1,"date_offset_unit":"day","hour":9,"minute":0}}'
    ],
    { env: WRITE_ENV, client: sms.client }
  );

  assert.equal(sms.requests[0].method, 'POST');
  assert.equal(sms.requests[0].path, '/api/v1/forms/Kp7mQ2/notification_rules');
  assert.deepEqual(sms.requests[0].body, {
    schedule_time_rule: {
      date_key: 'field_5',
      date_offset_action: 'before',
      date_offset_number: 1,
      date_offset_unit: 'day',
      hour: 9,
      minute: 0
    },
    trigger_scope: 'schedule_time',
    recipients: ['field_2'],
    sms_template_id: '6650a1',
    placeholder_keys: ['field_1', 'field_4'],
    approach: 'SMS',
    enabled: false
  });
  assert.equal(missing.exitCode, 2);
  assert.match(missing.stderr, /--approach is required/);
});

test('notification list, get and edit address the rule on its form', async () => {
  const list = createMockClient();
  const get = createMockClient();
  const edit = createMockClient();

  await cli(['notification', 'list', '--form', 'Kp7mQ2'], { env: WRITE_ENV, client: list.client });
  await cli(['notification', 'get', '6650b2', '--form', 'Kp7mQ2'], { env: WRITE_ENV, client: get.client });
  await cli(['notification', 'edit', '6650b2', '--form', 'Kp7mQ2', '--disable', '--content', '明天开课'], {
    env: WRITE_ENV,
    client: edit.client
  });
  const both = await cli(['notification', 'edit', '6650b2', '--form', 'Kp7mQ2', '--enable', '--disable'], {
    env: WRITE_ENV,
    client: createMockClient().client
  });

  assert.equal(list.requests[0].path, '/api/v1/forms/Kp7mQ2/notification_rules');
  assert.equal(get.requests[0].path, '/api/v1/forms/Kp7mQ2/notification_rules/6650b2');
  assert.equal(edit.requests[0].method, 'PATCH');
  assert.deepEqual(edit.requests[0].body, { content: '明天开课', enabled: false });
  assert.equal(both.exitCode, 2);
});

test('notification delete asks for --yes, then deletes the rule on its form', async () => {
  const remove = createMockClient();
  const guarded = await cli(['notification', 'delete', '6650b2', '--form', 'Kp7mQ2'], {
    env: WRITE_ENV,
    client: createMockClient().client
  });

  await cli(['notification', 'delete', '6650b2', '--form', 'Kp7mQ2', '--yes'], {
    env: WRITE_ENV,
    client: remove.client
  });

  assert.match(guarded.stderr, /pass --yes/);
  assert.equal(remove.requests[0].method, 'DELETE');
  assert.equal(remove.requests[0].path, '/api/v1/forms/Kp7mQ2/notification_rules/6650b2');
});

test('notification log and the task lists pass --from and --to as start_date and end_date', async () => {
  const log = createMockClient();
  const tasks = createMockClient();

  await cli(
    [
      'notification',
      'log',
      '6650b2',
      '--form',
      'Kp7mQ2',
      '--status',
      'FAILED',
      '--from',
      '2026-10-01',
      '--to',
      '2026-10-31'
    ],
    { env: WRITE_ENV, client: log.client }
  );
  await cli(['sms', 'task', 'list', '--form', 'Kp7mQ2', '--from', '2026-10-01'], {
    env: WRITE_ENV,
    client: tasks.client
  });

  assert.equal(log.requests[0].path, '/api/v1/forms/Kp7mQ2/notification_rules/6650b2/notifications');
  assert.deepEqual(log.requests[0].query, { status: 'FAILED', start_date: '2026-10-01', end_date: '2026-10-31' });
  assert.equal(tasks.requests[0].path, '/api/v1/forms/Kp7mQ2/sms_tasks');
  assert.deepEqual(tasks.requests[0].query, { start_date: '2026-10-01' });
});

test('several --name keywords stay separate, so the API matches any of them', async () => {
  const forms = createMockClient();
  const tables = createMockClient();

  await cli(['form', 'list', '--name', '报名', '--name', '问卷'], { env: WRITE_ENV, client: forms.client });
  await cli(['table', 'list', '--name', '台账'], { env: WRITE_ENV, client: tables.client });

  assert.equal(url(forms.requests[0]), '/api/v1/forms?q%5B%5D=%E6%8A%A5%E5%90%8D&q%5B%5D=%E9%97%AE%E5%8D%B7');
  assert.equal(url(tables.requests[0]), '/api/v1/tables?q%5B%5D=%E5%8F%B0%E8%B4%A6');
});

test('--labels is asked for on the entry reads, and left off otherwise', async () => {
  const listed = createMockClient();
  const got = createMockClient();
  const viewed = createMockClient();
  const bare = createMockClient();

  await cli(['entry', 'list', '--form', 'Kp7mQ2', '--labels'], { env: WRITE_ENV, client: listed.client });
  await cli(['entry', 'get', '--form', 'Kp7mQ2', '12', '--labels'], { env: WRITE_ENV, client: got.client });
  await cli(['entry', 'list', '--form', 'Kp7mQ2', '--view', 'aB3dE9', '--labels'], {
    env: WRITE_ENV,
    client: viewed.client
  });
  await cli(['entry', 'list', '--form', 'Kp7mQ2'], { env: WRITE_ENV, client: bare.client });

  assert.equal(url(listed.requests[0]), '/api/v1/forms/Kp7mQ2/entries?include_labels=true');
  assert.equal(url(got.requests[0]), '/api/v1/forms/Kp7mQ2/entries/12?include_labels=true');
  assert.equal(url(viewed.requests[0]), '/api/v1/forms/Kp7mQ2/views/aB3dE9/entries?include_labels=true');
  assert.equal(bare.requests[0].path, '/api/v1/forms/Kp7mQ2/entries');
});

test('table move and --with-default-entries reach their own endpoints', async () => {
  const moved = createMockClient();
  const rooted = createMockClient();
  const seeded = createMockClient();

  await cli(['table', 'move', 'Vn4xR8', '--folder', 'Nf7mDC'], { env: WRITE_ENV, client: moved.client });
  await cli(['table', 'move', 'Vn4xR8'], { env: WRITE_ENV, client: rooted.client });
  await cli(
    [
      'table',
      'create',
      '--json',
      '{"name":"台账","fields":[{"type":"TextArea","label":"事项"}]}',
      '--with-default-entries'
    ],
    {
      env: WRITE_ENV,
      client: seeded.client
    }
  );

  assert.equal(moved.requests[0].method, 'PATCH');
  assert.equal(moved.requests[0].path, '/api/v1/tables/Vn4xR8/folder');
  assert.deepEqual(moved.requests[0].body, { folder_token: 'Nf7mDC' });
  assert.deepEqual(rooted.requests[0].body, { folder_token: '' });
  assert.deepEqual(seeded.requests[0].body, {
    name: '台账',
    fields: [{ type: 'TextArea', label: '事项' }],
    with_default_entries: true
  });
});

test('form get --include names the blocks, and setting is honoured by already being there', async () => {
  const asked = createMockClient();
  const settingOnly = createMockClient();

  await cli(
    ['form', 'get', 'Kp7mQ2', '--include', 'theme,rules,redirect_rules,extended,transactions,analytics,exam_setting'],
    { env: WRITE_ENV, client: asked.client }
  );
  await cli(['form', 'get', 'Kp7mQ2', '--include', 'setting'], { env: WRITE_ENV, client: settingOnly.client });
  const unknown = await cli(['form', 'get', 'Kp7mQ2', '--include', 'wallpaper'], {
    env: WRITE_ENV,
    client: createMockClient().client
  });

  const query = new URL(url(asked.requests[0]), 'https://x').searchParams;
  assert.deepEqual([...query.keys()].sort(), [
    'include_analytics',
    'include_exam_setting',
    'include_extended_attributes',
    'include_field_rules',
    'include_redirect_rules',
    'include_theme',
    'include_transactions'
  ]);
  assert.equal(settingOnly.requests[0].path, '/api/v1/forms/Kp7mQ2');
  assert.equal(unknown.exitCode, 2);
  assert.match(
    unknown.stderr,
    /--include takes setting, theme, rules, redirect_rules, extended, transactions, analytics, exam_setting/
  );
});

test('form list asks for transaction totals only when told to', async () => {
  const withTotals = createMockClient();
  const without = createMockClient();

  await cli(['form', 'list', '--with-transactions'], { env: WRITE_ENV, client: withTotals.client });
  await cli(['form', 'list'], { env: WRITE_ENV, client: without.client });

  assert.equal(url(withTotals.requests[0]), '/api/v1/forms?include_transactions=true');
  assert.equal(without.requests[0].path, '/api/v1/forms');
});

test('field check batches its targets, from arguments and from --json alike', async () => {
  const plain = createMockClient();
  const mixed = createMockClient();

  await cli(['field', 'check', '--form', 'Kp7mQ2', 'field_3', 'field_7:choice_1'], {
    env: WRITE_ENV,
    client: plain.client
  });
  await cli(
    [
      'field',
      'check',
      '--table',
      'Vn4xR8',
      'field_3',
      '--json',
      '[{"field_api_code":"field_9","choice_value":"s1","choice_type":"statement"}]'
    ],
    { env: WRITE_ENV, client: mixed.client }
  );
  const empty = await cli(['field', 'check', '--form', 'Kp7mQ2'], {
    env: WRITE_ENV,
    client: createMockClient().client
  });

  const checks = (request: HttpRequest) =>
    JSON.parse(new URL(url(request), 'https://x').searchParams.get('checks') as string);
  assert.deepEqual(checks(plain.requests[0]), [
    { field_api_code: 'field_3' },
    { field_api_code: 'field_7', choice_value: 'choice_1' }
  ]);
  assert.deepEqual(checks(mixed.requests[0]), [
    { field_api_code: 'field_3' },
    { field_api_code: 'field_9', choice_value: 's1', choice_type: 'statement' }
  ]);
  assert.equal(empty.exitCode, 2);
  assert.match(empty.stderr, /name at least one target/);
});

test('field preview-convert asks about one conversion, and needs a target type', async () => {
  const mock = createMockClient();

  await cli(['field', 'preview-convert', '--form', 'Kp7mQ2', 'field_1', '--to', 'RadioButton'], {
    env: WRITE_ENV,
    client: mock.client
  });
  const noType = await cli(['field', 'preview-convert', '--form', 'Kp7mQ2', 'field_1'], {
    env: WRITE_ENV,
    client: createMockClient().client
  });

  const checks = JSON.parse(new URL(url(mock.requests[0]), 'https://x').searchParams.get('checks') as string);
  assert.equal(mock.requests[0].path, '/api/v1/forms/Kp7mQ2/fields/preview_convert');
  assert.deepEqual(checks, [{ field_api_code: 'field_1', target_type: 'RadioButton' }]);
  assert.equal(noType.exitCode, 2);
  assert.match(noType.stderr, /--to is required/);
});

test('entry search names its containers, or describes them with --scope-filter', async () => {
  const named = createMockClient();
  const described = createMockClient();
  const everything = createMockClient();

  await cli(['entry', 'search', '某某公司', '--form', 'Kp7mQ2', '--form', 'aB3dE9'], {
    env: WRITE_ENV,
    client: named.client
  });
  await cli(['entry', 'search', '报修', '--scope-filter', 'entries_count gt 100'], {
    env: WRITE_ENV,
    client: described.client
  });
  await cli(['entry', 'search', '张三'], { env: WRITE_ENV, client: everything.client });
  const mixed = await cli(['entry', 'search', '张三', '--form', 'Kp7mQ2', '--table', 'Vn4xR8'], {
    env: WRITE_ENV,
    client: createMockClient().client
  });

  const query = (request: HttpRequest) => new URL(url(request), 'https://x').searchParams;
  assert.equal(query(named.requests[0]).get('form_tokens'), 'Kp7mQ2,aB3dE9');
  assert.equal(
    query(described.requests[0]).get('filters'),
    '[{"field":"entries_count","operator":"gt","value":"100"}]'
  );
  // No container and no scope filter means every form the caller can reach.
  assert.equal(url(everything.requests[0]), '/api/v1/entries/search?keyword=%E5%BC%A0%E4%B8%89');
  assert.equal(mixed.exitCode, 2);
  assert.match(mixed.stderr, /--form and --table are mutually exclusive/);
});

test('entry search over every form keeps calling with next until the API has searched them all', async () => {
  const requests: HttpRequest[] = [];
  const pages = [
    { total: 1, forms: [{ form_token: 'Kp7mQ2', matched: 2 }], unsearched_count: 30, next: 'c1' },
    { total: 0, forms: [], unsearched_count: 12, next: 'c2' },
    { total: 1, forms: [{ form_token: 'aB3dE9', matched: 1 }], unsearched_count: 0, next: null }
  ];
  const paging = {
    async request<T>(request: HttpRequest): Promise<T> {
      requests.push(request);
      conform(request);
      return pages[requests.length - 1] as T;
    }
  };

  const result = await cli(['entry', 'search', '张三', '--output', 'json'], { env: WRITE_ENV, client: paging });

  assert.equal(result.exitCode, 0, result.stderr);
  const next = requests.map((request) => new URL(url(request), 'https://x').searchParams.get('next'));
  assert.deepEqual(next, [null, 'c1', 'c2']);
  assert.deepEqual(JSON.parse(result.stdout), {
    total: 2,
    forms: [
      { form_token: 'Kp7mQ2', matched: 2 },
      { form_token: 'aB3dE9', matched: 1 }
    ],
    unsearched_count: 0,
    next: null
  });
});

test('entry search stops after a bounded number of calls and hands back next, which --next resumes', async () => {
  const requests: HttpRequest[] = [];
  const endless = {
    async request<T>(request: HttpRequest): Promise<T> {
      requests.push(request);
      return { total: 0, forms: [], unsearched_count: 500, next: `c${requests.length}` } as T;
    }
  };

  const first = await cli(['entry', 'search', '张三', '--output', 'json'], { env: WRITE_ENV, client: endless });
  const calls = requests.length;
  const answer = JSON.parse(first.stdout) as { unsearched_count: number; next: string };
  await cli(['entry', 'search', '张三', '--next', answer.next, '--output', 'json'], {
    env: WRITE_ENV,
    client: endless
  });
  const withTokens = await cli(['entry', 'search', '张三', '--form', 'Kp7mQ2', '--next', 'c1'], {
    env: WRITE_ENV,
    client: createMockClient().client
  });

  assert.ok(calls > 1 && calls < 10, `${calls} calls`);
  assert.equal(answer.unsearched_count, 500);
  assert.equal(new URL(url(requests[calls]!), 'https://x').searchParams.get('next'), answer.next);
  assert.equal(withTokens.exitCode, 2);
  assert.match(withTokens.stderr, /--next carries on a search over every form/);
});

test('form list and table list narrow to folders with --folder, beside any other filter', async () => {
  const forms = createMockClient();
  const tables = createMockClient();

  await cli(['form', 'list', '--folder', 'Fd2xK8', '--folder', 'Gh3yL9', '--filter', 'entries_count gt 0'], {
    env: WRITE_ENV,
    client: forms.client
  });
  await cli(['table', 'list', '--folder', 'Fd2xK8'], { env: WRITE_ENV, client: tables.client });
  const mine = await cli(['form', 'list', '--mine', '--folder', 'Fd2xK8'], {
    env: WRITE_ENV,
    client: createMockClient().client
  });

  const filters = (request: HttpRequest) =>
    JSON.parse(new URL(url(request), 'https://x').searchParams.get('filters')!) as unknown;
  assert.deepEqual(filters(forms.requests[0]!), [
    { field: 'entries_count', operator: 'gt', value: '0' },
    { field: 'folder_token', operator: 'any_in', value: ['Fd2xK8', 'Gh3yL9'] }
  ]);
  assert.deepEqual(filters(tables.requests[0]!), [{ field: 'folder_token', operator: 'any_in', value: ['Fd2xK8'] }]);
  assert.equal(mine.exitCode, 2);
});

test('--mine switches all three reads to what the caller submitted', async () => {
  const forms = createMockClient();
  const entries = createMockClient();
  const search = createMockClient();

  await cli(['form', 'list', '--mine'], { env: WRITE_ENV, client: forms.client });
  await cli(['entry', 'list', '--form', 'Kp7mQ2', '--mine', '--keyword', '报修'], {
    env: WRITE_ENV,
    client: entries.client
  });
  await cli(['entry', 'search', '某某公司', '--mine', '--form', 'Kp7mQ2'], { env: WRITE_ENV, client: search.client });

  assert.equal(forms.requests[0].path, '/api/v1/my/forms');
  assert.equal(url(entries.requests[0]), '/api/v1/my/forms/Kp7mQ2/entries?keyword=%E6%8A%A5%E4%BF%AE');
  assert.equal(
    url(search.requests[0]),
    '/api/v1/my/search?keyword=%E6%9F%90%E6%9F%90%E5%85%AC%E5%8F%B8&form_tokens=Kp7mQ2'
  );
});

test('--mine refuses the flags that only make sense on the owner side', async () => {
  const env = WRITE_ENV;
  const sorted = await cli(['form', 'list', '--mine', '--sort', 'entries_count:desc'], {
    env,
    client: createMockClient().client
  });
  const viewed = await cli(['entry', 'list', '--form', 'Kp7mQ2', '--mine', '--view', 'aB3dE9'], {
    env,
    client: createMockClient().client
  });
  const scoped = await cli(['entry', 'search', '张三', '--mine', '--scope-filter', 'entries_count gt 1'], {
    env,
    client: createMockClient().client
  });

  assert.equal(sorted.exitCode, 2);
  assert.match(sorted.stderr, /--sort cannot be combined with --mine/);
  assert.equal(viewed.exitCode, 2);
  assert.match(viewed.stderr, /--view cannot be combined with --mine/);
  assert.equal(scoped.exitCode, 2);
  assert.match(scoped.stderr, /--scope-filter cannot be combined with --mine/);
});

function uploadingClient(responses: Record<string, unknown>) {
  const requests: HttpRequest[] = [];
  return {
    requests,
    client: {
      async request<T>(request: HttpRequest): Promise<T> {
        requests.push(request);
        conform(request);
        const key = Object.keys(responses).find((path) => request.path.startsWith(path));
        return (key ? responses[key] : { ok: true }) as T;
      }
    }
  };
}

test('entry import sends the file, then the mapping that refers to it', async () => {
  const mock = uploadingClient({ '/api/v1/forms/Kp7mQ2/import_files': { id: 'att_1' } });

  const result = await cli(
    [
      'entry',
      'import',
      '--form',
      'Kp7mQ2',
      'package.json',
      '--map',
      'field_1=姓名',
      '--map',
      'field_2=3',
      '--header-row',
      '2'
    ],
    { env: WRITE_ENV, client: mock.client }
  );

  assert.equal(result.exitCode, 0);
  assert.equal(mock.requests.length, 2);
  assert.equal(mock.requests[0].path, '/api/v1/forms/Kp7mQ2/import_files');
  assert.ok(mock.requests[0].form instanceof FormData);
  assert.deepEqual(mock.requests[1].body, {
    attachment_id: 'att_1',
    columns: [
      { field_api_code: 'field_1', column_label: '姓名' },
      { field_api_code: 'field_2', sheet_column_index: 3 }
    ],
    header_row_index: 2
  });
});

test('entry import declares the media type of the file it uploads', async () => {
  const { writeFileSync } = await import('node:fs');
  const file = join(mkdtempSync(join(tmpdir(), 'jsj-')), 'roster.xlsx');
  writeFileSync(file, 'not really a workbook');
  const mock = uploadingClient({ '/api/v1/forms/Kp7mQ2/import_files': { id: 'att_1' } });

  const result = await cli(['entry', 'import', '--form', 'Kp7mQ2', file, '--map', 'field_1=姓名'], {
    env: WRITE_ENV,
    client: mock.client
  });

  assert.equal(result.exitCode, 0);
  const part = (mock.requests[0].form as FormData).get('file') as File;
  assert.equal(part.type, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.equal(part.name, 'roster.xlsx');
});

test('entry import needs a mapping, and names a file it cannot read', async () => {
  const noMap = await cli(['entry', 'import', '--form', 'Kp7mQ2', 'package.json'], {
    env: WRITE_ENV,
    client: uploadingClient({}).client
  });
  const missing = await cli(['entry', 'import', '--form', 'Kp7mQ2', 'nosuch.xlsx', '--map', 'field_1=A'], {
    env: WRITE_ENV,
    client: uploadingClient({}).client
  });

  assert.equal(noMap.exitCode, 2);
  assert.match(noMap.stderr, /--map <api-code>=<column> is required/);
  assert.equal(missing.exitCode, 2);
  assert.match(missing.stderr, /could not read nosuch.xlsx/);
});

test('entry create uploads each --attach and fills the field with what came back', async () => {
  const mock = uploadingClient({ '/api/v1/forms/Kp7mQ2/entry_attachments': { id: 'file_1' } });

  await cli(
    ['entry', 'create', '--form', 'Kp7mQ2', '--json', '{"field_1":"张三"}', '--attach', 'field_5=package.json'],
    { env: WRITE_ENV, client: mock.client }
  );

  assert.equal(mock.requests.length, 2);
  assert.equal(mock.requests[0].path, '/api/v1/forms/Kp7mQ2/entry_attachments');
  assert.deepEqual(mock.requests[1].body, { field_1: '张三', field_5: ['file_1'] });
});

test('entry create without --attach is still one request', async () => {
  const mock = uploadingClient({});

  await cli(['entry', 'create', '--form', 'Kp7mQ2', '--json', '{"field_1":"张三"}'], {
    env: WRITE_ENV,
    client: mock.client
  });

  assert.equal(mock.requests.length, 1);
  assert.equal(mock.requests[0].path, '/api/v1/forms/Kp7mQ2/entries');
});

test('form theme set uploads an image and hands the theme its id', async () => {
  const mock = uploadingClient({ '/api/v1/form_image_attachments': { attachment_id: 'img_1' } });

  await cli(['form', 'theme', 'set', 'Kp7mQ2', '--wallpaper', 'package.json', '--primary-color', '#1F6FEB'], {
    env: WRITE_ENV,
    client: mock.client
  });

  assert.equal(mock.requests.length, 2);
  assert.equal(mock.requests[0].path, '/api/v1/form_image_attachments');
  assert.deepEqual(mock.requests[1].body, {
    primary_color: '#1F6FEB',
    wallpaper: { background_image_attachment_id: 'img_1' }
  });
});

const WHEEL = {
  prizes: [
    { title: '一等奖', prize_name: '蓝牙耳机', probability: 5, prize_amount: 10 },
    { title: '二等奖', prize_name: '咖啡券', probability: 20, prize_amount: 30 }
  ]
};

test('form wheel-fortune get and export-vouchers read the wheel and a prize of it', async () => {
  const mock = createMockClient();

  await cli(['form', 'wheel-fortune', 'get', 'Kp7mQ2'], { env: WRITE_ENV, client: mock.client });
  await cli(['form', 'wheel-fortune', 'export-vouchers', 'Kp7mQ2', '--prize', 'pz_1'], {
    env: WRITE_ENV,
    client: mock.client
  });

  assert.equal(mock.requests[0].method, 'GET');
  assert.equal(mock.requests[0].path, '/api/v1/forms/Kp7mQ2/wheel_fortune');
  assert.equal(mock.requests[1].method, 'POST');
  assert.equal(mock.requests[1].path, '/api/v1/forms/Kp7mQ2/wheel_fortune/prizes/pz_1/remaining_vouchers');
});

test('form wheel-fortune edit without --prize-image sends the payload as one PATCH, --disable over it', async () => {
  const mock = createMockClient();

  await cli(['form', 'wheel-fortune', 'edit', 'Kp7mQ2', '--json', JSON.stringify({ enabled: true, ...WHEEL })], {
    env: WRITE_ENV,
    client: mock.client
  });
  await cli(['form', 'wheel-fortune', 'edit', 'Kp7mQ2', '--disable'], { env: WRITE_ENV, client: mock.client });
  const both = await cli(['form', 'wheel-fortune', 'edit', 'Kp7mQ2', '--enable', '--disable'], {
    env: WRITE_ENV,
    client: mock.client
  });

  assert.equal(mock.requests.length, 2);
  assert.equal(mock.requests[0].method, 'PATCH');
  assert.equal(mock.requests[0].path, '/api/v1/forms/Kp7mQ2/wheel_fortune');
  assert.deepEqual(mock.requests[0].body, { enabled: true, ...WHEEL });
  assert.deepEqual(mock.requests[1].body, { enabled: false });
  assert.equal(both.exitCode, 2);
  assert.match(both.stderr, /--enable and --disable are opposites/);
});

test('form wheel-fortune edit --prize-image uploads the image and sets it on the prize of that title', async () => {
  const mock = uploadingClient({ '/api/v1/form_image_attachments': { attachment_id: 'wf_1' } });

  await cli(
    [
      'form',
      'wheel-fortune',
      'edit',
      'Kp7mQ2',
      '--json',
      JSON.stringify(WHEEL),
      '--prize-image',
      '二等奖=package.json'
    ],
    { env: WRITE_ENV, client: mock.client }
  );

  assert.equal(mock.requests.length, 2);
  assert.equal(mock.requests[0].form?.get('image_type'), 'wheel_fortune_prize');
  assert.deepEqual(mock.requests[1].body, {
    prizes: [WHEEL.prizes[0], { ...WHEEL.prizes[1], prize_image_id: 'wf_1' }]
  });
});

test('form wheel-fortune edit uploads nothing when --prize-image names no prize of the payload', async () => {
  const mock = uploadingClient({});

  const result = await cli(
    [
      'form',
      'wheel-fortune',
      'edit',
      'Kp7mQ2',
      '--json',
      JSON.stringify(WHEEL),
      '--prize-image',
      '三等奖=package.json'
    ],
    { env: WRITE_ENV, client: mock.client }
  );

  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /no prize in the payload has that title/);
  assert.equal(mock.requests.length, 0);
});

test('form wheel-fortune edit uploads nothing when one --prize-image file cannot be read', async () => {
  for (const [file, reason] of [
    ['missing.png', /could not read missing\.png/],
    ['src', /could not read src: not a file/]
  ] as const) {
    const mock = uploadingClient({});
    const result = await cli(
      [
        'form',
        'wheel-fortune',
        'edit',
        'Kp7mQ2',
        '--json',
        JSON.stringify(WHEEL),
        '--prize-image',
        '一等奖=package.json',
        '--prize-image',
        `二等奖=${file}`
      ],
      { env: WRITE_ENV, client: mock.client }
    );

    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, reason);
    assert.equal(mock.requests.length, 0);
  }
});

test('form wheel-fortune edit --prize-image finds a title holding an =, and refuses one it cannot tell', async () => {
  const mock = uploadingClient({ '/api/v1/form_image_attachments': { attachment_id: 'wf_1' } });
  const prizes = [{ ...WHEEL.prizes[0], title: '满100=减10' }, WHEEL.prizes[1]];
  const edit = (json: unknown, image: string) =>
    cli(['form', 'wheel-fortune', 'edit', 'Kp7mQ2', '--json', JSON.stringify(json), '--prize-image', image], {
      env: WRITE_ENV,
      client: mock.client
    });

  await edit({ prizes }, '满100=减10=package.json');
  const unclear = await edit({ prizes: [{ ...prizes[0], title: '满100' }, prizes[0]] }, '满100=减10=package.json');

  assert.equal(mock.requests.length, 2);
  assert.deepEqual(mock.requests[1].body, { prizes: [{ ...prizes[0], prize_image_id: 'wf_1' }, prizes[1]] });
  assert.equal(unclear.exitCode, 2);
  assert.match(unclear.stderr, /could name "满100" or "满100=减10"/);
});

test('form wheel-fortune edit says which image went up when the setup is then refused', async () => {
  const requests: HttpRequest[] = [];
  const client = {
    async request<T>(request: HttpRequest): Promise<T> {
      requests.push(request);
      if (request.method === 'PATCH') throw new HttpError('Bad Request', 400, {});
      return { attachment_id: 'wf_1' } as T;
    }
  };

  const result = await cli(
    [
      'form',
      'wheel-fortune',
      'edit',
      'Kp7mQ2',
      '--json',
      JSON.stringify(WHEEL),
      '--prize-image',
      '二等奖=package.json'
    ],
    { env: WRITE_ENV, client }
  );

  assert.equal(requests.length, 2);
  assert.equal(result.exitCode, 5);
  assert.match(
    result.stderr,
    /uploaded package\.json as prize_image_id wf_1, but saving the lucky wheel failed: Bad Request\. Put each id in the payload/
  );
});

test('form wheel-fortune edit takes only a JSON object as --json', async () => {
  const mock = createMockClient();

  const result = await cli(['form', 'wheel-fortune', 'edit', 'Kp7mQ2', '--json', '[1,2]'], {
    env: WRITE_ENV,
    client: mock.client
  });

  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /--json must be a JSON object/);
  assert.equal(mock.requests.length, 0);
});

const QUICKPAY = {
  mode: 'choice',
  deliverables: [
    { kind: 'link', name: '下载地址', url: 'https://example.com/book', goods_item_api_codes: ['early'] },
    { kind: 'file', name: '电子书', goods_item_api_codes: ['early', 'full'] }
  ]
};

test('form quickpay get reads, and edit without --deliverable-file sends the payload as one PATCH', async () => {
  const mock = createMockClient();

  await cli(['form', 'quickpay', 'get', 'Kp7mQ2'], { env: WRITE_ENV, client: mock.client });
  await cli(['form', 'quickpay', 'edit', 'Kp7mQ2', '--json', '{"auto_delivery_enabled":true}'], {
    env: WRITE_ENV,
    client: mock.client
  });

  assert.equal(mock.requests[0].method, 'GET');
  assert.equal(mock.requests[0].path, '/api/v1/forms/Kp7mQ2/quickpay_setting');
  assert.equal(mock.requests.length, 2);
  assert.equal(mock.requests[1].method, 'PATCH');
  assert.equal(mock.requests[1].path, '/api/v1/forms/Kp7mQ2/quickpay_setting');
  assert.deepEqual(mock.requests[1].body, { auto_delivery_enabled: true });
});

test('form quickpay edit --deliverable-file uploads the file and sets it on the deliverable of that name', async () => {
  const mock = uploadingClient({ '/api/v1/forms/Kp7mQ2/goods_deliverable_attachments': { id: 'gd_1' } });

  await cli(
    [
      'form',
      'quickpay',
      'edit',
      'Kp7mQ2',
      '--json',
      JSON.stringify(QUICKPAY),
      '--deliverable-file',
      '电子书=package.json'
    ],
    { env: WRITE_ENV, client: mock.client }
  );

  assert.equal(mock.requests.length, 2);
  assert.equal(mock.requests[0].path, '/api/v1/forms/Kp7mQ2/goods_deliverable_attachments');
  assert.ok(mock.requests[0].form?.get('file'));
  assert.deepEqual(mock.requests[1].body, {
    ...QUICKPAY,
    deliverables: [QUICKPAY.deliverables[0], { ...QUICKPAY.deliverables[1], attachment_id: 'gd_1' }]
  });
});

test('form quickpay edit uploads nothing when a --deliverable-file names no deliverable, or its file will not go', async () => {
  const tooLarge = join(mkdtempSync(join(tmpdir(), 'jsj-')), 'course.zip');
  writeFileSync(tooLarge, '');
  truncateSync(tooLarge, 200 * 1024 * 1024 + 1);

  for (const [named, reason] of [
    ['讲义=package.json', /no deliverable in the payload has that name/],
    ['电子书=./missing.pdf', /could not read \.\/missing\.pdf/],
    ['电子书=src', /could not read src: not a file/],
    [`电子书=${tooLarge}`, /course\.zip is over 200 MB/]
  ] as const) {
    const mock = uploadingClient({});
    const result = await cli(
      ['form', 'quickpay', 'edit', 'Kp7mQ2', '--json', JSON.stringify(QUICKPAY), '--deliverable-file', named],
      { env: WRITE_ENV, client: mock.client }
    );

    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, reason);
    assert.equal(mock.requests.length, 0);
  }
});

test('form quickpay edit says which file went up when the settings are then refused', async () => {
  const requests: HttpRequest[] = [];
  const client = {
    async request<T>(request: HttpRequest): Promise<T> {
      requests.push(request);
      if (request.method === 'PATCH') throw new HttpError('Bad Request', 400, {});
      return { id: 'gd_1' } as T;
    }
  };

  const result = await cli(
    [
      'form',
      'quickpay',
      'edit',
      'Kp7mQ2',
      '--json',
      JSON.stringify(QUICKPAY),
      '--deliverable-file',
      '电子书=package.json'
    ],
    { env: WRITE_ENV, client }
  );

  assert.equal(requests.length, 2);
  assert.equal(result.exitCode, 5);
  assert.match(
    result.stderr,
    /uploaded package\.json as attachment_id gd_1, but saving the quick payment settings failed: Bad Request\./
  );
});

test('form quickpay edit takes only a JSON object as --json', async () => {
  const mock = createMockClient();

  const result = await cli(['form', 'quickpay', 'edit', 'Kp7mQ2', '--json', 'null'], {
    env: WRITE_ENV,
    client: mock.client
  });

  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /--json must be a JSON object/);
  assert.equal(mock.requests.length, 0);
});

test('form image upload sends the image as a description image and answers with its url', async () => {
  const mock = uploadingClient({
    '/api/v1/form_image_attachments': { attachment_id: 'di_1', url: 'https://cdn.example/di/1.png' }
  });

  const result = await cli(['form', 'image', 'upload', 'package.json', '--output', 'json'], {
    env: WRITE_ENV,
    client: mock.client
  });

  assert.equal(result.exitCode, 0);
  assert.equal(mock.requests[0].path, '/api/v1/form_image_attachments');
  assert.equal((mock.requests[0].form as FormData).get('image_type'), 'description');
  assert.equal(JSON.parse(result.stdout).url, 'https://cdn.example/di/1.png');
});

test('form setting get and edit address the settings endpoint, which takes the WeChat share card', async () => {
  const mock = createMockClient();
  const share = { weixin_share: { title: '2026 年会报名', predefined_icon: 3 } };

  await cli(['form', 'setting', 'get', 'Kp7mQ2'], { env: WRITE_ENV, client: mock.client });
  await cli(['form', 'setting', 'edit', 'Kp7mQ2', '--json', JSON.stringify(share)], {
    env: WRITE_ENV,
    client: mock.client
  });
  const empty = await cli(['form', 'setting', 'edit', 'Kp7mQ2'], { env: WRITE_ENV, client: mock.client });

  assert.deepEqual(
    mock.requests.map((request) => `${request.method} ${request.path}`),
    ['GET /api/v1/forms/Kp7mQ2/setting', 'PATCH /api/v1/forms/Kp7mQ2/setting']
  );
  assert.deepEqual(mock.requests[1].body, share);
  assert.equal(empty.exitCode, 2);
  assert.match(empty.stderr, /pass --json, --share-icon or both/);
});

test('form setting edit --share-icon uploads the icon and sets it on the share card, beside what --json says', async () => {
  const mock = uploadingClient({ '/api/v1/form_image_attachments': { attachment_id: 'ws_1' } });

  await cli(
    [
      'form',
      'setting',
      'edit',
      'Kp7mQ2',
      '--share-icon',
      'package.json',
      '--json',
      '{"weixin_share":{"title":"报名"}}'
    ],
    { env: WRITE_ENV, client: mock.client }
  );

  assert.equal(mock.requests.length, 2);
  assert.equal((mock.requests[0].form as FormData).get('image_type'), 'weixin_share_icon');
  assert.equal(mock.requests[1].path, '/api/v1/forms/Kp7mQ2/setting');
  assert.deepEqual(mock.requests[1].body, { weixin_share: { title: '报名', icon_attachment_id: 'ws_1' } });
});

test('form setting edit uploads nothing when --json already picks an icon, and says which went up when the save fails', async () => {
  const clash = createMockClient();
  const both = await cli(
    [
      'form',
      'setting',
      'edit',
      'Kp7mQ2',
      '--share-icon',
      'package.json',
      '--json',
      '{"weixin_share":{"predefined_icon":3}}'
    ],
    { env: WRITE_ENV, client: clash.client }
  );
  assert.equal(both.exitCode, 2);
  assert.match(both.stderr, /--share-icon sets the icon, so weixin_share.predefined_icon cannot/);
  assert.equal(clash.requests.length, 0);

  const refusing = {
    async request<T>(request: HttpRequest): Promise<T> {
      if (request.path === '/api/v1/form_image_attachments') return { attachment_id: 'ws_2' } as T;
      throw new HttpError('customized_weixin_thumbnail is not in the plan', 402, {});
    }
  };
  const refused = await cli(['form', 'setting', 'edit', 'Kp7mQ2', '--share-icon', 'package.json'], {
    env: WRITE_ENV,
    client: refusing
  });
  assert.notEqual(refused.exitCode, 0);
  assert.match(refused.stderr, /uploaded package.json as icon_attachment_id ws_2, but saving the settings failed/);
});

test('form user-setting get and edit address the caller’s own settings of the form, sending only the keys given', async () => {
  const mock = createMockClient();
  const run = (args: string[]) => cli(['form', 'user-setting', ...args], { env: WRITE_ENV, client: mock.client });

  await run(['get', 'Kp7mQ2']);
  await run(['show', 'Kp7mQ2']);
  await run(['edit', 'Kp7mQ2', '--json', '{"weixin_notification":true}']);
  await run(['update', 'Kp7mQ2', '--json', '{"email_notification":false,"favored":true}']);
  const noJson = await run(['edit', 'Kp7mQ2']);
  const notObject = await run(['edit', 'Kp7mQ2', '--json', '[{"weixin_notification":true}]']);
  const notBoolean = await run(['edit', 'Kp7mQ2', '--json', '{"weixin_notification":"on"}']);

  assert.deepEqual(
    mock.requests.map((request) => `${request.method} ${request.path}`),
    [
      'GET /api/v1/forms/Kp7mQ2/user_form_setting',
      'GET /api/v1/forms/Kp7mQ2/user_form_setting',
      'PATCH /api/v1/forms/Kp7mQ2/user_form_setting',
      'PATCH /api/v1/forms/Kp7mQ2/user_form_setting'
    ]
  );
  assert.deepEqual(
    mock.requests.slice(2).map((request) => request.body),
    [{ weixin_notification: true }, { email_notification: false, favored: true }]
  );
  assert.match(noJson.stderr, /--json <json\|@file\|-> is required/);
  assert.match(notObject.stderr, /--json must be a JSON object/);
  assert.match(notBoolean.stderr, /\/weixin_notification: must be boolean/);
  for (const result of [noJson, notObject, notBoolean]) assert.equal(result.exitCode, 2);
});

test('notification help sends a reminder to yourself to form user-setting edit, which no rule is', async () => {
  const resource = await cli(['notification', '--help'], { env: WRITE_ENV });
  const create = await cli(['notification', 'create', '--help'], { env: WRITE_ENV });

  assert.match(
    resource.stdout,
    /Being reminded yourself, by WeChat or email, .* is not a rule: .*`form user-setting edit`/
  );
  assert.match(
    create.stdout,
    /WEIXIN_ONETIME reaches the submitters who subscribed .* never you: .*`form user-setting edit`/
  );
});

test('form redirect-rule get reads the rules, and edit sends them as redirect_rules of a form update', async () => {
  const mock = createMockClient();
  const rules = {
    add: [{ redirect_url: 'https://example.com/b', conditions: [{ trigger: 'field_3', value: 'B 卷' }] }]
  };

  await cli(['form', 'redirect-rule', 'get', 'Kp7mQ2'], { env: WRITE_ENV, client: mock.client });
  await cli(['form', 'redirect-rule', 'edit', 'Kp7mQ2', '--json', JSON.stringify(rules)], {
    env: WRITE_ENV,
    client: mock.client
  });

  assert.deepEqual(
    mock.requests.map((request) => `${request.method} ${request.path}`),
    ['GET /api/v1/forms/Kp7mQ2/redirect_rules', 'PATCH /api/v1/forms/Kp7mQ2']
  );
  assert.deepEqual(mock.requests[1].body, { redirect_rules: rules });
});

test('form redirect-rule get and form rule get show each rule with its conditions in text output', async () => {
  const conditions = [{ trigger: 'field_3', comparator: 'equal', value: 'aIxQ', parent_choices: [] }];
  const answering = (rule: Record<string, unknown>) => ({
    async request<T>(): Promise<T> {
      return { count: 1, data: [{ index: 0, operator: 'or', conditions, ...rule }] } as T;
    }
  });

  const redirect = await cli(['form', 'redirect-rule', 'get', 'Kp7mQ2'], {
    env: WRITE_ENV,
    client: answering({ redirect_url: 'https://example.com/next' })
  });
  const display = await cli(['form', 'rule', 'get', 'Kp7mQ2'], {
    env: WRITE_ENV,
    client: answering({ targets: ['field_5'], targets_display_mode: 'show' })
  });

  for (const result of [redirect, display]) {
    assert.equal(result.exitCode, 0, result.stderr);
    assert.match(result.stdout, /conditions:\n\s+trigger\s+comparator\s+value/);
    assert.match(result.stdout, /field_3\s+equal\s+aIxQ/);
  }
  assert.match(redirect.stdout, /redirect_url: https:\/\/example.com\/next/);
});

test('form result-share list, get and delete address the share, and delete wants --yes', async () => {
  const mock = createMockClient();

  await cli(['form', 'result-share', 'list', 'Kp7mQ2'], { env: WRITE_ENV, client: mock.client });
  await cli(['form', 'result-share', 'get', 'Kp7mQ2', 'Rs8kT2'], { env: WRITE_ENV, client: mock.client });
  const unconfirmed = await cli(['form', 'result-share', 'delete', 'Kp7mQ2', 'Rs8kT2'], {
    env: WRITE_ENV,
    client: mock.client
  });
  await cli(['form', 'result-share', 'delete', 'Kp7mQ2', 'Rs8kT2', '--yes'], { env: WRITE_ENV, client: mock.client });

  assert.equal(unconfirmed.exitCode, 2);
  assert.match(unconfirmed.stderr, /pass --yes/);
  assert.deepEqual(
    mock.requests.map((request) => `${request.method} ${request.path}`),
    [
      'GET /api/v1/forms/Kp7mQ2/open_results',
      'GET /api/v1/forms/Kp7mQ2/open_results/Rs8kT2',
      'DELETE /api/v1/forms/Kp7mQ2/open_results/Rs8kT2'
    ]
  );
});

test('form result-share create and edit lay their flags over --json, a password beside the switch that asks for it', async () => {
  const mock = createMockClient();

  await cli(
    [
      'form',
      'result-share',
      'create',
      'Kp7mQ2',
      '--title',
      '积分公示',
      '--fields',
      'field_2,field_3',
      '--stats',
      'field_3',
      '--masked',
      'field_2',
      '--password',
      '2026',
      '--json',
      '{"allowed_audience":"public","title":"overridden"}'
    ],
    { env: WRITE_ENV, client: mock.client }
  );
  await cli(['form', 'result-share', 'edit', 'Kp7mQ2', 'Rs8kT2', '--no-password', '--disable'], {
    env: WRITE_ENV,
    client: mock.client
  });
  const nothing = await cli(['form', 'result-share', 'edit', 'Kp7mQ2', 'Rs8kT2'], {
    env: WRITE_ENV,
    client: mock.client
  });
  const opposite = await cli(['form', 'result-share', 'edit', 'Kp7mQ2', 'Rs8kT2', '--password', 'x', '--no-password'], {
    env: WRITE_ENV,
    client: mock.client
  });

  assert.equal(mock.requests[0].method, 'POST');
  assert.equal(mock.requests[0].path, '/api/v1/forms/Kp7mQ2/open_results');
  assert.deepEqual(mock.requests[0].body, {
    allowed_audience: 'public',
    title: '积分公示',
    readable_field_api_codes: ['field_2', 'field_3'],
    report_field_api_codes: ['field_3'],
    privacy_protected_field_api_codes: ['field_2'],
    password_required: true,
    access_password: '2026'
  });
  assert.equal(mock.requests[1].method, 'PATCH');
  assert.equal(mock.requests[1].path, '/api/v1/forms/Kp7mQ2/open_results/Rs8kT2');
  assert.deepEqual(mock.requests[1].body, { enabled: false, password_required: false });
  assert.equal(mock.requests.length, 2);
  assert.equal(nothing.exitCode, 2);
  assert.match(nothing.stderr, /name something to change/);
  assert.equal(opposite.exitCode, 2);
  assert.match(opposite.stderr, /--password and --no-password are opposites/);
});

test('form cooperator add adds every --user with the one --role, and needs both', async () => {
  const mock = createMockClient();

  await cli(
    [
      'form',
      'cooperator',
      'add',
      'Kp7mQ2',
      '--user',
      '6512a1c2d3e4f5a6b7c8d9d3',
      '--user',
      '6512a1c2d3e4f5a6b7c8d9d4',
      '--role',
      'data_viewer'
    ],
    { env: WRITE_ENV, client: mock.client }
  );
  const noUser = await cli(['form', 'cooperator', 'add', 'Kp7mQ2', '--role', 'manager'], {
    env: WRITE_ENV,
    client: mock.client
  });
  const noRole = await cli(['form', 'cooperator', 'add', 'Kp7mQ2', '--user', '6512a1c2d3e4f5a6b7c8d9d3'], {
    env: WRITE_ENV,
    client: mock.client
  });
  const badRole = await cli(
    ['form', 'cooperator', 'add', 'Kp7mQ2', '--user', '6512a1c2d3e4f5a6b7c8d9d3', '--role', 'owner'],
    { env: WRITE_ENV, client: mock.client }
  );

  assert.equal(mock.requests.length, 1);
  assert.equal(mock.requests[0].method, 'POST');
  assert.equal(mock.requests[0].path, '/api/v1/forms/Kp7mQ2/cooperators');
  assert.deepEqual(mock.requests[0].body, {
    user_ids: ['6512a1c2d3e4f5a6b7c8d9d3', '6512a1c2d3e4f5a6b7c8d9d4'],
    role: 'data_viewer'
  });
  assert.match(noUser.stderr, /--user is required/);
  assert.match(noRole.stderr, /--role is required/);
  assert.match(badRole.stderr, /--role must be one of manager, data_maintainer, data_viewer/);
  for (const result of [noUser, noRole, badRole]) assert.equal(result.exitCode, 2);
});

test('form cooperator update sends the one --role for the user, and needs it', async () => {
  const mock = createMockClient();
  const run = (args: string[]) =>
    cli(['form', 'cooperator', 'update', 'Kp7mQ2', ...args], { env: WRITE_ENV, client: mock.client });

  await run(['6512a1c2d3e4f5a6b7c8d9d3', '--role', 'data_maintainer']);
  const noRole = await run(['6512a1c2d3e4f5a6b7c8d9d3']);
  const badRole = await run(['6512a1c2d3e4f5a6b7c8d9d3', '--role', 'owner']);

  assert.equal(mock.requests.length, 1);
  assert.equal(mock.requests[0].method, 'PATCH');
  assert.equal(mock.requests[0].path, '/api/v1/forms/Kp7mQ2/cooperators/6512a1c2d3e4f5a6b7c8d9d3');
  assert.deepEqual(mock.requests[0].body, { role: 'data_maintainer' });
  assert.match(noRole.stderr, /--role is required/);
  assert.match(badRole.stderr, /--role must be one of manager, data_maintainer, data_viewer/);
  for (const result of [noRole, badRole]) assert.equal(result.exitCode, 2);
});

test('form cooperator remove wants --yes before it removes the user', async () => {
  const mock = createMockClient();
  const run = (args: string[]) =>
    cli(['form', 'cooperator', 'remove', 'Kp7mQ2', '6512a1c2d3e4f5a6b7c8d9d3', ...args], {
      env: WRITE_ENV,
      client: mock.client
    });

  const unconfirmed = await run([]);
  assert.equal(unconfirmed.exitCode, 2);
  assert.match(unconfirmed.stderr, /Removing 6512a1c2d3e4f5a6b7c8d9d3 from Kp7mQ2 takes away their access; pass --yes/);
  assert.equal(mock.requests.length, 0);

  await run(['--yes']);
  assert.deepEqual(
    mock.requests.map((request) => `${request.method} ${request.path}`),
    ['DELETE /api/v1/forms/Kp7mQ2/cooperators/6512a1c2d3e4f5a6b7c8d9d3']
  );
});

test('form cooperator link list reads the invite links of a form, or of a table by its token', async () => {
  const mock = createMockClient();

  await cli(['form', 'cooperator', 'link', 'list', 'Kp7mQ2'], { env: WRITE_ENV, client: mock.client });
  await cli(['form', 'cooperator', 'link', 'ls', 'Vn4xR8'], { env: WRITE_ENV, client: mock.client });

  assert.deepEqual(
    mock.requests.map((request) => `${request.method} ${request.path}`),
    ['GET /api/v1/forms/Kp7mQ2/cooperator_links', 'GET /api/v1/forms/Vn4xR8/cooperator_links']
  );
});

test('form cooperator link create sends --role, and --user-role only when it is given', async () => {
  const mock = createMockClient();
  const run = (args: string[]) =>
    cli(['form', 'cooperator', 'link', 'create', 'Kp7mQ2', ...args], { env: WRITE_ENV, client: mock.client });

  await run(['--role', 'data_maintainer']);
  await run(['--role', 'manager', '--user-role', 'worker']);
  await cli(['form', 'cooperator', 'link', 'add', 'Kp7mQ2', '--role', 'data_viewer'], {
    env: WRITE_ENV,
    client: mock.client
  });
  const noRole = await run([]);
  const badRole = await run(['--role', 'owner']);
  const badUserRole = await run(['--role', 'manager', '--user-role', 'owner']);

  assert.equal(mock.requests.length, 3);
  for (const request of mock.requests) {
    assert.equal(request.method, 'POST');
    assert.equal(request.path, '/api/v1/forms/Kp7mQ2/cooperator_links');
  }
  assert.deepEqual(
    mock.requests.map((request) => request.body),
    [{ role: 'data_maintainer' }, { role: 'manager', user_role: 'worker' }, { role: 'data_viewer' }]
  );
  assert.ok(!Object.hasOwn(mock.requests[0].body as object, 'user_role'));
  assert.match(noRole.stderr, /--role is required/);
  assert.match(badRole.stderr, /--role must be one of manager, data_maintainer, data_viewer/);
  assert.match(badUserRole.stderr, /--user-role must be one of external, admin, worker, outworker/);
  for (const result of [noRole, badRole, badUserRole]) assert.equal(result.exitCode, 2);
});

test('form cooperator link delete wants --yes before it closes the link', async () => {
  const mock = createMockClient();
  const run = (verb: string, args: string[]) =>
    cli(['form', 'cooperator', 'link', verb, 'Kp7mQ2', 'Lk3pQ9xZ', ...args], { env: WRITE_ENV, client: mock.client });

  const unconfirmed = await run('delete', []);
  assert.equal(unconfirmed.exitCode, 2);
  assert.match(
    unconfirmed.stderr,
    /Closing invite link Lk3pQ9xZ of Kp7mQ2 stops anyone joining through it; pass --yes/
  );
  assert.equal(mock.requests.length, 0);

  await run('delete', ['--yes']);
  await run('remove', ['--yes']);
  assert.deepEqual(
    mock.requests.map((request) => `${request.method} ${request.path}`),
    ['DELETE /api/v1/forms/Kp7mQ2/cooperator_links/Lk3pQ9xZ', 'DELETE /api/v1/forms/Kp7mQ2/cooperator_links/Lk3pQ9xZ']
  );
});

test('table --help says where a table’s cooperators and invite links are', async () => {
  const help = await cli(['table', '--help'], { env: WRITE_ENV });

  assert.match(help.stdout, /`form cooperator …` and `form cooperator link …`, given the table’s token/);
});

test('opensearch edit --header uploads an image to the query and sets it as the header', async () => {
  const mock = uploadingClient({ '/api/v1/form_image_attachments': { attachment_id: 'os_1' } });

  await cli(['opensearch', 'edit', 'Qy7nR3', '--header', 'package.json', '--json', '{"name":"成绩查询"}'], {
    env: WRITE_ENV,
    client: mock.client
  });

  assert.equal(mock.requests.length, 2);
  assert.equal(mock.requests[0].path, '/api/v1/form_image_attachments');
  assert.equal(mock.requests[0].form?.get('image_type'), 'opensearch_header');
  assert.equal(mock.requests[1].method, 'PATCH');
  assert.equal(mock.requests[1].path, '/api/v1/opensearch/queries/Qy7nR3');
  assert.deepEqual(mock.requests[1].body, {
    name: '成绩查询',
    header: { background_image: { attachment_id: 'os_1' } }
  });
});

test('opensearch edit without --header is still one request', async () => {
  const mock = uploadingClient({});

  await cli(['opensearch', 'edit', 'Qy7nR3', '--enable'], { env: WRITE_ENV, client: mock.client });

  assert.equal(mock.requests.length, 1);
  assert.deepEqual(mock.requests[0].body, { enabled: true });
});

test('form create carries the scene, layout and folder the design asks for', async () => {
  const mock = createMockClient();
  const bare = createMockClient();

  await cli(
    [
      'form',
      'create',
      '--json',
      '{"name":"考试","fields":[{"type":"TextField","label":"姓名"}]}',
      '--scene',
      'exam',
      '--layout',
      'card',
      '--folder',
      'Fd2xK8'
    ],
    { env: WRITE_ENV, client: mock.client }
  );
  await cli(['form', 'create', '--json', '{"name":"普通","fields":[{"type":"TextField","label":"姓名"}]}'], {
    env: WRITE_ENV,
    client: bare.client
  });
  const unknownScene = await cli(['form', 'create', '--json', '{"name":"x","fields":[]}', '--scene', 'picnic'], {
    env: WRITE_ENV,
    client: createMockClient().client
  });

  assert.deepEqual(mock.requests[0].body, {
    name: '考试',
    fields: [{ type: 'TextField', label: '姓名' }],
    scene: 'exam',
    layout: 'card',
    folder_token: 'Fd2xK8'
  });
  // An absent flag sends nothing, rather than a key asking for the default.
  assert.deepEqual(bare.requests[0].body, { name: '普通', fields: [{ type: 'TextField', label: '姓名' }] });
  assert.equal(unknownScene.exitCode, 2);
});

test('form edit switches the layout, and a card form is sent with a multiple-blank field', async () => {
  const edit = createMockClient();
  const create = createMockClient();
  const card = {
    name: '报名',
    layout: 'card',
    fields: [{ type: 'MultipleBlanksField', label: '自我介绍', placeholder: '我叫${name}$' }]
  };

  await cli(['form', 'edit', 'Kp7mQ2', '--json', '{"layout":"card"}'], { env: WRITE_ENV, client: edit.client });
  await cli(['form', 'create', '--json', JSON.stringify(card)], { env: WRITE_ENV, client: create.client });

  // Both bodies also pass the file's check against openapi.yaml, which refused them before it was synced.
  assert.deepEqual(edit.requests[0].body, { layout: 'card' });
  assert.deepEqual(create.requests[0].body, card);
});

test('--type picks the scene, and refuses a --scene that contradicts it', async () => {
  const exam = createMockClient();

  await cli(
    ['form', 'create', '--json', '{"name":"考试","fields":[{"type":"TextField","label":"姓名"}]}', '--type', 'exam'],
    { env: WRITE_ENV, client: exam.client }
  );
  const clash = await cli(
    [
      'form',
      'create',
      '--type',
      'exam',
      '--scene',
      'registry',
      '--json',
      '{"name":"x","fields":[{"type":"TextField","label":"姓名"}]}'
    ],
    { env: WRITE_ENV, client: createMockClient().client }
  );

  assert.equal((exam.requests[0].body as Record<string, unknown>).scene, 'exam');
  assert.equal(clash.exitCode, 2);
  assert.match(clash.stderr, /--type exam is the exam scene, so --scene registry contradicts it/);
});

test('a settings block travels to its own endpoint, on create and on edit', async () => {
  const created = uploadingClient({ '/api/v1/forms': { token: 'Kp7mQ2' } });
  const edited = createMockClient();
  const editedBoth = createMockClient();

  await cli(
    [
      'form',
      'create',
      '--type',
      'exam',
      '--json',
      '{"name":"考试","fields":[{"type":"TextField","label":"姓名"}],"exam_setting":{"limited_time":30}}'
    ],
    { env: WRITE_ENV, client: created.client }
  );
  await cli(['form', 'edit', 'Kp7mQ2', '--json', '{"exam_setting":{"limited_time":45}}'], {
    env: WRITE_ENV,
    client: edited.client
  });
  await cli(['form', 'edit', 'Kp7mQ2', '--json', '{"name":"改名","exam_setting":{"limited_time":45}}'], {
    env: WRITE_ENV,
    client: editedBoth.client
  });

  // Created without the block, then the block to its own path.
  assert.equal(created.requests[0].path, '/api/v1/forms');
  assert.equal((created.requests[0].body as Record<string, unknown>).exam_setting, undefined);
  assert.equal(created.requests[1].path, '/api/v1/forms/Kp7mQ2/exam_setting');
  assert.deepEqual(created.requests[1].body, { limited_time: 30 });

  // A block on its own never touches the generic update, which would drop it.
  assert.equal(edited.requests.length, 2);
  assert.equal(edited.requests[0].path, '/api/v1/forms/Kp7mQ2/exam_setting');
  assert.equal(edited.requests[1].method, 'GET');

  // Alongside other changes, the block goes first: a refusal then leaves the
  // rest of the edit unapplied rather than half done.
  assert.equal(editedBoth.requests[0].path, '/api/v1/forms/Kp7mQ2/exam_setting');
  assert.deepEqual(editedBoth.requests[1].body, { name: '改名' });
});

test('an edit with no settings block is still one request', async () => {
  const mock = createMockClient();

  await cli(['form', 'edit', 'Kp7mQ2', '--json', '{"name":"改名"}'], { env: WRITE_ENV, client: mock.client });

  assert.equal(mock.requests.length, 1);
  assert.equal(mock.requests[0].method, 'PATCH');
  assert.equal(mock.requests[0].path, '/api/v1/forms/Kp7mQ2');
});

test('entry import --wait polls until the import settles and reports what it did', async () => {
  let polls = 0;
  const seen: string[] = [];
  const client = {
    async request<T>(request: HttpRequest): Promise<T> {
      seen.push(`${request.method} ${request.path}`);
      if (request.path.endsWith('/import_files')) return { id: 'att_1' } as T;
      if (request.method === 'POST') return { job_id: 'job_1', status: 'pending' } as T;
      polls += 1;
      return (
        polls < 2
          ? { job_id: 'job_1', status: 'running', processed_rows: 1, total_rows: 3 }
          : { job_id: 'job_1', status: 'success', processed_rows: 3, total_rows: 3, imported_count: 3 }
      ) as T;
    }
  };

  const result = await cli(
    ['entry', 'import', '--form', 'Kp7mQ2', 'package.json', '--map', 'field_1=A', '--wait', '--output', 'json'],
    { env: WRITE_ENV, client }
  );

  assert.equal(result.exitCode, 0);
  assert.equal(JSON.parse(result.stdout).status, 'success');
  assert.equal(seen.filter((r) => r.startsWith('GET')).length, 2);
});

test('a failed import exits non-zero, rather than reporting success for rows nobody wrote', async () => {
  const client = {
    async request<T>(request: HttpRequest): Promise<T> {
      if (request.path.endsWith('/import_files')) return { id: 'att_1' } as T;
      if (request.method === 'POST') return { job_id: 'job_1', status: 'pending' } as T;
      return { job_id: 'job_1', status: 'failed', error_message: '第 2 行的分数不是数字' } as T;
    }
  };

  const result = await cli(['entry', 'import', '--form', 'Kp7mQ2', 'package.json', '--map', 'field_1=A', '--wait'], {
    env: WRITE_ENV,
    client
  });

  assert.equal(result.exitCode, 5);
  assert.match(result.stderr, /import failed: 第 2 行的分数不是数字/);
});

test('without --wait the import answers the job it started, in one round trip each way', async () => {
  const mock = uploadingClient({ '/api/v1/forms/Kp7mQ2/import_files': { id: 'att_1' } });

  await cli(['entry', 'import', '--form', 'Kp7mQ2', 'package.json', '--map', 'field_1=A'], {
    env: WRITE_ENV,
    client: mock.client
  });

  assert.equal(mock.requests.length, 2);
  assert.equal(mock.requests[1].method, 'POST');
});

test('entry import-status reads one job under its form', async () => {
  const mock = createMockClient();

  await cli(['entry', 'import-status', '--form', 'Kp7mQ2', 'job_1'], { env: WRITE_ENV, client: mock.client });

  assert.equal(mock.requests[0].method, 'GET');
  assert.equal(mock.requests[0].path, '/api/v1/forms/Kp7mQ2/entry_imports/job_1');
});

test('a global flag may come before the command, as a shell alias makes it', async () => {
  const mock = createMockClient();
  const env = { JINSHUJU_ACCESS_TOKEN: 'tok' };

  // What `alias jsjl='jsj --config <path>'` expands to.
  const aliased = await runCli(['--config', NO_CONFIG, 'form', 'list'], { env, client: mock.client });
  assert.equal(aliased.exitCode, 0);
  assert.equal(mock.requests[0].path.startsWith('/api/v1/forms'), true);

  const before = await cli(['--output', 'json', 'form', 'list'], { env, client: createMockClient().client });
  assert.equal(before.exitCode, 0);
  assert.doesNotMatch(before.stderr, /Unknown command/);

  // --help ahead of the command names that command, rather than falling back to
  // the root listing.
  const help = await cli(['--help', 'entry', 'list'], { env });
  assert.match(help.stdout, /Usage: jinshuju entry list/);
});

test('an unknown flag still ends the search for the command, so it is refused by name', async () => {
  const result = await cli(['entry', 'list', '--form', 'Kp7mQ2', '--label'], {
    env: { JINSHUJU_ACCESS_TOKEN: 'tok' },
    client: createMockClient().client
  });

  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /does not take --label/);
});

test('a list of values is a cell, so a field asked for by name is in the table', async () => {
  const client = {
    async request<T>(): Promise<T> {
      return {
        data: [
          { token: 'QaG4hl', serial_number: 2, field_1: '李四', field_6: ['爬坡', '夜骑'] },
          { token: 'rgFDq1', serial_number: 1, field_1: '张三', field_6: [] }
        ]
      } as T;
    }
  };

  const result = await cli(['entry', 'list', '--form', 'Kp7mQ2', '--fields', 'field_1,field_6', '--output', 'text'], {
    env: { JINSHUJU_ACCESS_TOKEN: 'tok' },
    client
  });

  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /field_1\s+field_6/);
  assert.match(result.stdout, /李四\s+爬坡, 夜骑/);
  assert.doesNotMatch(result.stdout, /\["爬坡"/);
});

test('a column that is an empty list in every row is not a column', async () => {
  const client = {
    async request<T>(): Promise<T> {
      return { data: [{ token: 'QaG4hl', name: '报名表', tags: [] }] } as T;
    }
  };

  const result = await cli(['form', 'list', '--output', 'text'], {
    env: { JINSHUJU_ACCESS_TOKEN: 'tok' },
    client
  });

  assert.equal(result.exitCode, 0);
  assert.doesNotMatch(result.stdout, /tags/);
});

test('a row the width would leave blank buys back the column that explains it', async () => {
  const client = {
    async request<T>(): Promise<T> {
      return {
        total: 2,
        forms: [
          { form_token: 'Kp7mQ2', name: 'CLI 审计 · 骑行社报名表', matched: 2, serial_numbers: [1, 4] },
          { form_token: 'Zz9wQ1', unavailable: 'not readable by this credential' }
        ]
      } as T;
    }
  };
  const env = { JINSHUJU_ACCESS_TOKEN: 'tok' };

  const narrow = await cli(['entry', 'search', '西安', '--output', 'text'], { env, client, width: 60 });

  assert.equal(narrow.exitCode, 0);
  // A search names which rows matched, not just how many.
  assert.match(narrow.stdout, /1, 4/);
  // And a form it could not read keeps the reason, however narrow the terminal.
  assert.match(narrow.stdout, /not readable by this credential/);
});

test('a view is read with --limit as its page size and --fields cut out of each row, on every page --all reads', async () => {
  const requests: HttpRequest[] = [];
  const rows = [
    { token: 'e1', serial_number: 1, field_1: '张三', field_2: '13800000000', field_3: 'A' },
    { token: 'e2', serial_number: 2, field_1: '李四', field_2: '13900000000', field_3: 'B' }
  ];
  const client = {
    async request<T>(request: HttpRequest): Promise<T> {
      requests.push(request);
      conform(request);
      const first = request.query?.next === undefined;
      return { total: 2, count: 1, data: [rows[first ? 0 : 1]], next: first ? 1 : null } as T;
    }
  };

  const result = await cli(
    [
      'entry',
      'list',
      '--form',
      'ZmhBDb',
      '--view',
      'P1dtOx',
      '--all',
      '--limit',
      '1000',
      '--fields',
      'field_1,field_3'
    ],
    { env: { JINSHUJU_ACCESS_TOKEN: 'tok' }, client }
  );
  const listed = await cli(
    ['entry', 'list', '--form', 'ZmhBDb', '--view', 'P1dtOx', '--all', '--fields', 'field_1', '--output', 'json'],
    { env: { JINSHUJU_ACCESS_TOKEN: 'tok' }, client }
  );

  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(url(requests[0]), '/api/v1/forms/ZmhBDb/views/P1dtOx/entries?limit=1000');
  assert.equal(requests.length, 4);
  assert.deepEqual(JSON.parse(listed.stdout).data, [
    { token: 'e1', serial_number: 1, field_1: '张三' },
    { token: 'e2', serial_number: 2, field_1: '李四' }
  ]);
});

test('a view read one page at a time keeps --fields too, and its cursor', async () => {
  const client = {
    async request<T>(): Promise<T> {
      return {
        total: 9,
        count: 1,
        data: [{ token: 'e1', serial_number: 1, field_1: '张三', field_2: 'x' }],
        next: 1
      } as T;
    }
  };
  const result = await cli(
    [
      'entry',
      'list',
      '--table',
      'L4ojcB',
      '--view',
      'xZ8iBN',
      '--limit',
      '1',
      '--fields',
      'field_1',
      '--output',
      'json'
    ],
    { env: { JINSHUJU_ACCESS_TOKEN: 'tok' }, client }
  );
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    total: 9,
    count: 1,
    data: [{ token: 'e1', serial_number: 1, field_1: '张三' }],
    next: 1
  });
});

test('--filter given the JSON --filters takes is read as --filters, op spelling included', async () => {
  const mock = createMockClient();
  const env = { JINSHUJU_ACCESS_TOKEN: 'tok' };

  const listed = await cli(
    ['entry', 'list', '--table', 'SPuzcs', '--filter', '[{"field":"field_8","op":"gte","value":2}]'],
    { env, client: mock.client }
  );
  const counted = await cli(
    ['entry', 'count', '--form', 'Kp7mQ2', '--filter', '{"field":"field_8","operator":"eq","value":"A"}'],
    {
      env,
      client: mock.client
    }
  );
  const raw = await cli(
    ['entry', 'list', '--form', 'Kp7mQ2', '--filters', '[{"field":"field_1","op":"eq","value":"x"}]'],
    {
      env,
      client: mock.client
    }
  );
  const both = await cli(
    [
      'entry',
      'list',
      '--form',
      'Kp7mQ2',
      '--filter',
      'field_1 eq x',
      '--filter',
      '[{"field":"field_8","op":"gte","value":2}]'
    ],
    { env, client: mock.client }
  );
  const broken = await cli(['entry', 'list', '--form', 'Kp7mQ2', '--filter', '[{"field":'], {
    env,
    client: mock.client
  });

  assert.equal(listed.exitCode, 0, listed.stderr);
  assert.deepEqual(JSON.parse(String(mock.requests[0].query?.filters)), [
    { field: 'field_8', operator: 'gte', value: 2 }
  ]);
  assert.equal(counted.exitCode, 0, counted.stderr);
  assert.deepEqual(JSON.parse(String(mock.requests[1].query?.filters)), [
    { field: 'field_8', operator: 'eq', value: 'A' }
  ]);
  assert.equal(raw.exitCode, 0, raw.stderr);
  assert.deepEqual(JSON.parse(String(mock.requests[2].query?.filters)), [
    { field: 'field_1', operator: 'eq', value: 'x' }
  ]);
  assert.equal(both.exitCode, 2);
  assert.match(both.stderr, /alternatives, not both/);
  assert.equal(broken.exitCode, 2);
  assert.match(broken.stderr, /--filter looks like JSON but does not parse/);
  assert.equal(mock.requests.length, 3);
});

test('entry get takes the form token in front of the serial, and the serial as --serial-number or --serial', async () => {
  const mock = createMockClient();
  const env = { JINSHUJU_ACCESS_TOKEN: 'tok' };

  const leading = await cli(['entry', 'get', 'gP5dOA', '5'], { env, client: mock.client });
  const flagged = await cli(['entry', 'get', '--form', 'ETMxmc', '--serial-number', '22'], {
    env,
    client: mock.client
  });
  const short = await cli(['entry', 'get', '--table', 'Vn4xR8', '--serial', '7'], { env, client: mock.client });
  const both = await cli(['entry', 'get', 'ETMxmc', '--serial-number', '22'], { env, client: mock.client });

  for (const result of [leading, flagged, short, both]) assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(
    mock.requests.map((request) => request.path),
    [
      '/api/v1/forms/gP5dOA/entries/5',
      '/api/v1/forms/ETMxmc/entries/22',
      '/api/v1/tables/Vn4xR8/entries/7',
      '/api/v1/forms/ETMxmc/entries/22'
    ]
  );
});

test('a token in front is taken as the form only when nothing else could be meant', async () => {
  const mock = createMockClient();
  const env = { JINSHUJU_ACCESS_TOKEN: 'tok' };

  // Named already: the extra word stays an error.
  const named = await cli(['entry', 'get', '--form', 'Kp7mQ2', 'gP5dOA', '5'], { env, client: mock.client });
  // Not shaped like a token.
  const word = await cli(['entry', 'get', 'hello!', '5'], { env, client: mock.client });
  // As many words as arguments: the one there is the serial.
  const serialOnly = await cli(['entry', 'get', '5'], { env, client: mock.client });

  assert.equal(named.exitCode, 2);
  assert.match(named.stderr, /takes no argument "5"/);
  assert.equal(word.exitCode, 2);
  assert.equal(serialOnly.exitCode, 2);
  assert.match(serialOnly.stderr, /--form <token> or --table <token> is required/);
  assert.equal(mock.requests.length, 0);
});

test('delete and remove reach the same command, whichever one a resource names it by', async () => {
  const mock = createMockClient();

  const field = await cli(['field', 'delete', '--form', 'Kp7mQ2', 'field_9', '--yes'], {
    env: WRITE_ENV,
    client: mock.client
  });
  const form = await cli(['form', 'remove', 'Kp7mQ2', '--yes'], { env: WRITE_ENV, client: mock.client });
  const help = await cli(['field', 'delete', '--help'], { env: WRITE_ENV });

  assert.equal(field.exitCode, 0, field.stderr);
  assert.deepEqual(mock.requests[0].body, { fields: { remove: ['field_9'] } });
  assert.equal(form.exitCode, 0, form.stderr);
  assert.equal(mock.requests[1].method, 'DELETE');
  assert.equal(mock.requests[1].path, '/api/v1/forms/Kp7mQ2');
  assert.match(help.stdout, /Usage: jinshuju field remove/);
});

test('create and add, update and edit, show and get, ls and list reach the same command', async () => {
  const env = { JINSHUJU_ACCESS_TOKEN: 'tok' };
  const usage = async (words: string[]) =>
    /Usage: jinshuju ([a-z -]+?) [<[]/.exec((await cli([...words, '--help'], { env })).stdout)?.[1];

  assert.equal(await usage(['field', 'create']), 'field add');
  assert.equal(await usage(['form', 'add']), 'form create');
  assert.equal(await usage(['field', 'edit']), 'field update');
  assert.equal(await usage(['form', 'update']), 'form edit');
  assert.equal(await usage(['form', 'show']), 'form get');
  assert.equal(await usage(['form', 'ls']), 'form list');
  assert.equal(await usage(['form', 'cooperator', 'create']), 'form cooperator add');
});

test('an unknown command is answered with the nearest commands of its resource first', async () => {
  const env = { JINSHUJU_ACCESS_TOKEN: 'tok' };

  const typo = await cli(['field', 'rmove', '--form', 'Kp7mQ2', 'field_9'], { env });
  const artifact = await cli(['artifact', 'get', '6512a1c2d3e4f5a6b7c8d9e1'], { env });
  const theme = await cli(['form', 'theme', 'get', 'Kp7mQ2'], { env });

  const first = (stderr: string) => stderr.split('Did you mean:')[1]?.trim().split('\n')[0];
  assert.match(typo.stderr, /Unknown command: jinshuju field rmove/);
  assert.equal(first(typo.stderr), 'jinshuju field remove');
  assert.equal(first(artifact.stderr), 'jinshuju artifact share get');
  assert.equal(first(theme.stderr), 'jinshuju form theme set');
});

test('folder list follows the cursor with --all', async () => {
  const requests: HttpRequest[] = [];
  const client = {
    async request<T>(request: HttpRequest): Promise<T> {
      requests.push(request);
      conform(request);
      const first = request.query?.next === undefined;
      return { total: 2, count: 1, data: [{ token: first ? 'Fd1' : 'Fd2' }], next: first ? 1 : null } as T;
    }
  };
  const result = await cli(['folder', 'list', '--all', '--output', 'json'], {
    env: { JINSHUJU_ACCESS_TOKEN: 'tok' },
    client
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(
    JSON.parse(result.stdout).data.map((row: { token: string }) => row.token),
    ['Fd1', 'Fd2']
  );
});

/** A client answering a field check with `has_data` for each target, and everything else as the mock does. */
function checking(hasData: boolean | 'fail', field?: Record<string, unknown>) {
  const mock = createMockClient();
  return {
    requests: mock.requests,
    client: {
      async request<T>(request: HttpRequest): Promise<T> {
        await mock.client.request(request);
        if (request.path.endsWith('/fields/check')) {
          if (hasData === 'fail') throw new HttpError('Service unavailable', 503, {});
          const checks = JSON.parse(String(request.query?.checks)) as unknown[];
          return { form_token: 'Kp7mQ2', results: checks.map(() => ({ has_data: hasData })) } as T;
        }
        if (request.method === 'GET') return { token: 'Kp7mQ2', fields: field ? [field] : [] } as T;
        return { fields: field ? [field] : [] } as T;
      }
    }
  };
}

test('field remove goes ahead without --yes when the field holds no answers, and waits for it when it does', async () => {
  const empty = checking(false);
  const holding = checking(true);
  const unsure = checking('fail');
  const confirmedRemove = checking(true);

  const gone = await cli(['field', 'remove', 'field_4', '--form', 'DkM9f0'], { env: WRITE_ENV, client: empty.client });
  const kept = await cli(['field', 'remove', '--form', 'THLtAu', 'field_18'], {
    env: WRITE_ENV,
    client: holding.client
  });
  const doubt = await cli(['field', 'remove', '--form', 'THLtAu', 'field_18'], {
    env: WRITE_ENV,
    client: unsure.client
  });
  const yes = await cli(['field', 'remove', '--form', 'THLtAu', 'field_18', '--yes'], {
    env: WRITE_ENV,
    client: confirmedRemove.client
  });

  assert.equal(gone.exitCode, 0, gone.stderr);
  assert.equal(
    url(empty.requests[0]),
    '/api/v1/forms/DkM9f0/fields/check?checks=%5B%7B%22field_api_code%22%3A%22field_4%22%7D%5D'
  );
  assert.deepEqual(empty.requests[1].body, { fields: { remove: ['field_4'] } });

  assert.equal(kept.exitCode, 2);
  assert.match(kept.stderr, /field_18 holds answers, and removing it deletes them for good; pass --yes/);
  assert.equal(holding.requests.length, 1);

  assert.equal(doubt.exitCode, 2);
  assert.match(doubt.stderr, /field_18 may hold answers \(the check failed: Service unavailable\)/);
  assert.equal(unsure.requests.length, 1);

  // Confirmed up front: nothing to ask, so nothing is checked.
  assert.equal(yes.exitCode, 0, yes.stderr);
  assert.deepEqual(
    confirmedRemove.requests.map((request) => request.method),
    ['PATCH']
  );
});

const CHOICE_FIELD = {
  api_code: 'field_4',
  type: 'CheckBox',
  label: '4. 你做出来的东西，哪儿还差点意思',
  choices: [
    { api_code: 'aB1c', value: '文字太假，不像人话', quota: null },
    { api_code: 'dE2f', value: '文字太长，啰嗦', quota: null },
    { api_code: 'gH3i', value: '图不好看', quota: null }
  ]
};

test('choices on field update are the list the field should have, sent as the choice operations that make it so', async () => {
  const mock = checking(false, CHOICE_FIELD);
  const result = await cli(
    [
      'field',
      'update',
      '--form',
      'OcfUBi',
      'field_4',
      '--json',
      JSON.stringify({
        type: 'CheckBox',
        label: '4. 你做出来的东西，哪儿还差点意思',
        required: true,
        choices: [
          { value: '文字太假，不像人话' },
          { value: '文字太长，啰嗦', quota: 5 },
          { value: '字和图配不到一块儿' }
        ]
      })
    ],
    { env: WRITE_ENV, client: mock.client }
  );

  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(
    mock.requests.map((request) => `${request.method} ${request.path}`),
    ['GET /api/v1/forms/OcfUBi', 'GET /api/v1/forms/OcfUBi/fields/check', 'PATCH /api/v1/forms/OcfUBi']
  );
  assert.deepEqual(JSON.parse(String(mock.requests[1].query?.checks)), [
    { field_api_code: 'field_4', choice_value: '图不好看' }
  ]);
  assert.deepEqual(mock.requests[2].body, {
    fields: {
      update: [{ type: 'CheckBox', label: '4. 你做出来的东西，哪儿还差点意思', required: true, api_code: 'field_4' }],
      update_choices: [
        {
          add: [{ value: '字和图配不到一块儿' }],
          update: [{ api_code: 'dE2f', quota: 5 }],
          remove: ['gH3i'],
          field_api_code: 'field_4'
        }
      ]
    }
  });
});

test('choices on field update that would take answers with a removed choice wait for --yes', async () => {
  const mock = checking(true, CHOICE_FIELD);
  const choices = JSON.stringify({ choices: [{ value: '文字太假，不像人话' }, { value: '文字太长，啰嗦' }] });

  const refused = await cli(['field', 'update', '--form', 'OcfUBi', 'field_4', '--json', choices], {
    env: WRITE_ENV,
    client: mock.client
  });
  assert.equal(refused.exitCode, 2);
  assert.match(refused.stderr, /Choice "图不好看" of field_4 holds answers/);
  assert.equal(mock.requests.filter((request) => request.method === 'PATCH').length, 0);

  const sent = await cli(['field', 'update', '--form', 'OcfUBi', 'field_4', '--json', choices, '--yes'], {
    env: WRITE_ENV,
    client: mock.client
  });
  assert.equal(sent.exitCode, 0, sent.stderr);
  assert.deepEqual(mock.requests.at(-1)?.body, {
    fields: { update_choices: [{ remove: ['gH3i'], field_api_code: 'field_4' }] }
  });
});

/**
 * What the API does with one field's choice operations, as openapi.yaml says:
 * remove, insert each addition at its position (appended without one, or past
 * the end), then move each choice given a position, lowest first. The texts in
 * the order they come out.
 */
function choicesAfter(current: readonly { api_code: string; value: string }[], operations: Record<string, unknown>) {
  const remove = (operations.remove as string[] | undefined) ?? [];
  const list = current.filter((choice) => !remove.includes(choice.api_code)).map((choice) => ({ ...choice }));
  for (const added of (operations.add as { value: string; position?: number }[] | undefined) ?? []) {
    const choice = { api_code: `new:${added.value}`, value: added.value };
    if (added.position !== undefined && added.position <= list.length) list.splice(added.position, 0, choice);
    else list.push(choice);
  }
  const moves = ((operations.update as { api_code: string; position?: number }[] | undefined) ?? [])
    .filter((update) => update.position !== undefined)
    .sort((a, b) => (a.position as number) - (b.position as number));
  for (const { api_code, position } of moves) {
    const from = list.findIndex((choice) => choice.api_code === api_code);
    const [choice] = list.splice(from, 1);
    list.splice(Math.min(position as number, list.length), 0, choice as { api_code: string; value: string });
  }
  return list.map((choice) => choice.value);
}

test('choices on field update come out in the order listed: moved, inserted between, or after a removal', async () => {
  const lists = {
    moved: ['图不好看', '文字太假，不像人话', '文字太长，啰嗦'],
    inserted: ['文字太假，不像人话', '字和图配不到一块儿', '文字太长，啰嗦', '图不好看'],
    removedAndMoved: ['文字太长，啰嗦', '文字太假，不像人话'],
    everything: ['图不好看', '新一', '文字太假，不像人话', '新二']
  };
  for (const [name, values] of Object.entries(lists)) {
    const mock = checking(false, CHOICE_FIELD);
    const json = JSON.stringify({ choices: values.map((value) => ({ value })) });
    const result = await cli(['field', 'update', '--form', 'OcfUBi', 'field_4', '--json', json], {
      env: WRITE_ENV,
      client: mock.client
    });
    assert.equal(result.exitCode, 0, `${name}: ${result.stderr}`);
    const body = mock.requests.at(-1)?.body as { fields: { update_choices: Record<string, unknown>[] } };
    assert.deepEqual(choicesAfter(CHOICE_FIELD.choices, body.fields.update_choices[0] ?? {}), values, name);
  }
});

test('a choice put first is sent as a move to position 0 and the rest after it', async () => {
  const gender = {
    api_code: 'field_2',
    type: 'RadioButton',
    label: '性别',
    choices: [
      { api_code: 'udsC', value: '女' },
      { api_code: 'udsD', value: '男' }
    ]
  };
  const mock = checking(false, gender);
  const result = await cli(
    ['field', 'update', '--form', 'howw4G', 'field_2', '--json', '{"choices":[{"value":"男"},{"value":"女"}]}'],
    { env: WRITE_ENV, client: mock.client }
  );
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(mock.requests.at(-1)?.body, {
    fields: {
      update_choices: [
        {
          update: [
            { api_code: 'udsD', position: 0 },
            { api_code: 'udsC', position: 1 }
          ],
          field_api_code: 'field_2'
        }
      ]
    }
  });
});

test('choices in the order the field has them, new ones last, are sent with no positions', async () => {
  const mock = checking(false, CHOICE_FIELD);
  const json = JSON.stringify({
    choices: [{ value: '文字太假，不像人话' }, { value: '图不好看' }, { value: '新的' }]
  });
  const result = await cli(['field', 'update', '--form', 'OcfUBi', 'field_4', '--json', json], {
    env: WRITE_ENV,
    client: mock.client
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(mock.requests.at(-1)?.body, {
    fields: { update_choices: [{ add: [{ value: '新的' }], remove: ['dE2f'], field_api_code: 'field_4' }] }
  });
});

test('field update-choices reads a choice to update named by name as its value', async () => {
  const mock = createMockClient();
  const result = await cli(
    [
      'field',
      'update-choices',
      '--form',
      'roFrXm',
      'field_5',
      '--json',
      '{"update":[{"api_code":"aB1c","name":"男"}]}'
    ],
    { env: WRITE_ENV, client: mock.client }
  );
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(mock.requests[0].body, {
    fields: { update_choices: [{ update: [{ api_code: 'aB1c', value: '男' }], field_api_code: 'field_5' }] }
  });
});

test('an attachment for a subtable column lands in a row of it, not in a dotted key', async () => {
  const requests: HttpRequest[] = [];
  const client = {
    async request<T>(request: HttpRequest): Promise<T> {
      requests.push(request);
      return { id: `att_${requests.length}` } as T;
    }
  };

  const result = await cli(
    [
      'entry',
      'create',
      '--form',
      'Kp7mQ2',
      '--json',
      '{"field_1":"张三","field_2":[{"field_1":"高铁票"}]}',
      '--attach',
      'field_2.0.field_2=package.json',
      '--attach',
      'field_2[1].field_2=package.json'
    ],
    { env: WRITE_ENV, client }
  );

  assert.equal(result.exitCode, 0);
  const created = requests[requests.length - 1];
  assert.equal(created.path, '/api/v1/forms/Kp7mQ2/entries');
  assert.deepEqual(created.body, {
    field_1: '张三',
    field_2: [{ field_1: '高铁票', field_2: ['att_1'] }, { field_2: ['att_2'] }]
  });
  // The shape that made this worth fixing: a key no field answers to.
  assert.equal(JSON.stringify(created.body).includes('field_2.field_2'), false);
});

test('a row index only means something with the subtable column it indexes', async () => {
  const result = await cli(
    ['entry', 'create', '--form', 'Kp7mQ2', '--json', '{}', '--attach', 'field_5.2=package.json'],
    {
      env: WRITE_ENV,
      client: createMockClient().client
    }
  );

  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /row needs the subtable column/);
});

test('an import that cannot be polled still hands back the job it started', async () => {
  let calls = 0;
  const client = {
    async request<T>(request: HttpRequest): Promise<T> {
      calls += 1;
      if (request.path.endsWith('/import_files')) return { id: 'file_1' } as T;
      if (request.path.endsWith('/entry_imports')) return { job_id: 'job_77', status: 'pending' } as T;
      throw new TransportError('could not reach the server: fetch failed', false);
    }
  };

  const result = await cli(['entry', 'import', '--form', 'Kp7mQ2', 'package.json', '--map', 'field_1=Name', '--wait'], {
    env: WRITE_ENV,
    client
  });

  // The kind of the poll failure is the kind of the command's failure.
  assert.equal(result.exitCode, 7);
  assert.match(result.stderr, /job job_77/);
  assert.match(result.stderr, /entry import-status --form Kp7mQ2 job_77/);
  assert.equal(calls, 3);
});

test('an import that settles as failed names the job too', async () => {
  const client = {
    async request<T>(request: HttpRequest): Promise<T> {
      if (request.path.endsWith('/import_files')) return { id: 'file_1' } as T;
      if (request.path.endsWith('/entry_imports')) return { job_id: 'job_88', status: 'pending' } as T;
      return { job_id: 'job_88', status: 'failed', error_message: 'row 3 is not a date' } as T;
    }
  };

  const result = await cli(['entry', 'import', '--form', 'Kp7mQ2', 'package.json', '--map', 'field_1=Name', '--wait'], {
    env: WRITE_ENV,
    client
  });

  assert.equal(result.exitCode, 5);
  assert.match(result.stderr, /row 3 is not a date/);
  assert.match(result.stderr, /job job_88/);
});

test('an edit whose second half is refused says which half was already saved', async () => {
  const seen: string[] = [];
  const client = {
    async request<T>(request: HttpRequest): Promise<T> {
      seen.push(request.path);
      if (request.path.endsWith('/exam_setting')) return { ok: true } as T;
      throw new HttpError('Name has already been taken', 422, { message: 'Name has already been taken' });
    }
  };

  const result = await cli(['form', 'edit', 'Kp7mQ2', '--json', '{"name":"改名","exam_setting":{"limited_time":45}}'], {
    env: WRITE_ENV,
    client
  });

  // A partial failure exits the way its refused half would have.
  assert.equal(result.exitCode, 5);
  assert.match(result.stderr, /exam_setting was saved/);
  assert.match(result.stderr, /\(name\) was refused/);
  assert.match(result.stderr, /Name has already been taken/);
  // The settings went first, as the design says; the point is what is said after.
  assert.equal(seen[0], '/api/v1/forms/Kp7mQ2/exam_setting');
});

test('form theme set no longer says images cannot be set while offering to set them', async () => {
  const help = await cli(['form', 'theme', 'set', '--help'], { env: {} });

  assert.match(help.stdout, /--wallpaper/);
  assert.doesNotMatch(help.stdout, /not settable/);
});

test('table create names the column types a table actually takes', async () => {
  const help = await cli(['table', 'create', '--help'], { env: {} });

  assert.match(help.stdout, /TextArea/);
  assert.match(help.stdout, /BooleanField/);
  assert.match(help.stdout, /no TextField/);
});

test('-V prints the version and -v no longer does', async () => {
  const version = await cli(['-V']);
  const old = await cli(['-v']);

  assert.equal(version.exitCode, 0);
  assert.match(version.stdout, /^\d+\.\d+\.\d+/);
  assert.notEqual(old.stdout.trim(), version.stdout.trim());
});

test('a lone - is a value, not the next flag, so stdin input reaches the command', async () => {
  const mock = createMockClient();

  const result = await cli(['entry', 'create', '--form', 'Kp7mQ2', '--json', '-'], {
    env: WRITE_ENV,
    client: mock.client,
    stdin: () => '{"field_1":"张三"}'
  });

  assert.equal(result.exitCode, 0);
  assert.deepEqual(mock.requests[0].body, { field_1: '张三' });
});

test('a boolean flag does not swallow the argument behind it', async () => {
  const before = createMockClient();
  const after = createMockClient();

  // Both orders mean the same thing and both have to work.
  await cli(['entry', 'delete', '--form', 'Kp7mQ2', '--yes', '12'], { env: WRITE_ENV, client: before.client });
  await cli(['entry', 'delete', '--form', 'Kp7mQ2', '12', '--yes'], { env: WRITE_ENV, client: after.client });

  assert.equal(before.requests[0].path, '/api/v1/forms/Kp7mQ2/entries/12');
  assert.equal(after.requests[0].path, '/api/v1/forms/Kp7mQ2/entries/12');
});

test('a flag left out never erases what the payload said', async () => {
  const fromJson = createMockClient();
  const overridden = createMockClient();
  const themed = createMockClient();

  await cli(
    [
      'form',
      'create',
      '--json',
      '{"name":"考试","fields":[{"type":"TextField","label":"姓名"}],"scene":"exam","folder_token":"Fd2xK8"}'
    ],
    { env: WRITE_ENV, client: fromJson.client }
  );
  await cli(
    [
      'form',
      'create',
      '--scene',
      'survey',
      '--json',
      '{"name":"x","fields":[{"type":"TextField","label":"姓名"}],"scene":"exam"}'
    ],
    { env: WRITE_ENV, client: overridden.client }
  );
  await cli(['form', 'theme', 'set', 'Kp7mQ2', '--json', '{"primary_color":"#112233"}'], {
    env: WRITE_ENV,
    client: themed.client
  });

  // The payload asked for an exam form in a folder; no flag said otherwise.
  assert.equal((fromJson.requests[0].body as Record<string, unknown>).scene, 'exam');
  assert.equal((fromJson.requests[0].body as Record<string, unknown>).folder_token, 'Fd2xK8');
  // A flag that was given still wins.
  assert.equal((overridden.requests[0].body as Record<string, unknown>).scene, 'survey');
  assert.equal((themed.requests[0].body as Record<string, unknown>).primary_color, '#112233');
});

/**
 * The gap this closes: `--json <json|@file|->` says nothing about what goes in
 * the file. A caller with no form to copy from has to be told, and the type
 * names are the part it cannot guess — there are dozens.
 */
test('field types reads the catalogue, for a form by default and for a table when asked', async () => {
  const { requests, client } = createMockClient();

  await cli(['field', 'types'], { client, env: { JINSHUJU_ACCESS_TOKEN: 't' } });
  await cli(['field', 'types', '--kind', 'table'], { client, env: { JINSHUJU_ACCESS_TOKEN: 't' } });
  await cli(['field', 'types', 'RadioButton'], { client, env: { JINSHUJU_ACCESS_TOKEN: 't' } });

  assert.deepEqual(
    requests.map((request) => `${request.method} ${url(request)}`),
    ['GET /api/v1/field_types', 'GET /api/v1/field_types?kind=table', 'GET /api/v1/field_types/RadioButton']
  );
});

/**
 * A condition's value is not the value its field takes in an entry — a goods
 * field is tested with [{api_code}] — and guessing it from the entry is how a
 * routine came to never fire. The server says what each operator takes; this
 * reads it out for one container, and for one field in full.
 */
const CONDITION_FIELDS = {
  condition_triggerable_fields: [
    {
      trigger: 'field_1',
      label: '商品',
      type: 'GoodsField',
      scope_attr: null,
      operators: [
        {
          operator: 'any_in',
          value_format: 'goods_items',
          value_description: '对象数组，每个对象是 {"api_code": 商品项代码}',
          examples: [[{ api_code: 'lH0S' }]]
        },
        { operator: 'null', value_format: 'blank', value_description: '不写 value', examples: [null] }
      ]
    },
    {
      trigger: 'field_2',
      label: '课程预约',
      type: 'ReservationField',
      scope_attr: null,
      operators: [
        { operator: 'any_in', value_format: 'choices', value_description: '选项代码数组', examples: [['r1']] }
      ]
    },
    {
      trigger: 'field_2',
      label: '课程预约的预约日期',
      type: 'ReservationField',
      scope_attr: 'date_time',
      operators: [{ operator: 'gt', value_format: 'date_time', value_description: '日期字符串', examples: ['today'] }]
    }
  ]
};

function conditionFieldsClient() {
  const { requests, client } = createMockClient();
  return {
    requests,
    client: {
      async request<T>(request: HttpRequest): Promise<T> {
        await client.request(request);
        return CONDITION_FIELDS as T;
      }
    }
  };
}

test('field filterable asks the form or the table for the fields a condition can test, or a routine can', async () => {
  const { requests, client } = conditionFieldsClient();
  const env = { JINSHUJU_ACCESS_TOKEN: 't' };

  await cli(['field', 'filterable', '--form', 'Kp7mQ2'], { client, env });
  await cli(['field', 'filterable', '--table', 'Vn4xR8'], { client, env });
  await cli(['field', 'filterable', '--form', 'Kp7mQ2', '--for', 'routine'], { client, env });

  assert.deepEqual(
    requests.map((request) => `${request.method} ${url(request)}`),
    [
      'GET /api/v1/forms/Kp7mQ2/condition_triggerable_fields',
      'GET /api/v1/tables/Vn4xR8/condition_triggerable_fields',
      'GET /api/v1/forms/Kp7mQ2/condition_triggerable_fields?fields_context=routine'
    ]
  );
});

test('field filterable lists operators per field, and shows one field with every example as the JSON to send', async () => {
  const env = { JINSHUJU_ACCESS_TOKEN: 't' };

  const listing = await cli(['field', 'filterable', '--form', 'Kp7mQ2', '--output', 'text'], {
    client: conditionFieldsClient().client,
    env
  });
  assert.equal(listing.exitCode, 0);
  assert.match(listing.stdout, /商品\s+GoodsField\s+field_1\s.*any_in null/);
  assert.doesNotMatch(listing.stdout, /lH0S/);

  const one = await cli(['field', 'filterable', '--form', 'Kp7mQ2', 'field_1', '--output', 'text'], {
    client: conditionFieldsClient().client,
    env
  });
  assert.equal(one.exitCode, 0);
  assert.match(one.stdout, /any_in:\n\s+value_format: goods_items/);
  assert.match(one.stdout, /\[\{"api_code":"lH0S"\}\]/);

  const json = await cli(['field', 'filterable', '--form', 'Kp7mQ2', 'field_1', '--output', 'json'], {
    client: conditionFieldsClient().client,
    env
  });
  assert.deepEqual(JSON.parse(json.stdout), { data: [CONDITION_FIELDS.condition_triggerable_fields[0]] });
});

test('field filterable shows both sides of a reservation field, the date one with the scope_attr it needs', async () => {
  const result = await cli(['field', 'filterable', '--form', 'Kp7mQ2', 'field_2', '--output', 'text'], {
    client: conditionFieldsClient().client,
    env: { JINSHUJU_ACCESS_TOKEN: 't' }
  });

  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /^field_2:\n/m);
  assert.match(result.stdout, /^field_2 scope_attr=date_time:\n/m);
  assert.match(result.stdout, /"today"/);
});

test('field filterable refuses a trigger the container cannot test, pointing at the listing', async () => {
  const result = await cli(['field', 'filterable', '--form', 'Kp7mQ2', 'field_9'], {
    client: conditionFieldsClient().client,
    env: { JINSHUJU_ACCESS_TOKEN: 't' }
  });

  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /field_9 is not a field a condition can test here; run without it to list them/);
});

test('--wait gives up after its deadline, naming the job, rather than polling forever', async () => {
  const client = {
    async request<T>(): Promise<T> {
      return { job_id: 'job_9', status: 'processing', processed_rows: 10, total_rows: 1000 } as T;
    }
  };
  let clock = 0;
  const steps: string[] = [];
  const error = await awaitImport(client, 'Kp7mQ2', 'job_9', {
    step: (m) => steps.push(m),
    deadlineMs: 5_000,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    }
  }).catch((e: Error) => e);

  assert.ok(error instanceof TransportError);
  assert.match(error.message, /gave up waiting/);
  assert.match(error.message, /entry import-status --form Kp7mQ2 job_9/);
  assert.ok(steps.length >= 5 && steps.length <= 7, `polled ${steps.length} times`);
});

test('--all stops when the server answers the cursor it was just given, keeping what was read', async () => {
  const client = {
    async request<T>(): Promise<T> {
      return { data: [{ token: 'a' }], next: 'same' } as T;
    }
  };
  const result = await cli(['form', 'list', '--all'], { env: WRITE_ENV, client });

  assert.equal(result.exitCode, 6);
  assert.match(result.stderr, /cursor it was asked for/);
});

test('notification log --all keeps the counts the first page gives for every match', async () => {
  const summary = { total: 3, succeeded: 2, failed: 1, failed_reasons: [{ reason: '余额不足', count: 1 }] };
  const client = {
    async request<T>(request: HttpRequest): Promise<T> {
      return (
        request.query?.next
          ? { triggered_count: 9, summary, count: 1, data: [{ id: 'n3' }], next: null }
          : { triggered_count: 9, summary, count: 2, data: [{ id: 'n1' }, { id: 'n2' }], next: 'p2', statistics: {} }
      ) as T;
    }
  };
  const result = await cli(['notification', 'log', '6650b2', '--form', 'Kp7mQ2', '--all', '--output', 'json'], {
    env: WRITE_ENV,
    client
  });

  assert.equal(result.exitCode, 0);
  assert.deepEqual(JSON.parse(result.stdout), {
    triggered_count: 9,
    summary,
    count: 3,
    data: [{ id: 'n1' }, { id: 'n2' }, { id: 'n3' }]
  });
});

test('--all stops at 200 pages and names the cursor to carry on from', async () => {
  let pages = 0;
  const client = {
    async request<T>(): Promise<T> {
      pages += 1;
      return { data: [{ token: 'a' }], next: `p${pages + 1}` } as T;
    }
  };
  const result = await cli(['form', 'list', '--all'], { env: WRITE_ENV, client });

  assert.equal(pages, 200);
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /stopped after 200 pages and 200 rows; carry on with --next p201/);
});

// --- jsonl ------------------------------------------------------------------

test('--output jsonl answers a listing as one row per line, and anything else as one line', async () => {
  const client = {
    async request<T>(request: HttpRequest): Promise<T> {
      if (request.path.endsWith('/entries')) {
        return {
          total: 2,
          data: [
            { serial_number: 1, field_1: '张三' },
            { serial_number: 2, field_1: 'Bob' }
          ]
        } as T;
      }
      return { token: 'Kp7mQ2', name: '报名表' } as T;
    }
  };
  const listing = await cli(['entry', 'list', '--form', 'Kp7mQ2', '--output', 'jsonl'], { env: WRITE_ENV, client });
  assert.equal(listing.exitCode, 0);
  assert.deepEqual(
    listing.stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line)),
    [
      { serial_number: 1, field_1: '张三' },
      { serial_number: 2, field_1: 'Bob' }
    ]
  );

  const one = await cli(['form', 'get', 'Kp7mQ2', '--output', 'jsonl'], { env: WRITE_ENV, client });
  assert.equal(one.stdout, '{"token":"Kp7mQ2","name":"报名表"}\n');
});

test('--all --output jsonl writes each page as it arrives, holding nothing back', async () => {
  const written: string[] = [];
  let pages = 0;
  let writesWhenSecondPageAsked = -1;
  const client = {
    async request<T>(request: HttpRequest): Promise<T> {
      pages += 1;
      if (request.query?.next) writesWhenSecondPageAsked = written.length;
      return pages === 1
        ? ({ data: [{ serial_number: 1 }, { serial_number: 2 }], next: 'p2' } as T)
        : ({ data: [{ serial_number: 3 }], next: null } as T);
    }
  };
  const result = await cli(['entry', 'list', '--form', 'Kp7mQ2', '--all', '--output', 'jsonl'], {
    env: WRITE_ENV,
    client,
    stdout: (chunk) => written.push(chunk)
  });

  assert.equal(result.exitCode, 0);
  // The first page was on its way out before the second was even asked for.
  assert.equal(writesWhenSecondPageAsked, 2);
  assert.equal(written.join(''), '{"serial_number":1}\n{"serial_number":2}\n{"serial_number":3}\n');
  // Nothing is repeated in the result: it already went through the writer.
  assert.equal(result.stdout, '');
});

test('without a writer, a streamed listing is gathered into the result instead', async () => {
  const client = {
    async request<T>(): Promise<T> {
      return { data: [{ serial_number: 1 }], next: null } as T;
    }
  };
  const result = await cli(['entry', 'list', '--form', 'Kp7mQ2', '--all', '--output', 'jsonl'], {
    env: WRITE_ENV,
    client
  });
  assert.equal(result.stdout, '{"serial_number":1}\n');
});

test('a failure under jsonl is JSON on stderr, as under json', async () => {
  const client = {
    async request<T>(): Promise<T> {
      throw new HttpError('form cannot be found', 404, undefined);
    }
  };
  const result = await cli(['form', 'get', 'ZZZZZZ', '--output', 'jsonl'], { env: WRITE_ENV, client });
  assert.equal(result.exitCode, 4);
  assert.equal((JSON.parse(result.stderr) as { error: { kind: string } }).error.kind, 'not_found');
});

test('a list is essential only to the command that says so; elsewhere it is detail the table drops', async () => {
  const client = {
    async request<T>(): Promise<T> {
      return { data: [{ token: 'Kp7mQ2', name: '报名表', buckets: [{ label: 'x', count: 1 }] }] } as T;
    }
  };
  const result = await cli(['form', 'list', '--output', 'text'], { env: WRITE_ENV, client });

  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /token\s+name/);
  assert.doesNotMatch(result.stdout, /buckets:/);
});

// --- what an agent had to guess at (from a session driven by help alone) ------

// A field patch answers with the whole container, so adding one field to a form
// of twenty-five used to answer with all twenty-five and leave the caller
// hunting for the api_code it had just created.
test('a field write answers with the field it touched, not the whole form', async () => {
  const form = {
    fields: [
      { api_code: 'field_1', label: '甲', type: 'TextField' },
      { api_code: 'field_2', label: '乙', type: 'TextField' },
      { api_code: 'field_3', label: '新增字段', type: 'NumberField' }
    ]
  };
  const client = {
    async request<T>(): Promise<T> {
      return form as T;
    }
  };
  const env = { JINSHUJU_ACCESS_TOKEN: 't' };

  const added = await cli(
    ['field', 'add', '--form', 'Kp7mQ2', '--json', '{"type":"NumberField","label":"新增字段"}', '--output', 'json'],
    { client, env }
  );
  assert.deepEqual(
    JSON.parse(added.stdout).data.map((field: { api_code: string }) => field.api_code),
    ['field_3']
  );

  const updated = await cli(
    ['field', 'update', '--form', 'Kp7mQ2', 'field_2', '--json', '{"required":true}', '--output', 'json'],
    { client, env }
  );
  assert.deepEqual(
    JSON.parse(updated.stdout).data.map((field: { api_code: string }) => field.api_code),
    ['field_2']
  );
});

// A form answers with unusable_features when its fields need a plan its account
// lacks. Cutting the answer down to its fields dropped it, so an e-signature
// field added on a plan without one read as all well, and so did listing them.
test('a field read or write keeps unusable_features beside the fields', async () => {
  const unusable_features = {
    paid_features: [{ key: 'e_signature_field', name: '手写签名', lowest_plan: { code: 'e20', name: '企业协作版' } }],
    recommended_plan: { code: 'e20', name: '企业协作版' },
    triable: true,
    caller_can_purchase: true
  };
  const choice = { api_code: 'field_1', label: '甲', type: 'RadioButton' };
  const signature = { api_code: 'field_2', label: '签名', type: 'ESignatureField' };
  const fields = [choice, signature];
  const answering = (body: unknown) => ({
    async request<T>(): Promise<T> {
      return body as T;
    }
  });
  const env = { JINSHUJU_ACCESS_TOKEN: 't' };
  const add = ['field', 'add', '--form', 'Kp7mQ2', '--json', '{"type":"ESignatureField","label":"签名"}'];
  const commands: [string[], Record<string, unknown>[]][] = [
    [add, [signature]],
    [['field', 'update', '--form', 'Kp7mQ2', 'field_2', '--json', '{"required":true}'], [signature]],
    [['field', 'update-choices', '--form', 'Kp7mQ2', 'field_1', '--json', '{"add":[{"name":"丙"}]}'], [choice]],
    [
      ['field', 'list', '--form', 'Kp7mQ2'],
      [choice, signature]
    ]
  ];

  for (const [args, data] of commands) {
    const flagged = await cli([...args, '--output', 'json'], { client: answering({ fields, unusable_features }), env });
    assert.equal(flagged.exitCode, 0, args.join(' '));
    assert.deepEqual(JSON.parse(flagged.stdout), { data, unusable_features }, args.join(' '));

    const plain = await cli([...args, '--output', 'json'], { client: answering({ fields }), env });
    assert.deepEqual(JSON.parse(plain.stdout), { data }, args.join(' '));
  }

  const read = await cli([...add, '--output', 'text'], { client: answering({ fields, unusable_features }), env });
  assert.match(read.stdout, /^unusable_features:\n[\s\S]*e_signature_field[\s\S]*caller_can_purchase: true\ndata:\n/);
});

// Naming the field twice used to drop the argument silently, and the server
// answered about a field named nothing.
test('preview-convert refuses a field named both ways', async () => {
  const result = await cli(
    ['field', 'preview-convert', '--form', 'Kp7mQ2', 'field_1', '--json', '{"field_api_code":"field_1"}'],
    { client: createMockClient().client, env: { JINSHUJU_ACCESS_TOKEN: 't' } }
  );

  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /not both/);
});

// `field list <token>` is how `form get <token>` reads, and the refusal used to
// stop at "takes no argument".
test('a stray token is answered with the flag that takes it', async () => {
  const token = await cli(['field', 'list', '--form', 'Kp7mQ2', 'wiuEAD'], { env: { JINSHUJU_ACCESS_TOKEN: 't' } });
  assert.match(token.stderr, /--form wiuEAD/);

  const word = await cli(['field', 'list', 'hello'], { env: { JINSHUJU_ACCESS_TOKEN: 't' } });
  assert.doesNotMatch(word.stderr, /Did you mean/);
});

/**
 * A listing of fifty types and one type read for its shape want opposite things
 * from `structure`: its values are sentences, which turn a table into a wall.
 */
test('field types lists the structure keys, and spells them out for one type', async () => {
  const rows = [
    { type: 'TextField', read_as: 'single_line_text', scope: 'normal', flags: ['required'], settings: [] },
    {
      type: 'TableField',
      read_as: 'table',
      scope: 'normal',
      flags: ['required'],
      settings: [],
      structure: {
        dimensions: 'Columns: [{label, type}], and a table with none is an empty grid.',
        init_row_length: 'Rows the grid starts with.'
      }
    },
    {
      type: 'SingleSelect',
      read_as: 'single_choice',
      scope: 'exam',
      flags: ['required'],
      settings: [],
      structure: { answers: 'The correct answer.' }
    }
  ];
  const client = {
    async request<T>(request: HttpRequest): Promise<T> {
      return (request.path.endsWith('/field_types') ? { data: rows } : rows[1]) as T;
    }
  };
  const env = { JINSHUJU_ACCESS_TOKEN: 't' };

  const listed = await cli(['field', 'types'], { client, env });
  assert.match(listed.stdout, /dimensions, init_row_length/);
  assert.doesNotMatch(listed.stdout, /empty grid/);

  const one = await cli(['field', 'types', 'TableField'], { client, env });
  assert.match(one.stdout, /dimensions: Columns/);
  assert.match(one.stdout, /empty grid/);
});

// Scorable question types were listed beside ordinary ones, which is how a
// caller ends up asking for SingleSelect on a survey.
test('field types narrows to one scope', async () => {
  const rows = [
    { type: 'TextField', scope: 'normal', flags: [], settings: [] },
    { type: 'SingleSelect', scope: 'exam', flags: [], settings: [] }
  ];
  const client = {
    async request<T>(): Promise<T> {
      return { data: rows } as T;
    }
  };

  const exam = await cli(['field', 'types', '--scope', 'exam', '--output', 'json'], {
    client,
    env: { JINSHUJU_ACCESS_TOKEN: 't' }
  });

  assert.deepEqual(
    JSON.parse(exam.stdout).data.map((row: { type: string }) => row.type),
    ['SingleSelect']
  );
});

/**
 * An agent that cannot tell "wait" from "you wrote it wrong" has to treat both
 * as fatal. Rate limiting is the one failure that is neither the caller's fault
 * nor permanent, so it gets its own code — and the server already says how long
 * to wait, which text output had been dropping.
 */
test('rate limiting exits differently from a bad request, and carries retry_after', async () => {
  const failing = (status: number, body: Record<string, unknown>) => ({
    async request(): Promise<never> {
      throw new HttpError(String(body.error_description ?? body.error ?? status), status, body);
    }
  });
  const env = { JINSHUJU_ACCESS_TOKEN: 't' };
  const limited = { error: 'rate_limit_exceeded', retry_after: 3420, limit: 100, remaining: 0 };

  const text = await cli(['form', 'list'], { client: failing(429, limited), env });
  assert.equal(text.exitCode, 8);
  assert.match(text.stderr, /Retry after 3420s/);

  const structured = await cli(['form', 'list', '--output', 'json'], { client: failing(429, limited), env });
  assert.equal(structured.exitCode, 8);
  assert.equal(structured.stdout, '');
  assert.equal(JSON.parse(structured.stderr).error.kind, 'rate_limited');
  assert.equal(JSON.parse(structured.stderr).error.retry_after, 3420);

  const wrong = await cli(['form', 'list', '--output', 'json'], {
    client: failing(400, { error_description: 'nope' }),
    env
  });
  assert.equal(wrong.exitCode, 5);
  assert.equal(JSON.parse(wrong.stderr).error.status, 400);
});

/**
 * With two accounts configured, nothing in `auth status` said which was in play
 * — swapping the token changed not one character of the output, and finding out
 * meant a separate `account get`. The call --verify already spends answers it.
 */
test('auth status --verify says whose credential it is', async () => {
  const client = {
    async request<T>(request: HttpRequest): Promise<T> {
      assert.equal(request.path, '/api/v1/billing_account');
      return { id: 'acc_1', name: '西安金数据', plan: { name: '企业高级版' } } as T;
    }
  };
  const env = { JINSHUJU_ACCESS_TOKEN: 't' };

  const verified = await cli(['auth', 'status', '--verify'], { client, env });
  assert.match(verified.stdout, /Account: 西安金数据 \(企业高级版\)/);

  const structured = await cli(['auth', 'status', '--verify', '--output', 'json'], { client, env });
  assert.equal(JSON.parse(structured.stdout).account.name, '西安金数据');

  // Without --verify it stays offline: no request, and no account named.
  const offline = await cli(['auth', 'status'], { env });
  assert.doesNotMatch(offline.stdout, /Account:/);
});

/**
 * An attachment could only be added while creating the entry, so an entry that
 * arrived without one — imported, or written before the file existed — had no
 * way to gain one. `--attach` reported "must reference an attachment field" on
 * update, which was the flag not being there at all.
 */
test('entry update uploads and patches, the way create does', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'jsj-')), 'receipt.pdf');
  writeFileSync(file, 'not really a pdf');

  const mock = createMockClient();
  const client = {
    async request<T>(request: HttpRequest): Promise<T> {
      mock.requests.push(request);
      return (request.path.endsWith('/entry_attachments') ? { id: 'att_9' } : { ok: true }) as T;
    }
  };

  const result = await cli(['entry', 'update', '--form', 'Kp7mQ2', '12', '--attach', `field_5=${file}`], {
    client,
    env: { JINSHUJU_ACCESS_TOKEN: 't' }
  });

  assert.equal(result.exitCode, 0);
  assert.equal(mock.requests[0].path, '/api/v1/forms/Kp7mQ2/entry_attachments');
  assert.equal(mock.requests[1].method, 'PATCH');
  assert.equal(mock.requests[1].path, '/api/v1/forms/Kp7mQ2/entries/12');
  assert.deepEqual((mock.requests[1].body as Record<string, unknown>).field_5, ['att_9']);
});

test('attaching to an entry needs to know which entry', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'jsj-')), 'receipt.pdf');
  writeFileSync(file, 'x');

  const result = await cli(['entry', 'update', '--form', 'Kp7mQ2', '--attach', `field_5=${file}`], {
    client: createMockClient().client,
    env: { JINSHUJU_ACCESS_TOKEN: 't' }
  });

  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /<serial> is required to attach/);
});

// A response that is nothing but a listing printed `data:` above it, which is
// the JSON envelope showing through. Beside a total or a cursor it still earns
// its line.
test('a bare listing is printed without its envelope key; one with company keeps it', async () => {
  const env = { JINSHUJU_ACCESS_TOKEN: 't' };
  const bare = { data: [{ token: 'Kp7mQ2', name: 'a' }] };
  const wrapped = { total: 1, data: [{ token: 'Kp7mQ2', name: 'a' }] };
  const answering = (body: unknown) => ({
    async request<T>(): Promise<T> {
      return body as T;
    }
  });

  const plain = await cli(['form', 'list'], { client: answering(bare), env });
  assert.doesNotMatch(plain.stdout, /^data:$/m);
  assert.match(plain.stdout, /^token\s+name/);

  const framed = await cli(['form', 'list'], { client: answering(wrapped), env });
  assert.match(framed.stdout, /^total: 1$/m);
  assert.match(framed.stdout, /^data:$/m);
});

test('help mentions jsj, the exit codes, and what a resource does not have', async () => {
  const root = await cli(['--help'], { env: {} });
  assert.match(root.stdout, /`jsj` is the same command/);
  assert.match(root.stdout, /Exit codes: 0 ok/);
  assert.match(root.stdout, /8 rate limited/);

  const checkin = await cli(['checkin', '--help'], { env: {} });
  assert.match(checkin.stdout, /Check-in rides on a form/);
  assert.match(checkin.stdout, /`checkin create --form <token>` turns it on/);

  const auth = await cli(['auth', '--help'], { env: {} });
  assert.match(auth.stdout, /auth login --access-token/);

  // The operators are the spec's ScopeCondition list, not the copy that offered `match`.
  const filter = await cli(['entry', 'list', '--help'], { env: {} });
  assert.match(
    filter.stdout,
    /Operators: eq ne any_in none_in between not_between null not_null gte gt lte lt like not_like within_last/
  );
  assert.doesNotMatch(filter.stdout, /Operators:[^.]*\bmatch\b/);
});

test('fill-page get reads the page a fill link points at, from the link as shared or its path', async () => {
  const mock = createMockClient();
  const runtime = { env: { JINSHUJU_ACCESS_TOKEN: 'tok' }, client: mock.client };

  await cli(['fill-page', 'get', 'https://acme.jinshuju.net/v/aB3dE9?x_field_1=1'], runtime);
  await cli(['fill-page', 'get', 'f/Kp7mQ2'], runtime);
  await cli(['fill-page', 'get', 'https://acme.jsj.top/pf/Xy7Kp2'], runtime);

  assert.deepEqual(
    mock.requests.map((request) => `${request.method} ${url(request)}`),
    ['GET /api/v1/fill/v/aB3dE9', 'GET /api/v1/fill/f/Kp7mQ2', 'GET /api/v1/fill/pf/Xy7Kp2']
  );
});

test('fill-page refuses a link that is not a fill page, before sending anything', async () => {
  const mock = createMockClient();
  const result = await cli(['fill-page', 'get', 'https://acme.jinshuju.net/forms/Kp7mQ2/entries'], {
    env: { JINSHUJU_ACCESS_TOKEN: 'tok' },
    client: mock.client
  });

  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /Not a fill link/);
  assert.equal(mock.requests.length, 0);
});

test('fill-page submit posts the entry and the access password to the page it names', async () => {
  const mock = createMockClient();
  await cli(['fill-page', 'submit', 'v/aB3dE9', '--json', '{"field_1":"张三"}', '--password', '1234'], {
    env: { JINSHUJU_ACCESS_TOKEN: 'tok' },
    client: mock.client
  });

  assert.equal(mock.requests[0]?.method, 'POST');
  assert.equal(url(mock.requests[0]), '/api/v1/fill/v/aB3dE9/entries');
  assert.deepEqual(mock.requests[0]?.body, { entry: { field_1: '张三' }, password: '1234' });
});

test('fill-page submit without --json is a usage error', async () => {
  const mock = createMockClient();
  const result = await cli(['fill-page', 'submit', 'v/aB3dE9'], {
    env: { JINSHUJU_ACCESS_TOKEN: 'tok' },
    client: mock.client
  });

  assert.equal(result.exitCode, 2);
  assert.equal(mock.requests.length, 0);
});

test('fill-page submit posts through a pseudo form link to its own page', async () => {
  const mock = createMockClient();
  await cli(['fill-page', 'submit', 'pf/Xy7Kp2', '--json', '{"field_3":18}'], {
    env: { JINSHUJU_ACCESS_TOKEN: 'tok' },
    client: mock.client
  });

  assert.equal(url(mock.requests[0]), '/api/v1/fill/pf/Xy7Kp2/entries');
  assert.deepEqual(mock.requests[0]?.body, { entry: { field_3: 18 } });
});

test('fill still runs as fill-page, and help lists only fill-page', async () => {
  const mock = createMockClient();
  const runtime = { env: { JINSHUJU_ACCESS_TOKEN: 'tok' }, client: mock.client };
  await cli(['fill', 'get', 'f/Kp7mQ2'], runtime);
  await cli(['fill', 'submit', 'f/Kp7mQ2', '--json', '{"field_1":"张三"}'], runtime);

  assert.deepEqual(
    mock.requests.map((request) => `${request.method} ${url(request)}`),
    ['GET /api/v1/fill/f/Kp7mQ2', 'POST /api/v1/fill/f/Kp7mQ2/entries']
  );

  const old = await cli(['fill', '--help'], { env: {} });
  assert.equal(old.stdout, (await cli(['fill-page', '--help'], { env: {} })).stdout);
  assert.match(old.stdout, /fill-page submit/);
  assert.doesNotMatch((await cli(['--help'], { env: {} })).stdout, /^ {2}fill /m);
});

// --- pseudo-form -------------------------------------------------------------

test('pseudo-form list reads the pseudo forms of the form, a page at a time', async () => {
  const mock = createMockClient();
  await cli(['pseudo-form', 'list', '--form', 'Kp7mQ2', '--limit', '20'], {
    env: { JINSHUJU_ACCESS_TOKEN: 'tok' },
    client: mock.client
  });

  assert.equal(
    `${mock.requests[0]?.method} ${url(mock.requests[0])}`,
    'GET /api/v1/forms/Kp7mQ2/pseudo_forms?limit=20'
  );
});

test('pseudo-form create sends the name and the preset values', async () => {
  const mock = createMockClient();
  await cli(['pseudo-form', 'create', '--form', 'Kp7mQ2', '--name', '张三-上司', '--json', '{"field_1":"张三"}'], {
    env: { JINSHUJU_ACCESS_TOKEN: 'tok' },
    client: mock.client
  });

  assert.equal(`${mock.requests[0]?.method} ${url(mock.requests[0])}`, 'POST /api/v1/forms/Kp7mQ2/pseudo_forms');
  assert.deepEqual(mock.requests[0]?.body, { name: '张三-上司', values: { field_1: '张三' } });
});

test('pseudo-form create --batch sends every item in one request', async () => {
  const mock = createMockClient();
  const items = [
    { name: '张三-上司', values: { field_1: '张三' } },
    { name: '李四-HRBP', values: { field_1: '李四' } }
  ];
  await cli(['pseudo-form', 'create', '--form', 'Kp7mQ2', '--batch', JSON.stringify(items)], {
    env: { JINSHUJU_ACCESS_TOKEN: 'tok' },
    client: mock.client
  });

  assert.equal(`${mock.requests[0]?.method} ${url(mock.requests[0])}`, 'POST /api/v1/forms/Kp7mQ2/pseudo_forms/batch');
  assert.deepEqual(mock.requests[0]?.body, { pseudo_forms: items });
});

test('pseudo-form create refuses what it cannot send, before sending anything', async () => {
  const mock = createMockClient();
  const runtime = { env: { JINSHUJU_ACCESS_TOKEN: 'tok' }, client: mock.client };

  const neither = await cli(['pseudo-form', 'create', '--form', 'Kp7mQ2'], runtime);
  const both = await cli(['pseudo-form', 'create', '--form', 'Kp7mQ2', '--name', 'x', '--batch', '[]'], runtime);
  const notList = await cli(['pseudo-form', 'create', '--form', 'Kp7mQ2', '--batch', '{"values":{}}'], runtime);

  assert.deepEqual([neither.exitCode, both.exitCode, notList.exitCode], [2, 2, 2]);
  assert.match(neither.stderr, /--json is required/);
  assert.match(both.stderr, /does not go with --json or --name/);
  assert.match(notList.stderr, /--batch must be a list/);
  assert.equal(mock.requests.length, 0);
});

test('pseudo-form edit sends only what is named, and refuses an edit that names nothing', async () => {
  const mock = createMockClient();
  const runtime = { env: { JINSHUJU_ACCESS_TOKEN: 'tok' }, client: mock.client };

  await cli(['pseudo-form', 'edit', 'aB3dE9', '--form', 'Kp7mQ2', '--json', '{"field_2":null}'], runtime);
  const nothing = await cli(['pseudo-form', 'edit', 'aB3dE9', '--form', 'Kp7mQ2'], runtime);

  assert.equal(
    `${mock.requests[0]?.method} ${url(mock.requests[0])}`,
    'PATCH /api/v1/forms/Kp7mQ2/pseudo_forms/aB3dE9'
  );
  assert.deepEqual(mock.requests[0]?.body, { values: { field_2: null } });
  assert.equal(nothing.exitCode, 2);
  assert.equal(mock.requests.length, 1);
});

test('pseudo-form delete asks for --yes, deletes one by its own path and several in one request', async () => {
  const mock = createMockClient();
  const runtime = { env: { JINSHUJU_ACCESS_TOKEN: 'tok' }, client: mock.client };

  const unconfirmed = await cli(['pseudo-form', 'delete', 'aB3dE9', '--form', 'Kp7mQ2'], runtime);
  await cli(['pseudo-form', 'delete', 'aB3dE9', '--form', 'Kp7mQ2', '--yes'], runtime);
  await cli(['pseudo-form', 'delete', 'aB3dE9', 'Xy7Kp2', '--form', 'Kp7mQ2', '--yes'], runtime);

  assert.equal(unconfirmed.exitCode, 2);
  assert.deepEqual(
    mock.requests.map((request) => `${request.method} ${url(request)}`),
    ['DELETE /api/v1/forms/Kp7mQ2/pseudo_forms/aB3dE9', 'DELETE /api/v1/forms/Kp7mQ2/pseudo_forms/batch']
  );
  assert.deepEqual(mock.requests[1]?.body, { tokens: ['aB3dE9', 'Xy7Kp2'] });
});

// --- routine -----------------------------------------------------------------

const ROUTINE_ID = '6ac5f0e2b1d4c3a2f1e0d9c8';

test('each routine verb is the one request it names', async () => {
  const mock = createMockClient();
  const run = (args: string[]) => cli(['routine', ...args], { env: WRITE_ENV, client: mock.client });

  for (const args of [
    ['list'],
    ['get', ROUTINE_ID],
    ['create', '--name', '日报', '--instruction', '汇总昨天新增的报名'],
    ['update', ROUTINE_ID, '--name', '日报'],
    ['pause', ROUTINE_ID],
    ['resume', ROUTINE_ID],
    ['run', ROUTINE_ID],
    ['delete', ROUTINE_ID, '--yes'],
    ['runs', ROUTINE_ID]
  ]) {
    const result = await run(args);
    assert.equal(result.exitCode, 0, `routine ${args.join(' ')}: ${result.stderr}`);
  }

  assert.deepEqual(
    mock.requests.map((request) => `${request.method} ${url(request)}`),
    [
      'GET /api/v1/routines',
      `GET /api/v1/routines/${ROUTINE_ID}`,
      'POST /api/v1/routines',
      `PATCH /api/v1/routines/${ROUTINE_ID}`,
      `POST /api/v1/routines/${ROUTINE_ID}/pause`,
      `POST /api/v1/routines/${ROUTINE_ID}/resume`,
      `POST /api/v1/routines/${ROUTINE_ID}/run`,
      `DELETE /api/v1/routines/${ROUTINE_ID}`,
      `GET /api/v1/routines/${ROUTINE_ID}/runs`
    ]
  );
  // pause, resume and run say everything in their path.
  for (const request of mock.requests.slice(4, 7)) assert.equal(request.body, undefined);
});

test('routine delete refuses until it is confirmed, and sends nothing', async () => {
  const mock = createMockClient();

  const guarded = await cli(['routine', 'delete', ROUTINE_ID], { env: WRITE_ENV, client: mock.client });

  assert.equal(guarded.exitCode, 2);
  assert.match(guarded.stderr, /Deleting routine 6ac5f0e2b1d4c3a2f1e0d9c8 is permanent; pass --yes/);
  assert.equal(mock.requests.length, 0);
});

test('routine list filters by state and pages by row offset; runs pages too', async () => {
  const mock = createMockClient();
  const env = WRITE_ENV;

  await cli(['routine', 'list', '--state', 'paused', '--limit', '5', '--next', '50'], { env, client: mock.client });
  await cli(['routine', 'runs', ROUTINE_ID, '--limit', '3', '--next', '3'], { env, client: mock.client });
  const wrong = await cli(['routine', 'list', '--state', 'running'], { env, client: mock.client });
  const cursor = await cli(['routine', 'list', '--next', 'abc'], { env, client: mock.client });

  assert.equal(url(mock.requests[0]), '/api/v1/routines?state=paused&limit=5&next=50');
  assert.equal(url(mock.requests[1]), `/api/v1/routines/${ROUTINE_ID}/runs?limit=3&next=3`);
  assert.equal(wrong.exitCode, 2);
  assert.match(wrong.stderr, /--state must be one of active, paused/);
  // The cursor is a row offset, which is what openapi.yaml says it is.
  assert.equal(cursor.exitCode, 2);
  assert.match(cursor.stderr, /next must be an integer/);
  assert.equal(mock.requests.length, 2);
});

test('routine list --all and runs --all follow the offset the API hands back', async () => {
  for (const args of [
    ['list', '--state', 'active'],
    ['runs', ROUTINE_ID]
  ]) {
    const requests: HttpRequest[] = [];
    const client = {
      async request<T>(request: HttpRequest): Promise<T> {
        requests.push(request);
        const page = requests.length;
        return { total: 3, count: 1, data: [{ id: `r${page}` }], next: page < 3 ? page : null } as T;
      }
    };

    const result = await cli(['routine', ...args, '--all', '--output', 'json'], { env: WRITE_ENV, client });

    assert.equal(result.exitCode, 0);
    assert.deepEqual(
      requests.map((request) => request.query?.next),
      [undefined, '1', '2']
    );
    assert.deepEqual(
      JSON.parse(result.stdout).data.map((row: { id: string }) => row.id),
      ['r1', 'r2', 'r3']
    );
  }
});

test('--schedule spells each of the six frequencies as the schedule the API reads', async () => {
  const cases: [string, Record<string, unknown>][] = [
    ['once 2026-10-12 09:00', { freq: 'once', at: '2026-10-12T09:00' }],
    ['once 2026-10-12T09:00+08:00', { freq: 'once', at: '2026-10-12T09:00+08:00' }],
    ['hourly 30', { freq: 'hourly', minute: 30 }],
    ['daily 09:00', { freq: 'daily', time: '09:00' }],
    ['workdays 08:30', { freq: 'workdays', time: '08:30' }],
    ['weekly 1,5 09:00', { freq: 'weekly', weekdays: [1, 5], time: '09:00' }],
    ['monthly 1,15,-1 18:00', { freq: 'monthly', month_days: [1, 15, -1], time: '18:00' }]
  ];

  for (const [spec, schedule] of cases) {
    const mock = createMockClient();
    const result = await cli(
      [
        'routine',
        'create',
        '--name',
        '日报',
        '--instruction',
        '汇总昨天新增的报名',
        '--object',
        'form:Kp7mQ2',
        '--schedule',
        spec
      ],
      { env: WRITE_ENV, client: mock.client }
    );

    assert.equal(result.exitCode, 0, `${spec}: ${result.stderr}`);
    assert.deepEqual(mock.requests[0].body, {
      name: '日报',
      instruction: '汇总昨天新增的报名',
      objects: [{ kind: 'form', token: 'Kp7mQ2' }],
      trigger_kind: 'schedule',
      schedule
    });
  }
});

test('--schedule and --object refuse what they cannot read, before anything is sent', async () => {
  const mock = createMockClient();
  const refused: [string[], RegExp][] = [
    [['--schedule', 'yearly 09:00'], /--schedule must be one of 'once <YYYY-MM-DD> <HH:MM>'/],
    [['--schedule', 'weekly 09:00'], /--schedule 'weekly' must be 'weekly <weekdays> <HH:MM>'/],
    [['--schedule', 'daily'], /--schedule 'daily' must be 'daily <HH:MM>'/],
    [['--schedule', 'monthly 1,last 09:00'], /--schedule monthly days must be whole numbers/],
    [['--schedule', 'hourly :30'], /--schedule hourly takes the minute/],
    [['--object', 'Kp7mQ2'], /--object must be '<kind>:<token>'/],
    [['--object', 'form:'], /--object must be '<kind>:<token>'/],
    [['--json', '[1]'], /--json must be a JSON object/]
  ];

  for (const [flags, message] of refused) {
    const result = await cli(['routine', 'create', ...flags], { env: WRITE_ENV, client: mock.client });
    assert.equal(result.exitCode, 2, flags.join(' '));
    assert.match(result.stderr, message);
  }
  assert.equal(mock.requests.length, 0);
});

test('a schedule in --json written as --schedule takes it is sent as the object --schedule makes', async () => {
  const created = createMockClient();
  const updated = createMockClient();
  const payload = { name: '日报', instruction: '汇总昨天新增的报名', schedule: 'daily 23:00' };

  const create = await cli(['routine', 'create', '--json', JSON.stringify(payload)], {
    env: WRITE_ENV,
    client: created.client
  });
  const update = await cli(['routine', 'update', ROUTINE_ID, '--json', '{"schedule":"weekly 1,5 09:00"}'], {
    env: WRITE_ENV,
    client: updated.client
  });

  assert.equal(create.exitCode, 0, create.stderr);
  assert.deepEqual(created.requests[0].body, { ...payload, schedule: { freq: 'daily', time: '23:00' } });
  assert.equal(update.exitCode, 0, update.stderr);
  assert.deepEqual(updated.requests[0].body, { schedule: { freq: 'weekly', weekdays: [1, 5], time: '09:00' } });
});

test('a schedule string in --json that --schedule cannot read is refused with both ways to write it', async () => {
  const mock = createMockClient();

  const result = await cli(['routine', 'create', '--json', '{"name":"日报","schedule":"每天 23:00"}'], {
    env: WRITE_ENV,
    client: mock.client
  });

  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /schedule in --json must be an object such as \{"freq":"daily","time":"09:00"\}/);
  assert.match(result.stderr, /or a string as --schedule reads it: 'once <YYYY-MM-DD> <HH:MM>'.*got "每天 23:00"/);
  assert.equal(mock.requests.length, 0);
});

test('routine flags lay over --json: a given flag wins, and one left out keeps the payload', async () => {
  const event = {
    name: '新报名通知',
    instruction: '有新报名时通知我',
    objects: [{ kind: 'table', token: 'Vn4xR8' }],
    trigger_kind: 'event',
    event: {
      source_kind: 'form',
      source_token: 'Kp7mQ2',
      on: 'matched',
      scope_conditions: [{ trigger: 'field_5', operator: 'eq', value: 'code_vip', group_index: 0 }],
      include_bulk: true
    }
  };
  const kept = createMockClient();
  const renamed = createMockClient();
  const rescheduled = createMockClient();

  await cli(['routine', 'create', '--json', JSON.stringify(event)], { env: WRITE_ENV, client: kept.client });
  await cli(['routine', 'create', '--json', JSON.stringify(event), '--name', 'VIP 报名', '--object', 'form:Kp7mQ2'], {
    env: WRITE_ENV,
    client: renamed.client
  });
  await cli(['routine', 'update', ROUTINE_ID, '--json', JSON.stringify(event), '--schedule', 'daily 09:00'], {
    env: WRITE_ENV,
    client: rescheduled.client
  });

  assert.deepEqual(kept.requests[0].body, event);
  assert.deepEqual(renamed.requests[0].body, {
    ...event,
    name: 'VIP 报名',
    objects: [{ kind: 'form', token: 'Kp7mQ2' }]
  });
  const switched = rescheduled.requests[0].body as Record<string, unknown>;
  assert.equal(switched.trigger_kind, 'schedule');
  assert.deepEqual(switched.schedule, { freq: 'daily', time: '09:00' });
  assert.equal(switched.instruction, event.instruction);
});

test('routine update sends only what was named', async () => {
  const mock = createMockClient();

  await cli(['routine', 'update', ROUTINE_ID, '--instruction', '改为按周汇总'], {
    env: WRITE_ENV,
    client: mock.client
  });
  await cli(['routine', 'update', ROUTINE_ID, '--object', 'form:Kp7mQ2', '--object', 'view:aB3dE9'], {
    env: WRITE_ENV,
    client: mock.client
  });
  await cli(['routine', 'update', ROUTINE_ID, '--description', '每周一汇总上周报名'], {
    env: WRITE_ENV,
    client: mock.client
  });

  assert.deepEqual(mock.requests[0].body, { instruction: '改为按周汇总' });
  assert.deepEqual(mock.requests[1].body, {
    objects: [
      { kind: 'form', token: 'Kp7mQ2' },
      { kind: 'view', token: 'aB3dE9' }
    ]
  });
  assert.deepEqual(mock.requests[2].body, { description: '每周一汇总上周报名' });
});

test('delete_authorized is never sent: no flag sets it, and --json naming it is refused here', async () => {
  const mock = createMockClient();
  const readBack = { ...ROUTINE, instruction: '改为按周汇总' };

  const flag = await cli(['routine', 'create', '--name', '清理', '--delete-authorized'], {
    env: WRITE_ENV,
    client: mock.client
  });
  const off = await cli(['routine', 'update', ROUTINE_ID, '--json', '{"delete_authorized":false}'], {
    env: WRITE_ENV,
    client: mock.client
  });
  // A routine read back from `routine get` carries it, and is the likely way in.
  const roundTrip = await cli(['routine', 'update', ROUTINE_ID, '--json', JSON.stringify(readBack)], {
    env: WRITE_ENV,
    client: mock.client
  });

  assert.equal(flag.exitCode, 2);
  assert.match(flag.stderr, /does not take --delete-authorized/);
  for (const result of [off, roundTrip]) {
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, /delete_authorized cannot be sent: .* 自动任务 page only. Take it out of --json/);
  }
  assert.equal(mock.requests.length, 0);

  // Without it, the read-back routine goes as it is: the API ignores the keys it does not read.
  const { delete_authorized: _, ...editable } = readBack;
  const sent = await cli(['routine', 'update', ROUTINE_ID, '--json', JSON.stringify(editable)], {
    env: WRITE_ENV,
    client: mock.client
  });
  assert.equal(sent.exitCode, 0, sent.stderr);
  assert.deepEqual(mock.requests[0].body, editable);
});

test("a routine refused by the server exits as refused, with the page's reasons", async () => {
  const failing = (status: number, body: Record<string, unknown>) => ({
    async request(): Promise<never> {
      throw new HttpError(String(body.error_description), status, body);
    }
  });
  const refusal = {
    error_description: '启用中的自动任务最多 20 条，请先暂停或删除一些',
    errors: [
      { code: 'active_limit', message: '启用中的自动任务最多 20 条，请先暂停或删除一些' },
      { code: 'once_passed', message: '执行时间已过，请重新设置' }
    ]
  };

  const refused = await cli(['routine', 'resume', ROUTINE_ID, '--output', 'json'], {
    env: WRITE_ENV,
    client: failing(422, refusal)
  });
  const missing = await cli(['routine', 'get', ROUTINE_ID], {
    env: WRITE_ENV,
    client: failing(404, { error_description: '找不到这个自动任务' })
  });
  const running = await cli(['routine', 'create', '--name', 'x', '--instruction', 'y'], {
    env: WRITE_ENV,
    client: failing(403, { error_description: '自动任务运行时不能管理自动任务' })
  });

  assert.equal(refused.exitCode, 5);
  const error = JSON.parse(refused.stderr).error;
  assert.equal(error.kind, 'refused');
  assert.deepEqual(
    error.body.errors.map((reason: { code: string }) => reason.code),
    ['active_limit', 'once_passed']
  );
  assert.equal(missing.exitCode, 4);
  assert.match(missing.stderr, /找不到这个自动任务/);
  assert.equal(running.exitCode, 3);
  assert.match(running.stderr, /自动任务运行时不能管理自动任务/);
});

const ROUTINE = {
  id: ROUTINE_ID,
  name: '每周报名汇总',
  description: '每周一汇总上周报名，按渠道统计',
  instruction: '汇总上周报名表新增的数据，按渠道统计条数',
  state: 'active',
  paused_reason: null,
  trigger_kind: 'schedule',
  trigger_text: '每周一 09:00',
  schedule: { freq: 'weekly', weekdays: [1], time: '09:00' },
  next_run_at: '2026-10-26T09:00:00+08:00',
  next_runs: ['2026-10-26T09:00:00+08:00', '2026-11-02T09:00:00+08:00'],
  event: null,
  objects: [{ kind: 'form', token: 'Kp7mQ2', name: '报名表', parent_name: null }],
  delete_authorized: false,
  runs_count: 0,
  last_run: null,
  url: `https://jinshuju.net/jiri/routines/${ROUTINE_ID}`,
  created_at: '2026-10-21T10:00:00+08:00',
  updated_at: '2026-10-21T10:00:00+08:00'
};

const answering = (body: unknown) => ({
  async request<T>(): Promise<T> {
    return body as T;
  }
});

test('routine list reads as id, name, what it does, state, why paused, trigger and next run, one page or all of them', async () => {
  const paused = {
    ...ROUTINE,
    id: 'f00d',
    name: '月报',
    description: null,
    state: 'paused',
    paused_reason: 'insufficient_points',
    trigger_text: '每月最后一天 18:00',
    next_run_at: null,
    next_runs: []
  };
  const listing = { total: 2, count: 2, data: [ROUTINE, paused], next: null };

  // Wide enough for every column; a narrower table drops them from the right.
  const page = await cli(['routine', 'list'], { env: WRITE_ENV, client: answering(listing), width: 200 });
  const all = await cli(['routine', 'list', '--all'], { env: WRITE_ENV, client: answering(listing), width: 200 });
  const json = await cli(['routine', 'list', '--output', 'json'], { env: WRITE_ENV, client: answering(listing) });

  for (const { stdout } of [page, all]) {
    assert.match(stdout, /id\s+name\s+state\s+description\s+paused_reason\s+trigger_text\s+next_run_at/);
    assert.match(
      stdout,
      new RegExp(
        `${ROUTINE_ID}\\s+每周报名汇总\\s+active\\s+每周一汇总上周报名，按渠道统计\\s+每周一 09:00\\s+2026-10-26T09:00:00\\+08:00`
      )
    );
    assert.match(stdout, /f00d\s+月报\s+paused\s+insufficient_points\s+每月最后一天 18:00/);
    assert.doesNotMatch(stdout, /汇总上周报名表/);
  }
  // json is what the API answered, every key of it.
  assert.deepEqual(JSON.parse(json.stdout), listing);
});

test('routine runs reads as how each run went; the summary and link stay in json', async () => {
  const run = {
    id: 'run_1',
    state: 'failed',
    trigger_kind: 'manual',
    scheduled_at: '2026-10-21T10:05:00+08:00',
    started_at: '2026-10-21T10:05:02+08:00',
    finished_at: '2026-10-21T10:06:00+08:00',
    error: 'insufficient_points',
    title: '报名汇总',
    summary: '本周新增 42 条报名，渠道 A 最多',
    severity: 'info',
    url: `https://jinshuju.net/jiri/routines/${ROUTINE_ID}/runs/run_1`
  };
  const listing = { total: 1, count: 1, data: [run], next: null };

  const text = await cli(['routine', 'runs', ROUTINE_ID], { env: WRITE_ENV, client: answering(listing) });
  const json = await cli(['routine', 'runs', ROUTINE_ID, '--output', 'json'], {
    env: WRITE_ENV,
    client: answering(listing)
  });

  assert.match(text.stdout, /run_1\s+报名汇总\s+failed\s+manual\s+2026-10-21T10:05:00\+08:00\s+insufficient_points/);
  assert.doesNotMatch(text.stdout, /本周新增/);
  assert.deepEqual(JSON.parse(json.stdout), listing);
});

test('routine get shows when it runs, the next runs, its objects and the link to the page', async () => {
  const result = await cli(['routine', 'get', ROUTINE_ID], { env: WRITE_ENV, client: answering(ROUTINE) });

  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /^description: 每周一汇总上周报名，按渠道统计$/m);
  assert.match(result.stdout, /^trigger_text: 每周一 09:00$/m);
  assert.match(result.stdout, /^next_runs:\n {2}2026-10-26T09:00:00\+08:00\n {2}2026-11-02T09:00:00\+08:00$/m);
  assert.match(result.stdout, /^objects:\n {2}token\s+name\s+kind/m);
  assert.match(result.stdout, /Kp7mQ2\s+报名表\s+form/);
  assert.match(result.stdout, new RegExp(`^url: https://jinshuju.net/jiri/routines/${ROUTINE_ID}$`, 'm'));
});

test('routine create --help spells out every frequency, event and condition', async () => {
  const { stdout } = await cli(['routine', 'create', '--help'], { env: {} });

  for (const freq of ['once', 'hourly', 'daily', 'workdays', 'weekly', 'monthly']) {
    assert.match(stdout, new RegExp(`\\n {4}${freq} `), `${freq} is not described`);
  }
  assert.match(stdout, /Beijing time/);
  assert.match(stdout, /1 is Monday, 7 is Sunday/);
  assert.match(stdout, /-1 for the last day/);
  assert.match(stdout, /on created/);
  assert.match(stdout, /on updated/);
  assert.match(stdout, /on matched/);
  assert.match(stdout, /group_index/);
  assert.match(stdout, /delete_authorized cannot be sent/);
  assert.match(stdout, /--description <text>/);
  assert.match(stdout, /"description": "每周一汇总上周报名表新增的数据，按渠道统计"/);
  assert.match(stdout, /--schedule 'weekly 1 09:00'/);

  const resource = await cli(['routine', '--help'], { env: {} });
  assert.match(resource.stdout, /an account access token cannot manage them/);
  assert.match(resource.stdout, /needs the routines\s+scope/);
});

test('a flag combination the operation behind it cannot take is refused, saying why', async () => {
  const env = { JINSHUJU_ACCESS_TOKEN: 'tok' };
  const mock = createMockClient();

  const severalKeyword = await cli(['entry', 'count', '--form', 'Kp7mQ2', '--form', 'Vn4xR8', '--keyword', '张三'], {
    env,
    client: mock.client
  });
  assert.equal(severalKeyword.exitCode, 2);
  assert.match(severalKeyword.stderr, /--keyword .* counts one container/);

  const notSerial = await cli(['entry', 'get', '--form', 'Kp7mQ2', 'twelve'], { env, client: mock.client });
  assert.equal(notSerial.exitCode, 2);
  assert.match(notSerial.stderr, /serial_number must be an integer/);

  assert.equal(mock.requests.length, 0);
});

test('what the API may have learned since this CLI was installed is sent, for the server to judge', async () => {
  const env = { JINSHUJU_ACCESS_TOKEN: 'tok' };
  const mock = createMockClient({ lenient: true });

  // Every CLI already installed keeps the spec it shipped with. A key, a field
  // type, a longer list or a higher limit the API learns later must still get
  // through; the API judges the body against the spec it runs, and its 400
  // says what is wrong just as precisely.
  const sent = await Promise.all([
    cli(['form', 'create', '--json', '{"name":"x","fields":[{"type":"TextField","label":"a","future_option":true}]}'], {
      env,
      client: mock.client
    }),
    cli(['folder', 'list', '--limit', '500'], { env, client: mock.client }),
    cli(['table', 'create', '--json', '{"name":"t","fields":[]}'], { env, client: mock.client }),
    cli(['field', 'add', '--form', 'Kp7mQ2', '--json', '{"type":"HologramField","label":"h","depth":3}'], {
      env,
      client: mock.client
    }),
    cli(['comment', 'create', '--form', 'Kp7mQ2', '--entry', '12', 'x'.repeat(2001)], { env, client: mock.client })
  ]);

  assert.deepEqual(
    sent.map((result) => result.exitCode),
    [0, 0, 0, 0, 0]
  );
  assert.equal(mock.requests.length, 5);
});

test('every list of values a flag reads off the spec is there', () => {
  // A lookup that comes back empty leaves its flag open rather than crashing
  // every command as it loads; this is where a spec that dropped one fails.
  assert.deepEqual(unansweredLookups(), []);
});

test('the values a flag takes are the ones openapi.yaml lists', async () => {
  const env = { JINSHUJU_ACCESS_TOKEN: 'tok' };
  const mock = createMockClient();

  // Each of these was missing from the copy the CLI used to keep.
  await cli(['view', 'create', '--form', 'Kp7mQ2', '填写页', '--type', 'form'], { env, client: mock.client });
  await cli(
    [
      'form',
      'create',
      '--json',
      '{"name":"收款","fields":[{"type":"TextField","label":"姓名"}]}',
      '--scene',
      'quickpay'
    ],
    {
      env,
      client: mock.client
    }
  );

  assert.deepEqual(
    mock.requests.map((request) => request.body),
    [
      { view_type: 'form', name: '填写页' },
      { name: '收款', fields: [{ type: 'TextField', label: '姓名' }], scene: 'quickpay' }
    ]
  );
  const help = await cli(['table', 'create', '--help']);
  assert.match(help.stdout, /RelationField/);
});

/**
 * An example is what a caller copies, and an agent copies it exactly. One that
 * the API refuses — an exam setting it has no key for — teaches the refusal.
 */
test('every example in the help sends requests openapi.yaml takes', async () => {
  const { COMMANDS } = await import('./commands/index.js');
  // A file the example names is one this checkout does not have.
  const readsAFile = (line: string) => /[\s=](@|\.\/)|\scat\s|\|/.test(line);
  const answers = {
    token: 'Kp7mQ2',
    id: 'att_1',
    attachment_id: 'img_1',
    job_id: 'job_1',
    // A field check finding nothing, so a remove the example shows without --yes goes ahead.
    results: [{ has_data: false }],
    status: 'success',
    data: []
  };

  let ran = 0;
  for (const command of COMMANDS) {
    if (command.path[0] === 'auth' || command.path[0] === 'config') continue;
    for (const example of command.examples ?? []) {
      if (readsAFile(example)) continue;
      const words = shellWords(example).slice(1);
      const mock = createMockClient();
      const answering = {
        async request<T>(request: HttpRequest): Promise<T> {
          await mock.client.request(request);
          return answers as T;
        }
      };
      const result = await cli([...words, '--output', 'json'], { env: WRITE_ENV, client: answering });
      assert.equal(result.exitCode, 0, `${example}\n${result.stderr}`);
      assert.ok(mock.requests.length > 0, example);
      ran += 1;
    }
  }
  assert.ok(ran > 30, `only ${ran} examples ran`);
});

/** A command line split the way a shell splits it, as far as the examples quote. */
function shellWords(line: string): string[] {
  const words: string[] = [];
  let word: string | undefined;
  let quote: string | undefined;
  for (const char of line) {
    if (quote) {
      if (char === quote) quote = undefined;
      else word = (word ?? '') + char;
    } else if (char === "'" || char === '"') {
      quote = char;
      word ??= '';
    } else if (/\s/.test(char)) {
      if (word !== undefined) words.push(word);
      word = undefined;
    } else {
      word = (word ?? '') + char;
    }
  }
  if (word !== undefined) words.push(word);
  return words;
}

test('a --filter the API would refuse is refused here, before anything is sent', async () => {
  const mock = createMockClient();
  const result = await cli(['entry', 'list', '--form', 'Kp7mQ2', '--filter', 'field_1 = 1'], {
    env: { JINSHUJU_ACCESS_TOKEN: 'tok' },
    client: mock.client
  });
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /operator '=' is written 'eq'/);
  assert.equal(mock.requests.length, 0);

  const quoted = await cli(
    ['entry', 'list', '--form', 'Kp7mQ2', '--filter', 'created_at between "2026-10-31 00:00:00","2026-10-31 23:59:59"'],
    { env: { JINSHUJU_ACCESS_TOKEN: 'tok' }, client: mock.client }
  );
  assert.equal(quoted.exitCode, 0, quoted.stderr);
  assert.equal(
    mock.requests[0]?.query?.filters,
    JSON.stringify([
      { field: 'created_at', operator: 'between', value: ['2026-10-31 00:00:00', '2026-10-31 23:59:59'] }
    ])
  );
});
