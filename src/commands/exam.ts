import { HttpError, TransportError, UsageError } from '../errors.js';
import { reasonsOf, type HttpClient } from '../http.js';
import { JSON_OPTION, PAGINATION_OPTIONS, type OptionSpec } from '../options.js';
import { checkList } from '../preflight.js';
import { progress } from '../progress.js';
import { call, choices, targetSchema } from '../spec.js';
import { isRecord } from '../values.js';
import { LISTING, YES_OPTION, confirmed, given, paging, payload, requiredOption, rowsForReading } from './shared.js';
import type { Command, CommandInput } from './types.js';

/** Shown under `jinshuju exam`: the order the commands go in, which their names do not say. */
export const EXAM_NOTE = [
  'An exam draws its questions from question banks. It is not a form, and the `form` commands do not reach it.',
  '  1. `exam bank create <name>` makes an empty question bank and answers its token.',
  '  2. `exam question add --bank <bank> --json @questions.json` fills it, a whole file in one command.',
  '  3. `exam create --json …` makes the exam; the rules of its paper say what is drawn from which bank.',
  '  4. `exam answer-paper list --exam <exam>` shows who took it and how they scored.',
  'An exercise (练习册) has people practise the questions of banks day by day, instead of 3 and 4:',
  '  `exam exercise create --json …` makes one from banks that hold questions already, and',
  '  `exam answer-paper list --exercise <exercise>` shows who practised which day.',
  'You see and change only your own question banks, exams and exercises.'
].join('\n');

const BANK_ARG = { name: 'bank', required: true, description: 'Question bank token, e.g. aB3dE5' };

const QUESTION_ARG = {
  name: 'question-id',
  required: true,
  description: 'Question id, from `jinshuju exam question list`'
};

const EXAM_ARG = { name: 'exam', required: true, description: 'Exam token, from `jinshuju exam list`' };

const BANK_OPTION: OptionSpec = {
  name: '--bank',
  type: 'string',
  placeholder: '<bank>',
  description: 'Question bank token, e.g. aB3dE5'
};

const EXERCISE_ARG = {
  name: 'exercise',
  required: true,
  description: 'Exercise token, from `jinshuju exam exercise list`'
};

const ANSWER_PAPER_ARG = {
  name: 'answer-paper',
  required: true,
  description: 'Answer paper token, from `jinshuju exam answer-paper list`'
};

const DESCRIPTION_OPTION: OptionSpec = {
  name: '--description',
  type: 'string',
  placeholder: '<text>',
  description: 'What the bank is for'
};

const QUESTION_TYPES = choices('listQuestions', 'type');
const QUESTION_LEVELS = choices('listQuestions', 'level');
const ANSWER_PAPER_STATES = choices('listExamAnswerPapers', 'state');

/** One question of each type: what `correct_answer` holds turns on the type, and is best shown. */
const QUESTIONS_PAYLOAD: readonly string[] = [
  '[',
  '  { "type": "single_choice", "label": "灭火器应当多久检查一次？", "level": "easy", "tags": ["消防"],',
  '    "choices": [{ "key": "A", "text": "每月" }, { "key": "B", "text": "每年" }], "correct_answer": "A" },',
  '  { "type": "multiple_choice", "label": "哪些属于灭火器材？", "correct_answer": ["A", "C"],',
  '    "choices": [{ "key": "A", "text": "灭火毯" }, { "key": "B", "text": "电风扇" }, { "key": "C", "text": "消火栓" }] },',
  '  { "type": "true_or_false", "label": "电气火灾可以用水扑灭。", "correct_answer": false, "explanation": "水导电" },',
  '  { "type": "fill_in_blank", "label": "火警电话是____，急救电话是____。", "correct_answer": [["119", "一一九"], ["120"]] },',
  '  { "type": "short_answer", "label": "简述发现火情后的处理步骤。" }',
  ']',
  '',
  'A list, or an object holding it: {"questions": [...]}. The bank to add to: jinshuju exam bank list'
];

const EXAM_PAYLOAD: readonly string[] = [
  '{',
  '  "name": "安全考试", "time_limit_minutes": 30, "max_attempts": 1, "pass_score": 60, "result_visibility": "score",',
  '  "paper": { "rules": [',
  '    { "type": "random", "question_bank": "aB3dE5", "question_type": "single_choice", "count": 20, "score": 2 },',
  '    { "type": "random", "question_bank": "aB3dE5", "tag": "消防", "count": 10, "score": 5 },',
  '    { "type": "fixed", "question_ids": ["6729f1c2a1b2c3d4e5f60718"], "score": 10 }',
  '  ] }',
  '}',
  '',
  'question_bank is a token from `jinshuju exam bank list`; question_ids come from `jinshuju exam question list`.'
];

const EXERCISE_PAYLOAD: readonly string[] = [
  '{',
  '  "name": "每日消防练习", "description": "每天一组，练完为止", "question_banks": ["aB3dE5", "cD4fG6"],',
  '  "questions_per_set": 10, "sets_per_day": 1, "question_order": "sequential"',
  '}',
  '',
  'question_banks are tokens from `jinshuju exam bank list`, in the order to practise them.'
];

/** How many questions one request takes, as openapi.yaml has it. */
const BATCH = targetSchema({ operation: 'createQuestions', at: 'questions' })?.maxItems ?? 500;

/** The questions of a file: a list, or the body the API takes, {"questions": [...]}. */
function questionsIn(input: CommandInput): readonly unknown[] {
  const value = payload(input);
  const questions = isRecord(value) ? value.questions : value;
  if (!Array.isArray(questions)) throw new UsageError('--json must be a list of questions, or {"questions": [...]}');
  // Each request is put together from the list, so a key beside it would be dropped without a word.
  const beside = isRecord(value) ? Object.keys(value).filter((key) => key !== 'questions') : [];
  if (beside.length > 0) throw new UsageError(`--json takes nothing beside "questions", got ${beside.join(', ')}`);
  if (questions.length === 0) throw new UsageError('--json holds no questions');
  return questions;
}

/**
 * The questions, in order, as many to a request as the API takes. A request is
 * added whole or not at all, and one that is not ends the run: what follows it
 * would go in ahead of it, and a list half in is easiest to finish from one
 * known place.
 */
async function addQuestions(client: HttpClient, bank: string, questions: readonly unknown[]): Promise<unknown> {
  const watching = progress();
  let added = 0;
  let questionBank: unknown;
  try {
    for (let start = 0; start < questions.length; start += BATCH) {
      const batch = questions.slice(start, start + BATCH);
      const request = call('createQuestions', { path: { question_bank_token: bank }, body: { questions: batch } });
      let answer: { created_count?: number; question_bank?: unknown } | undefined;
      try {
        answer = await client.request(request);
      } catch (error) {
        throw stoppedAt(error, { bank, added, start, end: start + batch.length, total: questions.length });
      }
      added += answer?.created_count ?? batch.length;
      questionBank = answer?.question_bank;
      watching.step(`added ${added} of ${questions.length} questions…`);
    }
  } finally {
    watching.done();
  }
  return { created_count: added, question_bank: questionBank };
}

/** Where a run stopped: `start` to `end` is the request that failed, and `added` went in before it. */
type Stop = { bank: string; added: number; start: number; end: number; total: number };

/**
 * A failed request, told for the whole list: what went in before it, what became
 * of its own questions, and what was never sent. Read as all-or-nothing it would
 * invite the whole file to be sent again, and a question sent twice is added
 * twice. The reasons, under text and `--output json` alike, name each question
 * by its place in the list given rather than in the request.
 */
function stoppedAt(error: unknown, stop: Stop): unknown {
  const { bank, added, start, end, total } = stop;
  // No credential to send with: nothing was sent, and there is nothing to count.
  if (added === 0 && !(error instanceof HttpError) && !(error instanceof TransportError)) return error;

  const moved = error instanceof HttpError ? movedBy(error, start) : (error as Error);
  const batch = span(start, end);
  const unsent = end < total ? ` ${span(end, total)} ${end + 1 === total ? 'was' : 'were'} not sent.` : '';
  const lines = [`${added} of ${total} questions were added to question bank ${bank}.`];
  if (mayHaveLanded(error)) {
    lines[0] += ` ${batch} may or may not have been.${unsent}`;
    lines.push(
      `Check questions_count in \`jinshuju exam bank get ${bank}\` before adding more: one sent twice is added twice.`
    );
  } else {
    lines[0] += ` ${batch} ${end - start === 1 ? 'was refused.' : 'were refused as a whole, and none of them went in.'}${unsent}`;
    if (added > 0) {
      lines.push(`Next time add only ${span(start, total).toLowerCase()}: one sent twice is added twice.`);
    }
  }
  lines.push(...moved.message.split('\n').map((line) => `  ${line.trimStart()}`));
  const cause =
    moved instanceof HttpError && isRecord(moved.body)
      ? new HttpError(moved.message, moved.status, { ...moved.body, created_count: added })
      : moved;
  return new Error(lines.join('\n'), { cause });
}

/** Questions by their place in the list, from 1: `Questions 501 to 1000`. */
function span(start: number, end: number): string {
  return end - start === 1 ? `Question ${end}` : `Questions ${start + 1} to ${end}`;
}

/**
 * Whether a request that failed may have been carried out all the same: there
 * was no answer, or none that says. A 503 says "not now", so it was not.
 */
function mayHaveLanded(error: unknown): boolean {
  if (error instanceof TransportError) return true;
  return error instanceof HttpError && error.status !== 503 && (error.status >= 500 || error.status < 400);
}

/**
 * A refusal with the positions it names moved to where the request started in
 * the list. The API counts from 1 at the head of a reason (`第 3 题：…`), and
 * from 0 in the pointers of a body it could not take (`/questions/2/label`).
 * Only those are touched: what a reason quotes of a question is the caller's.
 */
function movedBy(error: HttpError, by: number): HttpError {
  if (by === 0 || !isRecord(error.body) || !Array.isArray(error.body.errors)) return error;
  const head = (text: string) => text.replace(/^第 (\d+) 题/, (_, at: string) => `第 ${Number(at) + by} 题`);
  const pointer = (text: string) => text.replace(/(?<=\/questions\/)\d+/g, (at) => String(Number(at) + by));
  const inPlace = (value: unknown) => (typeof value === 'string' ? pointer(value) : value);

  const body: Record<string, unknown> = { ...error.body };
  let description = body.error_description;
  let from = 0;
  body.errors = error.body.errors.map((item: unknown) => {
    const now =
      typeof item === 'string'
        ? head(item)
        : isRecord(item)
          ? {
              ...item,
              message: inPlace(item.message),
              ...(Array.isArray(item.pointers) ? { pointers: item.pointers.map(inPlace) } : {})
            }
          : item;
    // The description repeats the first of the reasons word for word, so each is moved where it stands there.
    const [was, is] = [item, now].map((each) => (isRecord(each) ? each.message : each));
    if (typeof description === 'string' && typeof was === 'string' && typeof is === 'string') {
      const at = description.indexOf(was, from);
      if (at >= 0) {
        description = description.slice(0, at) + is + description.slice(at + was.length);
        from = at + is.length;
      }
    }
    return now;
  });
  if (description !== undefined) body.error_description = description;
  return new HttpError(reasonsOf(body) ?? error.message, error.status, body);
}

/** What only a set of an exercise has: the day it counts for, the round, and whether it retries wrong answers. */
const PRACTICE_COLUMNS = ['practised_on', 'round', 'wrong_only'];

/** What a row of `answer-paper list` shows, in this order, on a terminal of any width. */
const ANSWER_PAPER_COLUMNS = [
  'token',
  'name',
  'number',
  'attempt',
  'state',
  'score',
  'passed',
  'submitted_at',
  ...PRACTICE_COLUMNS
];

/** The listing to ask for: the answer papers of an exam or of an exercise, whichever is named. */
function answerPapersOf(input: CommandInput) {
  const { exam, exercise } = input.options as { exam?: string; exercise?: string };
  if (exam && exercise) throw new UsageError('--exam and --exercise are mutually exclusive');
  const query = { state: input.options.state as string | undefined, ...paging(input) };
  if (exam) return call('listExamAnswerPapers', { path: { examination_token: exam }, query });
  if (exercise) return call('listExerciseAnswerPapers', { path: { exercise_token: exercise }, query });
  throw new UsageError('one of --exam <exam> or --exercise <exercise> is required');
}

/**
 * An answer paper as a person scans it: who, which attempt, and how it went.
 * The score is out of the total, and stays empty while there is none: 0 is a
 * score, and so is `false` an answer to whether it passed.
 */
function answerPapersForReading(body: unknown): unknown {
  return rowsForReading(body, (row) => {
    const examinee = isRecord(row.examinee) ? row.examinee : {};
    return {
      token: row.token,
      name: examinee.name,
      number: examinee.number,
      attempt: row.attempt,
      state: row.state,
      score: typeof row.score === 'number' ? `${row.score}/${row.total_score}` : row.score,
      passed: row.passed,
      submitted_at: row.submitted_at,
      ...Object.fromEntries(PRACTICE_COLUMNS.filter((key) => key in row).map((key) => [key, row[key]]))
    };
  });
}

/** One answer paper with each answer on a line: `A, C`, or a blank's accepted answers as `119 / 一一九, 120`. */
function answerPaperForReading(body: unknown): unknown {
  if (!isRecord(body) || !Array.isArray(body.answers)) return body;
  const onOneLine = (value: unknown) =>
    Array.isArray(value) ? value.map((each) => (Array.isArray(each) ? each.join(' / ') : each)).join(', ') : value;
  const answers = body.answers.map((item: unknown) =>
    isRecord(item) ? { ...item, correct_answer: onOneLine(item.correct_answer), answer: onOneLine(item.answer) } : item
  );
  return { ...body, answers };
}

export const EXAM: readonly Command[] = [
  {
    path: ['exam', 'bank', 'list'],
    summary: 'List question banks, the most recently changed first',
    options: [...PAGINATION_OPTIONS],
    request: (input) => call('listQuestionBanks', { query: paging(input) }),
    paginate: LISTING,
    examples: ['jinshuju exam bank list']
  },
  {
    path: ['exam', 'bank', 'get'],
    summary: 'Show a question bank and how many questions of each type it holds',
    args: [BANK_ARG],
    request: (input) => call('getQuestionBank', { path: { token: input.args.bank } }),
    examples: ['jinshuju exam bank get aB3dE5']
  },
  {
    path: ['exam', 'bank', 'create'],
    summary: 'Create an empty question bank',
    description: 'Answers its token, which `exam question add --bank` and the rules of an exam name it by.',
    args: [{ name: 'name', required: true, description: 'Question bank name' }],
    options: [DESCRIPTION_OPTION],
    request: (input) =>
      call('createQuestionBank', { body: given({ name: input.args.name, description: input.options.description }) }),
    examples: ['jinshuju exam bank create 消防题库 --description 2026年新员工培训']
  },
  {
    path: ['exam', 'bank', 'edit'],
    summary: 'Rename a question bank or change its description',
    description: 'Only what is named changes.',
    args: [BANK_ARG],
    options: [
      { name: '--name', type: 'string', placeholder: '<text>', description: 'Rename the question bank' },
      DESCRIPTION_OPTION
    ],
    request: (input) => {
      const body = given({ name: input.options.name, description: input.options.description });
      if (Object.keys(body).length === 0) throw new UsageError('Nothing to change: pass --name, --description or both');
      return call('updateQuestionBank', { path: { token: input.args.bank }, body });
    },
    examples: ['jinshuju exam bank edit aB3dE5 --name 消防题库（2026版）']
  },
  {
    path: ['exam', 'bank', 'delete'],
    summary: 'Delete a question bank and its questions',
    description:
      'Refused while an exam or an exercise still draws from it, and the refusal names them: change the banks ' +
      'they use or delete them first.',
    args: [BANK_ARG],
    options: [YES_OPTION],
    request: (input) => {
      confirmed(input, `Deleting question bank ${input.args.bank} and its questions`);
      return call('deleteQuestionBank', { path: { token: input.args.bank } });
    },
    examples: ['jinshuju exam bank delete aB3dE5 --yes']
  },
  {
    path: ['exam', 'question', 'list'],
    summary: 'List the questions of a bank with their answers, in the order they were added',
    description:
      'List the questions of a bank with their answers, in the order they were added. The choices of a question ' +
      'are under --output json; a table row has no room for them.',
    options: [
      BANK_OPTION,
      {
        name: '--type',
        type: 'string',
        choices: QUESTION_TYPES,
        placeholder: '<type>',
        description: `Only questions of this type${QUESTION_TYPES ? `: ${QUESTION_TYPES.join(', ')}` : ''}`
      },
      {
        name: '--level',
        type: 'string',
        choices: QUESTION_LEVELS,
        placeholder: '<level>',
        description: `Only questions of this difficulty${QUESTION_LEVELS ? `: ${QUESTION_LEVELS.join(', ')}` : ''}`
      },
      { name: '--tag', type: 'string', placeholder: '<tag>', description: 'Only questions with this tag' },
      ...PAGINATION_OPTIONS
    ],
    request: (input) =>
      call('listQuestions', {
        path: { question_bank_token: requiredOption(input, 'bank') },
        query: {
          type: input.options.type as string | undefined,
          level: input.options.level as string | undefined,
          tag: input.options.tag as string | undefined,
          ...paging(input)
        }
      }),
    paginate: LISTING,
    examples: ['jinshuju exam question list --bank aB3dE5 --type single_choice --level easy --tag 消防']
  },
  {
    path: ['exam', 'question', 'add'],
    body: { cases: [{ target: { operation: 'createQuestions', at: 'questions[]' } }] },
    summary: 'Add questions to a question bank',
    description:
      `Takes any number of questions and sends them in order, ${BATCH} to a request. Every question is checked ` +
      'against the openapi.yaml this CLI shipped with first, and one that does not pass keeps all of them from ' +
      'being sent; --as-is skips that check. A request is added whole or not at all: when the API refuses one, ' +
      'the ones after it are not sent, and the error says how many questions went in before it and names each ' +
      'wrong one by its position in the whole list, from 1. Adding the same questions again adds them twice. ' +
      'Answers with how many were added and how many of each type the bank now holds.',
    options: [BANK_OPTION, JSON_OPTION],
    payload: QUESTIONS_PAYLOAD,
    run: async (input, client) => {
      const bank = requiredOption(input, 'bank');
      const questions = questionsIn(input);
      if (!input.options.as_is) checkList('createQuestions', 'questions', questions, 'question');
      return addQuestions(client, bank, questions);
    },
    examples: [
      'jinshuju exam question add --bank aB3dE5 --json \'[{"type":"true_or_false","label":"电气火灾可以用水扑灭。","correct_answer":false}]\'',
      'jinshuju exam question add --bank aB3dE5 --json @questions.json'
    ]
  },
  {
    path: ['exam', 'question', 'edit'],
    body: { cases: [{ target: { operation: 'updateQuestion' } }] },
    summary: 'Edit a question',
    description:
      'Only the keys sent change; choices and tags are replaced as a whole. To change a question’s type, delete ' +
      'it and add a new one.',
    args: [QUESTION_ARG],
    options: [JSON_OPTION],
    request: (input) => call('updateQuestion', { path: { id: input.args['question-id'] }, body: payload(input) }),
    examples: ['jinshuju exam question edit 6729f1c2a1b2c3d4e5f60718 --json \'{"correct_answer":"B","level":"hard"}\'']
  },
  {
    path: ['exam', 'question', 'delete'],
    summary: 'Delete a question',
    description:
      'An exam that needs the question then has too few to draw, and examinees cannot start it: check ' +
      'available_count on its rules with `exam get`.',
    args: [QUESTION_ARG],
    options: [YES_OPTION],
    request: (input) => {
      confirmed(input, `Deleting question ${input.args['question-id']}`);
      return call('deleteQuestion', { path: { id: input.args['question-id'] } });
    },
    examples: ['jinshuju exam question delete 6729f1c2a1b2c3d4e5f60718 --yes']
  },
  {
    path: ['exam', 'list'],
    summary: 'List exams, the most recently changed first',
    options: [...PAGINATION_OPTIONS],
    request: (input) => call('listExaminations', { query: paging(input) }),
    paginate: LISTING,
    examples: ['jinshuju exam list']
  },
  {
    path: ['exam', 'get'],
    summary: 'Show an exam: its settings, the rules of its paper and the total score',
    description:
      'available_count on a rule is how many questions it can draw from now; fewer than its count means ' +
      'examinees cannot start until questions are added or the rule is changed.',
    args: [EXAM_ARG],
    request: (input) => call('getExamination', { path: { token: input.args.exam } }),
    examples: ['jinshuju exam get Ex4mT7']
  },
  {
    path: ['exam', 'create'],
    body: { cases: [{ target: { operation: 'createExamination' } }] },
    summary: 'Create an exam and its paper',
    description:
      'Each examinee’s questions are drawn when they start, by the rules of the paper: a random rule draws count ' +
      'questions from a bank, narrowed by question_type, level and tag; a fixed rule gives everyone the ' +
      'questions it names. No question comes up twice in a paper, so rules that overlap need enough questions between them.',
    options: [JSON_OPTION],
    payload: EXAM_PAYLOAD,
    request: (input) => call('createExamination', { body: payload(input) }),
    examples: [
      'jinshuju exam create --json \'{"name":"安全考试","time_limit_minutes":30,"result_visibility":"score",' +
        '"paper":{"rules":[{"type":"random","question_bank":"aB3dE5","question_type":"single_choice","count":20,"score":2}]}}\''
    ]
  },
  {
    path: ['exam', 'edit'],
    body: { cases: [{ target: { operation: 'updateExamination' } }] },
    summary: 'Edit an exam',
    description:
      'Only the keys sent change; null clears a time, a limit or the pass score. paper replaces all the rules, ' +
      'so send every rule to keep. A rule as `exam get` shows it does not go back as it is: leave out ' +
      'available_count, the keys that are null, and the count of a fixed rule.',
    args: [EXAM_ARG],
    options: [JSON_OPTION],
    request: (input) => call('updateExamination', { path: { token: input.args.exam }, body: payload(input) }),
    examples: ['jinshuju exam edit Ex4mT7 --json \'{"time_limit_minutes":45,"pass_score":null}\'']
  },
  {
    path: ['exam', 'delete'],
    summary: 'Delete an exam; its question banks stay',
    args: [EXAM_ARG],
    options: [YES_OPTION],
    request: (input) => {
      confirmed(input, `Deleting exam ${input.args.exam}`);
      return call('deleteExamination', { path: { token: input.args.exam } });
    },
    examples: ['jinshuju exam delete Ex4mT7 --yes']
  },
  {
    path: ['exam', 'exercise', 'list'],
    summary: 'List exercises, the most recently changed first',
    options: [...PAGINATION_OPTIONS],
    request: (input) => call('listExercises', { query: paging(input) }),
    paginate: LISTING,
    examples: ['jinshuju exam exercise list']
  },
  {
    path: ['exam', 'exercise', 'get'],
    summary: 'Show an exercise: its settings, its question banks and how many questions they hold',
    description: 'questions_count is how many questions its question banks hold now; one round goes through them all.',
    args: [EXERCISE_ARG],
    request: (input) => call('getExercise', { path: { token: input.args.exercise } }),
    examples: ['jinshuju exam exercise get Lx5vB8']
  },
  {
    path: ['exam', 'exercise', 'create'],
    body: { cases: [{ target: { operation: 'createExercise' } }] },
    summary: 'Create an exercise that has people practise question banks set by set',
    description:
      'No question comes up twice for an examinee until all have come up; then another round starts. A set has ' +
      'questions_per_set questions, and the last of a round what is left. sets_per_day is how many sets an ' +
      'examinee may start a day, by Beijing time; left out, there is no limit. question_order is sequential, ' +
      'as the questions stand in the banks, one bank after another (the default), or random. Each question is worth 1.',
    options: [JSON_OPTION],
    payload: EXERCISE_PAYLOAD,
    request: (input) => call('createExercise', { body: payload(input) }),
    examples: [
      'jinshuju exam exercise create --json \'{"name":"每日消防练习","question_banks":["aB3dE5"],' +
        '"questions_per_set":10,"sets_per_day":1,"question_order":"sequential"}\''
    ]
  },
  {
    path: ['exam', 'exercise', 'edit'],
    body: { cases: [{ target: { operation: 'updateExercise' } }] },
    summary: 'Edit an exercise',
    description:
      'Only the keys sent change. question_banks replaces them all, so send every bank to keep; sets_per_day ' +
      'null takes the limit off. A set already started keeps its questions.',
    args: [EXERCISE_ARG],
    options: [JSON_OPTION],
    request: (input) => call('updateExercise', { path: { token: input.args.exercise }, body: payload(input) }),
    examples: [
      'jinshuju exam exercise edit Lx5vB8 --json \'{"question_banks":["aB3dE5","cD4fG6"],"sets_per_day":null}\''
    ]
  },
  {
    path: ['exam', 'exercise', 'delete'],
    summary: 'Delete an exercise; its question banks stay',
    args: [EXERCISE_ARG],
    options: [YES_OPTION],
    request: (input) => {
      confirmed(input, `Deleting exercise ${input.args.exercise}`);
      return call('deleteExercise', { path: { token: input.args.exercise } });
    },
    examples: ['jinshuju exam exercise delete Lx5vB8 --yes']
  },
  {
    path: ['exam', 'answer-paper', 'list'],
    summary: 'List the answer papers of an exam or an exercise: who, which attempt, and how they scored',
    description:
      'Takes --exam or --exercise, one of them. One row per attempt at the exam, or per set of the exercise, ' +
      'the most recently started first. The name and number are as the examinee filled them in. score leaves ' +
      'out short answers, which are not marked. score and passed are empty until the paper is handed in; ' +
      'passed stays empty for an exercise, when the exam has no pass score, or when the paper has short answers ' +
      '(needs_marking under --output json). A set of an exercise also has practised_on, the day it counts for; ' +
      'round, which pass through all the questions; and wrong_only, true when it retries the questions ' +
      'answered wrong, which counts neither as a set of the day nor for the round.',
    options: [
      {
        name: '--exam',
        type: 'string',
        placeholder: '<exam>',
        description: 'Exam token, from `jinshuju exam list`; or name an exercise'
      },
      {
        name: '--exercise',
        type: 'string',
        placeholder: '<exercise>',
        description: 'Exercise token, from `jinshuju exam exercise list`'
      },
      {
        name: '--state',
        type: 'string',
        choices: ANSWER_PAPER_STATES,
        placeholder: '<state>',
        description: `Only answer papers in this state${ANSWER_PAPER_STATES ? `: ${ANSWER_PAPER_STATES.join(', ')}` : ''}`
      },
      ...PAGINATION_OPTIONS
    ],
    request: answerPapersOf,
    paginate: LISTING,
    render: answerPapersForReading,
    text: { columns: ANSWER_PAPER_COLUMNS },
    examples: [
      'jinshuju exam answer-paper list --exam Ex4mT7 --state submitted',
      'jinshuju exam answer-paper list --exercise Lx5vB8'
    ]
  },
  {
    path: ['exam', 'answer-paper', 'get'],
    summary: 'Show an answer paper: each question it drew, the answer given, the correct one and the score',
    description:
      'Takes an answer paper of an exam or of an exercise alike. The questions are as they were when drawn, ' +
      'whatever has changed in the bank since. answer is empty for a question left blank, and score for one ' +
      'that is not marked: a short answer, or any before the paper is handed in.',
    args: [ANSWER_PAPER_ARG],
    request: (input) => call('getExamAnswerPaper', { path: { token: input.args['answer-paper'] } }),
    render: answerPaperForReading,
    // A question's choices are what its answer, a key, refers to; without any, the table keeps what was asked for.
    text: { essentialLists: ['choices'], columns: ['label', 'type', 'answer', 'correct_answer', 'score', 'max_score'] },
    examples: ['jinshuju exam answer-paper get Ap3kR7xQ2m']
  }
];
