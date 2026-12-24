# Changelog

## [0.41.0](https://github.com/jinshuju/cli/compare/v0.40.0...v0.41.0) (2026-12-24)


### Features

* follow openapi.yaml changes to createOpensearchQuery ([a6a5393](https://github.com/jinshuju/cli/commit/a6a5393efa827fed6a36ca2bfa568a20c8f6e16a))
* read --help &lt;key&gt; from the API's openapi.json, and ship no yaml parser ([a64c1a1](https://github.com/jinshuju/cli/commit/a64c1a128a7c293e04298082dc1f860ccd80d649))


### Fixes

* stop paging once nobody reads what --all --output jsonl writes ([e92c4d9](https://github.com/jinshuju/cli/commit/e92c4d97290cf9c22b9197ed791270a0c64e597a))

## [0.40.0](https://github.com/jinshuju/cli/compare/v0.39.0...v0.40.0) (2026-12-23)


### Features

* describe one key of a command's payload with --help &lt;key&gt;, from the API's openapi.yaml ([944d198](https://github.com/jinshuju/cli/commit/944d198e1b20c07a4e44b492e0bf40fd30964446))


### Fixes

* exit once the output is flushed, not when a dropped connection times out ([a9480d8](https://github.com/jinshuju/cli/commit/a9480d889abfc32ce28129fcbb8bb1f9604451a7))

## [0.39.0](https://github.com/jinshuju/cli/compare/v0.38.0...v0.39.0) (2026-12-22)


### Features

* name the fill link commands after the page, as fill-page get and submit ([2d987d1](https://github.com/jinshuju/cli/commit/2d987d119932b1e00760bce040f9a95baf185c96))

## [0.38.0](https://github.com/jinshuju/cli/compare/v0.37.0...v0.38.0) (2026-12-18)


### Features

* follow openapi.yaml changes to listFormConditionTriggerableFields, listTableConditionTriggerableFields, listFormConditionTriggerableFields fields_context and 4 more ([#146](https://github.com/jinshuju/cli/issues/146)) ([1fde8af](https://github.com/jinshuju/cli/commit/1fde8af8c55ba6ec570a68fdb0af42f2ad2c3997))
* **form:** open, list and close a form's cooperator invite links ([#151](https://github.com/jinshuju/cli/issues/151)) ([a95daaa](https://github.com/jinshuju/cli/commit/a95daaa973532ce2dcc522f155c92e5fb08337e7))
* **form:** read and turn on your own reminders of a form's new entries ([#154](https://github.com/jinshuju/cli/issues/154)) ([280c924](https://github.com/jinshuju/cli/commit/280c92452b3da58e00691f60c8dde104ed482b26))

## [0.37.0](https://github.com/jinshuju/cli/compare/v0.36.0...v0.37.0) (2026-12-11)


### Features

* **artifact:** list the artifacts shared with you, with your role on each ([#147](https://github.com/jinshuju/cli/issues/147)) ([44204fc](https://github.com/jinshuju/cli/commit/44204fcc9ec58dc5786ff3859c7c046c6ca5481a))

## [0.36.0](https://github.com/jinshuju/cli/compare/v0.35.0...v0.36.0) (2026-12-08)


### Features

* **data-enhancement:** manage company and express lookups ([7979023](https://github.com/jinshuju/cli/commit/79790231e0707d9c8028642075e192186926fb72))

## [0.35.0](https://github.com/jinshuju/cli/compare/v0.34.0...v0.35.0) (2026-12-08)


### Features

* follow openapi.yaml changes to createForm, createFormView, createTableView and 5 more ([794866d](https://github.com/jinshuju/cli/commit/794866dea3f103b91962ac6060fa07f83f848a65))

## [0.34.0](https://github.com/jinshuju/cli/compare/v0.33.0...v0.34.0) (2026-12-04)


### Features

* follow openapi.yaml changes to getForm, listEntries, listForms and 16 more ([0094b46](https://github.com/jinshuju/cli/commit/0094b465aef6c32a5b26d33cb6499fcfcb334037))

## [0.33.0](https://github.com/jinshuju/cli/compare/v0.32.0...v0.33.0) (2026-11-26)


### Features

* search every form in reach by following next, and list forms and tables by folder ([5886fe5](https://github.com/jinshuju/cli/commit/5886fe5c7616571f2ad3923a02522ada454d6a35))

## [0.32.0](https://github.com/jinshuju/cli/compare/v0.31.0...v0.32.0) (2026-11-26)


### Features

* take create/add, update/edit, show/get and ls/list as the same verb ([23530da](https://github.com/jinshuju/cli/commit/23530da040d469db36b761a4fd18b6f62a394b20))

## [0.31.0](https://github.com/jinshuju/cli/compare/v0.30.0...v0.31.0) (2026-11-26)


### Features

* accept the spellings agents reach for instead of refusing them ([aa6fb5a](https://github.com/jinshuju/cli/commit/aa6fb5abf076fb850d058c49165260b820e2f3d5))
* follow the openapi.yaml of 2026-11-26 ([2dd541e](https://github.com/jinshuju/cli/commit/2dd541ed8eb2cee0bf776157273424270c0fc0df))
* **form:** change a cooperator's role and remove a cooperator ([#133](https://github.com/jinshuju/cli/issues/133)) ([6ab7c21](https://github.com/jinshuju/cli/commit/6ab7c21b7c50c757bfa94b04d9b01b8fff8535ce))

## [0.30.0](https://github.com/jinshuju/cli/compare/v0.29.1...v0.30.0) (2026-11-25)


### Features

* **opensearch:** delete a public query with opensearch delete ([#128](https://github.com/jinshuju/cli/issues/128)) ([372ac32](https://github.com/jinshuju/cli/commit/372ac320caa721b28238514bef9a816f2142a41b))

## [0.29.1](https://github.com/jinshuju/cli/compare/v0.29.0...v0.29.1) (2026-11-25)


### Fixes

* **form:** name every key setting takes in form create --help ([f8f55f1](https://github.com/jinshuju/cli/commit/f8f55f1bad8334a2a027d6e068fc6bd4c15599f0))

## [0.29.0](https://github.com/jinshuju/cli/compare/v0.28.0...v0.29.0) (2026-11-25)


### Features

* **pseudo-form:** create, list, edit and delete pseudo forms, and fill a /pf/ link ([#121](https://github.com/jinshuju/cli/issues/121)) ([ce3e1ad](https://github.com/jinshuju/cli/commit/ce3e1ad063ac1c0bf1d2cd288169e881ac3b5c98))

## [0.28.0](https://github.com/jinshuju/cli/compare/v0.27.0...v0.28.0) (2026-11-24)


### ⚠ BREAKING CHANGES

* **form:** drop --secondary-color from form theme set, which API v1 no longer takes ([#120](https://github.com/jinshuju/cli/issues/120))

### Features

* follow openapi.yaml changes to createForm, updateForm and updateTable ([ea06224](https://github.com/jinshuju/cli/commit/ea06224371c78cc81ba32c9597aaa36ef78183ce))
* **form,checkin:** cooperators, result shares, redirect rules and the share card ([d1634f5](https://github.com/jinshuju/cli/commit/d1634f5feb55dbbd0441320fc81f65b65dba8100))


### Fixes

* **form,checkin:** show a rule's conditions, and say what a condition and a check-in message take ([06be31b](https://github.com/jinshuju/cli/commit/06be31b8c864c7668aa1052106836169631ab592))
* **form:** drop --secondary-color from form theme set, which API v1 no longer takes ([#120](https://github.com/jinshuju/cli/issues/120)) ([8e9df5c](https://github.com/jinshuju/cli/commit/8e9df5c6b30cfefca232c114e3bb9299763cf38e))

## [0.27.0](https://github.com/jinshuju/cli/compare/v0.26.0...v0.27.0) (2026-11-24)


### Features

* follow the openapi.yaml of 2026-11-24 ([09d7ecd](https://github.com/jinshuju/cli/commit/09d7ecdd7034e1de3dd5893aab69abf48c685152))
* **form,table:** move forms and tables to the trash with form delete and table delete, previewed with --preview ([#122](https://github.com/jinshuju/cli/issues/122)) ([ed2f504](https://github.com/jinshuju/cli/commit/ed2f50479daeca74faddff26f0545a7d2d8f95e9))


### Fixes

* keep multipleOf, minProperties and maxProperties, which the published openapi.yaml now uses ([f2c3348](https://github.com/jinshuju/cli/commit/f2c334800353fff3ca99dec08e0c4094ada51c86))
* **routine:** say only formula and form association fields cannot be watched ([5804e85](https://github.com/jinshuju/cli/commit/5804e857250618e70bed8136386aa12d1946553b))

## [0.26.0](https://github.com/jinshuju/cli/compare/v0.25.1...v0.26.0) (2026-11-17)


### ⚠ BREAKING CHANGES

* `form get`, `table get`, `field list` and the answers of `field add`, `field update` and `field update-choices` give fields in the 2026-11-12 shape: write type names, settings flat on the field instead of under `validation`, and choices as `{api_code, value, ...}`. `form get` and `table get` give `fields` as a list of field objects instead of one-key objects keyed by api_code.

### Features

* ask for API version 2026-11-12, and pass fields on in the shape a field write takes ([bc5513e](https://github.com/jinshuju/cli/commit/bc5513eb7f534380dbc14a02d3c3b71e817f1931))
* follow openapi.yaml changes to aggregateEntries, aggregateFormViewEntries, aggregateTableEntries and 32 more ([1a21675](https://github.com/jinshuju/cli/commit/1a21675c174dd8ab9e1aead3b817d2eb44f614fb))


### Fixes

* keep exclusiveMinimum and exclusiveMaximum, which the published openapi.yaml now uses ([5aa4361](https://github.com/jinshuju/cli/commit/5aa43611b8d431acb0acae415b49ea495460056c))

## [0.25.1](https://github.com/jinshuju/cli/compare/v0.25.0...v0.25.1) (2026-11-17)


### Fixes

* **field:** keep unusable_features beside the fields a field command answers with ([#113](https://github.com/jinshuju/cli/issues/113)) ([8f252d7](https://github.com/jinshuju/cli/commit/8f252d7f03f485e1058ae105efe33346b6e6b34f))

## [0.25.0](https://github.com/jinshuju/cli/compare/v0.24.0...v0.25.0) (2026-11-17)


### Features

* **message:** estimate a message with message send --estimate, sending nothing ([#110](https://github.com/jinshuju/cli/issues/110)) ([a1b16a3](https://github.com/jinshuju/cli/commit/a1b16a3c2b611cc1cd6f6bb37eb28c8e18188b54))


### Fixes

* **routine:** read a schedule string in --json as --schedule reads it ([#112](https://github.com/jinshuju/cli/issues/112)) ([a132a74](https://github.com/jinshuju/cli/commit/a132a74df8f28e2079b1c1352d71b8ee64eb8ebf))

## [0.24.0](https://github.com/jinshuju/cli/compare/v0.23.0...v0.24.0) (2026-11-13)


### ⚠ BREAKING CHANGES

* with `--output json`, a payload refused before sending (exit code 2) gives `error.errors[]` as `{ pointers: string[], message }` instead of `{ pointer: string, message }`, the shape of API v1's 400.

### Features

* **entry:** review red envelopes, cancel reservations and redeem prizes with entry state-flow ([c3fe233](https://github.com/jinshuju/cli/commit/c3fe23350e03ad7b836534d9e4f4a353929d0410))
* follow openapi.yaml changes to createForm, createNotificationRule, createRoutine and 8 more ([7ef44da](https://github.com/jinshuju/cli/commit/7ef44dad246c40f58a9bdb509832077f3938d0f1))
* **form:** set a quick payment form's mode and auto delivery with form quickpay get and edit ([e69e90b](https://github.com/jinshuju/cli/commit/e69e90bf670331c66ffa70eb8ffa8b8483e67487))
* **form:** set up a form's lucky wheel with form wheel-fortune get, edit and export-vouchers ([77e27c9](https://github.com/jinshuju/cli/commit/77e27c9e82331285721e439c5c6817cbf8342f81))
* give preflight's --output json errors as pointers, the shape API v1 answers in ([887e78a](https://github.com/jinshuju/cli/commit/887e78a8abf992db53590c1d77ce7b321167fb20))
* print what a refusal carries besides its reason, a line a field under it ([#109](https://github.com/jinshuju/cli/issues/109)) ([82f692c](https://github.com/jinshuju/cli/commit/82f692cf9db3a44060417c0fab51488a2d433959))


### Fixes

* say each reason of a 400 on one line, reading the places API v1 gives as pointers ([#98](https://github.com/jinshuju/cli/issues/98)) ([639b2b7](https://github.com/jinshuju/cli/commit/639b2b76adc6f83f2e350fad7f7b422c6d60e203))

## [0.23.0](https://github.com/jinshuju/cli/compare/v0.22.0...v0.23.0) (2026-11-10)


### Features

* **message:** push entries or JSON of your own to a webhook with --form/--entry and --body ([db07ce8](https://github.com/jinshuju/cli/commit/db07ce8994d3211cf5c59a24302a3925106897d8))

## [0.22.0](https://github.com/jinshuju/cli/compare/v0.21.0...v0.22.0) (2026-11-05)


### Features

* **message:** find the channel message send needs with message channel list and get ([fc7b6e7](https://github.com/jinshuju/cli/commit/fc7b6e714fd0c08dc3f4d4d4ed37b4b86f40fa21))
* **message:** give an SMS template's variables to message send with --variable ([9445bfe](https://github.com/jinshuju/cli/commit/9445bfe61becb094c2b0c520cf4086719890e79a))
* **message:** send one message through a registered channel with message send ([4ae0b3a](https://github.com/jinshuju/cli/commit/4ae0b3ad88b57c320455e3ede99af375e543b0ab))

## [0.21.0](https://github.com/jinshuju/cli/compare/v0.20.0...v0.21.0) (2026-11-05)


### Features

* follow openapi.yaml changes to aggregateEntries, aggregateFormViewEntries, aggregateTableEntries and 50 more ([#87](https://github.com/jinshuju/cli/issues/87)) ([3203a2a](https://github.com/jinshuju/cli/commit/3203a2a8b94db8668c203d87d852c3e0724f3077))
* follow openapi.yaml changes to getForm, createRoutine, updateExamSetting and 1 more ([#94](https://github.com/jinshuju/cli/issues/94)) ([9979ea2](https://github.com/jinshuju/cli/commit/9979ea2559a940c0cfcf0932c0f97220f75d62da))
* **form:** read an exam form's exam settings with form get --include exam_setting ([#93](https://github.com/jinshuju/cli/issues/93)) ([86f33d5](https://github.com/jinshuju/cli/commit/86f33d5939e8ad86bc0d8c0ec09746161199ebf1))
* look once at a payload before sending it, and say every reason the server refuses it for ([#89](https://github.com/jinshuju/cli/issues/89)) ([edf1733](https://github.com/jinshuju/cli/commit/edf17330682116c3688640996a83ac02cbe88d3c))


### Fixes

* keep uniqueItems, which the published openapi.yaml now uses ([#91](https://github.com/jinshuju/cli/issues/91)) ([352a9d2](https://github.com/jinshuju/cli/commit/352a9d211cd8d21213e3e1a75ad37a738f9c3f86))

## [0.20.0](https://github.com/jinshuju/cli/compare/v0.19.0...v0.20.0) (2026-10-29)


### Features

* **field:** list what a condition on each field takes with field filterable ([a67c71e](https://github.com/jinshuju/cli/commit/a67c71e429ce96aa58687dad8027c9defe9f857a))

## [0.19.0](https://github.com/jinshuju/cli/compare/v0.18.0...v0.19.0) (2026-10-29)


### Features

* declare SMS template variables with --variable ([885493e](https://github.com/jinshuju/cli/commit/885493e54b254db55b7a94e9aec7afba32e61d51))

## [0.18.0](https://github.com/jinshuju/cli/compare/v0.17.0...v0.18.0) (2026-10-28)


### Features

* find artifacts with `artifact list` ([5096cf1](https://github.com/jinshuju/cli/commit/5096cf199b3cb7c1a49dff674239345e4fadac45))
* follow openapi.yaml changes to checkFormFieldData, checkTableFieldData, createTable fields[].type ([9879739](https://github.com/jinshuju/cli/commit/9879739b1cc80890194e8e23689ede7c9691611a))
* keep the server's error code beside the reason in text output ([bb53777](https://github.com/jinshuju/cli/commit/bb537772586cdc1dd235bef56b5921843bb5a872))
* show and change who can open an artifact's share link ([237bbf7](https://github.com/jinshuju/cli/commit/237bbf71bdfa658cdc3c0e204b1f5af8715ea5d3))
* show the conversation that changed an artifact last in `artifact list` ([2530e36](https://github.com/jinshuju/cli/commit/2530e36524a21e32464d4cfbbcc5b2e1dcd48d6f))
* **sms:** list official templates with sms template list --scope official ([282cc41](https://github.com/jinshuju/cli/commit/282cc410460f2a124d3f40fafb36e7d8b03d237d))


### Fixes

* call artifacts artifacts, and say only an HTML one has a share link ([cd02d53](https://github.com/jinshuju/cli/commit/cd02d53034f18aad0846882e2aedb3bdb10f0308))
* keep notification log totals under --all and check signature images before uploading ([d580952](https://github.com/jinshuju/cli/commit/d5809529af97c2220ca88b0c0166c10cba7b1b2d))
* **notification:** take the SMS template as --template-id and its variables as repeatable --placeholder ([9e2af00](https://github.com/jinshuju/cli/commit/9e2af00cde972e803a68e230f8dc46130cfa17b7))

## [0.17.0](https://github.com/jinshuju/cli/compare/v0.16.0...v0.17.0) (2026-10-23)


### Features

* list what a notification rule sent, and the SMS and email tasks of a date range ([f5fae36](https://github.com/jinshuju/cli/commit/f5fae36b9460ceac1627707f0438b54c4f3ef872))

## [0.16.0](https://github.com/jinshuju/cli/compare/v0.15.0...v0.16.0) (2026-10-23)


### Features

* copy a form with its notification rules when asked ([8f6b3af](https://github.com/jinshuju/cli/commit/8f6b3af9c9392d021ecc7744c46cdc70571e2362))
* estimate and send SMS or email to the entries of a form ([7d1c4a8](https://github.com/jinshuju/cli/commit/7d1c4a81dca1ad5ec878d604c9482d004dfd1e23))
* manage a form's notification rules from the command line ([8cd4f97](https://github.com/jinshuju/cli/commit/8cd4f970da06c1654085975abc6c316765180f23))
* manage routines (自动任务) from the command line ([#66](https://github.com/jinshuju/cli/issues/66)) ([bd3e63e](https://github.com/jinshuju/cli/commit/bd3e63e046e1ce67d32b9994841fd9a9bba97deb))
* show the template ids in sms status ([d429995](https://github.com/jinshuju/cli/commit/d429995df87fb865a8f8d235f00dcd3f4c66ac16))

## [0.15.0](https://github.com/jinshuju/cli/compare/v0.14.0...v0.15.0) (2026-10-22)


### Features

* **account:** list which paid features the account's plan includes ([0175dad](https://github.com/jinshuju/cli/commit/0175dadb2109e2cd5f0b279507e4ac9b89ccdb97))
* list, apply for, change and delete SMS signatures and templates ([242a67b](https://github.com/jinshuju/cli/commit/242a67b8fd72806fd05ee23b4f26d2d137cd420b))
* say which folder a folder_token names with folder get ([19a29fe](https://github.com/jinshuju/cli/commit/19a29fe1eab1b7fb4ced611297d2a4e02494d756))


### Fixes

* say how each close rule is removed, now that the API takes it ([aaa715a](https://github.com/jinshuju/cli/commit/aaa715a93e7d23eb659a67ca7df1e76e229619e0))

## [0.14.0](https://github.com/jinshuju/cli/compare/v0.13.0...v0.14.0) (2026-10-21)


### Features

* follow openapi.yaml typing filters, sort, metrics, dimensions, checks ([f4c536c](https://github.com/jinshuju/cli/commit/f4c536cbf95ef910b1c9a2475515de50fa56861f))
* take the published openapi.yaml, which lists fields and form_tokens ([c3051ad](https://github.com/jinshuju/cli/commit/c3051ad385cc87a2daf1f2ef39681b783b58b981))


### Fixes

* give checkin delete a receipt instead of failing on its empty answer ([c4c8d2e](https://github.com/jinshuju/cli/commit/c4c8d2e8e2f30cb0f9fcc1915d73d1b3304474ba))

## [0.13.0](https://github.com/jinshuju/cli/compare/v0.12.0...v0.13.0) (2026-10-20)


### Features

* log in from a machine without a browser, by a code approved on another device ([4533c85](https://github.com/jinshuju/cli/commit/4533c8556672f20c6fce9029e9bc098d26c6a6a2))

## [0.12.0](https://github.com/jinshuju/cli/compare/v0.11.0...v0.12.0) (2026-10-16)


### Features

* follow openapi.yaml, and sync it daily by pull request ([c480893](https://github.com/jinshuju/cli/commit/c4808937cfad1fbdde8e236a77e84d233de72c3c))
* set up check-in for a form from the command line ([6675484](https://github.com/jinshuju/cli/commit/66754849df26d94f14a345f1dc74a60dd9c03816))


### Fixes

* leave how many containers entry count may name to the API ([2ae3056](https://github.com/jinshuju/cli/commit/2ae30563e9148163049778a8c340d74feb2959e3))

## [0.11.0](https://github.com/jinshuju/cli/compare/v0.10.0...v0.11.0) (2026-10-14)


### Features

* upload an image for a form or field description ([#49](https://github.com/jinshuju/cli/issues/49)) ([8a5faa4](https://github.com/jinshuju/cli/commit/8a5faa4317b8778263f74fa845b81226aa916e48))

## [0.10.0](https://github.com/jinshuju/cli/compare/v0.9.0...v0.10.0) (2026-10-14)


### Features

* count, aggregate and summarise the entries of a view with --view ([#47](https://github.com/jinshuju/cli/issues/47)) ([50ebb88](https://github.com/jinshuju/cli/commit/50ebb8819c537bece18bc185861ad2b6bbb0335d))

## [0.9.0](https://github.com/jinshuju/cli/compare/v0.8.0...v0.9.0) (2026-10-12)


### Features

* submit through a fill link with fill get and fill submit ([#45](https://github.com/jinshuju/cli/issues/45)) ([71b7cd8](https://github.com/jinshuju/cli/commit/71b7cd89ae7a5d2bbdac4a33273debfd54355779))

## [0.8.0](https://github.com/jinshuju/cli/compare/v0.7.0...v0.8.0) (2026-10-09)


### Features

* set a public query's header image with opensearch edit --header ([#43](https://github.com/jinshuju/cli/issues/43)) ([5ec4933](https://github.com/jinshuju/cli/commit/5ec4933a7e24bb162c89299d808055ae67a699d8))

## [0.7.0](https://github.com/jinshuju/cli/compare/v0.6.0...v0.7.0) (2026-09-30)


### Features

* stop --all at 200 pages so an agent caller can keep up ([#40](https://github.com/jinshuju/cli/issues/40)) ([f025eb0](https://github.com/jinshuju/cli/commit/f025eb02f31669169bc9f96b39b726e29c681f71))

## [0.6.0](https://github.com/jinshuju/cli/compare/v0.5.0...v0.6.0) (2026-09-30)


### Features

* **help:** open help with the version and colour headings at a terminal ([#38](https://github.com/jinshuju/cli/issues/38)) ([720fef5](https://github.com/jinshuju/cli/commit/720fef5da8fa7622c2de5173bfa52678dada38b6))

## [0.5.0](https://github.com/jinshuju/cli/compare/v0.4.0...v0.5.0) (2026-09-30)


### ⚠ BREAKING CHANGES

* **auth:** API key and secret authentication is removed, along with --api-key, --api-secret, JINSHUJU_API_KEY and JINSHUJU_API_SECRET. access_token, api_key and api_secret at the top level of the config file are no longer read; run `jinshuju auth login` again. auth status no longer reports the api_key_secret mode or sources.apiKey/apiSecret.

### Features

* **auth:** take every credential through auth login ([#35](https://github.com/jinshuju/cli/issues/35)) ([8a85dc2](https://github.com/jinshuju/cli/commit/8a85dc208d339af1e3d6d79d5a4b13cd80077962))
* split entry stats by day, week or month ([#37](https://github.com/jinshuju/cli/issues/37)) ([cfbc729](https://github.com/jinshuju/cli/commit/cfbc729ea61ba87d8edf755119e2a23fa44a43c6))

## [0.4.0](https://github.com/jinshuju/cli/compare/v0.3.0...v0.4.0) (2026-09-29)


### Features

* read merchant payments, refunds, payouts, invoices and SMS review status ([#32](https://github.com/jinshuju/cli/issues/32)) ([33fdca0](https://github.com/jinshuju/cli/commit/33fdca00441171279648edfff4584cf04dd692e2))

## [0.3.0](https://github.com/jinshuju/cli/compare/v0.2.0...v0.3.0) (2026-09-29)


### Features

* **account:** say who is signed in, which account get cannot ([#29](https://github.com/jinshuju/cli/issues/29)) ([d037c5f](https://github.com/jinshuju/cli/commit/d037c5fd61215b58427219c0df1acf39de477534))

## [0.2.0](https://github.com/jinshuju/cli/compare/v0.1.3...v0.2.0) (2026-09-23)


### Features

* --output jsonl, and --all that streams instead of gathering ([e69beb1](https://github.com/jinshuju/cli/commit/e69beb1b7008adf5a717704c3fc2b068c9f6c74f))
* exit codes that say what went wrong, and JSON errors for JSON callers ([7ea0668](https://github.com/jinshuju/cli/commit/7ea06685674c7d1328d652edb039db3b3edc5c4d))


### Fixes

* answer the questions an agent had to guess at ([b1b5e67](https://github.com/jinshuju/cli/commit/b1b5e6749005a779e3e4ab55c20681c3eba04e05))
* **auth:** a callback that fails while the browser opens is no longer unhandled ([1f2ad3a](https://github.com/jinshuju/cli/commit/1f2ad3a44a357db9e69814c99883f100255bc5a5))
* bound every wait, and read a broken config or token answer as what it is ([2f6c011](https://github.com/jinshuju/cli/commit/2f6c011f9d599733102071e4a3999314df10d914))
* **http:** give every request a deadline, and retry the ones worth retrying ([25d820c](https://github.com/jinshuju/cli/commit/25d820c84a4f29f7d1a4dd7e77d22e417e53ea77))

## [0.1.3](https://github.com/jinshuju/cli/compare/v0.1.2...v0.1.3) (2026-09-23)


### Fixes

* **upload:** declare the media type of an uploaded file ([6058737](https://github.com/jinshuju/cli/commit/60587379d48098b752a1514d64237e992607a24d))
* **upload:** declare the media type of an uploaded file ([ddf44e5](https://github.com/jinshuju/cli/commit/ddf44e52793cf0ede066a63e683b5d135f3d04fe))

## [0.1.2](https://github.com/jinshuju/cli/compare/v0.1.1...v0.1.2) (2026-09-23)


### Fixes

* report the version the package was actually published as ([573619f](https://github.com/jinshuju/cli/commit/573619f55151c76fa90e442b663547fa4f8dfd79))
* report the version the package was actually published as ([03e963b](https://github.com/jinshuju/cli/commit/03e963baafde0dae7a525ac63a12d09e2895c0b9))

## [0.1.1](https://github.com/jinshuju/cli/compare/v0.1.0...v0.1.1) (2026-09-23)


### Fixes

* keep the bin entries npm was silently dropping at publish ([b9e1673](https://github.com/jinshuju/cli/commit/b9e1673f511676ea27642d58d3c150ed5241a9f5))
* keep the bin entries npm was silently dropping at publish ([95a8c61](https://github.com/jinshuju/cli/commit/95a8c61bbdb55f38198e353b9b0fe2d0a6b1d004))

## 0.1.0 (2026-09-23)


### Features

* answer how many, how much and what shape without reading the data ([e97fe73](https://github.com/jinshuju/cli/commit/e97fe736bfc5f7442c4d8a6a8b0838cd3678c849))
* **auth:** accept an access token ([a5ef916](https://github.com/jinshuju/cli/commit/a5ef916c633d0fc0d5567b0f2bc43e0fe464df0e))
* command line interface for the Jinshuju Open API v1 ([70be356](https://github.com/jinshuju/cli/commit/70be356f57b5ae49d5c2e313465df2a6b0b7a4ea))
* form create and edit gain what the design asks for ([c282e3a](https://github.com/jinshuju/cli/commit/c282e3a27dd5b384160db23506de8a3b1fda7502))
* give the CLI everything it needs to change things, not just read them ([60ea892](https://github.com/jinshuju/cli/commit/60ea892fa04fc81c12cf78af182f46e8b679ae0d))
* import a spreadsheet, attach a file, set a theme image ([ba725d3](https://github.com/jinshuju/cli/commit/ba725d330ad9da277e8e509c7dc66f83eb2083b0))
* labels on a row, several name keywords, a table that can move ([e5089c9](https://github.com/jinshuju/cli/commit/e5089c9fd6adf90ec20fc46b9bcff6d8340c5ed3))
* let a listing ask for a smaller page with --limit ([a263ce4](https://github.com/jinshuju/cli/commit/a263ce45260e18da7f2138e7310d84cd2818bbc1))
* say what goes in --json, and what a field may be ([840ca16](https://github.com/jinshuju/cli/commit/840ca168d7447c2ea542e52a162b3336e095066f))
* search across forms, count by day, and read what you filled in ([8313f17](https://github.com/jinshuju/cli/commit/8313f1786af7d29acbcde40fd058192602fc332f))
* wait for an import, look one up later, and show progress while waiting ([16bb425](https://github.com/jinshuju/cli/commit/16bb42533fd8d9554d771ac8e8fb2f98c9b868fb))


### Fixes

* entry aggregate printed its rows as JSON ([d42a3ec](https://github.com/jinshuju/cli/commit/d42a3ec609ef36109ba50105d54b257eded2d110))
* errors said less than the server did ([d506a7a](https://github.com/jinshuju/cli/commit/d506a7a2703dc5d93e443319c49278efc098e3b7))
* four ways a command answered without saying so ([7ad170b](https://github.com/jinshuju/cli/commit/7ad170b470927346d2737b9ceff105cc03e70ab6))
* make the built entry point executable ([a08a8bb](https://github.com/jinshuju/cli/commit/a08a8bbce4fc59464e8c92ea2964c3a6f08fd90e))
* text output dropped the values it was asked to show ([e01a5ba](https://github.com/jinshuju/cli/commit/e01a5ba93fa277213bbd772e04a6e786f560ad4e))
* the payload example in help did not work ([6bb7180](https://github.com/jinshuju/cli/commit/6bb7180956e18b1e4e424bef20f9b3911b7bd3f4))
* three parsing bugs a code review found, all of them reproducible ([e5d40ab](https://github.com/jinshuju/cli/commit/e5d40ab88d5631888e84129726e9d92bdeb30de4))
* what the CLI knew but never said ([904a72c](https://github.com/jinshuju/cli/commit/904a72ce2965539e77fb38fb7c1c235b93613733))


### Chores

* cut the first release as 0.1.0 ([4de15d5](https://github.com/jinshuju/cli/commit/4de15d5a4dcee31138d74e30cd5c65497cd8a160))
