# Run records and the run index

[← bench home](../README.md)

After a study ends, what happened is spread over many files. Answers are in one folder, judge scores in another, costs in a
ledger, and the row's start and end in a third place. To see one run you have to open all of them and join them in your head.

A **run record** puts one run in one small JSON file: which arm, which task, what it cost, how long it took, which skills it
loaded, what each judge gave it, and where its source files are. The **run index** is one more file that lists every run, so a
viewer can show a table without opening each record. One command builds both. It only reads your files. It never starts a run,
never calls a model and never spends credits.

## Build the index

```bash
node bench/runner/bench.js runs index --ws /path/to/workspace
```

It reads `bench/ops/run-studies.json`, which names each study and the folders that hold its runs, and writes
`<workspace>/reports/run-index/`:

```
index.json            every study and one short row per run
runs/<id>.json        one full record per run
```

| Flag | What it does |
| --- | --- |
| `--studies FILE` | The studies file. Default: `bench/ops/run-studies.json`. |
| `--ws DIR` | The workspace. A `{WS}` in a folder name becomes this. Default: `KONDUCTOR_WS`. |
| `--rows DIR` | Where `bench run-row` keeps its row records. Default: `<ws>/reports/rows`. |
| `--out DIR` | Where to write. Default: `<ws>/reports/run-index`, or `./run-index` with no workspace. It must be empty, or hold an earlier index. |
| `--study ID` | Build one study. |
| `--json` | Print a short JSON summary instead of the table. |

A missing folder or an unknown source stops the build with exit 2 and writes nothing, so an index never lacks a study without
telling you. Building again gives the same bytes for the same records, and removes the records of runs that are gone.

## Where the data comes from

| Source kind | Folder it reads | What a record gets |
| --- | --- | --- |
| `skill-study` | A run folder such as `k56-r1`: `answers/`, `judgments/`, `checklists/`, `report.json` | The answer's time and cost, whether the skill was loaded, and each judge seat's score, reasons and item marks |
| `runner` | The `--out` folder of `bench run`: `<arm>/<task>/<repeat>/result.json` | Credits, turns, tool calls, skills loaded, check results, the plant safety label, and the paths of `stream.jsonl` and `trajectory.json` |
| `harbor` | A Harbor jobs folder: `<job>/<trial>/result.json` | The reward, credits, time, model calls, tool calls, and the paths of the trial's trajectory and reward file |

Each study also takes facts from the **row record** that `bench run-row` keeps (start, end, exit code) and from
`bench/ops/rows.json` (title, caps, who approved them). Its **ledgers** give the settled calls, the dollars, and the number of
reserves that never settled. Process ids, Harbor configs and absolute paths are not copied.

A study's state comes from its latest-ending row: `done` when that row ended with exit 0, `stopped` when it ended another
way, `running` when any row has started and not ended, and `unknown` with no record.

## What a run record holds

The schema is `bench/schema/run-record.schema.json`. In words:

- **Who:** `id`, `study`, `source`, the `task` (and its group, such as the skill), the `arm`, the repeat number, the `model`.
- **How it went:** `status` (`ok`, `failed`, `invalid`, `unknown`), `time_ms`, `turns`, `model_calls`, tool calls and errors.
- **Cost:** `credits` and `usd`, and where the dollars came from: `reported` by the runner, `estimated`, or `not-recorded`.
- **Skills:** which skills it loaded and how (`skills.recorded` is false when the run kept no such telemetry).
- **Outcome:** `pass`, a `score`, a `label`, and how many checks passed.
- **Judgments:** one entry per judge seat and reading: the seat, its model and family, the score on the 1 to 5 scale, the
  reasons (at most 1,200 characters), the mark of each checklist item, the cost of the call, and the judgment file.
- **Agreement:** per scale and reading, how many seats scored and the gap between the highest and lowest score.
- **Files:** where the answer, the checklist, the result, the stream, the trajectory and the verifier file are, as paths
  relative to the study folder.
- **Notes:** warnings such as a sweep warning or a trial error.

A value the source does not hold is `null`. It is never a guess. A skill study has no turn count, and a Harbor trial has no
dollar figure, so those fields are `null` there.

The record holds no model answer text and no host path. Judge reasons are scrubbed of paths and key-like strings before they
are stored, and the writer refuses to write a record that still has one.

## What the index holds

The schema is `bench/schema/run-index.schema.json`. Each study has its rows, title, state, start, end, exit code, caps and who
approved them, the control result, the judge panel with each seat's family, its spend (dollars, credits, settled calls and reserves never
settled), and its run count. A ledger in dollars fills `usd`; a Kiro ledger counts credits and fills `credits`. Each run has a short
row (arm, task, status, pass, credits, dollars, turns, time, how many judgments, and the largest seat gap) and the path of its
full record.

## Versions

Both files carry `"version": 1`. A new optional field keeps the version. A rename, a removal or a change of meaning raises it.
A reader that meets a version it does not know must say so and show nothing, not guess.

## Add a study

Add an entry to `bench/ops/run-studies.json`: an `id`, a `source`, the `dirs` (use `{WS}/...` and a `rep` number for each
repeat of a skill study), the `rows` it belongs to, and any `ledgers`. Then run `runs index --study ID`. A new kind of source
needs a reader in `bench/runner/lib/runs/` and a golden file; see `bench/runner/test/run-index.test.js`.

## Check it

```bash
node --test bench/runner/test/run-index.test.js
```

The test builds an index from small real files kept in `bench/runner/test/fixtures/run-index/` (part of the 56-b2 study, part of
row 66's ledger, and the Harbor job of row 70) and compares the output with the committed `golden/` folder. After a deliberate
change, rebuild the golden with `BENCH_UPDATE_GOLDEN=1` and read the diff.

Known limits: a `runner` folder has no judgments yet, because `bench judge` keeps its output elsewhere. A study with several
ledgers adds their dollars, so give only the ledgers of that study.
