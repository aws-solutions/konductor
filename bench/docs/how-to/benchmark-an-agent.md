# Run your scenarios on an agent

[← bench home](../../README.md) · before this: [generate scenarios](generate-scenarios.md) · detailed guide:
[benchmark an agent](../agents.md) · next: [A/B test a prompt or skill change](ab-test-a-change.md)

This page is for you if you have tasks to run and two agent setups to compare. It runs both setups on the same
tasks several times, measures the noise, judges what code cannot check, and gives you one verdict per setup.

## The problem

You have two agent setups: two Konductor releases, a branch and `main`, the bare agent and the agent with
Konductor, or your own agent. You want to know which one does the work better, what each costs, and whether the gap
is real or luck. One run per setup cannot tell you, because an agent gives a different answer each time.

## Your tasks or a built-in suite

Every command below takes either:

- **your own tasks**: `--extra-tasks <task-dir> --tasks <id,id>` with `--suite cap`, where `<task-dir>` holds the
  tasks you wrote from your scenarios. Check them first (free):
  `node bench/packs/konductor/tasks/validate-tasks.js --extra-tasks <task-dir> --only-extra`;
- **a built-in suite**: `--suite lite` (5 coding tasks) or `--suite full` (24).

The steps show `--suite lite`. For your own tasks, swap in the first form.

Your own agent, if it is not Kiro CLI, Claude Code or opencode, is an arm too: `mine=agent:<manifest.json>`. The
manifest and a free worked example are in [test your own agent](test-your-own-agent.md).

## Before you start

| You need | Detail |
| --- | --- |
| A host | Linux with user namespaces (`unshare -Urm true` works), or macOS. About 8 GB of free memory |
| Tools | Node 22 or later, `git`, `tar`, `cargo` (bench builds Konductor arms), Python 3 for some task tests |
| The agent | `kiro-cli` on `PATH` and logged in (`kiro-cli whoami`). For Claude Code arms, a `claude` binary and an AWS profile with Amazon Bedrock access |
| The two setups | each as a git ref in your clone (a branch, tag or commit) or a working-tree folder. bench never fetches |
| A cap | an approved number of credits you may spend. Every paid step below takes it |

Steps 1 to 4 are free: they call no model. Steps 5 and 6 are **paid** and need an approved cap. Step 7 is free.
Run every command from the repository root.

Two suites hold coding tasks for this comparison:

| Suite | Tasks | Default arms | Use it for |
| --- | --- | --- | --- |
| `lite` | 5 | `vanilla`, `v1.2.0`, `main` | a first comparison; at 3 runs per task it is the smallest study that can give a verdict |
| `full` | 24 | `vanilla`, `v1.0.0`, `v1.1.0`, `v1.2.0`, `main` | a broader comparison: simple edits, SOP work, orchestration, review and design tasks |

`--suite lite` is not the LITE run level of the Konductor study; see [run levels](../run-levels.md).

## Steps

1. **Name your two setups as arms (free).** An arm is one setup under test. Built-in arms are `vanilla` (the bare
   agent), the releases `v1.0.0` to `v1.2.0`, and `main` (your local `origin/main`). Any other setup is
   `name=<git-ref>` or `name=dir:<folder>`. This guide calls the two setups `a` and `b`. Print what each arm
   installs:

   ```bash
   node bench/runner/bench.js list-arms --arms vanilla,a=<ref-a>,b=<ref-b>
   ```

   A pull request must be local first: `git fetch origin pull/<n>/head:pr-<n>`, then use `b=pr-<n>`.

2. **Add a repeat of one setup, to measure the noise (free).** Give setup `b` a second name, `b-aa=<ref-b>`. The two
   names build the same code, so any gap between them is noise. The verdict step finds the repeat by itself and
   needs it: with no repeat it can only answer NOT ENOUGH EVIDENCE. The repeat must be of the setup you are
   judging, not of the baseline (see [the appendix](#why-the-repeat-is-of-setup-b)).

3. **Plan the cost (free).** `pr-plan` prints the arms, a credit estimate per arm and the commands, and runs nothing:

   ```bash
   node bench/runner/bench.js pr-plan --ref a=<ref-a> --ref b=<ref-b> --ref b-aa=<ref-b> --base vanilla --suite lite --replicates 3
   ```

   The estimate comes from one earlier pass on `claude-sonnet-5.5`: about 6.8 credits for `vanilla` and 31 for a
   Konductor arm over the 5 `lite` tasks, so roughly 300 credits for three Konductor arms at 3 runs each, plus
   vanilla. It is a guide, not a forecast. The `full` suite has no stored figures, so `pr-plan --suite full` refuses
   to guess and asks for `--budget-credits <cap>`. As rough arithmetic from the `lite` figures, one Konductor arm
   over `full` at 3 runs is about 450 credits. Run `lite` first and use its real spend to size `full`.

4. **Build and install every arm, start no agent (free).** A broken arm fails here, before you spend anything:

   ```bash
   node bench/runner/bench.js run --suite lite --arms vanilla,a=<ref-a>,b=<ref-b>,b-aa=<ref-b> --replicates 3 --budget-credits <cap> --out <out-dir> --prepare-only
   ```

   `<out-dir>` must not be under your home folder. A folder under `/var/tmp` works.

5. **Run it (paid, needs an approved cap).** The same command without `--prepare-only`:

   ```bash
   node bench/runner/bench.js run --suite lite --arms vanilla,a=<ref-a>,b=<ref-b>,b-aa=<ref-b> --replicates 3 --budget-credits <cap> --out <out-dir>
   ```

   bench stops starting new runs as spend nears `<cap>`, and exits 3 if a run carries it past the cap. If the run
   stops early (a cap, a login expiry, a crash), finish it with the same command plus `--resume --resume-errors` and
   a cap for what is left. For `full`, replace `--suite lite` with `--suite full` and use a larger cap.

6. **Judge it (the second command is paid).** Code checks and hidden tests already scored each run. Judge models
   score the rest. The first command prints what judging costs; the second spends:

   ```bash
   node bench/runner/bench.js judge --run <out-dir> --baseline a --plan
   node bench/runner/bench.js judge --run <out-dir> --baseline a --budget-credits <judge-cap>
   ```

   The judges are the suite's three (from three model families, never the agent's own). They run through Kiro CLI
   and cost credits.

7. **Read the report and the verdict (free).**

   ```bash
   node bench/runner/bench.js report --run <out-dir> --baseline a
   node bench/runner/bench.js report --run <out-dir> --baseline a --verdict platform --out <verdict-dir>
   node bench/runner/bench.js contrast --run <out-dir> --base a
   ```

## Reading the result

Start with `<verdict-dir>/verdict.md`. It has one line per arm against the baseline `a`:

| Word | Meaning |
| --- | --- |
| **KEEP** | quality is higher by more than the noise, the paired 95% interval of the gap is above 0, reliability is not clearly lower, and it costs at most 2.0x the baseline per successful run |
| **DISCARD** | the same tests, for a loss |
| **NOT ENOUGH EVIDENCE** | this study cannot tell. Every reason is printed: fewer than 3 runs a side, fewer than 5 task cells, a gap inside the noise, no repeat arm, and others. It is a normal answer, not a failure |
| "A/A repeat of b" | the `b-aa` line. It measures noise and gets no verdict. If this line is missing, bench did not see `b-aa` as a repeat |

Then read `<out-dir>/report.md` top down:

1. **The scorecard.** It rates the whole study `supported`, `indicative` or `anecdotal`, and lists what lowers that
   rating (too few runs, judges that disagree, runs left out). Trust the numbers below it no further than this.
2. **The headline table.** Per arm: Quality /100 with its 95% interval, `n` (runs that count), Reliability /100 and
   the cost ratio against the baseline. [Read the report](../agents.md#read-the-report) explains each column.
3. **One run, when something looks odd.** `explain` says why a run got its score, `trace` what the agent did:

   ```bash
   node bench/runner/bench.js explain --run <out-dir> --arm b --task simple-fix-failing-test --rep 1
   node bench/runner/bench.js trace --run <out-dir> --arm b --task simple-fix-failing-test --rep 1
   ```

`<out-dir>/contrast.md` shows `b` against `a` per task class (cost, time, tests, checks, rubric) with a verdict per
row from the same noise rule; "n too small" means under 3 runs a side.

## Appendix

### Why the repeat is of setup b

The verdict code groups arms that built the same code (same commit or tree, same config, same prompt prefix). For
each group it pairs the two names task by task and takes the larger end of the 95% interval of those per-task
differences as the noise. It leaves the baseline out of that grouping, so a repeat of the baseline gets a verdict of
its own and measures no noise. Repeat the setup you judge. The noise is never under 5 quality points. The exact
rule, with a worked example, is in [Method: the noise rule](../method.md#the-noise-rule). `run --profile detailed` adds a repeat by itself, but of the first Konductor arm, and needs at least 5 runs
per task.

### Flags you will use

| Flag | On | What it does |
| --- | --- | --- |
| `--arms a,b,...` | `run`, `list-arms` | the arms; `name=<ref>` builds from `git archive` (a dirty tree never leaks in), `name=dir:<folder>` snapshots a folder and is recorded as dirty |
| `--tasks id,id` | `run` | only these tasks of the suite |
| `--replicates N`, `--replicate-offset N` | `run` | runs per task; add more later into the same `--out` with `--replicate-offset` set to the runs already there |
| `--budget-credits X` | `run`, `judge` | the cap of this command; required for a paid run |
| `--run-credit-limit X` | `run` | stops one run that passes X credits (`--run-credit-limit-mode hard`, the default) |
| `--resume --resume-errors` | `run` | with the earlier command's arms, tasks and replicates: runs only the missing and errored cells |
| `--model ID`, `--effort LEVEL` | `run` | default `claude-sonnet-5.5` at `high`; both arms always get the same |
| `--seed N` | `run` | the run order; keep it when you add runs |
| `--baseline ARM` | `judge`, `report` | the arm every other arm is compared with |

Every flag is in the [reference](../reference.md#platform-benchmark); `node bench/runner/bench.js run --help` prints them.

### Your own tasks

Check a folder of task files for free, then run it like a suite:

```bash
node bench/packs/konductor/tasks/validate-tasks.js --extra-tasks <tasks-dir> --only-extra
node bench/runner/bench.js run --suite cap --extra-tasks <tasks-dir> --tasks <task-id> --arms a=<ref-a>,b=<ref-b>,b-aa=<ref-b> --replicates 3 --budget-credits <cap> --out <out-dir> --prepare-only
```

The task format is in [tasks](../tasks.md) and [write a task](../agents.md#write-a-task).

### Claude Code setups

A Claude Code arm has the `cc-` prefix (`cc-vanilla`, `cc-main`, `cc-b=<ref-b>`) and costs USD, not credits. Kiro
CLI arms and Claude Code arms never share one `run`: run them into separate folders. A Claude Code run takes
`--budget-usd <usd-cap>`, `--aws-profile <profile>` and `--claude-bin <path>` (there is no default binary), and its
`TMPDIR` must be outside your home folder. To compare both agent programs with and without Konductor in one table,
judge each folder and use `report-2x2`:

```bash
node bench/runner/bench.js report-2x2 --kiro-vanilla <kiro-dir>:vanilla --kiro-konductor <kiro-dir>:b --cc-vanilla <cc-dir>:cc-vanilla --cc-konductor <cc-dir>:cc-b --out <table-dir>
```

It refuses cells that differ in tasks, judges, model or effort. See [the 2x2 pilot](../reference.md#2x2-pilot).

### Long runs and spend

`full` at 3 runs per task takes hours. Log in again right before a long run; after exit 6 (login), log in and
resume. Exit codes and the other risks are in
[running a long study safely](../agents.md#appendix-c-running-a-long-study-safely). Every limit on spend is in
[safety and caps](../safety-and-caps.md). The verdict rule in full is in
[profiles, credit ledger and platform verdict](../reference.md#profiles-credit-ledger-and-platform-verdict).

### Before you share a number

Name the model, the bench commit and both setups' commits. Give every number with its run count and interval. Say
what was left out and why. Keep `run-config.json` and `report.json`.
