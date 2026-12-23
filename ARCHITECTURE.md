# Architecture

How `@jinshuju/cli` is put together, and the decisions behind it. The README
says what the CLI does; this says how, for whoever changes it next.

## Goals

- **Scriptable first.** The CLI is run by shell scripts and by agents at least
  as often as by a person at a prompt. Every answer is available as JSON, every
  failure has an exit code that says what kind it was, and nothing is ever
  written to stdout that is not the answer.
- **One request per command, made visible.** A command is data describing the
  request it makes. Help, argument checking and dispatch all read that data, so
  a command cannot be reachable without help and cannot accept a flag it never
  described.
- **No runtime dependencies.** Node 20's `fetch`, `FormData`, `node:test` and
  `node:http` are enough. The install is the package and nothing else. The one
  piece of someone else's code it runs, the `yaml` parser behind `--help <key>`,
  is copied into `dist/vendor/yaml` at build time from its browser build; `yaml`
  stays a devDependency and nothing is installed beside the package.
- **The server owns its vocabulary.** Field types, scenes, operators and
  aggregation functions are the API's to define and to refuse. The CLI checks
  shapes and passes words through; the words its own flags offer are read from
  the openapi.yaml the API publishes, never kept by hand.
- **openapi.yaml says what a request may carry.** Which commands exist is the
  CLI's decision; which operation sits at which path, which parameters it has
  and what values they take is the spec's, read from a table generated from it
  rather than written down a second time.

## Module map

```
spec/openapi.yaml   the published API v1 spec, verbatim; spec-sync keeps it current
spec/fetched-on     the day it was fetched, which a refusal made against it names
scripts/
  fetch-spec.mjs    downloads it
  generate.mjs      spec/openapi.yaml -> src/generated/operations.ts; the one place that reads OpenAPI
  spec-diff.mjs     what changed between two copies, for the spec-sync pull request
  bundle.mjs        after tsc: the yaml browser build into dist/vendor/yaml, and
                    spec/openapi.yaml as dist/spec/openapi.json, descriptions kept (built, never committed)

src/
  cli-bin.ts        #!/usr/bin/env node — runs runCli, writes the result, sets the exit code
  cli.ts            runCli: find the command, split the line, dispatch; the --all paging loop
  args.ts           the command line taken apart: words, flags, values coerced by option type
  commands/
    index.ts        COMMANDS, RESOURCES, findCommand
    types.ts        Command, CommandInput, ArgSpec, Pagination — the shape of the table
    shared.ts       what more than one resource builds requests from: paths, filters, paging
    upload.ts       a file on disk as a multipart request
    account.ts folder.ts form.ts table.ts field.ts view.ts entry.ts comment.ts opensearch.ts
    routine.ts trade.ts sms.ts notification.ts artifact.ts exam.ts
                    one table of commands per resource
    local.ts        the auth and config commands, in the table so they have help
  local.ts          runs the auth and config commands (they never reach the API)
  options.ts        the shared option grammar, and the parsers for --filter, --sort, --metric
  spec.ts           call(): an operation as a request, path and query checked against the spec;
                    the values a flag takes; the top-level keys of a command's payload
  spec-live.ts      the openapi.yaml the API serves, for --help <key> only: fetched with its ETag,
                    cached beside the config file, falling back to dist/spec/openapi.json
  help/
    walk.ts         a whole OpenAPI document: $ref and allOf followed, a key looked for in every branch
    locate.ts       the key a path names, from where the command puts its JSON
    describe.ts     what is said of it: type, values, limits, branches, one level of keys
    rules.ts        the descriptions around it that bear on it: its schema's, the operation's
    render.ts       the answer as text or JSON, 16KB at most
    parameter-help.ts
                    --help <key>: which word is the key, which operation the flags pick, which spec answers
  schema.ts         a value held to a schema of the generated table: what is wrong, and how surely
  preflight.ts      the one look at a body before it is sent; refuses what no newer spec could take
  testing/
    conformance.ts  the tests' check of a request against the spec; not shipped, like the rest here
    cli.ts          runCli with a config of its own and no network; an example split as a shell would
    spec-server.ts  the API serving its openapi.yaml, and the clock its cache is kept by
    spec-oracle.ts  a second reading of an OpenAPI document, to hold --help <key> to
  generated/
    operations.ts   every operation and the request-side schemas, generated; never edited by hand
  payload.ts        the shape check on a form or table payload
  http.ts           JinshujuHttpClient: auth header, deadline, retry, query serialization
  auth.ts           OAuth with PKCE on a loopback port, or a device code; refresh; revoke
  config.ts         ~/.jinshuju/config.json and the env, with precedence and provenance
  errors.ts         the error classes and classify(): kind and exit code
  result.ts         CliResult, CliRuntime, and how a failure is written out
  render.ts         text, json and jsonl; the table layout and CJK-aware widths
  progress.ts       one overwritten line on stderr, only when stderr is a terminal
  style.ts          the logo orange for help headings, only for a terminal, and never under NO_COLOR
  values.ts         isRecord, isScalar, editDistance
  version.ts        VERSION, read from package.json
```

Dependencies point downward: `cli.ts` knows everything, `help/parameter-help.ts`
knows `args`, `config`, `spec-live` and the rest of `help/`, which goes from
`locate.ts` through `rules.ts` and `describe.ts` to `walk.ts`, and knows only
`errors`, `values` and `spec`'s operations outside it; `spec-live.ts` knows the generated table's
date and `config`'s way of writing a file, and nothing of the client;
`commands/` knows `options`, `spec`, `http` and `render` types, `preflight.ts` knows `schema`,
`spec` and `errors`, `spec.ts` and `schema.ts` know the generated table,
`errors` and `values`, `http.ts` knows `config`, `auth` and `errors`, and
`errors.ts`, `values.ts`, `version.ts` know nothing.

## A request, end to end

1. `cli-bin.ts` calls `runCli(argv, { stdout })` and writes back whatever it
   answers. `runCli` never throws and never writes; it returns
   `{ exitCode, stdout, stderr }`. That is what makes the whole CLI testable by
   calling one function.
2. `runCli` finds the command from the leading words (`args.leadingWords`,
   `commands.findCommand`), then splits the line knowing which flags take a
   value (`args.splitArgs`). The order matters: only the command says whether
   `--yes 12` is a flag and an argument or a flag with a value.
3. Flags are bound to the command's option specs (`args.bindOptions`): an
   unknown flag is refused by name, a value is coerced by its declared type,
   and `--json` reads inline JSON, `@file` or `-` for stdin right there.
4. `auth` and `config` go to `local.ts`. Everything else goes to `runRemote`,
   which builds the `HttpClient` from config and either calls the command's
   `run` or sends its `request`. Either way the request was made by
   `spec.call`, which refuses a parameter or a value the spec would, and
   leaves through `preflight.checked`, which looks once at a body on its way
   to the client and refuses the few things no newer spec could take.
5. `JinshujuHttpClient.request` adds the credential, a `User-Agent`, the API
   version (`Jinshuju-Version`) and a deadline, serializes the query, and
   sends. A 401 on a stored OAuth session
   refreshes the token and tries once more. A retryable status is tried again
   after backing off. A failure becomes an `HttpError` carrying the status and
   body, or a `TransportError` if there was no response at all.
6. The payload is narrowed by `select`, reshaped for reading by `render`, and
   formatted as text, `json` or `jsonl` (`render.format`). With `--all` the
   pages are read in a loop; under `jsonl` each page is written as it arrives
   through the runtime's `stdout` writer and nothing is held.
7. Any error reaching `runCli` is sorted by `errors.classify` into a kind and
   exit code, and written to stderr as a line of text or, under `json` and
   `jsonl`, as `{ "error": { kind, message, status, body } }`.

## The command table

A `Command` is data, not a class:

| field                                           | meaning                                                                                                                                     |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `path`                                          | the words that select it: `['entry', 'list']`                                                                                               |
| `summary`, `description`, `examples`, `payload` | what help shows; nothing else is                                                                                                            |
| `body`                                          | where `--json` / `--batch` goes, by the flags given: the operation, and `at` inside it, `--help <key>` reads                                |
| `args`, `options`                               | what it accepts; anything not listed is refused                                                                                             |
| `request(input)`                                | the one request the command is, for the commands that are one, made with `call`                                                             |
| `run(input, client)`                            | for the commands that are more than one request, or must decide how many; returns what to print                                             |
| `paginate`                                      | which keys hold the rows and the cursor, so `--all` can follow it                                                                           |
| `select`, `render`                              | narrow the payload; reshape it for text only                                                                                                |
| `row`                                           | reshape each row of a listing, on every page `--all` reads as on one page                                                                   |
| `text`                                          | hints the text renderer cannot read off the payload: the listing key, the lists worth breaking a table for, the columns no row goes without |

A command has one of `request` and `run`, never both. `run` exists for form
create with an evaluation settings block (two requests, and the second may be
refused after the first landed), for uploads that produce an id the real
request needs, for `entry import --wait`, and for the field writes that read
first: `field remove` and `field update` with choices ask whether what they
would remove holds answers, and `field update` reads the choices it is
replacing. Each of those says in its error
exactly what did and did not happen, because "nothing happened" would invite
the caller to do it again.

The command files decide **what** is sent; nothing in them decides **how**.
Paths and the spelling of a parameter are the spec's, through `call`; query
strings, credentials, timeouts, retries and error shapes are the client's,
which is why `HttpRequest.query` is values and not a string.

## The spec

`spec/openapi.yaml` is the published spec, copied verbatim. `npm run generate`
reads it with `scripts/generate.mjs` and writes `src/generated/operations.ts`:
every operation's method, path, parameters and request body, and the named
schemas those refer to, cut down to their constraints. Descriptions, examples
and responses stay behind. The output is committed so a spec change reaches
review as a change to what the CLI may send, and CI regenerates it to prove the
two agree. A schema keyword the generator does not know stops it rather than
being dropped: the tests hold requests to what it keeps, and a dropped keyword
would let one through that the spec refuses.

A command names an operation, never a path: `call('listEntries', { path,
query, body })`. A form and a table are two operations in the spec and one
command here, and `onContainer` picks between them by `--form` or `--table`.
`call` checks path and query against the operation before anything is sent —
a parameter it does not have, a required one left out, a value not of its
type — and spells a list the way the parameter says it goes on the wire. The flags
that offer a fixed set of values take them from the spec too, through
`choices` and `bodyChoices`, so a value the API learns reaches the CLI with the
next sync instead of being refused by a copy.

A query parameter can carry a document rather than a value: `filters`, `sort`,
`metrics`, `dimensions` and `checks` are the JSON text of an array, in one
query value. The spec declares those with `content: application/json` and the
array's schema in place of `schema`; the generator keeps the schema and names
the media type; and `call` sends the text as one value — never repeated as
`filters[]=`, which is how a list goes — and as given, the way a body goes, for
the same reason. The lists inside such a document are the spec's too:
`choices('listEntries', 'filters[].operator')` walks into it the way
`bodyChoices` walks a body, and is what the `--filter` help lists.

A body goes as given, after one look. API v1 validates every request against
the openapi.yaml it runs — the only copy never out of date — and its 400
already says, by pointer, what is wrong. A full check here would save that
round trip, but an installed CLI keeps the spec it shipped with until someone
upgrades it, and from then on it would refuse each field type, key and value
the API learns: an old client is always stricter than the API it talks to. So
`preflight.ts` refuses only what no newer spec could have made right — a
required key missing, a value of the wrong type, `null` where nothing may be
null — and sends the rest, a key or a value this copy does not list included,
for the API to judge. `schema.ts` says of each issue how surely its rule applied: a value
that may be one of several shapes is told about the closest, and that is a
guess, never refused on; a discriminator's branch is the value's own choice,
and is held to. What the CLI's callers were refused for was mostly of the
refused kind, and a field of a right type was being told about the wrong
shapes besides. A rule the API keeps outside its schema is refused here only
when it reads off the payload alone: whether a field update may carry
`choices` turns on what the field is now, and is the server's to say.
`--as-is` sends a body anyway, and a refusal names the day `spec/fetched-on`
records, so a copy that has fallen behind can be told from a payload that is
wrong. A command that makes two requests asks the same look about its second
before its first has written, through the client's `check`.

A list sent in parts is held to more. `exam question add` splits its questions
into requests of 500, each added whole or not at all, so one the API refuses in
the third leaves the first two written. `preflight.checkList` therefore holds
every question to all the spec says of it before the first is sent, a key or a
value this copy does not list included, and to the two rules the spec states
only in words: which types take `choices`, and what `correct_answer` is for each.
`--as-is` skips it. What still comes back refused is told for the whole list:
the positions in the API's reasons are moved to it, in `body` too.

Path and query
are different. They come from the CLI's own flags, a new parameter needs a
new release anyway, and they are held only to their type, never to a range or
a list that may grow.

The tests hold every request the command tests send, and every example in the
help, to the spec — the body and the documents the query carries included —
with `src/testing/conformance.ts`, which ships with nothing. That is where a body the CLI puts together itself is
checked, and how a `form edit` example sending a settings key the API
has no use for was found.

When the spec changes under the CLI, the failure is loud: an operation the CLI
calls that was removed or renamed no longer typechecks, and a value the CLI
sends that is no longer taken fails a test.

`.github/workflows/spec-sync.yml` fetches the published spec every day. When it
differs, it regenerates, runs `check` and `test` against it, and opens a pull
request on `chore/sync-openapi` listing the operations and schemas that moved
and which of them the CLI calls. Its title comes from the same comparison, and
follows what the CLI does with the spec at run time: a change to the method,
path or parameters of an operation it calls, or to a list of values a flag
reads, is a `feat` naming it, and releases. So is a request body of an
operation it calls, since `preflight.ts` holds a payload to it: a CLI left on
the old copy would refuse what the API now takes, and releasing is what
shortens that. An operation it does not call is a `chore`, and so is prose. `spec-diff`
reads the lookups off the source, which is why each names its operation and
field in literals. The pull request is opened even when the CLI no
longer passes, and says so: that is the case that needs a person.

The API version is the CLI's to choose, not the spec's. Every request carries
`Jinshuju-Version: 2026-11-12` (`API_VERSION` in `http.ts`), in which a form or
table reads its fields in the shape a field write takes: `field list` answers
what `field update` takes, and nothing is reshaped on either side. Without the
header the API answers in `2013-07-03`, which the published spec no longer
describes. A newer version changes what the commands read, so moving to one is
a change to the code that reads it, made by hand; a spec sync never moves it.

## Parameter help

`jinshuju <command> --help <key>` describes one key of what the command's
`--json` takes: its type, the values it takes, the description goldendata wrote
for it, the rules of the schema it belongs to, and the keys one level under it.
It reads them from the openapi.yaml the API serves, not from the generated
table, which keeps no descriptions.

- **The key** is the word right after `--help`, when that comes after the words
  naming the command (`args.leadingWordIndexes`). `form edit Kp7mQ2 --help` is
  still the command help and `--help entry list` still the help of entry list;
  `form edit --help Kp7mQ2` reads Kp7mQ2 as a key, and the error says which
  command was probably meant. `.` is the payload as a whole.
- **The operation** is the command's `body`: cases tried in order, the first
  whose flags are all on the line winning (`entry update --table x --replace`
  is `replaceTableEntry`), and `at` saying where in that operation's body the
  command puts what it was given (`field add` puts it in `fields.add[]`).
  `keys` names what the command takes out of the payload and sends elsewhere:
  `evaluation_setting` on `form create` and `form edit`. `pick` chooses by an
  argument where no flag can say (`fill-page submit`'s link: `/f`, `/v`, `/pf`); the
  request picks with the same function. `items` names the schemas of a list
  openapi.yaml leaves untyped (`fields` on `form create`), until the spec types
  it. The next step an answer gives repeats what picked the operation
  (`entry update --batch --help <key>`). A test holds every `body` to the command's flags and the generated table,
  and runs the examples to check the case each picks is the operation it sends
  to.
- **Keys the command fills**: a payload key named like one of the command's
  arguments (`field update <api-code>` writes `api_code`) or flags is marked
  `given_by`, and a required one says the argument gives it. One named
  otherwise (`--form` writes `form_token`) is in the body's `given`, by path. A
  test gives each flag in turn and holds the marks to what is sent.
- **The spec** is `spec-live.ts`'s: the API's own copy, asked for at the host
  the command would have sent to (path included, so jiri's proxy answers it)
  with whatever token is already there, never refreshed; at most once in five
  minutes, not again within a minute of a failure, 3 seconds at most, no
  redirect, 10MB at most. A 304 to the kept ETag keeps the cached copy. The
  cache is `cache/` beside the config file in effect, one per origin (jiri's
  hosts differ only by path); then `dist/spec/openapi.json`. There is no flag
  to skip the API: tests inject a `fetch` that fails (`CliRuntime.fetch`) and
  get the same fallback, each with a config of its own, since a failure is
  kept in `cache/` beside it. `--output json` always says which, as
  `source`: `live`, `cache` or `bundled@<date>`. Text says so only for a copy
  that may be out of date, in a line that needs no explaining: a cached one past
  its five minutes that the API could not be asked about again (`cached copy
last checked 2026-12-22 03:10 UTC`; `checked_at` in JSON, there only then), or
  the bundled one:
  `source: bundled copy from 2026-12-08 (the API's openapi.yaml was
unreachable; may be out of date)`. The cache is one file per origin: its
  `format`, the ETag, when it was checked or failed, and the document. A file
  that does not read, or is of a format this CLI does not know, is no cache.
- **A spec that moved on**: an operation is looked for by its id, then by the
  method and path the generated table has for it, whatever the path calls its
  parameters. When the API's own spec, or a cache of it, has neither, or the
  operation no longer has the `at` a command writes into, the command cannot
  work, so nothing is described: `not_found`, exit 4, with an error saying what
  is gone and that a newer CLI may support it. The bundled copy is not offered in
  its place, because a caller shown how to write a payload writes it. An
  operation missing from the bundled copy is a fault in the CLI, exit 1.
- **A key that is not there** exits 2. Looked up in a copy the API could not be
  asked about (bundled, or a cache past its time), the error says from when the
  copy is and that the key may have been added since.
- **The operation's own rules**, its summary and description, come whole for
  `.`, with the size of the list the command writes into (`entries[]: 1 to 200
items`); for a key, only the paragraphs that name it (`table edit` refuses
  `redirect_rules`).
- **The rules**, the description of the schema a key sits in, come whole for
  a top-level key or `.`. A nested key (`setting.fill_frequency`) gets only
  the entries of them (paragraphs, `- ` items) that name it as
  `` `fill_frequency` ``: the rest are about its siblings. When none does, a
  `parent rules:` line (`parent_rules` in JSON) gives the help that shows them
  all, the path one level up.
- **Branches** of a `oneOf` / `anyOf` are named by their schema when they are
  a `$ref`; one written out in place is summed up (`array of string`,
  `object: key1, key2, …`, `string [a | b]`) with the first sentence of its
  description, a union inside it listed one level down, its values all listed
  (`enum` in JSON). A key several shapes share (`choices` on a dozen field
  types) lists each distinct schema once, is required only when every shape
  has it and requires it, and takes `[]` when its shapes are lists
  (`fields.add[].choices[].value`). The next step under a list goes through its
  items: `redirect_rules.add[].<key>`.
- **The answer** fits in 16KB as printed, because jiri's bash keeps only the
  last 16KB: keys are dropped from the end, with a line saying how many and how
  to see one; if that is not enough, long texts are cut, then branches and
  values left out, saying how many.
- **The walk**: `help-walk.test.ts` asks about every key of every payload in
  the bundled spec, from `.` down, takes every next step the answers give, and
  holds what is required and which values are shown to a second reading of the
  spec (`testing/spec-oracle.ts`, which shares no code with `help/`). A list the
  spec types no items for fails it, until `items` names them or its
  `UNTYPED_LISTS` says why not.

`cli-bin` exits as soon as stdout and stderr are flushed, instead of waiting
for the event loop to drain: a fetch aborted while connecting to a host that
drops packets otherwise holds the process for undici's own ten-second connect
timeout. A write that failed makes a command that succeeded exit 1, except
EPIPE: a reader that stopped reading (`| head`) leaves the exit code as it was.

Only `--help <key>` reaches the network. The command help and the root help
stay synchronous and offline; the command help lists the payload's top-level
keys from the generated table.

What a key means is written once, in goldendata's openapi.yaml. A command's
`payload` holds an example and what crosses operations (a key two commands
share, what is sent elsewhere), never a description of a key: that goes stale
here the day goldendata changes it there.

## Errors and exit codes

Every failure is one of eight kinds, and the exit code is the kind:

| code | kind         | raised as                                                                              |
| ---- | ------------ | -------------------------------------------------------------------------------------- |
| 1    | unexpected   | any `Error` nothing below claims                                                       |
| 2    | usage        | `UsageError`: flags, arguments, input files, unknown commands, a broken config file    |
| 3    | auth         | `AuthError`, or an `HttpError` with 401 or 403                                         |
| 4    | not_found    | `HttpError` 404; `NotFoundError`: the operation is gone from the API's own spec        |
| 5    | refused      | `HttpError` other 4xx, or `RefusedError` (an import the server would not write)        |
| 6    | server       | `HttpError` 5xx, or a 2xx whose body could not be read                                 |
| 7    | transport    | `TransportError`: no connection, or the deadline passed                                |
| 8    | rate_limited | `HttpError` 429, after the client's own retries; `retry_after` is lifted from the body |
| 9    | pending      | `PendingError`: a device login `--resume` waited on is still not approved              |

An error that wraps another (`{ cause }`) is sorted by what it wraps and keeps
its own words, so "the form was created but its settings were refused" exits 5
and still says the form exists.

## Credentials

`config.loadConfig` reads the command line, the environment and the file, in
that order of precedence, and records where each value came from so
`auth status` can say so. The file holds one credential at a time, an OAuth
session or an access token, and `auth login` of either kind replaces it. The
client sends `JINSHUJU_ACCESS_TOKEN` if it is set, and the stored credential
otherwise; using last week's session when a token was set would be a surprise
with no signal.

OAuth is authorization code with PKCE. The CLI listens on a loopback port,
checks the returned `state` with a constant-time compare, exchanges the code,
and stores the session in the config file, mode 600, written atomically.

Where nothing can reach a loopback port from a browser — over SSH, in a
sandbox — it is the device authorization grant (RFC 8628) instead: the CLI
asks for a code, a person approves it on another device, and the CLI polls
the token endpoint at the interval the server gave, slower on `slow_down`.
`--no-wait` stores the pending device code in the config file as
`pending_device`, and `--resume` polls with it; any login that completes
clears it.

## Output

`text` is for a person: a table when the rows are alike, `key: value` when
they are not, columns ordered by what identifies a row, long cells clipped,
widths counted in terminal cells so a Chinese column lines up. `json` is the
payload as the API answered it, pretty-printed. `jsonl` is one object per
line, a listing as its rows, and the one format that can stream.

Progress goes to stderr, one overwritten line, and only when stderr is a
terminal. A pipe, and an agent on the other end of it, never sees a stray
character.

## Tests

`npm test` builds and runs `node --test` over `dist/`. Most tests call
`runCli` with a mock `HttpClient` and assert on the request that would have
been sent and the result that came back: no network, no config file, no
process state. The mock also holds every request to the spec — an operation it
has, a body it takes — and the suite fails if one was not. The HTTP client and OAuth are tested against `node:http`
servers on a loopback port. A temporary config path is passed everywhere so
the suite never reads the developer's own credentials.

## Tooling and release

- `npm run check` is typecheck, `oxlint` and `oxfmt --check`; CI regenerates
  `src/generated` and fails on any difference, runs the same checks on Node 20
  and 22, then packs the tarball, installs it and starts both binaries.
- Commits are conventional commits, and PRs are squash-merged so each lands as
  one, unless its commits are separate changes the changelog should list one by
  one: then it is rebase-merged. release-please keeps a release PR open from
  `feat` and `fix` commits; merging it tags, releases and publishes to npm
  through OIDC trusted publishing. No token is stored anywhere.
- `VERSION` is read from `package.json` at runtime, so a release bumps one
  file.
- A new OAuth scope in `defaultScopes` is released only after goldendata has
  deployed it and the CLI's OAuth application may ask for it: the
  authorization server refuses a login that asks for a scope it does not
  know, or that the application was not given, so releasing first would
  break every browser login.
