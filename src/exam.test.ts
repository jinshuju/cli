import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';

import { TransportError, HttpError, type HttpRequest } from './http.js';
import { cli } from './testing/cli.js';
import { nonconformities } from './testing/conformance.js';

const ENV = { JINSHUJU_ACCESS_TOKEN: 'tok' };

type Reply = { status: number; body: unknown };

/** A client that answers with `reply`, holds every request to openapi.yaml, and keeps it. */
function harness(reply: (request: HttpRequest, index: number) => unknown = () => ({ data: [], next: null })) {
  const requests: HttpRequest[] = [];
  const client = {
    async request<T>(request: HttpRequest): Promise<T> {
      assert.deepEqual(nonconformities(request), []);
      requests.push(request);
      return reply(request, requests.length - 1) as T;
    }
  };
  return { requests, run: (args: string[]) => cli(args, { env: ENV, client }) };
}

/**
 * The API on a loopback port, so a refusal is read by the client that reads the
 * real one: the words of an HttpError a mock throws are the test's own.
 */
async function serving(
  reply: (body: any, index: number) => Reply,
  use: (run: (args: string[]) => ReturnType<typeof cli>, bodies: any[]) => Promise<void>
): Promise<void> {
  const bodies: any[] = [];
  const server = createServer((req, res) => {
    let text = '';
    req.on('data', (chunk) => (text += chunk));
    req.on('end', () => {
      const body = text ? JSON.parse(text) : undefined;
      bodies.push(body);
      const answer = reply(body, bodies.length - 1);
      res.writeHead(answer.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(answer.body));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as { port: number };
  try {
    await use((args) => cli(args, { env: { ...ENV, JINSHUJU_HOST: `http://127.0.0.1:${port}` } }), bodies);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

const question = (n: number) => ({ type: 'true_or_false', label: `第${n}道判断`, correct_answer: true });
const questions = (count: number) => Array.from({ length: count }, (_, index) => question(index + 1));

const bank = (count: number) => ({
  token: 'aB3dE5',
  name: '消防题库',
  description: null,
  questions_count: count,
  questions_count_by_type: { true_or_false: count },
  created_at: '2026-12-23T10:00:00+08:00',
  updated_at: '2026-12-23T10:00:00+08:00'
});

const add = (value: unknown, ...more: string[]) => [
  'exam',
  'question',
  'add',
  '--bank',
  'aB3dE5',
  '--json',
  JSON.stringify(value),
  ...more
];

const ID = '6729f1c2a1b2c3d4e5f60718';

test('each exam command sends the one request it is', async () => {
  const rules = [{ type: 'random', question_bank: 'aB3dE5', count: 20, score: 2 }];
  const sent: [string[], string, string, unknown?][] = [
    [['bank', 'list'], 'GET', '/question_banks'],
    [['bank', 'get', 'aB3dE5'], 'GET', '/question_banks/aB3dE5'],
    [['bank', 'create', '消防题库'], 'POST', '/question_banks', { name: '消防题库' }],
    [
      ['bank', 'create', '消防题库', '--description', '新员工'],
      'POST',
      '/question_banks',
      { name: '消防题库', description: '新员工' }
    ],
    [['bank', 'edit', 'aB3dE5', '--name', '改名'], 'PATCH', '/question_banks/aB3dE5', { name: '改名' }],
    [['bank', 'delete', 'aB3dE5', '--yes'], 'DELETE', '/question_banks/aB3dE5'],
    [['question', 'list', '--bank', 'aB3dE5'], 'GET', '/question_banks/aB3dE5/questions'],
    [
      ['question', 'edit', ID, '--json', '{"correct_answer":"B"}'],
      'PATCH',
      `/questions/${ID}`,
      { correct_answer: 'B' }
    ],
    [['question', 'delete', ID, '--yes'], 'DELETE', `/questions/${ID}`],
    [['list'], 'GET', '/examinations'],
    [['get', 'Ex4mT7'], 'GET', '/examinations/Ex4mT7'],
    [
      ['create', '--json', JSON.stringify({ name: '安全考试', paper: { rules } })],
      'POST',
      '/examinations',
      { name: '安全考试', paper: { rules } }
    ],
    [['edit', 'Ex4mT7', '--json', '{"pass_score":null}'], 'PATCH', '/examinations/Ex4mT7', { pass_score: null }],
    [['delete', 'Ex4mT7', '--yes'], 'DELETE', '/examinations/Ex4mT7']
  ];
  for (const [args, method, path, body] of sent) {
    const h = harness();
    const result = await h.run(['exam', ...args]);
    assert.equal(result.exitCode, 0, `${args.join(' ')}: ${result.stderr}`);
    assert.equal(h.requests.length, 1, args.join(' '));
    const [request] = h.requests as [HttpRequest];
    assert.deepEqual([request.method, request.path], [method, `/api/v1/exam${path}`]);
    assert.deepEqual(request.body, body, args.join(' '));
  }
});

test('the three listings page as the others do, and questions narrow by type, level and tag', async () => {
  for (const args of [
    ['exam', 'bank', 'list'],
    ['exam', 'question', 'list', '--bank', 'aB3dE5'],
    ['exam', 'list']
  ]) {
    const page = harness();
    assert.equal((await page.run([...args, '--limit', '20', '--next', '40'])).exitCode, 0);
    assert.deepEqual(page.requests[0]?.query, { limit: '20', next: '40' });

    const all = harness((_, index) =>
      index === 0
        ? { total: 2, count: 1, data: [{ id: 'a' }], next: 1 }
        : { total: 2, count: 1, data: [{ id: 'b' }], next: null }
    );
    const result = await all.run([...args, '--all', '--output', 'json']);
    assert.deepEqual(JSON.parse(result.stdout), { count: 2, data: [{ id: 'a' }, { id: 'b' }] });
    assert.equal(all.requests[1]?.query?.next, '1');
  }

  const narrowed = harness();
  const list = ['exam', 'question', 'list', '--bank', 'aB3dE5'];
  await narrowed.run([...list, '--type', 'fill_in_blank', '--level', 'hard', '--tag', '消防']);
  assert.deepEqual(narrowed.requests[0]?.query, { type: 'fill_in_blank', level: 'hard', tag: '消防' });
  const unknown = await narrowed.run([...list, '--type', 'essay']);
  assert.equal(unknown.exitCode, 2);
  assert.match(unknown.stderr, /--type must be one of single_choice, multiple_choice, true_or_false/);
});

test('question add sends up to 500 at a time, in order, and answers with the total and the bank', async () => {
  const all = questions(1200);
  for (const value of [all, { questions: all }]) {
    let held = 0;
    const h = harness((request) => {
      const { length } = (request.body as { questions: unknown[] }).questions;
      held += length;
      return { created_count: length, question_bank: bank(held) };
    });
    const result = await h.run(add(value, '--output', 'json'));
    assert.equal(result.exitCode, 0, result.stderr);
    const batches = h.requests.map((request) => (request.body as { questions: unknown[] }).questions);
    assert.deepEqual(
      batches.map((batch) => batch.length),
      [500, 500, 200]
    );
    assert.deepEqual(batches.flat(), all);
    assert.deepEqual(JSON.parse(result.stdout), { created_count: 1200, question_bank: bank(1200) });
  }

  const text = await harness(() => ({ created_count: 3, question_bank: bank(8) })).run(add(questions(3)));
  assert.match(text.stdout, /^created_count: 3$/m);
  assert.match(text.stdout, /questions_count: 8$/m);
  assert.match(text.stdout, /true_or_false: 8$/m);
  assert.doesNotMatch(text.stdout, /道判断/);
});

test('a refused batch stops the run, and its reasons count from the head of the whole list', async () => {
  const errors = [
    '第 3 题：correct_answer 要写 true 或 false，收到 "；第 3 题：错"',
    '第 200 题：label 不能为空',
    '一个题库最多 10000 题'
  ];
  const reply = (_: unknown, index: number): Reply =>
    index === 0
      ? { status: 201, body: { created_count: 500, question_bank: bank(500) } }
      : { status: 422, body: { error_description: errors.join('；'), errors } };

  await serving(reply, async (run, bodies) => {
    const result = await run(add(questions(1200)));
    assert.equal(result.exitCode, 5);
    assert.equal(result.stdout, '');
    assert.equal(bodies.length, 2, 'the third batch is not sent');
    assert.equal(
      result.stderr,
      [
        'Error: 500 of 1200 questions were added to question bank aB3dE5. Questions 501 to 1000 were refused as a ' +
          'whole, and none of them went in. Questions 1001 to 1200 were not sent.',
        'Next time add only questions 501 to 1200: one sent twice is added twice.',
        // What a reason quotes of a question is left as it was.
        '  第 503 题：correct_answer 要写 true 或 false，收到 "；第 3 题：错"',
        '  第 700 题：label 不能为空',
        '  一个题库最多 10000 题',
        ''
      ].join('\n')
    );
  });

  await serving(reply, async (run) => {
    const result = await run(add(questions(1200), '--output', 'json'));
    const { error } = JSON.parse(result.stderr);
    assert.equal(error.kind, 'refused');
    assert.equal(error.status, 422);
    const moved = [
      '第 503 题：correct_answer 要写 true 或 false，收到 "；第 3 题：错"',
      '第 700 题：label 不能为空',
      '一个题库最多 10000 题'
    ];
    assert.deepEqual(error.body, { error_description: moved.join('；'), errors: moved, created_count: 500 });
  });
});

test('a batch refused by its shape has its pointers moved too', async () => {
  const message = '`/questions/2/label`, `/questions/9/label` is too long';
  const reply = (_: unknown, index: number): Reply =>
    index === 0
      ? { status: 201, body: { created_count: 500, question_bank: bank(500) } }
      : {
          status: 400,
          body: {
            error_description: `Request body invalid: ${message}`,
            errors: [{ pointers: ['/questions/2/label', '/questions/9/label'], message, code: 'maxLength' }]
          }
        };
  await serving(reply, async (run) => {
    const { error } = JSON.parse((await run(add(questions(600), '--output', 'json'))).stderr);
    const moved = '`/questions/502/label`, `/questions/509/label` is too long';
    assert.deepEqual(error.body.errors, [
      { pointers: ['/questions/502/label', '/questions/509/label'], message: moved, code: 'maxLength' }
    ]);
    assert.equal(error.body.error_description, `Request body invalid: ${moved}`);
    assert.ok(error.message.includes(moved), error.message);
    assert.doesNotMatch(error.message, /not sent/);
  });
});

test('a first batch refused says nothing went in, and one with no answer that it may have', async () => {
  const errors = ['第 2 题：label 不能为空'];
  await serving(
    () => ({ status: 422, body: { error_description: errors[0], errors } }),
    async (run) => {
      const { stderr } = await run(add(questions(3)));
      assert.match(
        stderr,
        /^Error: 0 of 3 questions were added to question bank aB3dE5\. Questions 1 to 3 were refused/
      );
      assert.match(stderr, /^ {2}第 2 题：label 不能为空$/m);
      assert.doesNotMatch(stderr, /add only/);
      const one = await run(add(questions(1)));
      assert.match(
        one.stderr,
        /^Error: 0 of 1 questions were added to question bank aB3dE5\. Question 1 was refused\.$/m
      );
    }
  );

  for (const [failure, exitCode] of [
    [new TransportError('request timed out after 60000ms', true), 7],
    [new HttpError('502 Bad Gateway', 502, '<html>'), 6]
  ] as const) {
    const h = harness((_, index) => {
      if (index === 1) throw failure;
      return { created_count: 500, question_bank: bank(500) };
    });
    const result = await h.run(add(questions(1001)));
    assert.equal(result.exitCode, exitCode);
    assert.equal(h.requests.length, 2);
    assert.match(result.stderr, /500 of 1001 questions were added/);
    assert.match(result.stderr, /Questions 501 to 1000 may or may not have been\. Question 1001 was not sent\./);
    assert.match(result.stderr, /Check questions_count in `jinshuju exam bank get aB3dE5`/);
    assert.ok(result.stderr.includes(failure.message));
  }
});

test('one question that does not pass keeps every batch from being sent', async () => {
  const wrong: [Record<string, unknown>, RegExp][] = [
    [{ type: 'true_or_false', correct_answer: true }, /question 901 \(\/questions\/900\/label\): is required/],
    [{ type: 'essay', label: 'x' }, /\/type\): must be one of single_choice, /],
    [{ ...question(1), answer: true }, /\/answer\): is not a key it takes/],
    [{ ...question(1), level: 'medium' }, /\/level\): must be one of easy, normal, hard/],
    [{ ...question(1), tags: ['x'.repeat(51)] }, /\/tags\/0\): must be at most 50 long/],
    [{ type: 'single_choice', label: 'x', correct_answer: 'A' }, /\/choices\): is required on single_choice/],
    [
      {
        ...question(1),
        choices: [
          { key: 'A', text: 'a' },
          { key: 'B', text: 'b' }
        ]
      },
      /\/choices\): goes only on single_choice and multiple_choice/
    ],
    [{ type: 'true_or_false', label: 'x', correct_answer: '错' }, /must be true or false, got "错"/],
    [{ type: 'true_or_false', label: 'x' }, /must be true or false, and is missing/],
    [{ type: 'fill_in_blank', label: '____', correct_answer: ['119'] }, /must be a list per blank/],
    [{ type: 'short_answer', label: 'x', correct_answer: ['1'] }, /on short_answer must be text/],
    [
      {
        type: 'single_choice',
        label: 'x',
        choices: [
          { key: 'A', text: 'a' },
          { key: 'B', text: 'b' }
        ],
        correct_answer: 'C'
      },
      /must be the key of one of its choices/
    ],
    [
      {
        type: 'multiple_choice',
        label: 'x',
        choices: [
          { key: 'A', text: 'a' },
          { key: 'B', text: 'b' }
        ],
        correct_answer: 'A'
      },
      /must be a list of keys of its choices/
    ]
  ];
  for (const [bad, said] of wrong) {
    const h = harness();
    const list = [...questions(900), bad, ...questions(99)];
    const result = await h.run(add(list));
    assert.equal(result.exitCode, 2, JSON.stringify(bad));
    assert.match(result.stderr, said);
    assert.match(result.stderr, /^Error: 1 of 1000 questions would be refused/);
    assert.match(result.stderr, /No question was sent\./);
    assert.equal(h.requests.length, 0);
  }

  const many = harness();
  const bad = Array.from({ length: 30 }, () => ({ type: 'true_or_false', correct_answer: true }));
  assert.match((await many.run(add(bad))).stderr, /… and 10 more; --output json carries them all/);
  const { error } = JSON.parse((await many.run(add(bad, '--output', 'json'))).stderr);
  assert.equal(error.kind, 'usage');
  assert.equal(error.errors.length, 30);
  assert.deepEqual(error.errors[29], { pointers: ['/questions/29/label'], message: 'is required' });
});

test('every type passes as the help shows it, and --as-is sends what the check refuses', async () => {
  const { EXAM } = await import('./commands/exam.js');
  const payload = EXAM.find((command) => command.path.join(' ') === 'exam question add')?.payload ?? [];
  const shown = JSON.parse(payload.slice(0, payload.indexOf('')).join('\n')) as { type: string }[];
  const shownTypes = shown.map(({ type }) => type);
  assert.deepEqual(shownTypes, ['single_choice', 'multiple_choice', 'true_or_false', 'fill_in_blank', 'short_answer']);
  const h = harness(() => ({ created_count: 5, question_bank: bank(5) }));
  const result = await h.run(add(shown));
  assert.equal(result.exitCode, 0, result.stderr);

  await serving(
    () => ({ status: 201, body: { created_count: 1, question_bank: bank(1) } }),
    async (run, bodies) => {
      const learned = [{ type: 'matching', label: 'x', pairs: [] }];
      assert.equal((await run(add(learned))).exitCode, 2);
      assert.equal((await run(add(learned, '--as-is'))).exitCode, 0);
      assert.deepEqual(bodies, [{ questions: learned }]);
    }
  );
});

test('question add says what it takes when given something else', async () => {
  const h = harness();
  for (const [value, said] of [
    [question(1), /must be a list of questions, or \{"questions": \[\.\.\.\]\}/],
    [{ questions: questions(1), name: 'x' }, /takes nothing beside "questions", got name/],
    [[], /holds no questions/]
  ] as const) {
    const result = await h.run(add(value));
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, said);
  }
  const noBank = await h.run(['exam', 'question', 'add', '--json', '[]']);
  assert.match(noBank.stderr, /--bank is required/);
  const nothing = await h.run(['exam', 'bank', 'edit', 'aB3dE5']);
  assert.match(nothing.stderr, /Nothing to change: pass --name, --description or both/);
  assert.equal(h.requests.length, 0);
});

test('a 422 shows each of its errors on a line of its own, and --output json carries them all', async () => {
  const errors = Array.from({ length: 23 }, (_, index) => `第 ${index + 1} 条规则：要抽 5 题，符合条件的只有 0 题`);
  // The description is the API's: the first 20 run together, and how many there are.
  const error_description = `${errors.slice(0, 20).join('；')}；…… 共 23 处`;
  const rule = { type: 'random', question_bank: 'aB3dE5', count: 5, score: 2 };
  const create = ['exam', 'create', '--json', JSON.stringify({ name: '考试', paper: { rules: [rule] } })];
  await serving(
    () => ({ status: 422, body: { error_description, errors } }),
    async (run) => {
      const text = await run(create);
      assert.equal(text.exitCode, 5);
      const lines = text.stderr.trimEnd().split('\n');
      assert.equal(lines[0], `Error: ${errors[0]}`);
      assert.deepEqual(
        lines.slice(1, 20).map((line) => line.trim()),
        errors.slice(1, 20)
      );
      assert.match(lines[20] ?? '', /… and 3 more; --output json carries them all/);
      const json = JSON.parse((await run([...create, '--output', 'json'])).stderr);
      assert.deepEqual(json.error.body.errors, errors);
    }
  );

  const one = ['还有考试从这个题库抽题：安全考试。先改这些考试的出题规则或删除考试'];
  await serving(
    () => ({ status: 422, body: { error_description: one[0], errors: one } }),
    async (run) => {
      const result = await run(['exam', 'bank', 'delete', 'aB3dE5', '--yes']);
      assert.equal(result.stderr, `Error: ${one[0]}\n`);
    }
  );
});

test('nothing is deleted without --yes', async () => {
  for (const [args, what] of [
    [['bank', 'delete', 'aB3dE5'], /Deleting question bank aB3dE5 and its questions is permanent; pass --yes/],
    [['question', 'delete', ID], new RegExp(`Deleting question ${ID} is permanent; pass --yes`)],
    [['delete', 'Ex4mT7'], /Deleting exam Ex4mT7 is permanent; pass --yes/]
  ] as const) {
    const h = harness();
    const result = await h.run(['exam', ...args]);
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, what);
    assert.equal(h.requests.length, 0);
  }
});

test('an exam is no longer a kind of form, and an evaluation still is', async () => {
  const h = harness();
  const json = '{"name":"x","fields":[{"type":"TextField","label":"a"}]}';
  for (const [args, said] of [
    [['form', 'create', '--type', 'exam', '--json', json], /--type must be one of normal, evaluation, got "exam"/],
    [['form', 'create', '--scene', 'exam', '--json', json], /--scene must be one of .*evaluation.*, got "exam"/],
    [['form', 'get', 'Kp7mQ2', '--include', 'exam_setting'], /--include takes .*got "exam_setting"/],
    [['field', 'types', '--scope', 'exam'], /--scope must be one of normal, evaluation, got "exam"/]
  ] as const) {
    const result = await h.run([...args]);
    assert.equal(result.exitCode, 2, args.join(' '));
    assert.match(result.stderr, said);
  }
  assert.equal(h.requests.length, 0);

  const answers = [{ value: 'A', score: 5 }];
  const choices = [{ value: 'A' }, { value: 'B' }];
  const scored = [
    { type: 'SingleSelect', label: 'a', choices, answers },
    { type: 'MultiSelect', label: 'b', choices, answers: [{ value: ['A'], score: 5 }] },
    { type: 'DropDownSelect', label: 'c', choices, answers }
  ];
  const created = await h.run([
    'form',
    'create',
    '--type',
    'evaluation',
    '--json',
    JSON.stringify({ name: '测评', fields: scored })
  ]);
  assert.equal(created.exitCode, 0, created.stderr);
  assert.deepEqual(h.requests[0]?.body, { name: '测评', fields: scored, scene: 'evaluation' });
});
