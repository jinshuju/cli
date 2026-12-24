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

const EXERCISE = {
  name: '每日消防练习',
  question_banks: ['aB3dE5'],
  questions_per_set: 10,
  sets_per_day: 1,
  question_order: 'sequential'
};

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
    [['delete', 'Ex4mT7', '--yes'], 'DELETE', '/examinations/Ex4mT7'],
    [['exercise', 'list'], 'GET', '/exercises'],
    [['exercise', 'get', 'Lx5vB8'], 'GET', '/exercises/Lx5vB8'],
    [['exercise', 'create', '--json', JSON.stringify(EXERCISE)], 'POST', '/exercises', EXERCISE],
    [
      ['exercise', 'edit', 'Lx5vB8', '--json', '{"question_banks":["aB3dE5","cD4fG6"],"sets_per_day":null}'],
      'PATCH',
      '/exercises/Lx5vB8',
      { question_banks: ['aB3dE5', 'cD4fG6'], sets_per_day: null }
    ],
    [['exercise', 'delete', 'Lx5vB8', '--yes'], 'DELETE', '/exercises/Lx5vB8']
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

test('the listings page as the others do, and questions narrow by type, level and tag', async () => {
  for (const args of [
    ['exam', 'bank', 'list'],
    ['exam', 'question', 'list', '--bank', 'aB3dE5'],
    ['exam', 'list'],
    ['exam', 'exercise', 'list']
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
    [['delete', 'Ex4mT7'], /Deleting exam Ex4mT7 is permanent; pass --yes/],
    [['exercise', 'delete', 'Lx5vB8'], /Deleting exercise Lx5vB8 is permanent; pass --yes/]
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

const paper = (over: Record<string, unknown> = {}) => ({
  token: 'Ap3kR7xQ2m',
  examinee: { name: '张三', number: '20260001' },
  attempt: 1,
  state: 'submitted',
  started_at: '2026-12-23T10:00:00+08:00',
  deadline_at: '2026-12-23T10:30:00+08:00',
  submitted_at: '2026-12-23T10:21:07+08:00',
  submitted_by: 'examinee',
  score: 45.5,
  total_score: 60,
  passed: true,
  needs_marking: false,
  ...over
});

/** A table as its cells: the columns are padded to the separator's widths, and these cells hold no wide character. */
function cellsOf(table: string): Record<string, string>[] {
  const lines = table.split('\n');
  const at = lines.findIndex((line) => /^-+( {2}-+)*$/.test(line));
  const spans = [...(lines[at] ?? '').matchAll(/-+/g)].map(({ 0: dashes, index }) => [index, index + dashes.length]);
  const cut = (line: string) => spans.map(([from, to]) => line.slice(from, to).trim());
  const heads = cut(lines[at - 1] ?? '');
  return lines
    .slice(at + 1)
    .filter(Boolean)
    .map((line) => Object.fromEntries(cut(line).map((cell, index) => [heads[index], cell])));
}

test('answer-paper list narrows by state and pages as the other listings do', async () => {
  const list = ['exam', 'answer-paper', 'list', '--exam', 'Ex4mT7'];
  const page = harness();
  const result = await page.run([...list, '--state', 'submitted', '--limit', '20', '--next', '40']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(page.requests[0]?.method, 'GET');
  assert.equal(page.requests[0]?.path, '/api/v1/exam/examinations/Ex4mT7/answer_papers');
  assert.deepEqual(page.requests[0]?.query, { state: 'submitted', limit: '20', next: '40' });

  // Every page is of the same state, and --output json answers the rows as the API has them.
  const rows = [paper(), paper({ token: 'Bq8nT4wZ6c', attempt: 2 })];
  const all = harness((_, index) => ({ total: 2, count: 1, data: [rows[index]], next: index === 0 ? 1 : null }));
  const every = await all.run([...list, '--state', 'submitted', '--all', '--output', 'json']);
  assert.deepEqual(JSON.parse(every.stdout), { count: 2, data: rows });
  assert.deepEqual(
    all.requests.map((request) => request.query?.state),
    ['submitted', 'submitted']
  );
  assert.equal(all.requests[1]?.query?.next, '1');

  const refused = harness();
  const unknown = await refused.run([...list, '--state', 'graded']);
  assert.equal(unknown.exitCode, 2);
  assert.match(unknown.stderr, /--state must be one of in_progress, submitted, got "graded"/);
  assert.equal(refused.requests.length, 0);
});

test('answer-paper list shows every column on any terminal, and no score as nothing rather than 0', async () => {
  const none = { score: null, passed: null, needs_marking: null };
  const data = [
    paper({ examinee: { name: 'Ann', number: 'A-1' } }),
    paper({ examinee: { name: 'Bob', number: 'A-2' }, score: 0, passed: false }),
    paper({ examinee: { name: 'Cid', number: 'A-3' }, state: 'in_progress', submitted_at: null, attempt: 2, ...none }),
    paper({ examinee: { name: 'Dee', number: 'A-4' }, score: 30, passed: null, needs_marking: true })
  ];
  const client = { request: async <T>() => ({ total: 4, count: 4, data, next: null }) as T };
  for (const width of [40, 80, 200]) {
    for (const more of [[], ['--all']]) {
      const args = ['exam', 'answer-paper', 'list', '--exam', 'Ex4mT7', ...more];
      const { stdout, exitCode } = await cli(args, { env: ENV, client, width });
      assert.equal(exitCode, 0);
      const row = { token: 'Ap3kR7xQ2m', attempt: '1', state: 'submitted', submitted_at: '2026-12-23T10:21:07+08:00' };
      const rows = cellsOf(stdout);
      assert.deepEqual(rows, [
        { ...row, name: 'Ann', number: 'A-1', score: '45.5/60', passed: 'true' },
        { ...row, name: 'Bob', number: 'A-2', score: '0/60', passed: 'false' },
        {
          ...row,
          name: 'Cid',
          number: 'A-3',
          attempt: '2',
          state: 'in_progress',
          score: '',
          passed: '',
          submitted_at: ''
        },
        { ...row, name: 'Dee', number: 'A-4', score: '30/60', passed: '' }
      ]);
      assert.deepEqual(Object.keys(rows[0] ?? {}), [
        'token',
        'name',
        'number',
        'attempt',
        'state',
        'score',
        'passed',
        'submitted_at'
      ]);
    }
  }
});

test('answer-paper get shows each question with its answer, the correct one and the score', async () => {
  const choices = [
    { key: 'A', text: '每月' },
    { key: 'B', text: '每年' }
  ];
  const of = (type: string, over: Record<string, unknown>) => ({
    question_id: ID,
    type,
    label: type,
    max_score: 2,
    ...over
  });
  const long = '很长的题干'.repeat(40);
  const plain = [
    of('true_or_false', { label: long, correct_answer: false, answer: false, score: 2 }),
    of('fill_in_blank', { correct_answer: [['119', '一一九'], ['120']], answer: ['119', '12'], score: 1 }),
    of('short_answer', { correct_answer: null, answer: null, score: null })
  ];
  const picked = [
    of('single_choice', { choices, correct_answer: 'A', answer: 'B', score: 0 }),
    of('multiple_choice', { choices, correct_answer: ['A', 'B'], answer: null, score: 0 })
  ];

  const mixed = harness(() => paper({ answers: [...picked, ...plain] }));
  const { stdout, exitCode, stderr } = await mixed.run(['exam', 'answer-paper', 'get', 'Ap3kR7xQ2m']);
  assert.equal(exitCode, 0, stderr);
  assert.equal(mixed.requests[0]?.path, '/api/v1/exam/answer_papers/Ap3kR7xQ2m');
  // Choices are what the answers, their keys, refer to, so the questions come one by one.
  assert.match(stdout, /^ {4}A {4}每月$/m);
  assert.match(stdout, /^ {2}correct_answer: A\n {2}answer: B\n/m);
  assert.match(stdout, /^ {2}correct_answer: A, B\n {2}answer: \n/m);
  assert.match(stdout, /^ {2}correct_answer: false\n {2}answer: false\n/m);
  assert.match(stdout, /^ {2}correct_answer: 119 \/ 一一九, 120\n {2}answer: 119, 12\n/m);
  assert.equal(stdout.match(/^ {2}score: 0$/gm)?.length, 2);
  assert.match(stdout, /^ {2}score: ?$/m);

  // With no choices in the paper it is a table, which a long question does not push the answers out of.
  const client = { request: async <T>() => paper({ answers: plain }) as T };
  const table = await cli(['exam', 'answer-paper', 'get', 'Ap3kR7xQ2m'], { env: ENV, client, width: 80 });
  assert.match(table.stdout, /label +type +answer +correct_answer +score +max_score/);

  const json = await mixed.run(['exam', 'answer-paper', 'get', 'Ap3kR7xQ2m', '--output', 'json']);
  assert.deepEqual(JSON.parse(json.stdout), paper({ answers: [...picked, ...plain] }));
});

test('an answer paper or an exam that is not there is said so, and exits as not found', async () => {
  for (const [args, said] of [
    [['get', 'Ap3kR7xQ2m'], 'Answer paper not found'],
    [['list', '--exam', 'Ex4mT7'], 'Examination not found'],
    [['list', '--exercise', 'Lx5vB8'], 'Exercise not found']
  ] as const) {
    await serving(
      () => ({ status: 404, body: { error_description: said } }),
      async (run) => {
        const text = await run(['exam', 'answer-paper', ...args]);
        assert.equal(text.exitCode, 4);
        assert.equal(text.stdout, '');
        assert.ok(text.stderr.startsWith(`Error: ${said}`), text.stderr);
        const { error } = JSON.parse((await run(['exam', 'answer-paper', ...args, '--output', 'json'])).stderr);
        assert.deepEqual([error.kind, error.status], ['not_found', 404]);
      }
    );
  }
});

test('an exercise is held to the bundled spec before it is sent', async () => {
  const h = harness();
  for (const [args, said] of [
    [['create', '--json', '{"name":"x","questions_per_set":10}'], /\/question_banks: is required/],
    [
      ['create', '--json', JSON.stringify({ ...EXERCISE, question_banks: 'aB3dE5' })],
      /\/question_banks: must be array, got "aB3dE5"/
    ],
    [['edit', 'Lx5vB8', '--json', '{"questions_per_set":null}'], /\/questions_per_set: /],
    [['create'], /--json <json\|@file\|-> is required/]
  ] as const) {
    const result = await h.run(['exam', 'exercise', ...args]);
    assert.equal(result.exitCode, 2, args.join(' '));
    assert.match(result.stderr, said);
  }
  assert.equal(h.requests.length, 0);
});

test('answer-paper list takes --exam or --exercise, one of them and only one', async () => {
  const h = harness();
  const list = ['exam', 'answer-paper', 'list'];
  for (const [args, said] of [
    [[], 'one of --exam <exam> or --exercise <exercise> is required'],
    [['--state', 'submitted'], 'one of --exam <exam> or --exercise <exercise> is required'],
    [['--exam', 'Ex4mT7', '--exercise', 'Lx5vB8'], '--exam and --exercise are mutually exclusive']
  ] as const) {
    const result = await h.run([...list, ...args]);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stderr, `Error: ${said}\n`);
    const { error } = JSON.parse((await h.run([...list, ...args, '--output', 'json'])).stderr);
    assert.equal(error.kind, 'usage');
  }
  assert.equal(h.requests.length, 0);
});

test('answer-paper list --exercise pages and narrows by state, and adds the day, the round and the retry', async () => {
  const list = ['exam', 'answer-paper', 'list', '--exercise', 'Lx5vB8'];
  const page = harness();
  assert.equal((await page.run([...list, '--state', 'submitted', '--limit', '20', '--next', '40'])).exitCode, 0);
  assert.equal(page.requests[0]?.path, '/api/v1/exam/exercises/Lx5vB8/answer_papers');
  assert.deepEqual(page.requests[0]?.query, { state: 'submitted', limit: '20', next: '40' });

  const set = (over: Record<string, unknown>) =>
    paper({ examinee: { name: 'Ann', number: 'A-1' }, deadline_at: null, passed: null, total_score: 10, ...over });
  const rows = [
    set({ attempt: 12, score: 8, practised_on: '2026-12-24', round: 2, wrong_only: false }),
    set({ attempt: 11, score: 0, practised_on: '2026-12-23', round: 1, wrong_only: true })
  ];
  const all = harness((_, index) => ({ total: 2, count: 1, data: [rows[index]], next: index === 0 ? 1 : null }));
  const json = await all.run([...list, '--state', 'submitted', '--all', '--output', 'json']);
  assert.deepEqual(JSON.parse(json.stdout), { count: 2, data: rows });
  assert.deepEqual(
    all.requests.map(({ path, query }) => [path, query?.state, query?.next]),
    [
      ['/api/v1/exam/exercises/Lx5vB8/answer_papers', 'submitted', undefined],
      ['/api/v1/exam/exercises/Lx5vB8/answer_papers', 'submitted', '1']
    ]
  );

  const client = { request: async <T>() => ({ total: 2, count: 2, data: rows, next: null }) as T };
  const shared = { token: 'Ap3kR7xQ2m', name: 'Ann', number: 'A-1', state: 'submitted', passed: '' };
  for (const width of [40, 120, 200]) {
    const { stdout } = await cli(list, { env: ENV, client, width });
    const cells = cellsOf(stdout);
    const submitted_at = '2026-12-23T10:21:07+08:00';
    assert.deepEqual(cells, [
      {
        ...shared,
        attempt: '12',
        score: '8/10',
        submitted_at,
        practised_on: '2026-12-24',
        round: '2',
        wrong_only: 'false'
      },
      {
        ...shared,
        attempt: '11',
        score: '0/10',
        submitted_at,
        practised_on: '2026-12-23',
        round: '1',
        wrong_only: 'true'
      }
    ]);
    assert.deepEqual(Object.keys(cells[0] ?? {}).slice(-4), ['submitted_at', 'practised_on', 'round', 'wrong_only']);
  }
});
