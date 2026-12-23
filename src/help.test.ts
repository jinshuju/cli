import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { runCli } from './cli.js';
import { COMMANDS } from './commands/index.js';
import { bodyKeys } from './spec.js';
import { styleFor } from './style.js';
import { VERSION } from './version.js';

// Help is rendered from the command table, so every command in it is covered
// by walking the table rather than by a list kept in step by hand.
/** Command help and root help never ask the network; only `--help <key>` does. */
const fetched: string[] = [];
const watching = (async (url: string | URL) => {
  fetched.push(String(url));
  throw new Error('help asked the network');
}) as typeof fetch;

for (const command of COMMANDS) {
  test(`${command.path.join(' ')} --help describes its arguments and flags`, async () => {
    const result = await runCli([...command.path, '--help'], { fetch: watching });
    assert.deepEqual(fetched, [], `${command.path.join(' ')} --help asked the network`);
    assert.equal(result.exitCode, 0);
    assert.match(result.stdout, new RegExp(`Usage: jinshuju ${command.path.join(' ')}`));
    assert.match(result.stdout, /Global Options:/);
    if (command.options?.length) assert.match(result.stdout, /\nFlags:\n/);
    for (const argument of command.args ?? []) {
      assert.match(result.stdout, new RegExp(argument.name), `<${argument.name}> is missing from the help`);
    }
    for (const option of command.options ?? []) {
      assert.ok(result.stdout.includes(option.name), `${option.name} is missing from the help`);
    }
  });
}

// A command's own flags and the ones every command takes are two lists, so
// the reader can tell what is particular to this command at a glance.
test('a command lists its own flags apart from the global ones', async () => {
  const { stdout } = await runCli(['entry', 'list', '--help']);
  const [own, rest] = stdout.split('Global Options:') as [string, string];
  const global = rest.split('\n\n')[0] as string;
  assert.match(own, /\nFlags:\n[\s\S]*--form <token>/);
  assert.doesNotMatch(own, /--output/);
  assert.match(global, /--output <format>/);
  assert.doesNotMatch(global, /--form/);
});

test('every help opens with the version, piped or not', async () => {
  for (const args of [[], ['--help'], ['entry', '--help'], ['entry', 'list', '--help']]) {
    const { stdout } = await runCli(args, { fetch: watching });
    assert.deepEqual(fetched, [], `jinshuju ${args.join(' ')} asked the network`);
    assert.ok(
      stdout.startsWith(`jinshuju v${VERSION}\n\n`),
      `jinshuju ${args.join(' ')} does not open with the version`
    );
  }
});

test('help is coloured only for a terminal', async () => {
  const piped = await runCli(['entry', 'list', '--help']);
  assert.ok(!piped.stdout.includes('\x1b'));
  const terminal = await runCli(['entry', 'list', '--help'], { terminal: { stdout: styleFor({ isTTY: true }, {}) } });
  assert.ok(terminal.stdout.includes('\x1b[38;5;209mGlobal Options:\x1b[39m'));
  const stripped = terminal.stdout
    .replaceAll('\x1b[38;5;209m', '')
    .replaceAll('\x1b[90m', '')
    .replaceAll('\x1b[39m', '');
  assert.equal(stripped, piped.stdout);
});

// A text error at a terminal says which version failed. Through a pipe, or as
// JSON, the error is exactly what it was, so nothing that parses it breaks.
test('an error opens with the version only at a terminal, and only as text', async () => {
  const terminal = { stderr: styleFor({ isTTY: true }, { NO_COLOR: '1' }) };
  const shown = await runCli(['entry', 'list', '--nope'], { terminal });
  assert.ok(shown.stderr.startsWith(`jinshuju v${VERSION}\n\nError: `), shown.stderr);
  const unknownShown = await runCli(['entry', 'lsit'], { terminal });
  assert.ok(unknownShown.stderr.startsWith(`jinshuju v${VERSION}\n\nUnknown command`), unknownShown.stderr);

  const piped = await runCli(['entry', 'list', '--nope']);
  assert.ok(piped.stderr.startsWith('Error: '), piped.stderr);
  const json = await runCli(['entry', 'list', '--nope', '--output', 'json'], { terminal });
  assert.doesNotThrow(() => JSON.parse(json.stderr));
});

// The root help lists resources, not every verb: one level, as the design says.
test('root help lists the resources', async () => {
  const result = await runCli([]);
  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /Usage: jinshuju <resource> <verb>/);
  for (const resource of ['auth', 'form', 'table', 'view', 'entry', 'config']) {
    assert.match(result.stdout, new RegExp(`\\n  ${resource}\\s`), `${resource} is missing from the root help`);
  }
});

// A value in a shape its field cannot read is dropped with the write still
// answering success, so the commands that write one have to say where each
// type's shape is described, and that the entry is worth reading back.
test('the commands that write entry values say where each type is described', async () => {
  for (const verb of ['create', 'update']) {
    const result = await runCli(['entry', verb, '--help']);
    assert.match(result.stdout, /field types <Type>/, `entry ${verb} does not point at field types`);
    assert.match(result.stdout, /read .*back/i, `entry ${verb} does not say to read the entry back`);
  }
  const types = await runCli(['field', 'types', '--help']);
  assert.match(types.stdout, /`value`/);
});

test('a resource lists its own verbs', async () => {
  const result = await runCli(['entry', '--help']);
  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /entry list/);
  assert.match(result.stdout, /entry get/);
});

/**
 * `Usage:` alone is what the root listing says too, so asserting it let the
 * local commands quietly lose their help: every one of them answered with the
 * root listing and the test stayed green. Each is now checked for its own
 * usage line and for a flag or argument only it has.
 */
const LOCAL_HELP: [string[], RegExp][] = [
  [['auth', 'login'], /--no-open/],
  [['auth', 'status'], /--verify/],
  [['auth', 'refresh'], /--auth-host/],
  [['auth', 'logout'], /--client-id/],
  [['config', 'get'], /auth login. stores them/],
  [['config', 'set'], /<key> <value>/],
  [['config', 'unset'], /config unset host/]
];

for (const [path, own] of LOCAL_HELP) {
  test(`${path.join(' ')} documents itself, not the root listing`, async () => {
    const result = await runCli([...path, '--help']);
    assert.equal(result.exitCode, 0);
    assert.match(result.stdout, new RegExp(`Usage: jinshuju ${path.join(' ')}`));
    assert.match(result.stdout, own);
    assert.doesNotMatch(result.stdout, /Run `jinshuju <resource> --help`/);
  });
}

// The path has to be one npm keeps. It rewrites the manifest when publishing —
// `npm pack` does not — and a leading `./` was dropped along with the whole
// entry, which would have published a command line tool with no commands. The
// packed tarball still worked, so nothing before the registry noticed.
test('package bin points to the executable wrapper, in the form npm publishes', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

  for (const [name, target] of Object.entries(pkg.bin as Record<string, string>)) {
    assert.equal(target, 'dist/cli-bin.js', `bin.${name} does not point at the wrapper`);
    assert.doesNotMatch(target, /^\.\//, `bin.${name} starts with ./, which npm drops when publishing`);
  }
});

// A flag named `<json>` says nothing about what goes in it. Every command that
// declares a payload has to show it, and show the way to what the fields take —
// the part of the shape no example can carry: the field types, for a routine's
// conditions the values a condition on each field takes, for a lucky wheel the
// fields of the form its winners are found by, or for an exam, which has no
// fields, the question banks and questions it names.
for (const command of COMMANDS.filter((entry) => entry.payload?.length)) {
  test(`${command.path.join(' ')} --help shows the payload it expects`, async () => {
    const result = await runCli([...command.path, '--help']);

    assert.match(result.stdout, /Payload:/);
    assert.match(result.stdout, /jinshuju (field (types|filterable|list)|exam (bank|question) list)/);
  });
}

// Help that explained only the close rules and wording read as all setting
// takes, and agents told users a confirmation code or hidden field numbers
// could not be set from the command line.
test('form create --help names every key setting takes, the ones it never explains included', async () => {
  const { stdout } = await runCli(['form', 'create', '--help']);
  const named = stdout.replace(/\s+/g, ' ');

  for (const key of bodyKeys('createForm', 'setting') ?? []) {
    assert.match(named, new RegExp(`[ :]${key}[,.]`), `setting.${key} is missing from the help`);
  }
  assert.match(named, / show_field_number,/);
  assert.match(named, / gen_code_enabled,/);
});

test('a command that takes no payload shows no payload section', async () => {
  const result = await runCli(['form', 'list', '--help']);

  assert.doesNotMatch(result.stdout, /Payload:/);
});

// A payload example is prose as far as the compiler is concerned: nothing runs
// it, so a broken one ships. The example shipped with `label` on a choice, which
// the API refuses — the key is `name`. Parsing it back is the cheapest guard
// that it is at least still a well-formed payload.
for (const command of COMMANDS.filter((entry) => entry.payload?.length)) {
  test(`${command.path.join(' ')} shows a payload example that is valid JSON`, () => {
    const json = command.payload!.slice(0, command.payload!.indexOf('')).join('\n');
    const parsed = JSON.parse(json) as Record<string, unknown>;

    for (const field of (parsed.fields as Record<string, unknown>[] | undefined) ?? [parsed]) {
      for (const choice of (field.choices as Record<string, unknown>[] | undefined) ?? []) {
        assert.ok(
          'name' in choice,
          `a choice is keyed ${JSON.stringify(Object.keys(choice))}, but the API reads "name"`
        );
      }
    }
  });
}

// `--version` is the one answer a caller cannot check against anything else, so
// it has to come from the file the release actually bumps. It was a constant,
// and 0.1.1 shipped reporting 0.1.0.
test('--version reports the version the package was published as', async () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
  const result = await runCli(['--version']);

  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout.trim(), pkg.version);
});

test('a command that takes JSON lists its top-level keys in help, and how to ask about one', async () => {
  const { stdout } = await runCli(['form', 'edit', '--help'], { fetch: watching });
  const payload = stdout.split('Payload:\n')[1] ?? '';
  assert.match(payload, /^  Keys: .*\bsetting\b.*\bevaluation_setting\b/m);
  assert.match(payload, /`jinshuju form edit --help <key>` describes one key/);
  const entry = await runCli(['entry', 'create', '--help'], { fetch: watching });
  assert.match(entry.stdout, /Keys: field api_codes/);
  assert.deepEqual(fetched, []);
});
