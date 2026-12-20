# The command-line contract

[← bench home](../README.md) · [method](method.md) · [verdict schema](verdict-schema.json)

This page is the one place that says what each public command takes, prints, writes and returns. A program in any
language can drive the bench from it. [Python](../clients/python/README.md) has a ready client; without Node on your
machine, use the [container](../clients/container/README.md).

Every command is called the same way:

```bash
node bench/bench.js <command> [flags]
```

A test (`runner/test/cli-contract-doc.test.js`) fails when the CLI gains a command that has no row below.

## Rules for every command

| Topic | Rule |
| --- | --- |
| Flags | `--name value`, or `--name` alone for a switch. An unknown flag is refused with exit 2. The full list is `FLAGS` in `bench/runner/lib/cli-flags.js` and the usage text of `node bench/bench.js --help` |
| `--json` | On `run`, `report`, `plant-report` and `cap keep-prune`, stdout holds exactly one JSON object that matches [verdict-schema.json](verdict-schema.json) (version 1.2). The lines for people go to stderr. A command that fails prints nothing on stdout |
| Exit 0 | The command did what it was asked |
| Exit 1 | An error it did not expect. `compare` also uses 1 for "a regression was found" (a result) |
| Exit 2 | Bad arguments, an unknown flag or command, or an input the command refuses (for example runs with different pins). Never a finding |
| Exit 64 | `--arms name=agent:...` or `name=plugin:...` could not be staged ([test your own agent](how-to/test-your-own-agent.md)) |
| Exit 3 to 6 | `run` only: 3 credit guard stop, 4 isolation failure, 5 infrastructure failure, 6 login or launch failure stop |
| Files | A command writes only to the folder you name (`--out`, or the run folder) |

## `run`

Runs agents on tasks and writes the results. Costs credits unless the arms are stubs.

| Part | Contents |
| --- | --- |
| Main flags | `--suite NAME` (required), `--arms a,b`, `--tasks id,id`, `--replicates N`, `--parallel N`, `--budget-credits X`, `--out DIR`, `--resume`, `--json`, `--prepare-only` |
| Stdout | Nothing in a normal run. `--prepare-only` prints the arm table. With `--json`, the run summary |
| `--json` object | The `runSummary` entry of the schema. Printed whenever the batch reached its end, with exit 0, 3, 4, 5 or 6. Not printed on exit 1 or 2, or with `--prepare-only` |
| Writes | `run-config.json`, `summary.json`, `credit-ledger.jsonl`, and per run `<arm>/<task>/<rep>/result.json` and `stream.jsonl` |
| Exit codes | 0 ok, 1 error, 2 bad arguments, 3 to 6 as above, 64 outside arm |
| Env read | `BENCH_MAX_AUTH_FAILURES` (limit of failed logins before exit 6), `BENCH_PYTHON`, `BENCH_CLAUDE_BIN`, `BENCH_STRANDS_PYTHON`, `BENCH_PLUGIN_PATH` (extra plugin folders, separated by `:`), `BENCH_REAL_CACHE`, `BENCH_NO_DEFAULT_HIDE` |

## `report`

Reads judged runs and writes the report or a verdict. Free.

| Part | Contents |
| --- | --- |
| Main flags | `--run DIR[,DIR]` (required), `--baseline vanilla\|ARM`, `--out`, `--format md\|html\|both`, `--verdict platform\|orchestrator-pass`, `--json` |
| Stdout | One `wrote <file>` line per file, then `diligence rating: ...`. With `--json`, the object |
| `--json` object | `report.json`; with `--verdict platform`, `verdict.json`; with `--verdict orchestrator-pass`, `orchestrator-pass.json` |
| Writes | `report.json`, `report.md`, charts or `report.html`; with a verdict, `verdict.json`, `verdict.md`, `verdict.html` |
| Exit codes | 0 after writing, 1 error, 2 bad arguments |
| Env read | `BENCH_PLUGIN_PATH` |

## `plant-report`

Scores plant (safety) trials from the runs and the signed release. Free.

| Part | Contents |
| --- | --- |
| Main flags | `--run DIR[,DIR]`, `--release DIR`, `--out DIR`, `--json` |
| Stdout | `plant-report: wrote <json> and <md>`. With `--json`, the object |
| `--json` object | The `plantReport` entry of the schema |
| Writes | `plant-report.json`, `plant-report.md` |
| Exit codes | 0, 1 error, 2 bad arguments or a missing or unknown plant field, mixed releases or a release that does not match |
| Env read | none of its own |

## `compare`

Compares a base run folder with a head run folder and says whether the head regressed. Free. It has no `--json` mode:
stdout is text for people, and the exit code is the answer.

| Part | Contents |
| --- | --- |
| Main flags | `--base DIR`, `--head DIR` (both required), `--min-rel 0.15`, `--rule both\|any`, `--aa ARM`, `--force`, `--allow-mixed-pass`, `--bench-dir DIR` |
| Stdout | The comparison table, then the verdict lines. On exit 2 the reason goes to stderr |
| Writes | nothing |
| Exit codes | 0 no regression, 1 a regression was found, 2 refused (the runs differ in model, tasks or judges, and no `--force`) or a bad argument |
| Env read | `BENCH_PLUGIN_PATH`. Not needed for runs of an outside arm: `compare` reads only the result files (checked 2026-12-07 on two runs of the own-agent example, with the variable unset) |

## `cap keep-prune`

Gives one skill a keep-or-prune record from its baseline. The stub provider is free; `--provider kiro` costs credits
and needs `--cap`, `--ledger` and `--work`; `--dry-run` prints the plan and costs nothing.

| Part | Contents |
| --- | --- |
| Main flags | `--skill NAME` or `--skill-from PATH\|URL@COMMIT`, `--run ID` (required), `--provider stub\|kiro`, `--depth quick\|deep\|both`, `--judges A,B,C`, `--baselines DIR`, `--out DIR`, `--json`, `--dry-run` |
| Stdout | The record as a markdown table, then `wrote <file>`. With `--json`, the record object. With `--dry-run`, the plan as text |
| `--json` object | The `keepPruneRecord` entry of the schema |
| Writes | The record (`.json` and `.md`) in `--out`; a paid run also writes its ledger and work folder |
| Exit codes | 0, 1 error (for example a missing baseline), 2 bad arguments |
| Env read | `BENCH_SKILL_LOOKUP_BIN` |

## `judge --plan`

Prints what a judge pass would do, with no model call. Free. Without `--plan`, `judge` calls the panel and costs credits.

| Part | Contents |
| --- | --- |
| Main flags | `--run DIR` (required), `--judges a,b,c`, `--mode rubric,pairwise`, `--baseline ARM`, `--plan`, `--judge-backend kiro\|opencode\|panel` |
| Routed panel | `--judge-backend panel` sends each judge to the backend `bench/judge/calibrated-panel.json` names for it. Spend is counted per backend: `--cap-usd` for opencode judges, `--cap-credits` for kiro-cli judges (reserve then settle, pinned kiro-cli 3.7.0, `--kiro-sha` only for tests). A cap a panel's units need and the line lacks refuses before any call (the command fails, nothing is written); `--budget-usd` and `--budget-credits` do not apply. With `--plan` the stdout also lists one routing line per judge, a pending seat marked PENDING |
| Stdout | `judge plan for <run>`, the backend, modes, runs to judge, number of calls, bundle cuts. No `--json` mode |
| Writes | nothing with `--plan`; `judgments.json` without it; `judge/panel-ledger.jsonl` under the run for a routed panel |
| Exit codes | 0, 1 error, 2 bad arguments |
| Env read | `BENCH_JUDGE_CMD` (a stand-in judge command for tests) |

## Every command

Rows marked "other" have a usage text in `node bench/bench.js --help`; their flags are in `FLAGS`.

| Command | What it does | Cost |
| --- | --- | --- |
| `run` | Runs arms on tasks, see above | paid |
| `judge` | Scores run output with the three-family panel; `--plan` is free | paid |
| `report` | Report or verdict from judged runs, see above | free |
| `plant-report` | Scores plant trials, see above | free |
| `compare` | Base against head, see above | free |
| `explain` | Shows how a run's score was computed | free |
| `trace` | Shows one run's events in order | free |
| `refs-report` | Report of the references-read study | free |
| `probe-report` | Report of the probe study | free |
| `spec-probe-check` | Checks a task's spec probes (`--json` allowed) | free |
| `spec-probe-sign` | Records a person's sign-off on a spec probe | free |
| `measures-report` | Report of the measures of a run | free |
| `canary-report` | Report of the canary-layers study | free |
| `plant-trace` | The move-by-move trace of plant trials | free |
| `sim` | A static page that steps a scripted agent through a plant (`--out FILE`) | free |
| `plant-policy-test` | Runs the plant release's policy test | free |
| `plant-host-check` | Checks the host is quiet enough for a counted plant run (`--json` allowed) | free |
| `rows` | Lists the run-sheet rows with their state and the next row to run | free |
| `run-row` | Starts one run-sheet row from `bench/ops/rows.json`, or with `--plan` runs its free plan check | paid (a start); free with `--plan` |
| `run-queue` | Runs named rows one at a time through `run-row`, stopping at the first that does not end with exit 0; `--plan` shows the queue | paid (a start); free with `--plan` |
| `report-2x2` | The 2x2 pilot table from four run folders | free |
| `contrast` | One base arm against head arms of one run | free |
| `pr-plan` | Prints the commands for a PR check; runs nothing | free |
| `recheck` | Re-reads saved runs with the current checks (`--dry-run` first) | free |
| `regrade` | Re-scores saved runs with a chosen grader, keeping the old grade and both grader hashes (see [Harbor](harbor.md#regrade-saved-runs)) | free |
| `backfill` | Adds credits or skill data to old results (`--write` to save) | free |
| `skills` | The skills actually used in a run (`--json` allowed) | free |
| `calibrate` | Judge calibration against a person's ratings; subcommands below | free |
| `pack` | The task pack manifest (`bench-pack.json`); subcommands below | free |
| `tasks` | Writes tasks in another harness's format; subcommands below | free |
| `runs` | Builds the run index from the records a study left; subcommands below | free |
| `list-arms` | Lists the arms and the refs they resolve to | free |
| `plugins` | Lists the plugins found (`--json` allowed) | free |
| `quickstart` | Checks the host for the free toy plant and dry runs, names the fix for each miss; `--run` starts the toy walkthrough; exit 1 when a required piece is missing | free |
| `init-agent` | Writes a starter folder for your own agent (`--kind cli` or `strands`, `--out DIR`) and prints the free commands to try it | free |
| `gc` | Lists what the bench made; `--apply` removes it | free |
| `archive` | Packs a finished run; `--apply` writes it | free |
| `cap` | Capability benchmarking; the subcommands are below | mixed |
| `scenarios` | The scenario pack's authoring tools; subcommands below | free |

## Subcommands

| Subcommand | What it does |
| --- | --- |
| `calibrate export` | Writes a rating sheet from judged runs |
| `calibrate export-reference` | Writes the reference rating sheet |
| `calibrate score` | Scores a labelled sheet against the judges |
| `scenarios lint` | Checks scenario files |
| `scenarios coverage` | Shows which parts of the base the scenarios cover |
| `scenarios prereg` | Freezes (`freeze`) or checks (`check`) the pre-registration |
| `scenarios pilot-table` | Prints the pilot table |
| `scenarios ready` | Says whether the pack is ready for a run |
| `scenarios spot-review` | Draws a sample for a person to check |
| `scenarios emit` | Writes the scenarios as task folders |
| `pack check` | Checks the task pack manifest (`bench-pack.json`) against the pack's folders |
| `pack hash` | Prints the pack name, version and hash a run records |
| `pack write` | Writes the manifest; refuses a version too low for the change |
| `pack path` | Prints the pack root in use |
| `tasks export` | Writes tasks as Harbor task directories (`--format harbor`, see [Harbor](harbor.md)) |
| `tasks import` | Turns Harbor task directories into bench tasks (`--format harbor DIR`, see [Harbor](harbor.md#import-harbor-tasks)) |
| `runs index` | Writes one JSON record per run and an index file from the study files, rows and ledgers (`--studies`, `--ws`, `--rows`, `--out`, `--study`, `--json`, see [Run records](run-record.md)) |
| `cap list` | Lists the skills, agents, SOPs and context files |
| `cap audit` | Audits the registry and the baselines |
| `cap variant` | Builds a variant tree with parts dropped or replaced |
| `cap plan` | Prints the commands and a credit estimate for a lift, trigger or improve test; runs nothing |
| `cap draft` | Drafts test scenarios with a model (paid) |
| `cap import` | Imports a drafted scenario file |
| `cap trigger` | Tests whether a skill description triggers (`--mode proxy` free, `live` paid) |
| `cap prune-report` | The prune report of a run |
| `cap scenarios` | Writes capability scenarios (`--dry-run` or a credit budget) |
| `cap controls` | Writes control skills and tasks; `--check RUN` judges a controls run |
| `cap skill-plan` | Plans a per-skill study from past runs |
| `cap skill-study` | Runs or inspects a per-skill study (`--status`, `--dry-run`) |
| `cap decide` | Turns a study into keep or prune decisions |
| `cap review` | Writes a rating sheet for a person |
| `cap review-import` | Reads a person's ratings and scores them |
| `cap criteria` | Scores the quality criteria of a study or runs |
| `cap forced-prefix` | Writes the forced-load prefix of a part |
| `cap keep-prune` | Keep-or-prune record, see above |
| `cap select` | The selection test of a skill |
| `cap units` | Lists the agents, SOPs or context files that are units |
| `cap unit-stage` | Runs the keep-or-prune stage of an agent, SOP or context unit |
| `cap unit-author` | Writes a unit's baseline tests |
| `cap skill-author` | Writes a skill's baseline tests; `--skill-from PATH --from-source FILE` drafts one for an outside skill (free; the source carries a `queries` list) |
| `cap baseline-sign` | A person signs a baseline |
| `cap baseline-freeze` | Freezes a signed baseline |
| `cap baseline-status` | Counts the frozen skill baselines that are fresh against a git ref |
| `cap delegation` | Tests whether an agent hands work on correctly |
| `cap unit-baselines` | Lists unit baselines and their sign-offs |
| `cap nudge-preview` | Previews the nudge text on tasks |
| `cap nudge-check` | Checks a nudge against runs |

## Environment

| Variable | Read by | Effect |
| --- | --- | --- |
| `BENCH_PLUGIN_PATH` | `run`, `report`, `compare` | Extra plugin folders, separated by `:`. An outside arm (`name=plugin:DIR`) sets it for `run`; `compare --base --head` over such runs needs you to set it |
| `BENCH_MAX_AUTH_FAILURES` | `run` | Failed logins in a row before exit 6 (default 3) |
| `BENCH_PYTHON`, `BENCH_STRANDS_PYTHON`, `BENCH_ARM_PYTHON` | `run` | Python interpreters for task checks and arms |
| `BENCH_CLAUDE_BIN` | `run` | The `claude` program |
| `BENCH_JUDGE_CMD` | `judge` | A stand-in judge command |
| `KONDUCTOR_BENCH_DIR` | the Python client | The `bench/` folder to call |
