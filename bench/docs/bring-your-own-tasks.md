# Bring your own tasks

[← bench home](../README.md) · [task reference](tasks.md) · [method](method.md) · [compare two setups](how-to/benchmark-an-agent.md)

## The problem

The bench ships with tasks written for Konductor. Your team wants to test its own agent on its own work. You need
a way to hand the bench a folder of tasks without editing the bench itself.

A **task pack** is that folder. You pass it with `--extra-tasks <pack-dir>`. The bench loads it next to its own tasks,
hides it from the agent, and scores it the same way.

## Before you start

- Node 22 or later and a clone of the bench branch. Writing and checking a pack is free.
- Running a pack starts an agent, so that step is paid and needs a cap. Read [Safety and caps](safety-and-caps.md).

## The format

A task pack is a folder:

```text
<pack-dir>/
  <task-id>.json          one file per task; the file name is the task id
  fixtures/<fixture>/     the starting files the agent gets, one folder per fixture
  hidden/<name>/          optional: hidden acceptance tests (the "tests" check type)
```

Each task file follows the schema [`bench/schema/task.schema.json`](../schema/task.schema.json). The bench already
had this schema, so a pack uses it as it is; there is no second schema. The fields a first task needs:

| Field | What it holds |
| --- | --- |
| `id` | The task id. Unique across the bench's tasks and every pack you load. |
| `class` | The kind of task. Use `simple` for a small, self-contained job. |
| `target` | The skill or agent under test, or `null` for none. |
| `prompt` | The request, in a user's words. It must end with the fixed sentence below. |
| `fixture` | The folder under `fixtures/` the agent starts in. |
| `timeoutSec` | How long a run may take. |
| `checks` | Code checks run on the agent's files after the run. No model is needed for these. |
| `rubric` | What a judge scores that code cannot check, each with a weight. |
| `tiers` | Labels such as `lite`. |

Every prompt ends with this sentence. Runs have no person to answer, so an agent that asks a question would stop
with nothing done:

```text
Do not ask me questions; if something is unclear, make a reasonable assumption, list your assumptions in your final message, and finish the work.
```

Two rules keep a task honest. At least one check must fail on the untouched fixture, so doing nothing cannot pass.
And a pack cannot hold a "real" task (one built from a cached outside repository); those live in the bench only.

## Two worked examples

Both are in [`docs/examples/task-packs/`](examples/task-packs/). A test loads them, checks that the untouched
fixture fails and that a solved copy passes (`runner/test/task-pack-examples.test.js`).

**1. Add up a column** ([`csv-total`](examples/task-packs/csv-total/csv-total.json)). The fixture is one small CSV
file. The agent writes the total to `total.txt`. Three checks: the file exists, it holds `42`, and the CSV is unchanged.

**2. Fix an off-by-one bug** ([`fix-range`](examples/task-packs/fix-range/fix-range.json)). The fixture holds
`range.js`, which leaves out its last number. One `cmd` check calls the function with three inputs. A second check
makes sure the agent did not touch the notes file.

## Steps

1. Make a folder for your pack, with one fixture folder under `fixtures/`.
2. Write one task file per task. Copy an example and change it.
3. Check the pack loads. This is free and starts no agent:

```bash
node -e "const t=require('./bench/runner/lib/tasks.js').loadTasks(undefined,{extraDirs:['<pack-dir>']});console.log([...t.values()].filter(x=>x.extraDir).map(x=>x.id))"
```

   It prints your task ids, or the first error with the file and field.

4. Run it (paid). Pick your tasks with `--tasks`, the arms to compare with `--arms`, and set a cap:

```bash
node bench/runner/bench.js run --suite lite --extra-tasks <pack-dir> --tasks csv-total,fix-range --arms vanilla,main --replicates 3 --budget-credits <cap> --out <out-dir>
```

5. Make the report. Pass the same pack so the report can find the tasks:

```bash
node bench/runner/bench.js report --run <out-dir> --extra-tasks <pack-dir>
```

## Reading the result

The report is `report.md` in `<out-dir>`, with `report.json` beside it. Each task shows its check pass rate per arm,
then the judge score, then cost. The fields are described in [Method: the verdict format](method.md). Read the run count beside
each figure: with fewer than three runs per arm, a gap is not a result.

## Appendix

- Every field and check type, with the rules the loader enforces: [Benchmark tasks](tasks.md).
- Check types: `file_exists`, `contains`, `not_contains`, `min_matches`, `labelled_findings`, `fixture_unchanged`,
  `cmd` and `tests`. A new read-only check type is a plugin: [Write a plugin](write-a-plugin.md#a-check-type).
- A fixture folder may be missing from the pack. The loader then looks in the bench's own `bench/fixtures`.
- The whole pack folder is hidden from the agent during a run, so it cannot read the checks or hidden tests.
- A suite file can name pack folders in `extraTasks`, so a suite needs no `--extra-tasks`.
- Planned: shipping the Konductor corpus as a pack of its own ([BACKLOG.md](../BACKLOG.md), B-035 and B-036).
