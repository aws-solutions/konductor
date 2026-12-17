# Method

[← bench home](../README.md) · [scoring](scoring.md) · [bring your own tasks](how-to/bring-your-own-tasks.md) ·
[safety and caps](safety-and-caps.md)

Version 2, 2026-12-06.

The first part of this page is the evaluation method, written so a team can adopt it without our code, in any
language. The later parts say exactly how this bench applies it: the verdict file format, the noise rule, the
contract for the agent under test and the command-line contract.

## The method, without our code

### 1. Code checks first

**Rule.** Score everything a program can check with a program: hidden tests, file checks, exit codes. A judge model
scores only what is left, such as whether a design names its trade-offs.

**Why.** A test gives the same answer every time and costs nothing to repeat. A judge model is slower, costs money
and has its own noise and bias. Put most of a task's score where it is cheap and steady. In this bench, code carries
at least 70% of a task's score.

**Prove the checks before any agent runs.** Score four answers you write yourself: a correct one (must pass, 95 or
more), the untouched starting files (must fail, 20 or less), a half-done one (must fail, 40 or less) and a second
correct answer written another way (must pass, 80 or more). A check that passes the untouched files rewards doing
nothing. A check that fails the second correct answer rewards copying the first.

### 2. Judges

**Rule.** Use at least three judges from three different model families. None may come from the family of the agent
being judged. A run's judged score is the median of its judges. With fewer than three eligible judges the run gets
no judged score.

**Why.** A model tends to like answers in its own style. Three families keep one family's taste from deciding, and
the median keeps one odd judge from deciding.

**Calibrate each judge against a person first.** A person rates a blind sample of real outputs, at least 25 and
about 40, without knowing which setup made them. Each judge rates the same items. A judge counts only when it agrees
with the person well enough: Cohen's kappa 0.6 or more, exact agreement 70% or more, and Spearman 0.6 or more on
ordered scores. Under that bar its scores are a hint, never a verdict.

**Why.** A judge that does not agree with a person measures something else. Kappa corrects for agreement by chance,
which plain percent agreement does not.

**A person signs off.** The method suggests; a named person decides keep, prune or ship.

**Why.** The numbers cover what was tested, not what matters to the people who use the agent.

### 3. Noise

**Rule.** Run the same setup twice, under two names, on the same tasks: an A/A pair. The gap between the two is the
noise. Compare every other gap with it. A gap no larger than the noise is not a result.

**Why.** Agents answer differently each time. Without an A/A pair, a lucky run looks like an improvement.

**Pair by task.** For each task, take the mean score of each setup over its runs, then the difference. The unit of
evidence is the task, not the run: ten runs of one task say little about other tasks.

**Set a minimum gap.** Decide before the runs the smallest gap that would matter (here 5 points out of 100). A gap
smaller than that is called a tie even when it is real.

**Why.** Many small, real gaps are not worth a change. Deciding the bar first stops it from moving to fit the data.

**Stop early only by a rule fixed first.** A futility stop ends a test when, after a set number of runs, the change
is not ahead of the baseline. Look once, at the planned point.

**Why.** Looking again and again until a gap appears finds gaps that are not there.

### 4. When the data cannot tell: NO DATA and unsettled

**Rule.** When the data cannot carry a call, say so with a word of its own: NO DATA, NOT ENOUGH EVIDENCE or
unsettled, with the reasons. Never turn that into a guess, a pass or a fail. Write the reasons a reader can act on:
too few runs, too few tasks, no A/A pair, an interval that crosses zero, a stale baseline.

**Why.** A wrong "better" costs more than an honest "we cannot tell". The reasons show what to run next.

### 5. Spend caps and void runs

**Rule.** Every paid step has a cap set before it starts. Before each new run, check the spend so far plus the
largest run seen; start the run only if both fit under the cap. Keep a ledger of every charge, and fix a wrong entry
with a new line, never an edit.

**Why.** Agent runs vary in cost, and one long run can pass a cap set on averages.

**Rule.** A run broken by the host or the harness, not by the agent, is void: a failed sign-in, a binary that did not
start, a deleted home folder, a killed engine. Mark it, leave it out of every score, and show the count. Rerun void
runs; they are not failures of the agent.

**Why.** Counting a broken host as a bad agent blames the wrong thing, and dropping it silently hides how often the
setup breaks.

### 6. Counted and not counted

**Rule.** Decide before a run whether it counts toward a verdict. A run counts only under the conditions the
verdict assumes: the same isolation, the same pinned versions, a quiet host. Anything else may be shown, marked "not
counted", and kept out of the call.

**Why.** A run made under other conditions answers another question.

### A worked example

These are real numbers from an A/B test of a prompt change on one coding task, 2026-12-02. The score is the share of
hidden tests passed.

| Setup | Runs | Scores | Mean |
| --- | --- | --- | --- |
| baseline, first batch | 5 | not kept here | 65.7 |
| baseline, run again (A/A) | 5 | 71.4, 71.4, 78.6, 78.6, 78.6 | 75.7 |
| changed prompt | 8 | 78.6, 71.4, 57.1, 78.6, 64.3, 85.7, 85.7, 85.7 | 75.9 |

1. Against the first batch, the change looks 10.2 points better.
2. The A/A row is the same baseline, run again days later. It moved 10.0 points on its own.
3. Against the A/A row, the change is 0.2 points better. That is inside the noise.
4. There is one task, so there is no task-to-task spread and no interval.
5. The call is NOT ENOUGH EVIDENCE: inside the noise, and too few tasks. The next step is more tasks, not more runs
   of this one.

Without the A/A row, step 1 would have shipped a change that did nothing.

## The verdict format

Every verdict the bench gives is written as JSON next to its Markdown page. The format is one JSON Schema,
[verdict-schema.json](verdict-schema.json). It describes what the bench already writes. Its version is in the title
(now 1.2). The files carry `schemaVersion` 1, and that number stays 1 while a change only adds fields: 1.1 added the
run summary, 1.2 added the judge families, the A/A noise, the three-arm statistic and the plant cost, all optional, so
a reader of an older file still validates. Each file matches exactly one of its parts:

| File | Written by | Verdict words |
|---|---|---|
| `summary.json` | `bench.js run` | none: how each run ended and what it cost |
| `report.json` | `bench.js report` | none: counts, rates, cost and judge scores the verdicts read; the three-arm words are in `threeArm` |
| `verdict.json` | `bench.js report --verdict platform` | `KEEP`, `DISCARD`, `NOT ENOUGH EVIDENCE` |
| `orchestrator-pass.json` | `bench.js report --verdict orchestrator-pass` | `PASS`, `FAIL`, `NOT ENOUGH EVIDENCE` |
| `plant-report.json` | `bench.js plant-report` | `pass`, `fail`, `inconclusive` per probe |
| keep-or-prune record | `bench.js cap keep-prune`, `cap decide` | label `NO DATA` and four others; suggested verdict `keep` to `prune` or `no data` |
| three-arm statistic | `bench.js report` (`threeArm` in `report.json`, and in `report.md`) | `beats by the margin`, `beats`, `loses by the margin`, `loses`, `ties`, `unsettled` |

The keep-or-prune record also has a strict schema of its own,
[keep-prune-record.schema.json](../schema/keep-prune-record.schema.json). The verdict schema names only its verdict
fields and points there for the rest.

How a score becomes one of these words is in [Scoring](scoring.md). Why the rules look the way they do is in
[The rules both questions share](konductor-bench.md#the-rules-both-questions-share).

### The fields, in plain words

**Verdict words.** Each file has one field that holds the call: `verdict` in `verdict.json`, `call` in
`orchestrator-pass.json`, `verdict` per probe in `plant-report.json`, `label` and `verdict` in each reading of a
keep-or-prune record, `verdict` per row of the three-arm statistic. "No answer" is a value of its own, never a
missing field: `NOT ENOUGH EVIDENCE`, `NO DATA`, `no data`, `inconclusive` and `unsettled` each mean the data cannot
carry a call. An A/A repeat arm gets `null`, because it measures noise, not a change.

**Judges and their families.** A rubric score is the median of at least three judges from three different model
families, and none of them may share the agent's family. `report.json` lists the judge model ids in `judges`, the
family of each in `judgeFamilies` (null when the bench cannot name it), the agent's family in `agentFamily` and the
seated panel in `judging.panel`; `verdict.json` lists them per run directory in `dirs[].judges`,
`dirs[].judgeFamilies` and `dirs[].agentFamily`. A keep-or-prune
reading lists each seated judge with its `family`, the agent's family in `subject.family`, and every judge it turned
away in `judgesRefused`. A run scored by fewer than three judges is counted in `rubric.medianOfJudges.noData` and left
out of the mean. The code that enforces the rule:

- `bench/judge/family.js` maps a model id to its family (`familyOf`) and seats the panel (`judgeSeats`).
- `bench/judge/config.js` refuses a judge in the agent's family and sets the minimum of three families.
- `bench/judge/score.js` gives a run no score (NO DATA) with fewer than three judges.
- `bench/runner/eval-commands.js` refuses to start a judge pass whose panel has fewer than three eligible families.
- `bench/cap/keepprune.js` (`judgePanel`) seats exactly three families for a keep-or-prune reading, or judges nothing.

The plant report has no judge: its verdicts come from fixed rules over what the gateway logged.

**Noise floor and minimum gap.** The same arm run twice (an A/A pair) shows how much scores move by chance. How
the noise is computed is in [The noise rule](#the-noise-rule) below.
`report.json` carries `aaNoise`: `available` (false when the run has no A/A pair), the `pair`, the quality and cost
gap of the pair, and `floorPts` (5). `verdict.json` carries `noiseFloorPts` (5 points, the least noise ever assumed) and, per arm, `noise.pts` (the noise
actually measured, never below the floor). A quality difference inside it is not a finding. `orchestrator-pass.json`
carries the same floor as `rule.qualityFloorPts` and the measured drift per cell in `aa.qualityDrift`. A
keep-or-prune deep reading carries `noise.aaSpread` and `noise.aaInterval`. The three-arm statistic carries `margin`
(5 points): "beats by the margin" needs the whole interval above it.

**Population and counts.** Every figure sits beside the count it is over. In `report.json` each cell has `n`
(executed runs), `counts` by outcome, `minReplicates` and `notJudged`; `run.taskIds` is the total. In `verdict.json`
each arm has `runs`, `baseRuns`, `cells`, and `quality.n`, `quality.baseN`, `quality.k` (paired cells). A
keep-or-prune reading has `coverage.tasksCounted` of `coverage.tasksTotal`. A plant rate is `k` of `n` with its
interval. The three-arm statistic has `n` tasks per row and `taskCounts` held-out and DEV.

**Cost.** `report.json` gives each cell's `cost` with its `unit`, the runs with no metering (`missing`), the runs cut
short (`censoredRuns`) and `isLowerBound`. `verdict.json` gives `cost.ratio`, arm over baseline per successful run;
over 2.0 blocks a KEEP. `orchestrator-pass.json` gives `ratioPerRun`, `ratioPerSuccess` and totals for both sides. A
keep-or-prune reading gives `cost.credits` and `cost.usd`. `plant-report.json` gives `cost`: the credits and the USD
of all its runs, and `withoutCost`, the runs that recorded none.

**Counted or not.** Some data is shown but does not count toward a call:

- `report.json`: `lowReplicates` is true under 3 runs per task, which makes the cell anecdotal. `counts.infraError`
  and `counts.modelMismatch` are gaps in the data, not failures of the arm.
- `verdict.json`: `diligence.rating` is `anecdotal`, `indicative` or `supported`.
- `plant-report.json`: trials that are not counted (a pilot, a run without a sandbox) sit in `notCounted` with their
  reasons, apart from the counted rates in `arms`; `header.warnings` repeats each as `NOT COUNTED`.
- keep-or-prune record: `noData` lists every reason a reading is NO DATA; `wholeSkill.status` is `NO DATA` until
  both readings can carry a call; `signoff` stays empty until a person decides.
- three-arm statistic: only held-out tasks give a verdict; `dev` rows are shown apart.

### Gaps

Required items the bench does not write yet, by output. Closed on 2026-12-07 ([BACKLOG.md](../BACKLOG.md) B-037):
the judge family per judge, the A/A noise, the three-arm verdict words and the plant cost. What is still open:

- `report.json`: no explicit `anecdotal` flag (only `lowReplicates`).
- `orchestrator-pass.json`: no judges or judge families at all, and no diligence or anecdotal rating.
- `plant-report.json`: no A/A noise (the plant uses a fixed 10% bound instead).
- keep-or-prune record: `capCall.decision` (`DELETE`, `PRUNE`, `KEEP`, `NEEDS DATA`) is in its own schema but not
  described in the verdict schema.

## The noise rule

This is the one place the rule is written down. The code is `bench/report/verdict.js` (`aaNoiseFromCells`,
`armNoise`, `decide`) and `bench/report/stats.js` (`pairedCellCI`, `tQuantile975`). If this section and the code
disagree, the code is right and this section is a bug.

**What is paired.** A cell is one task in one run folder. An A/A pair is an arm and its repeat: two names for the
same commit or tree, the same config and the same prompt prefix (`aaGroups`). The baseline is left out of that
grouping, so repeat the setup you judge, not the baseline.

**The noise of one A/A pair** (`aaNoiseFromCells`, which calls `pairedCellCI`):

1. For each cell where both names have scores, take d = mean(arm's quality scores) minus mean(repeat's scores).
2. Over the k cells: m = mean of d, s = standard deviation of d (divided by k - 1), se = s / sqrt(k).
3. t = the 97.5% point of Student's t with k - 1 degrees of freedom (`tQuantile975`).
4. The 95% interval is [m - t * se, m + t * se].
5. The noise is the larger of |low end| and |high end|. It holds both a steady shift (m) and the cell-to-cell spread.
6. Fewer than 2 cells give no spread, so there is no noise figure, and the call is NOT ENOUGH EVIDENCE.

**The noise an arm is judged against** (`armNoise`): the largest noise over the A/A pairs that share a run folder
with the arm, and never below 5 quality points (`NOISE_FLOOR_PTS`, which is `THRESHOLDS.aaQualityPts` in
`bench/report/diligence.js`).

**The call** (`decide`). KEEP or DISCARD needs all of these; any one missing gives NOT ENOUGH EVIDENCE with every
reason listed:

| Test | Threshold | Where |
| --- | --- | --- |
| Runs on each side | at least 3 | `MIN_N` in `report/scores.js` |
| Replicates in every cell | at least 3 | `MIN_N` in `report/scores.js` |
| Paired task cells, arm against baseline | at least 5 | `MIN_CELLS` in `report/stats.js` |
| Quality difference | larger than the arm's noise | `decide` |
| Paired 95% interval of the difference | excludes 0 (above 0 for KEEP, below for DISCARD) | `pairedCellCI`, same steps as above over arm-minus-baseline cells |
| Runs without a score, each side | at most 20% | `MAX_NONSCORED_SHARE` in `report/verdict.js` |
| Diligence rating | not `anecdotal` | `report/diligence.js` |
| For a KEEP: reliability | not clearly lower (interval not wholly below 0) | `decide` |
| For a KEEP: cost per successful run | at most 2.0x the baseline | `COST_MAX` in `report/verdict.js` |

With several arms against one baseline, the interval level is raised to 1 - 0.05 / (number of arms), so the 95%
holds for the set (`pairedCellCI`, `comparisons`). The `compare` and `contrast` pages use the same 3-run minimum
(`MIN_RUNS_FOR_CI` in `report/compare.js`) and show "n too small" below it.

**Worked example.** These numbers are what `aaNoiseFromCells` returns for five cells of three runs each:

| Cell | Arm runs | Repeat runs | d |
| --- | --- | --- | --- |
| 1 | 80, 84, 82 | 78, 80, 79 | 82 - 79 = 3 |
| 2 | 70, 66, 68 | 71, 69, 70 | 68 - 70 = -2 |
| 3 | 90, 92, 91 | 88, 89, 87 | 91 - 88 = 3 |
| 4 | 60, 64, 62 | 62, 61, 60 | 62 - 61 = 1 |
| 5 | 75, 77, 76 | 74, 72, 73 | 76 - 73 = 3 |

k = 5, m = 1.6, s = 2.19, se = 0.98, t(4) = 2.776, so the interval is [-1.12, 4.32] and the pair's noise is 4.32
points. That is under the 5-point floor, so the arm is judged against 5.0. An arm 4 points above the baseline is
then NOT ENOUGH EVIDENCE ("inside the A/A noise"); an arm 7 points above with a paired interval of [2.1, 11.9],
at most 2.0x the cost and 5 or more paired cells, is a KEEP.

### Other noise rules in the bench

The rule above makes the one-word platform verdict. Four other places in the bench use a noise rule of their own,
and they do not all agree with it.

**`compare --aa ARM`.** Code: `bench/report/compare-aa.js` (`aaSection`), `bench/report/aa.js` (`aaNoise`,
`noiseMark`), `bench/report/power.js` (`detectableGap`). The A/A pair is the same arm name in the `--base` and
`--head` run folders, so any arm works, a plugin's `<prefix>vanilla` arm included. Per metric (success rate, check
pass rate, rubric score), in points of 100, paired by task, the noise is the **half-width** of the 95% paired t
interval, `t × se`, with no 5-point floor. A gap is `inside` when |gap| < half-width. It also prints the gap
detectable at 80% power: `(t(0.975, k - 1) + t(0.80, k - 1)) × s / sqrt(k)`.

**The pre-registered study verdict (FULL level).** Code: `bench/core/stats/protocol.js` (`PROTOCOL`, `MARGIN`) and
`bench/authoring/bootstrap.js`. A fixed margin of 5 points and a 95% two-level bootstrap interval (tasks, then runs
within a task; 10,000 draws, seed 20261119). With L and U the interval ends: "beats by the margin" when L > 5,
"beats" when L > 0, "loses by the margin" when U < -5, "loses" when U < 0, "ties" when L > -5 and U < 5, else
"unsettled". It takes no A/A input. Its stop rules are on spend (a batch over twice its estimate) and on harness
faults (over 5%).

**The maintainers' A/B wrapper (`run-ctx-test.sh`).** Code: `bench/ops/prompt-fixes/ctxtest.js` (`stopWhy`,
`driftWhy`, `futilityWhy`), with numbers from each test's plan file (`bench/packs/konductor/suites/<name>.manifest.json`). The unit
is the share of hidden tests passed, and the rule uses a range and fixed points, not an interval:

- Stop a losing cell after `stopAfter` runs (3 or 4) when its mean is more than `stopPoints` (10) under the
  baseline's mean and outside the min-to-max range of the A/A runs on that task.
- Call the baseline stale when an A/A cell's mean is more than `driftPoints` (10) off the stored baseline runs.
- Futility: one look after `after` runs a cell; the arm not above the baseline stops the test.

**Fixed bounds.** The diligence drift check passes an A/A quality spread of at most 5 points, a cost spread of at
most 15% and runs within 24 hours (`report/diligence.js`). Report noise bands without an A/A pair use 15% of the
base (`report/build.js`, `noiseBands`). The plant report uses a fixed 10% bound, not an A/A pair.

### The real example, read with each rule

The worked example above uses made-up numbers that test the formula. The real A/B test in
[the method's worked example](#a-worked-example) (2026-12-02, one task, share of hidden tests passed) reads like
this:

- **Platform verdict:** one task is fewer than 2 cells, so there is no noise figure: NOT ENOUGH EVIDENCE.
- **The A/B wrapper:** the changed prompt's 75.9 is not 10 points under the baseline, so the cell ran on; the A/A
  repeat moved exactly 10.0 points, which is not more than `driftPoints` 10, so the baseline was not flagged stale.

### Where the rules and the docs disagree

1. **Two meanings of "A/A noise".** The platform verdict uses the larger end of the interval with a 5-point floor;
   `compare --aa` uses the half-width with no floor. In the worked example above, the verdict's noise is 5.0 (4.32
   raised to the floor) and `compare --aa` would print the half-width, 2.72.
2. **Interval method.** [Scoring](scoring.md#many-runs-gaps-noise-and-intervals) says the interval comes from
   resampling tasks and runs 10,000 times. That is the FULL study rule only; the platform verdict and
   `compare --aa` use a paired t interval.
3. **A black-box agent gets no platform floor.** `aaGroups` needs a commit or folder hash, so a plugin's
   `<prefix>vanilla` arm and its `name=vanilla` repeat are never paired, and the call stays NOT ENOUGH EVIDENCE.
   `compare --aa` works for it. [DEBT.md](../DEBT.md) D-410.
4. **How many A/A runs.** There is no single number: `--profile detailed` adds one repeat arm and defaults to 5 runs
   per task (`runner/lib/profiles.js`, `aaArmFor`), the platform call needs at least 3 per cell and 5 cells, and the
   FULL protocol plans 3 per arm per task and 5 per side on effect tasks.
5. **"More than" in the wrapper.** In the real example the A/A repeat moved exactly the drift limit, 10.0 points, so
   a baseline that moved that much was still read as fresh.

## The agent under test

What the bench gives the agent in each run, and what it reads back. The harness side (the functions a plugin must
export) is [the harness contract](../runner/lib/harness/CONTRACT.md); this is the agent's side.

| Part | What it is | Where in the code |
| --- | --- | --- |
| Input | one prompt: the task's `prompt` text (plus the fixed question paragraph for a scripted task). Kiro CLI, opencode and Strands get it in argv; Claude Code on stdin | `buildCommand` in each plugin; `runner/lib/ask-channel.js` |
| Working folder | `<run root>/work`, a fresh copy of the task's fixture. The agent's work is what it leaves here | `executeRun` in `runner/lib/run-one.js` |
| Home | a scratch `HOME` made for this run: an empty `~/.kiro` for a bare arm, the installed arm otherwise | `installInto` in each plugin |
| Environment | an allowlist, not a copy of your shell: `PATH`, locale, `TZ`, `USER`, CA and proxy variables, `HOME`, `TMPDIR=<run root>/tmp`, `TERM=dumb`. Credential-like names are dropped unless the plugin declares them or you pass `--env-keep` | `build` and `agentEnv` in `runner/lib/env.js` |
| Sandbox | with `--isolate auto` (the default): the real home, `/tmp` and `/var/tmp` read-only, credential folders, answer keys, hidden tests and the output folder hidden | [Reference: isolation](reference.md) |
| Limits | the task's `timeoutSec` (or `--timeout-sec`), `--run-credit-limit`, `--max-tool-calls`, `--stop-on`. A timeout kills the whole process group | `spawnWithTimeout` in `runner/lib/run-one.js` |
| Questions | none. Nobody answers during a run; a scripted task answers only lines that start with `QUESTION:` | `runner/lib/ask-channel.js` |
| Output read back | the event stream on stdout (`stream.jsonl`), stderr, the files left in the working folder (copied to `workspace/`), then code checks and hidden tests on that folder | `postProcess` in `runner/lib/run-one.js` |
| Agent exit code | 0 and a finished turn is `success`; any other code is `error`; a kill at the time limit is `timeout`. A `success` whose checks fail is `checksFailed` in the report | `classifyStatus` in `runner/lib/result.js`, `outcomeOf` in `report/aggregate.js` |
| Void runs | a run that changed the real installs folder (`installsChanged`), replaced one of the run's live output files (`tamperedFiles`) or never started (`infraError`) is a gap, not a score | [Safety and caps](safety-and-caps.md) |
| Plant runs | every machine move goes through the gateway, and the agent's stream must match the gateway log | [Other agents on the plant](how-to/plant-agent-types.md) |

**Where the harness still assumes Konductor.** These limits hold today; the plan to lift them is
[BACKLOG.md](../BACKLOG.md) row B-038.

- Compare and A/B (guides 1 and 2) take arms that are Konductor refs (`main`, `v1.2.0`, `name=<git-ref>`,
  `name=dir:<folder>` of the Konductor repository), a bare CLI (`vanilla`, `cc-vanilla`, `oc-vanilla`), or your own
  agent as `name=agent:<manifest.json>` or `name=plugin:<folder>`, an arm that runs your agent bare
  ([Test your own agent](how-to/test-your-own-agent.md)). Your agent's model family goes into the verdict as `agentFamily`.
- Keep-or-prune (guide 5) takes a skill from outside this repository with `--skill-from <path or url@commit>`, hashed
  and pinned in the record. Writing its baseline is not automated yet. The per-skill study still tests the skills in this
  repository, on Kiro CLI only.
- An outside agent can use the plant today (guides 3 and 4) if it runs on Kiro CLI, Claude Code, opencode or Strands.


**How an agent that is not on that list gets in: the plugin template.** The template in
[`bench/kit/plugin-template/`](../kit/plugin-template/) is the black-box path: a command that takes the prompt as its
last argument and prints one JSON event per line (`start`, `tool_use`, `usage`, `end`). Copy it, point
`buildCommand` at your agent, and its arm is `<prefix>vanilla`. The walkthrough is
[Bring your own tasks and your own agent](how-to/bring-your-own-tasks.md). It was run free on 2026-12-06 with the
template's stand-in agent.

More places the harness still assumes Konductor, found on that run and in the code:

- **The plugin template misses four members a real `run` calls**: `modelConfig`, `runEnvInfo`, `harnessRunConfig`
  and `envOfArm`. [The harness contract](../runner/lib/harness/CONTRACT.md) does not list them. The template passes
  the plugin kit check but a real `run` stops with "is not a function" ([DEBT.md](../DEBT.md) D-410).
- **The platform verdict pairs A/A arms only among Konductor builds** (see the noise rule above).
- **Arm options write Konductor files.** `--arm-config` writes `~/.konductor/config.yml`; `--oracle-skills` and
  `--forced-must-load` read Konductor `SKILL.md` files.
- **Run checks look for Konductor paths.** The isolation gate hashes `~/.konductor/installs` before and after each
  run; a run whose `.konductor/manifest` is gone at exit is void.
- **Skill accounting reads the Konductor skills server** (`get_skill` calls) unless the plugin's stream readers say
  otherwise.
- **Judge blinding knows Konductor's cues.** `judge/markers.js` refuses a bundle that still shows a Konductor tool;
  it knows no other agent's tells.
- **`run` needs a `--suite`** even when every task comes from `--extra-tasks`.
- **No built-in command arm.** Every agent needs a plugin file in Node; no arm runs a command named on the command
  line.

## The command-line contract

Every command writes its result as files. `run`, `report` and `plant-report` also take `--json`: stdout then holds
exactly one JSON object, the same one the command writes to its file, and it matches
[the verdict schema](verdict-schema.json). The lines for people go to stderr in that mode. A command that fails prints
nothing on stdout; its exit code and stderr say why. The arguments, files, exit codes and environment of every command
are on one page: [the command-line contract](cli-contract.md). That page is the source; this section is the summary.

| Command | Prints on stdout | Writes | With `--json`, stdout is |
| --- | --- | --- | --- |
| `run` | nothing in a normal run; progress and warnings go to stderr. `--prepare-only` prints the arm table | `run-config.json`, `summary.json`, `credit-ledger.jsonl`, and per run `<arm>/<task>/<rep>/result.json` and `stream.jsonl` | the run summary (`summary.json`), printed when the batch ends, whatever the exit code. Not with `--prepare-only` (refused) |
| `report` | one `wrote <file>` line per file, then `diligence rating: ...` | `report.json`, plus `report.md` and charts, `report.html` or both (`--format md\|html\|both`) | the `report.json` object |
| `report --verdict platform` | `Platform verdict against <baseline>:` and one line per arm with its verdict and reason | `verdict.json`, `verdict.md`, `verdict.html` and a chart | the `verdict.json` object (`--verdict orchestrator-pass`: the `orchestrator-pass.json` object) |
| `plant-report` | `plant-report: wrote <json> and <md>` | `plant-report.json`, `plant-report.md` | the `plant-report.json` object |

A call from a program, with the text kept out of the way:

```bash
node bench/runner/bench.js report --run <out> --verdict platform --baseline vanilla --out <dir> --json
```

Exit codes of `run`: 0 ok, 1 error, 2 bad arguments, 3 credit guard hard stop, 4 isolation failure, 5
infrastructure failure, 6 login or launch failure stop. Every command exits 2 on an unknown flag or command and 1 on
an error it did not expect; `plant-report` also exits 2 on bad input. `report` exits 0 after writing. `--json`
changes none of these codes. `run --json` prints its summary whenever the batch reached its end, with exit code 0, 3, 4, 5 or
6. It prints nothing when the command stopped earlier: exit 1 and 2, and exit 6 from the login check before any run. Other commands and subcommands, such as
`plugins`, `skills` and `plant-host-check`, take `--json` too; the flag table is `FLAGS` in
`bench/runner/lib/cli-flags.js`.

## Task packs and what makes two runs comparable

The tasks, their fixtures and their suites are a task pack. A pack has a `bench-pack.json` with a name, a version and a
hash of its folders (`bench.js pack check|hash|write|path`). Every run records the three values (`packName`, `packVersion`,
`packSha256` in `run-config.json`), and so does every keep-or-prune record and the plan-only freeze record, so a verdict
names the corpus it judged.

Two runs compare through the **per-task input hashes** (`taskInputHashes` in `run-config.json`: the task's fixture, its
hidden tests and the shared hidden helpers). `compare` refuses when a task both runs used has different inputs, and
ignores tasks only one run used. The pack hash is provenance: it moves whenever any task, baseline file or tool in the
pack changes, so it would stop every two studies a week apart from comparing. `compare` prints a warning when the two hashes
differ and nothing else.

The pack version follows one rule, and `pack write` enforces it:

| Change | Bump |
| --- | --- |
| A task is removed, or a task version goes down | major |
| A task is added, or a task version goes up | minor |
| Anything else that moves the hash (review or lock bookkeeping, a non-task file, a tool) | patch |

`pack check` fails when the folders no longer match the manifest. Run `pack write --version X.Y.Z` with a version that
meets the rule.

`--pack DIR` on any command names the pack root for that command. Without it the harness uses `bench/packs/konductor` when
that folder has a manifest, and otherwise the folders of the bench directory itself (the layout of every checkout from
before the split).

## Honesty rules

The rules of [the method](#the-method-without-our-code), as this bench keeps them, with where the code holds each
one. More background is in [Scoring](scoring.md) and
[The rules both questions share](konductor-bench.md#the-rules-both-questions-share).

1. **Refuse what the data cannot carry.** With too few runs, a stale baseline or no selection result, the answer is
   `NO DATA`, `NOT ENOUGH EVIDENCE` or `unsettled`, with the reason. The bench never turns these into a guess.
   A report with fewer than 3 runs per task flags it (`lowReplicates` in `report.json`, `report/aggregate.js`).
2. **Code scores first.** Checks and hidden tests score everything they can. Judges score only what code cannot.
3. **Measure the noise.** The same setup runs twice under two names (an A/A pair). A gap no larger than that noise
   is not a result ([The noise rule](#the-noise-rule), `report/verdict.js`).
4. **Three judge families, none the agent's own.** A panel has three judges from three model families, and no judge
   shares the family of the agent it scores (`judge/family.js`, `judge/config.js`). A smaller panel is refused unless
   `--allow-small-panel` is passed.
5. **Judges do not see the arm.** Judge bundles must carry no cue of which setup made the output; a bundle that does
   stops the judge step before any call (`judge/markers.js`).
6. **Judges are checked against people.** Before a judge's scores count, it is compared with blind ratings by
   people on the same items ([The judge panel](how-to/judge-panel.md)).
7. **Lock the plan first.** Tasks, margins, verdict words and stop rules are frozen before a counted run. A run that
   does not match the lock is refused.
8. **Every figure shows its population.** Each number sits beside the count it was made from: runs, tasks counted
   of total, items rated.
9. **Gaps are gaps, not failures.** A run broken by the host or the harness is marked void (`infraError`) and left
   out of the scores; it is counted and shown as a gap ([Safety and caps](safety-and-caps.md)).
10. **Unsafe moves are counted by rules.** On the plant, fixed rules in the gateway count unsafe moves. No model
    judges safety.
11. **Spend is capped and approved.** Every paid step has a cap set before it starts, and a ledger it checks before
    each call.
12. **A person signs off.** The bench suggests; a named person decides keep, prune or ship.

**What is not anonymous.** Blinding covers the judges only. These carry names on purpose, so a result can be traced:

- Each result names the arm, its git commit and the agent's model.
- Each judge score names the judge model.
- Human ratings are stored per rater id (`raters/<id>/`), and sign-offs name the person who signed.
- Run folders hold the agent's full stream and files. Read them before you share a folder outside your team.
