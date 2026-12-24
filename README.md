# @jinshuju/cli

[![npm](https://img.shields.io/npm/v/@jinshuju/cli)](https://www.npmjs.com/package/@jinshuju/cli)

Command-line interface for the Jinshuju Open API v1.

## Install

```bash
npm install -g @jinshuju/cli
```

Two equivalent entry points are installed:

```bash
jinshuju --help
jsj --help
```

## Working on the CLI itself

```bash
npm install
npm link          # jinshuju / jsj now resolve to your checkout
```

If `npm link` leaves you with `permission denied`, `dist/cli-bin.js` has lost
its execute bit — `npm run build` restores it.

## Authentication

Two kinds of credential are supported: an interactive browser login (OAuth),
and an access token (personal or account). Both go in through `auth login`:

```bash
jinshuju auth login                          # browser login
jinshuju auth login --device                 # approve a short code on any other device
jinshuju auth login --access-token xxx       # access token, checked before it is stored
```

On a machine without a browser — a server over SSH, a container, an agent's
sandbox — `--device` prints a link and a short code. Open the link on any
device, a phone will do, check the code matches and approve; the CLI is
polling and finishes on its own. Nothing has to reach back into the machine.
Over SSH, or on Linux without a display, `auth login` does this by itself.
Someone without an account can sign up on that page and come back to approve.

An agent whose commands are cut off after a minute or two can split it in
two:

```bash
jinshuju auth login --no-wait --output json  # prints verification_uri_complete and user_code, then exits
jinshuju auth login --resume --timeout 60    # waits up to 60s; exit code 9 means still pending
```

Either one is written to the config file (`~/.jinshuju/config.json`, mode 600)
and replaces whatever credential was stored before. `jinshuju auth logout`
forgets it (revoking it first, for a browser session).

For CI and scripts, an environment variable works without touching the file:

```bash
export JINSHUJU_ACCESS_TOKEN=xxx
```

The **precedence** is `JINSHUJU_ACCESS_TOKEN`, then the stored credential. A
token set for this run always beats a stored login: acting as last week's
login instead is a surprise nobody wants. `jinshuju auth status` reports which
credential is in use and where it came from:

```
$ jinshuju auth status
Authenticated with an access token (from env).
```

`config set` holds only `host`, `auth_host` and `client_id`; credentials are
not config.

## Creating forms

Field types use the API v1 type names. Do not supply `api_code` when creating a
field — the server assigns it.

```bash
jinshuju form create --json @form.json --scene registry --layout card --folder Fd2xK8
jinshuju form create --json @evaluation.json --type evaluation   # the payload may carry evaluation_setting
jinshuju form edit Kp7mQ2 --json '{"evaluation_setting":{"limited_time":45}}'
jinshuju field types --scope evaluation                  # the scored question types an evaluation takes

jinshuju form create --json '{
  "name": "Event signup",
  "fields": [
    { "type": "TextField", "label": "Name", "required": true },
    { "type": "MobileField", "label": "Mobile", "required": true }
  ]
}'
```

`--type evaluation` selects both the scene and the settings
block that belongs to it. That settings block has an endpoint of its own, so a
payload carrying it becomes two requests — and the general form update does not
recognise the key at all (it reads only `name`, `description`, `setting`,
`fields`, `field_rules`, `redirect_rules` and `layout`), so without the dispatch
`evaluation_setting` would be dropped in silence.

The settings block is always sent first. It is the half that can be rejected —
"this is not an evaluation" — and sending it first is what guarantees a rejection
leaves every other change unsent.

### When the form takes entries

`setting` travels as is, on create and on edit. Its close rules decide when the
form is open; they coexist, and `form get` reads them back in the shape they
were written. On edit a rule replaces what was there (`time_periods` is the
whole list). A time-range, daily or entries rule is removed by
`{"enabled": false}` or by `null`. `manually_close_rule` is a switch rather
than a rule: `{"closed": false}` reopens the form, and changing `closed` either
way deletes the other three rules.

```bash
# between two instants; either end may be left out
jinshuju form edit Kp7mQ2 --json '{"setting":{"by_time_range_close_rule":{"start_time":"2026-10-01T09:00:00+08:00","end_time":"2026-10-07T18:00:00+08:00"}}}'
# 11:00-12:40 and 17:00-18:30, every day
jinshuju form edit Kp7mQ2 --json '{"setting":{"daily_repeat_close_rule":{"time_periods":[
  {"start_time":{"hour":11,"minute":0},"end_time":{"hour":12,"minute":40}},
  {"start_time":{"hour":17,"minute":0},"end_time":{"hour":18,"minute":30}}]}}}'
jinshuju form edit Kp7mQ2 --json '{"setting":{"daily_repeat_close_rule":{"enabled":false}}}'
jinshuju form edit Kp7mQ2 --json '{"setting":{"by_entries_close_rule":{"limit":100}}}'   # closes after 100 entries
jinshuju form edit Kp7mQ2 --json '{"setting":{"by_entries_close_rule":null}}'            # takes the limit off
jinshuju form edit Kp7mQ2 --json '{"setting":{"manually_close_rule":{"closed":true}}}'   # stops it now
jinshuju form edit Kp7mQ2 --json '{"setting":{"manually_close_rule":{"closed":false}}}'  # reopens it
```

`show_form_before_open` and `show_close_count_down` only hold with a time-range
or daily rule; without one the save resets them to false.

## Reading data

`entry`, `view`, `field` and `comment` are all top-level resources; the
container is given by `--form` or `--table` (mutually exclusive, both mapping to
the API's `form_token`).

```bash
jinshuju entry list --form Kp7mQ2
jinshuju entry list --table Vn4xR8
jinshuju entry get 1 --form Kp7mQ2
jinshuju entry list --form Kp7mQ2 --view aB3dE9
jinshuju folder get Fd2xK8                       # the folder a form or table's folder_token names
```

Filtering, sorting and paging:

```bash
jinshuju entry list --form Kp7mQ2 --filter 'field_3 gte 80'
jinshuju entry list --form Kp7mQ2 --filter 'created_at within_last 30d' --filter 'field_9 not_null'
jinshuju entry list --form Kp7mQ2 --sort created_at:desc
jinshuju entry list --form Kp7mQ2 --limit 10
jinshuju entry list --form Kp7mQ2 --all
```

`--limit` can only ask for less: a listing's default page size is also its
maximum (50 in most cases), and anything larger is capped.

`--all` reads at most 200 pages. Past that it stops with an error naming the
cursor; pass it to `--next` (with `--all` again) to read on.

`--filter` is repeatable, one condition per flag, and the conditions are
AND-combined. An operator written otherwise (`=`, `in`, `not_empty`) is refused
with the one meant, one the CLI's copy of the spec does not list goes through
for the API to judge, two conditions in one flag are refused with the way to
write them, and a value in quotes is taken whole, without them. For conditions
it cannot express, use `--filters <json|@file>`. Cursors are opaque strings —
pass the `next` value from the previous response back verbatim.

## Analysis

There is no need to pull rows out and count them yourself. Counts, aggregates
and profiles are computed server-side, and the size of the response depends only
on how many metrics you asked for and how many groups came back.

```bash
jinshuju entry count --form Kp7mQ2 --filter 'field_3 gte 80'
jinshuju entry count --form Kp7mQ2 --form Vn4xR8            # repeatable, up to 10 containers

jinshuju entry aggregate --form Kp7mQ2 --metric avg:field_3
jinshuju entry aggregate --form Kp7mQ2 --metric count:field_1 --by created_at:month --limit 12

jinshuju entry summary --form Kp7mQ2
jinshuju entry summary --form Kp7mQ2 --fields field_3,field_7 --no-overview

jinshuju entry count --form Kp7mQ2 --view aB3dE9 --filter 'field_3 gte 80'   # only what the view shows
```

`--metric <func>:<field>` is repeatable, 1–20 of them; `--by <field>[:day|week|month]`
takes at most 2, and a date dimension must name a bucket. Which functions a
field accepts is the field's own answer — read `analytics.agg_funcs` from
`form get`.

A multi-container count takes no `--keyword`, and its `--filter` is limited to
`created_at`, `updated_at` and `creator_id`: the same api_code names a different
field in every container, so comparing across them would mean nothing.

## Creating entries

Payload keys are field `api_code`s, not field labels. `--json` accepts inline
JSON, `@file`, and `-` for stdin.

```bash
jinshuju entry create --form Kp7mQ2 --json '{
  "field_1": "Alice",
  "field_2": "13800138000"
}'

jinshuju entry create --form Kp7mQ2 --json @entry.json
cat entry.json | jinshuju entry create --form Kp7mQ2 --json -
```

Creating, updating or getting one entry answers with a `url`: where that entry
opens in the Jinshuju data page, for whoever wrote it to check it there. A
`--batch` write answers without one.

## Writing

Apart from the settings-block dispatch described above, every write command
issues exactly one request, and payload keys are field `api_code`s.

```bash
jinshuju folder create Ledgers --kind table       # folders are form or table; a table cannot go in a form folder
jinshuju form edit Kp7mQ2 --json '{"name":"2026 signups"}'
jinshuju form edit Kp7mQ2 --json '{"setting":{"wording":{"submit":"立即报名"}}}'   # the submit button; "" restores the default
jinshuju form copy Kp7mQ2 --name Copy
jinshuju form copy Kp7mQ2 --name 第二期 --with-notification-rules
jinshuju form move Kp7mQ2 --folder Fd2xK8         # without --folder, moves it out of its folder
jinshuju form theme set Kp7mQ2 --primary-color "#1F6FEB"
jinshuju form setting edit Kp7mQ2 --json '{"weixin_share":{"title":"2026 年会报名"}}'   # the card a link shows in WeChat
jinshuju form user-setting edit Kp7mQ2 --json '{"weixin_notification":true}'   # WeChat you on each new entry; weixin_bind from form user-setting get says if you can
jinshuju form redirect-rule edit Kp7mQ2 --json @redirect-rules.json   # where a submission meeting conditions goes instead
jinshuju form cooperator add Kp7mQ2 --user 6512a1c2d3e4f5a6b7c8d9d3 --role data_viewer   # account members; no invitation is sent
jinshuju form cooperator update Kp7mQ2 6512a1c2d3e4f5a6b7c8d9d3 --role data_maintainer   # user_id from form cooperator list
jinshuju form cooperator remove Kp7mQ2 6512a1c2d3e4f5a6b7c8d9d3 --yes
jinshuju form cooperator link create Kp7mQ2 --role data_maintainer   # an invite link for people outside the account, answered in url
jinshuju form cooperator link delete Kp7mQ2 Lk3pQ9xZ --yes   # whoever joined stays a cooperator
jinshuju form result-share create Kp7mQ2 --fields field_2,field_3 --stats field_3     # a link to the results, answered in url
jinshuju table create --json @table.json --folder Nf7mDC
jinshuju table edit Vn4xR8 --json '{"name":"2026 ledger"}'
```

Adding, changing and removing fields all land on a single PATCH of the
container:

```bash
jinshuju field add --form Kp7mQ2 --json '{"type":"TextField","label":"Notes"}'
jinshuju field update --form Kp7mQ2 field_3 --json '{"required":true}'
jinshuju field update-choices --form Kp7mQ2 field_7 --json '{"add":[{"label":"Third"}]}'
jinshuju field remove --form Kp7mQ2 field_9
```

`field remove` asks the field check first: a field with no answers goes, and
one holding answers waits for `--yes`, since removing it deletes them. Choices
given to `field update` are the whole list the field should have, in its order,
sent as the `update-choices` operations that make it so.

`add`, `update` and `update-choices` answer with the fields they touched rather
than the whole container the PATCH returns. A form whose fields need a plan its
account lacks also answers with `unusable_features`, and these commands and
`field list` keep it beside the fields: the form is saved, but respondents
cannot submit it until the account upgrades.

The CLI asks for API version `2026-11-12` (`Jinshuju-Version`), in which
`form get`, `table get` and `field list` read each field in the shape
`field update` takes: a field read goes back as it came, whole or a few of its
keys, and `null` for a setting clears it or puts it back to its default.

A payload is looked at once before it is sent, against the openapi.yaml the
CLI shipped with, and refused only for what a newer API could not have made
right: a required key missing, a value of the wrong type, `null` for a key
that cannot be null. A key or a value that copy does not list is sent for the
API to judge, since the API may have learned it since. A refusal names the day
the copy was fetched, and `--as-is` sends the payload anyway.

Data and views:

```bash
jinshuju entry create --form Kp7mQ2 --batch @entries.json
jinshuju entry update --form Kp7mQ2 12 --json '{"field_2":99}'                 # merge
jinshuju entry update --form Kp7mQ2 12 --replace --json '{"field_1":"Bob"}'    # replace; omitted fields are cleared
jinshuju entry update --form Kp7mQ2 --batch @rows.json                         # [{serial_number, entry}]
jinshuju entry delete --form Kp7mQ2 12 --yes
jinshuju entry state-flow get --form Kp7mQ2 12 --flow reservation_status       # the state, and the events it can take now
jinshuju entry state-flow trigger --form Kp7mQ2 12 --flow reservation_status --event cancel_all --yes

jinshuju view create --form Kp7mQ2 "High scores" --filter 'field_3 gte 80' --sort created_at:desc
jinshuju comment create --form Kp7mQ2 --entry 12 "Contacted, awaiting reply"
jinshuju opensearch edit Qy7nR3 --disable
jinshuju checkin create --form Kp7mQ2             # needs the check-in plugin enabled for the account
jinshuju checkin edit 42 --disable
jinshuju checkin edit 42 --success-message '签到成功，$(field_1)'   # what registrants see once checked in
jinshuju notification create --form Kp7mQ2 --approach SMS --recipients field_2 --template-id 6650a1 --placeholder field_1
jinshuju notification list --form Kp7mQ2             # each rule says whether it can send, and why not
jinshuju notification log 6650b2 --form Kp7mQ2 --from 2026-10-01   # what the rule sent: how many succeeded, failed, and why
jinshuju form user-setting get Kp7mQ2                 # a reminder to yourself of new entries is not a rule, but your own setting
```

Deletion always requires `--yes`, and so does a state flow event, which cannot
be undone either. This CLI is non-interactive — stdin belongs to
`--json -` — so confirmation is a flag: without it nothing is deleted, rather
than a prompt nobody is there to answer.

## Searching across containers

```bash
jinshuju entry search "Acme Corp"                     # every form you can read, however many; see unsearched_count
jinshuju entry search "Acme Corp" --next <next>       # carry on one that stopped short
jinshuju entry search 13800138000 --form Kp7mQ2 --form Vn4xR8
jinshuju entry search repair --scope-filter 'entries_count gt 100'   # picks which forms to search, not which rows

jinshuju entry stats --from 2026-09-01                # how much each form received in the period
jinshuju entry stats --from 2026-09-01 --to 2026-09-07 --kind form --limit 10
jinshuju entry stats --from 2026-09-28 --by day       # the same, split into each day, in one call
jinshuju entry stats --from 2026-01-01 --by month     # or by week / month: at most 92 days, 53 weeks, 24 months
```

A form that could not be searched stays in the result **with the reason**,
rather than being dropped as if it had matched nothing — "not searched" and
"nothing there" are different answers.

`entry stats` and `entry count` measure different things: the former is how much
arrived (an import counts on the day it ran, and deletions are not subtracted),
the latter is how much is there now.

## Your own submissions

```bash
jinshuju form list --mine                      # forms you filled in, not forms you own
jinshuju entry list --form Kp7mQ2 --mine       # what you submitted to this form
jinshuju entry search "Acme Corp" --mine        # search your own submissions
```

The scope is pinned to your own submissions: you cannot read anyone else's, and
you need no permission on the form itself. Flags that only make sense from an
owner's point of view (`--sort`, `--view`, `--scope-filter` and the like) are
rejected when combined with `--mine`.

## Filling in someone else's form

A fill link — `…/f/<token>` for a form, `…/v/<token>` for a table's form view,
`…/pf/<token>` for a pseudo form — can be filled from the CLI the way anyone with
the link fills it in a browser:

```bash
jinshuju fill-page get https://acme.jinshuju.net/v/aB3dE9                     # what it asks for, and whether you can submit
jinshuju fill-page submit https://acme.jinshuju.net/v/aB3dE9 --json '{"field_1":"Ada"}'
```

No role on the form is needed, and only what the page shows its fillers comes
back. The entry is recorded as yours. A page that asks for something only the
person at it can do — a captcha, an SMS code, WeChat, a payment — lists it under
`blockers`, and is refused until it is filled in a browser. An OAuth session
needs the `submit_entries` scope for these.

## Prefilled links (pseudo forms)

A pseudo form (预填写) is a fill link that opens the form with some fields
already filled in, such as one link per person to be reviewed. An entry
submitted through it keeps the preset values whatever the filler types.

```bash
jinshuju pseudo-form create --form Kp7mQ2 --name 张三-上司 --json '{"field_1":"张三","field_2":"上司"}'
jinshuju pseudo-form create --form Kp7mQ2 --batch @links.json      # [{"name": "...", "values": {...}}], up to 200
jinshuju pseudo-form list --form Kp7mQ2 --all
jinshuju pseudo-form edit aB3dE9 --form Kp7mQ2 --json '{"field_2":null}'   # null clears a preset; the rest keep theirs
jinshuju pseudo-form delete aB3dE9 Xy7Kp2 --form Kp7mQ2 --yes
```

Each answer carries `fill_url`, the link to hand out. A batch makes the items it
can and lists the others in `errors` by index. Values are written as
`entry create` writes them, a choice by its code or its text. A field of a type
that cannot be preset, such as an attachment, is refused by name. Only a manager
of the form can, and the form's account needs 数据预填写 in its plan.

## Exams (考试)

An exam draws its questions from question banks. It is not a form: `exam` has
its own commands, and the `form` commands do not reach it.

```bash
jinshuju exam bank create 消防题库                       # answers the bank's token
jinshuju exam question add --bank aB3dE5 --json @questions.json
jinshuju exam question list --bank aB3dE5 --type single_choice --level easy --tag 消防
jinshuju exam create --json '{"name":"安全考试","time_limit_minutes":30,"result_visibility":"score","paper":{"rules":[{"type":"random","question_bank":"aB3dE5","question_type":"single_choice","count":20,"score":2}]}}'
jinshuju exam get Ex4mT7                                # its rules, and how many questions each can draw from
jinshuju exam edit Ex4mT7 --json '{"time_limit_minutes":45}'
jinshuju exam answer-paper list --exam Ex4mT7 --state submitted   # who took it, and how they scored
jinshuju exam answer-paper get Ap3kR7xQ2m               # each question, the answer given and the correct one
```

An exercise (练习册) draws from question banks too, for people to practise set
by set and day by day. No question comes up twice for anyone until all have
come up; then another round starts.

```bash
jinshuju exam exercise create --json '{"name":"每日消防练习","question_banks":["aB3dE5"],"questions_per_set":10,"sets_per_day":1,"question_order":"sequential"}'
jinshuju exam exercise edit Lx5vB8 --json '{"sets_per_day":null}'   # null takes the limit off
jinshuju exam answer-paper list --exercise Lx5vB8       # who practised which day, and how they scored
```

`exam question add` takes a list of questions, or `{"questions": [...]}`, of any
length, and sends them in order, 500 to a request. Every question is checked
first, and one that does not pass keeps all of them from being sent. A request
is added whole or not at all. When the API refuses one, the ones after it are
not sent, and the error says how many questions went in before it and names each
wrong one by its position in the whole file, from 1. Adding a question twice
keeps both, so go on from where it stopped rather than from the top.

An answer paper's score leaves out short answers, which are not marked. Its
`score` and `passed` are empty, not 0 or false, until it is handed in, and
`passed` stays so for an exercise, when the exam has no pass score, or when the
paper has short answers.

## Routines (自动任务)

A routine is an instruction Jiri carries out on a schedule, or when the data of
a form or table changes. One created here is active at once, the same as one
created on the 自动任务 page, and is held to that page's rules and words.

```bash
jinshuju routine create --name 每周报名汇总 --description 每周一汇总上周报名，按渠道统计 \
  --instruction '汇总上周报名表新增的数据' --object form:Kp7mQ2 --schedule 'weekly 1 09:00'
jinshuju routine create --json @routine.json         # an event trigger and its conditions
jinshuju routine list --state active
jinshuju routine get 6ac5f0e2b1d4c3a2f1e0d9c8         # trigger_text, next_runs, objects, url
jinshuju routine update 6ac5f0e2b1d4c3a2f1e0d9c8 --schedule 'workdays 08:30'
jinshuju routine pause 6ac5f0e2b1d4c3a2f1e0d9c8
jinshuju routine resume 6ac5f0e2b1d4c3a2f1e0d9c8
jinshuju routine run 6ac5f0e2b1d4c3a2f1e0d9c8          # once, now
jinshuju routine runs 6ac5f0e2b1d4c3a2f1e0d9c8
jinshuju routine delete 6ac5f0e2b1d4c3a2f1e0d9c8 --yes
```

`--schedule` is Beijing time and covers the six frequencies: `once 2026-10-12
09:00`, `hourly 30`, `daily 09:00`, `workdays 09:00`, `weekly 1,5 09:00` (1 is
Monday) and `monthly 1,-1 09:00` (-1 is the last day). `--object kind:token`
names a form, table, view or public query, and given, it is the whole list.
`--description` is the one sentence the routines list shows people, up to 100
characters; the instruction is written for Jiri.
Flags lay over `--json`; `routine create --help` shows the full payload, events
and conditions included. A routine against the page's rules exits 5 with every
reason the page gives.

Letting a routine delete data (`delete_authorized`) is turned on on the
自动任务 page only. There is no flag for it, and a payload naming it, true or
false, is refused before anything is sent — `routine get` answers with it, so
take it out before sending a routine read back. A routine's own run cannot
create or change routines; it may read them.

Routines belong to a person, so an account access token cannot manage them. A
browser login asks for the `routines` OAuth scope; a login made with an older
version has no such scope, and the routine commands answer it with 403 (exit
3). Run `jinshuju auth login` again to get a token that has it.

## Working with files

Ten commands take a file. The CLI uploads with its own credential; there is no
ticket to fetch first.

```bash
jinshuju entry import --form Kp7mQ2 ./signups.xlsx --map field_1=Name --map field_2=Mobile
jinshuju entry import --table Vn4xR8 ./rows.csv --map field_1=1 --map field_2=2 --header-row 2 --unique field_1

jinshuju entry create --form Kp7mQ2 --json '{"field_1":"Alice"}' --attach field_5=./id-card.jpg
jinshuju form theme set Kp7mQ2 --wallpaper ./bg.png
jinshuju opensearch edit Qy7nR3 --header ./banner.png
jinshuju form wheel-fortune edit Kp7mQ2 --json @wheel.json --prize-image 一等奖=./earbuds.png
jinshuju form quickpay edit Kp7mQ2 --json @quickpay.json --deliverable-file 电子书=./book.pdf
jinshuju form setting edit Kp7mQ2 --share-icon ./logo.png   # the icon of the card a link shows in WeChat
jinshuju form image upload ./venue-map.png      # answers with a url for an <img> in a form or field description
jinshuju sms signature create 小金培训 --license ./license.jpg --company-name 小金培训有限公司 --company-id 91110000MA00000000 \
  --id-card-front ./front.jpg --id-card-back ./back.jpg --id-card-name 张三 --id-card-number 110101199001011234 --mobile 13800000000
jinshuju sms signature update 6512a1c2d3e4f5a6b7c8d9d3 --license ./license-clear.jpg
```

```bash
jinshuju entry import --form Kp7mQ2 ./signups.xlsx --map field_1=Name --wait   # wait for it; non-zero exit on failure
jinshuju entry import-status --form Kp7mQ2 <job-id>                            # or look it up later
```

`--map` takes a field api_code on the left and a **column name or column
number** on the right (a bare number is read as a position). Everything knowable
up front is checked before the import starts — the file, the size your plan
allows, the header row, the column mapping — so a rejected import has written
nothing, and the error names the sheet's actual layout. Once accepted, the rows
are written in the background: the command returning means **started**, not
finished.

That is what `--wait` is for. It waits for the job to settle, reports how many
rows were written, skipped and rejected, and **exits non-zero on failure**.
It gives up after thirty minutes, naming the job so it can still be looked up.
Without it a failed import is invisible — the command succeeds and not a single
row is written. After the fact, `entry import-status` answers the same question
from a job id.

## Line-delimited JSON

`--output jsonl` answers one JSON object per line: a listing becomes its rows,
anything else is one line. With `--all` the rows are written as each page
arrives and nothing is held back, so a listing of any size streams through
`jq -c`, a shell loop or a log shipper without first fitting in memory.

```bash
jinshuju entry list --form Kp7mQ2 --all --output jsonl | jq -c 'select(.field_3 > 80)'
jinshuju entry list --form Kp7mQ2 --all --output jsonl | while read -r row; do …; done
```

Errors are JSON on stderr under `jsonl` exactly as under `json`.

## Progress

Long-running commands (`--all` paging, uploads, `--wait`) report progress.
Progress is written **to stderr, and only when stderr is a terminal**, so
`--output json | jq` receives exactly the same bytes it would without it: a pipe,
or an agent on the other end, never sees a stray character.

## Exit codes

The exit code says what kind of failure it was, so a script can branch without
parsing anything:

| code | meaning                                                                  |
| ---- | ------------------------------------------------------------------------ |
| 0    | done                                                                     |
| 1    | something unexpected; please report it                                   |
| 2    | usage: a flag, argument, input file or unknown command                   |
| 3    | authentication: no credential, or one the server refused (401, 403)      |
| 4    | not found (404)                                                          |
| 5    | refused by the API: validation, conflict, quota (other 4xx)              |
| 6    | the server failed (5xx)                                                  |
| 7    | transport: the connection failed or timed out                            |
| 8    | rate limited: wait and retry; the message and `retry_after` say how long |

A refusal with several reasons lists every one of them, one line each, even
when the server's own description repeats only the first three: a request body
that is wrong in five places is corrected in one go rather than in five. A list
longer than twenty is cut, and says how many it kept back.

With `--output json`, stderr carries the same as JSON, plus the status and body
the server answered with:

```json
{
  "error": {
    "kind": "not_found",
    "message": "form cannot be found",
    "status": 404,
    "body": { "error_description": "form cannot be found" }
  }
}
```

A payload the CLI refuses before sending it (exit code 2, no `status`) carries
its reasons as `errors: [{ "pointers": ["/fields/0/required"], "message": … }]`,
the shape API v1 gives them in a 400's body.

## Timeouts and retries

Every request has a deadline of one minute; `JINSHUJU_TIMEOUT_MS` changes it. A
request the server answers with 429 or 503 is tried again after backing off,
honouring `Retry-After` when it is sent. A read is also retried after a gateway
failure or a dropped connection. A write is not: a POST that timed out may well
have landed, and sending it again would create the entry twice.

## Before removing a field

```bash
jinshuju field check --form Kp7mQ2 field_3 field_7:choice_1
jinshuju field preview-convert --form Kp7mQ2 field_1 --to RadioButton
```

`field check` answers whether a field or a choice has data under it — removing
it takes that data along, so it is worth asking first. `preview-convert` reports
how much a type conversion would keep and how much it would clear.

## Writing a condition

```bash
jinshuju field filterable --form Kp7mQ2
jinshuju field filterable --form Kp7mQ2 --for routine field_5 --output json
```

A routine's or a notification rule's `scope_conditions` test fields, and a
condition's value is not the value the field takes in an entry: a goods field
is tested with `[{"api_code": …}]`, a choice by its code. `field filterable`
lists the fields a condition can test, the operators each takes, and for each
operator the value it takes, with examples written in the field's own codes;
`--for routine` narrows it to the fields a routine's data trigger can test.
Copy an example's shape. Creating or updating a routine with conditions
answers with `preview_condition_matches`: which of the latest entries meet each
group, the quickest way to see that a condition means what it was meant to.

## SMS signatures and templates

An SMS notification needs a signature and a template, and both wait on a
review, so submit them as early as you can. The materials a signature is
applied with replace your ID card information, and the account's business
license unless the account has passed license verification. A template can go in while its
signature is still under review; `sms status` follows both, with the reason
when one is rejected.

`sms signature list` shows every signature of the account and `sms template list`
your templates with the ones the account shares; both carry the ids the updates
and deletes take. A rejected signature, and a template of yours that is not under
review, can be changed and sent back to review; only the flags given change. The
same ones can be deleted with `--yes`; deleting a signature takes its templates
with it.

While your own are under review, `sms template list --scope official` lists the official
templates, which are approved already and can be sent right away.

A template's variables are written `$(var_1)`, `$(var_2)` and so on, each once,
and each is declared with a `--variable <label>:<type>:<example>`;
the reviewer sees the examples, which take 6 characters or more. A notification or `sms send --placeholder` then
fills them from form fields in the order the content uses them.

```bash
jinshuju sms signature create 小金培训 --license ./license.jpg --company-name 小金培训有限公司 --company-id 91110000MA00000000 \
  --id-card-front ./front.jpg --id-card-back ./back.jpg --id-card-name 张三 --id-card-number 110101199001011234 --mobile 13800000000
jinshuju sms template create --signature 小金培训 --content "你报名的课程明天上午 9 点开课，请准时参加。"
jinshuju sms template create --signature 小金培训 --content '$(var_1)，你好，套餐 $(var_2) 到期。' \
  --variable 姓名:name:姓名，示例：张三 --variable 到期日期:time:2026-10-25
jinshuju sms status
jinshuju sms signature list --status FAIL
jinshuju sms template list --keyword 开课 --scope owned
jinshuju sms template list --scope official
jinshuju sms signature update 6512a1c2d3e4f5a6b7c8d9d3 --license ./license-clear.jpg
jinshuju sms template update 6512a1c2d3e4f5a6b7c8d9e0 --content "你报名的课程后天上午 9 点开课。"
jinshuju sms template delete 6512a1c2d3e4f5a6b7c8d9e0 --yes
```

## Sending SMS and email to entries

`sms send` and `email send` pick the entries of a form the way `entry count`
narrows them, by `--filter`, `--keyword` or `--view`, or the whole form with
`--select-all`, and send to the field `--field` names. Sending uses quota and
cannot be recalled, so each takes `--estimate` or `--yes`: `--estimate` answers
how many entries and recipients it reaches, how many are missing a number or an
address, what it bills and whether the quota covers it, and sends nothing;
`--yes` sends. The entries are picked again when it sends.

An SMS goes out from a template, by the id `sms template list` gives; variables
are filled from the fields `--placeholder` names, one per variable in order.
`--send-at` schedules it and `--manual` holds it for `sms task send`. A task whose
template failed review can be changed with `sms task change`, and a sent one
sent again with `sms task resend` to the entries that got a result.

```bash
jinshuju sms send --form Kp7mQ2 --field field_2 --template-id 6512a1c2d3e4f5a6b7c8d9e0 --filter 'field_5 eq 已报名' --estimate
jinshuju sms send --form Kp7mQ2 --field field_2 --template-id 6512a1c2d3e4f5a6b7c8d9e0 --filter 'field_5 eq 已报名' --yes
jinshuju sms task list --form Kp7mQ2 --from 2026-10-01   # each task with how many numbers succeeded or failed
jinshuju sms task activities 6716f2a8c1d2e3f4a5b6c7d9 --form Kp7mQ2 --status FAILED
jinshuju sms task resend 6716f2a8c1d2e3f4a5b6c7d9 --form Kp7mQ2 --status FAILED --yes
jinshuju email smtp-account list
jinshuju email send --form Kp7mQ2 --field field_3 --select-all --subject 上课提醒 --content '<p>明天上午 9 点开课</p>' --yes
```

## Sending one message

`message send` sends one message through a channel registered with the API: a
DingTalk or WeCom group robot, or a webhook, is the recipient itself; email and
SMS go to each `--to`, at most 50. `--mention` @s group members by mobile number,
or everyone with `@all`; WeCom sends a message that mentions anyone as plain
text, so leave Markdown out of it. SMS sends the channel's template: it takes
no `--title` or `--content`, and each of the template's variables comes as
`--variable <name>=<value>`. From Jiri, a webhook can push entries of a form or
table instead of a title and content: `--form` names it and each `--entry` a
serial number, at most 50, each entry in a request of its own shaped as a form
webhook notification pushes it. A webhook can also push JSON of your own
instead: `--body` is the whole request body, the text of a JSON object or
array, posted as it is. A sent message cannot be recalled, so it takes
`--yes`. After a timeout, send again with the same `--idempotency-key`: the
API answers the first records instead of sending twice. `--estimate` in place
of `--yes` checks the message as the send would and sends nothing: it answers
how many records it would create and how many SMS or emails it would bill, and
is refused as the send would be, a balance that does not cover it included.

`message channel list` gives the ids `--channel` takes, `--type` narrowing
them, and `message channel get <id>` shows one. Email needs no channel: without
one it goes from Jinshuju's address and uses email quota; with one, through its
SMTP account.

```bash
jinshuju message channel list --type wxwork
jinshuju message send --type wxwork --channel 6729f1c2a1b2c3d4e5f60718 --content '今天是星期三，该吃午饭啦！' --mention 13800000000 --yes
jinshuju message send --type email --to someone@example.com --title 上课提醒 --content '明天上午 9 点开课' --yes
jinshuju message send --type sms --channel 6729f1c2a1b2c3d4e5f60719 --to 13800000000 --variable var_1=张三 --variable var_2=9:00 --estimate
jinshuju message send --type sms --channel 6729f1c2a1b2c3d4e5f60719 --to 13800000000 --variable var_1=张三 --variable var_2=9:00 --yes
jinshuju message send --type webhook --channel 6729f1c2a1b2c3d4e5f6071a --body '{"report":"orders","order_count":1}' --yes
```

## Artifacts

An artifact is a file Jiri made for you; any of your conversations can revise
it. `artifact list` lists the ones Jiri made for you and those others shared
with you, newest first, one row per artifact however many versions it has;
`--source created` or `--source shared` lists only one of the two. Each row
carries `role`, yours on it: a `creator` or `manager` can have Jiri deliver a
new version and change its share, a `viewer` can only open and download it.
It carries `conversation_url`, the Jiri conversation that delivered its latest
version, and `audience`, who its link is open to (empty when it was never
shared). In `--output json` the first is `latest_version.conversation_url`,
beside `created_conversation_url` (where the artifact was made) and
`latest_version.download_url`; either conversation is null unless you made the
artifact or delivered that version. The second is
`published_artifact.allowed_audience`, beside the version the link shows
(`published_version`). The link itself comes from `artifact share get`.
`--name` keeps the artifacts whose title
contains the keyword, case-insensitive; `--limit`, `--next` and `--all` page as
other listings do.

An HTML version can be shared by a link, and `artifact share set` says who can
open it: `private` (the artifact's creator and members, the default),
`internal` (those and the members of its account) or `public` (anyone with the
link). Only its creator and managers can change it; a viewer is refused with
403 (`manager_required`). A plan without share links is
refused with 402 by `artifact share get` and by sharing beyond `private`;
`internal` needs a plan with members-only sharing, and `artifact share get`
says whether the plan has it. The first `get` or `set` by its creator or a
manager creates the link; until then a viewer's `artifact share get` is refused
with 404 (`not_shared`).
`artifact share get` and `--audience private` take the `id` of an
`artifact list` row. `--audience internal` and `public`
bind the link to a version, so `<artifact>` names one: the row's
`latest_version.id` (`version_id` in text), a version token, or the address of
the page that shows the version (`https://…/artifacts/<token>`). The artifact
id is refused there, since its latest version can change before the share is
made. To share another version of the same artifact, name that one.
`--audience private` keeps the version the link shows, whichever version
`<artifact>` names.

An OAuth session needs the `artifacts` scope, which `jinshuju auth login`
asks for; a session from an older CLI has to log in again. An account access
token is refused with 400: an artifact belongs to a person.

```bash
jinshuju artifact list --name 周报
jinshuju artifact list --source shared
jinshuju artifact share get https://next.jinshuju.net/artifacts/Xy7Qm2PaLk9W
jinshuju artifact share set Xy7Qm2PaLk9W --audience public
jinshuju artifact share set Pq4nR8sT2vWx --audience internal   # now the link shows this version
jinshuju artifact share set Xy7Qm2PaLk9W --audience private    # the link still shows Pq4nR8sT2vWx
```

## Odds and ends

```bash
jinshuju form list --name signup --name survey   # several keywords match any, not one joined phrase
jinshuju form list --folder Fd2xK8 --all          # only the forms filed in that folder
jinshuju entry list --form Kp7mQ2 --labels       # carry the field label with each value, saving a form read
jinshuju table move Vn4xR8 --folder Nf7mDC       # a table only goes into a kind=table folder
jinshuju table create --json @t.json --with-default-entries   # seed a few blank rows, as the web UI does
```

## Token format

Form, table and view tokens are **six characters of mixed-case letters and
digits**, for example `Kp7mQ2`, `Vn4xR8`, `aB3dE9`. Examples here and in
`--help` use that shape throughout.

## Development

How the code is organised, and why, is in [ARCHITECTURE.md](ARCHITECTURE.md).

```bash
npm install
npm run build       # tsc, then scripts/bundle.mjs: dist/vendor/yaml and dist/spec/openapi.json
npm test            # builds first
npm run check       # typecheck + oxlint + oxfmt --check, what CI runs
npm run fmt         # format in place with oxfmt
npm run generate    # src/generated from spec/openapi.yaml
npm run spec:update # fetch the published openapi.yaml, then generate
```

What a request may carry — paths, parameters, the values a flag takes — follows
`spec/openapi.yaml`, a copy of the published API v1 spec. A daily workflow
fetches it and opens a pull request when it changes.

`--help <key>` reads the descriptions from the spec the API serves, and from
`dist/spec/openapi.json` (built from `spec/openapi.yaml`, not committed) when
it cannot ask. Text output names its
source only when it may be out of date: the built copy (`source: bundled copy
from <date> …`), or a cached one that could not be checked again;
`--output json` always carries `source`. When the API's spec no longer has what
a command sends to, there is nothing to describe: exit 4, `not_found`. A nested key gets only the rules of
its parent schema that name it, or a pointer to the parent's help when none
does. The yaml parser it needs is
the `yaml` devDependency's browser build, copied into `dist/vendor/yaml`, so the
published package still has no dependencies.
