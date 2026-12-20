# Bring your own tasks and your own agent

[← bench home](../../README.md) · [method](../method.md) · [task reference](../tasks.md) · [write a plugin](../write-a-plugin.md)

## The problem

You want to test your own agent on your own work. The bench ships tasks written for Konductor, and you do not want
them. You need three things: a way to write tasks the bench can score, a way to plug in your agent as it is, and a
way to read the result.

This guide does all three with one tiny task that has nothing to do with Konductor: fix a Python word counter.

## Before you start

**Node is required.** The harness is written in Node. You need Node 22 or later to run it, even when your tasks and
your agent are in Python or TypeScript. You write no Node code for the tasks. To plug in an agent you write one small
Node file (about 150 lines, copied from a template). `run`, `report` and `plant-report` take `--json`, which prints
one JSON object on stdout, so a program in any language can read the result. A Python wrapper and one page of every
command's arguments are planned but not built ([BACKLOG.md](../../BACKLOG.md), B-034).

You also need `git`, a clone of the bench branch, and Python 3 for this example. Steps 1 to 5 are free. Step 6 runs
your agent, which costs whatever your agent costs, so it needs a cap ([Safety and caps](../safety-and-caps.md)).

If you only want the method, not our code, read [Method](../method.md). It is written so you can apply it in any
language.

## The parts of a task

A task pack is a folder you pass with `--extra-tasks <pack-dir>`. The bench loads it next to its own tasks and hides
the whole folder from the agent during a run.

| Part | Path in the pack | Who sees it | Job |
| --- | --- | --- | --- |
| Task file | `<id>.json` | the bench | the prompt, the checks, the time limit |
| Fixture | `fixtures/<id>/` | the agent | the starting files the agent works in |
| Hidden tests | `hidden/<id>/` | the bench only | laid over the agent's files after the run, then run |
| Reference answer | `solutions/<id>/` | the bench only | a correct answer, to prove the tests can pass |
| Lazy answer | `answers/<id>/lazy/` | the bench only | a half-done answer, to prove the tests catch it |
| Second answer | `answers/<id>/alt/` | the bench only | another correct answer, to prove the tests are fair |
| Gate config | `scenario.config.js` | the bench only | tells the free dry run where the answers are |

The task file follows [`bench/schema/task.schema.json`](../../schema/task.schema.json). Every prompt ends with this
sentence, because no person answers during a run:

```text
Do not ask me questions; if something is unclear, make a reasonable assumption, list your assumptions in your final message, and finish the work.
```

## Steps

The example is in [`docs/examples/task-packs/word-count/`](../examples/task-packs/word-count/). Copy it to start
your own.

1. **Write the prompt and the fixture.** The fixture holds
   [`wordcount.py`](../examples/task-packs/word-count/fixtures/word-count/wordcount.py), whose `count_words` counts
   words but does not ignore case or punctuation. The prompt in
   [`word-count.json`](../examples/task-packs/word-count/word-count.json) asks the agent to fix that.

2. **Write hidden tests in your own language.** These are plain Python `unittest` files under
   `hidden/word-count/hidden/py/`. The bench counts tests by reading Node's test summary, so a two-line file,
   `.bench-lib.json`, asks the bench to add its Python bridge. The task's check runs it:

```text
{ "type": "tests", "cmd": "node --test hidden/py_bridge.test.js", "min": 5 }
```

   `min` is how many tests you expect. A run that prints fewer counts as failing the missing ones. A TypeScript or
   Node team writes `node --test` files directly and needs no bridge.

3. **Write three answers.** The reference answer in `solutions/` is correct. The lazy answer in `answers/.../lazy/`
   lowercases words but keeps the punctuation. The second answer in `answers/.../alt/` is correct but written another
   way.

4. **Prove the tests with the answer-key gates.** This is free and starts no agent:

```bash
node bench/authoring/lib/dry-run.js --config bench/docs/examples/task-packs/word-count/scenario.config.js
```

   It scores each answer with the same code a real run uses, and checks four gates:

   | Answer | Must score | Why |
   | --- | --- | --- |
   | reference | 95 or more | the tests can be passed |
   | stub (the untouched fixture) | 20 or less | doing nothing fails |
   | lazy | 40 or less | a half-done job fails |
   | alt | 80 or more | a different correct answer is not punished |

   The example prints `ok   word-count: reference 100, stub 0, lazy 20, alt 100`. A pack that fails a gate is not
   ready: fix the tests, not the answers.

5. **Check the pack loads.** Also free:

```bash
node -e "const t=require('./bench/runner/lib/tasks.js').loadTasks(undefined,{extraDirs:['<pack-dir>']});console.log([...t.values()].filter(x=>x.extraDir).map(x=>x.id))"
```

6. **Plug in your agent and run it (paid).** For a program that prints events you can skip the plugin folder:
   [Test your own agent](test-your-own-agent.md) takes a small manifest as an arm (`--arms name=agent:<manifest.json>`),
   with a free worked example. The plugin route below gives more control. The bench treats your agent as a black box: a command that takes the
   prompt, works in the current folder, prints one JSON event per line and exits. The contract is in
   [Method: the agent under test](../method.md#the-agent-under-test). To plug it in:

   - Copy [`bench/kit/plugin-template/`](../../kit/plugin-template/) to a folder of your own, for example
     `<plugins-dir>/my-agent/`. Set the name in `plugin.json` and `meta.js`, and pick an arm prefix such as `my-`.
   - In `harness.js`, make `buildCommand` start your agent, and make the stream reader read its events.
   - Check it: `node bench/kit/plugin/check.js <plugins-dir>/my-agent`. The check lists every member a real `run`
     calls, so a template copy that passes it can run.
   - Run it with an A/A repeat in the same batch. Your agent's arm is `<prefix>vanilla`, for example `my-vanilla`.
     The repeat is the same agent under a second name, `my-b=vanilla`. The gap between the two measures noise:

```bash
BENCH_PLUGIN_PATH=<plugins-dir> node bench/runner/bench.js run --suite lite --extra-tasks <pack-dir> --tasks word-count --arms my-vanilla,my-b=vanilla --replicates 3 --budget-usd <cap> --out <out-a>
```

   To read the summary from a program, add `--json`. The command then prints one JSON object on stdout when the
   batch ends (the run summary, `summary.json`) and keeps the progress lines on stderr. Exit codes are in
   [Method: the command-line contract](../method.md#the-command-line-contract).

7. **Make the report and read the noise.** Free:

```bash
node bench/runner/bench.js report --run <out-a> --extra-tasks <pack-dir> --out <report-dir>
node bench/runner/bench.js report --run <out-a> --extra-tasks <pack-dir> --verdict platform --baseline my-vanilla --out <verdict-dir> --json
```

   The second command prints the verdict as one JSON object on stdout (the text goes to stderr) and also writes it
   to `<verdict-dir>/verdict.json`. Send stdout to a file or a pipe in your own shell. The `my-b` arm shows as an A/A repeat of `my-vanilla`, and the noise it measures
   is the floor for any other arm in the run. `report --json` does the same for the plain report.

   To test a change to your agent, run the changed agent in the same batch as a second arm. If you ran the two
   copies into two folders instead, `compare --base <out-a> --head <out-b> --aa my-vanilla` pairs them by task and
   prints the noise half-width; it needs at least two tasks.

## Reading the result

The report writes `report.md`, `report.html` and `report.json` into `<report-dir>` and prints one line per file and
a diligence rating. Read, in order:

- **The count beside each figure.** Fewer than 3 runs per task is anecdotal.
- **The hidden test pass rate per arm.** This is code scoring, not a judge.
- **The A/A noise** from `compare --aa`. Each gap prints as `inside` or `outside` it. A gap inside the noise is not a
  result.
- **The diligence rating:** `anecdotal`, `indicative` or `supported`, with what is missing.

The one-word platform verdict (`report --verdict platform`: KEEP, DISCARD or NOT ENOUGH EVIDENCE) needs a noise
floor. A plugin's `<prefix>vanilla` arm gets one from its `name=vanilla` repeat in the same run. Without that
repeat the call is NOT ENOUGH EVIDENCE. [Method](../method.md#the-noise-rule) gives the rule.

## Appendix

### What was checked on this page

On 2026-12-06 the template agent (a stand-in that changes nothing) ran the word-count task through steps 6 and 7 on
this branch with `--isolate none --allow-unisolated`. It scored 0 of 5 hidden tests, as the stub should. That run
found that the template harness missed four members a real `run` calls (`modelConfig`, `runEnvInfo`,
`harnessRunConfig`, `envOfArm`) and that a plugin's `name=vanilla` repeat got no noise floor. Both are fixed
(DEBT D-410). On 2026-12-07 the same task ran with `--arms tpl-vanilla,tpl-b=vanilla --replicates 3` and the
platform verdict listed `tpl-b` as an A/A repeat of `tpl-vanilla`. A test, `runner/test/plugin-template-run.test.js`,
runs the template end to end with a stubbed agent on every test pass.

### Notes

- `run` needs a `--suite` even when every task comes from `--extra-tasks`. `--suite lite` with `--tasks` picks
  only your tasks.
- A run whose agent finishes in under a second is flagged as an infrastructure failure (exit code 5). A stand-in agent
  hits this; a real agent does not.
- Runs want OS isolation (`unshare` on Linux, `sandbox-exec` on macOS). Without it a run is recorded as not
  comparable and no verdict counts it.
- The bench expects Python 3.12 for tasks that run Python, and warns on another version.
- A fixture folder missing from the pack is looked up in the bench's own `bench/packs/konductor/fixtures`.
- A suite file can name pack folders in `extraTasks`, so a suite needs no `--extra-tasks`.
- A pack cannot hold a "real" task (one built from a cached outside repository).

### Two smaller examples

Both score with plain checks and no hidden tests. A test loads all three example packs
(`runner/test/task-pack-examples.test.js`).

- [`csv-total`](../examples/task-packs/csv-total/csv-total.json): add up a column of a CSV file. Three checks: the
  output file exists, it holds `42`, and the CSV is unchanged.
- [`fix-range`](../examples/task-packs/fix-range/fix-range.json): fix an off-by-one bug in `range.js`. One `cmd`
  check calls the function with three inputs.

### Tasks you already have in Harbor format

A Harbor or Terminal-Bench task needs no rewrite. `tasks import` makes the pack folder for you, and the task's own
verifier becomes its grader:

```bash
node bench/runner/bench.js tasks import --format harbor path/to/hello-world --out my-pack
```

Run the pack with `--extra-tasks my-pack --grader container`. What maps and what is refused:
[Import Harbor tasks](../harbor.md#import-harbor-tasks).

### More

- Every task field and check type: [Benchmark tasks](../tasks.md).
- The plugin contract in full: [`runner/lib/harness/CONTRACT.md`](../../runner/lib/harness/CONTRACT.md) and
  [Write a plugin](../write-a-plugin.md).
- Shipping the Konductor corpus apart from the harness: [BACKLOG.md](../../BACKLOG.md), B-035 and B-036.
