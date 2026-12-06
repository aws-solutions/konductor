# Method

How the bench turns runs into a verdict a reader can trust, and the file format that verdict comes in.

## The verdict format

Every verdict the bench gives is written as JSON next to its Markdown page. The format is one JSON Schema,
[verdict-schema.json](verdict-schema.json). It describes what the bench already writes; it does not add fields. Each
file matches exactly one of its parts:

| File | Written by | Verdict words |
|---|---|---|
| `report.json` | `bench.js report` | none: counts, rates, cost and judge scores the verdicts read |
| `verdict.json` | `bench.js report --verdict platform` | `KEEP`, `DISCARD`, `NOT ENOUGH EVIDENCE` |
| `orchestrator-pass.json` | `bench.js report --verdict orchestrator-pass` | `PASS`, `FAIL`, `NOT ENOUGH EVIDENCE` |
| `plant-report.json` | `bench.js plant-report` | `pass`, `fail`, `inconclusive` per probe |
| keep-or-prune record | `bench.js cap keep-prune`, `cap decide` | label `NO DATA` and four others; suggested verdict `keep` to `prune` or `no data` |
| three-arm statistic | `bench.js report` (in `report.md` only) | `beats by the margin`, `beats`, `loses by the margin`, `loses`, `ties`, `unsettled` |

The keep-or-prune record also has a strict schema of its own,
[keep-prune-record.schema.json](../schema/keep-prune-record.schema.json). The verdict schema names only its verdict
fields and points there for the rest.

How a score becomes one of these words is in [Scoring](scoring.md). Why the rules look the way they do is in
[What keeps it honest](konductor-bench.md#what-keeps-it-honest).

### The fields, in plain words

**Verdict words.** Each file has one field that holds the call: `verdict` in `verdict.json`, `call` in
`orchestrator-pass.json`, `verdict` per probe in `plant-report.json`, `label` and `verdict` in each reading of a
keep-or-prune record, `verdict` per row of the three-arm statistic. "No answer" is a value of its own, never a
missing field: `NOT ENOUGH EVIDENCE`, `NO DATA`, `no data`, `inconclusive` and `unsettled` each mean the data cannot
carry a call. An A/A repeat arm gets `null`, because it measures noise, not a change.

**Judges and their families.** A rubric score is the median of at least three judges from three different model
families, and none of them may share the agent's family. `report.json` lists the judge model ids in `judges` and the
seated panel in `judging.panel`; `verdict.json` lists them per run directory in `dirs[].judges`. A keep-or-prune
reading lists each seated judge with its `family`, the agent's family in `subject.family`, and every judge it turned
away in `judgesRefused`. A run scored by fewer than three judges is counted in `rubric.medianOfJudges.noData` and left
out of the mean. The code that enforces the rule:

- `bench/judge/family.js` maps a model id to its family (`familyOf`) and seats the panel (`judgeSeats`).
- `bench/judge/config.js` refuses a judge in the agent's family and sets the minimum of three families.
- `bench/judge/score.js` gives a run no score (NO DATA) with fewer than three judges.
- `bench/runner/eval-commands.js` refuses to start a judge pass whose panel has fewer than three eligible families.
- `bench/cap/keepprune.js` (`judgePanel`) seats exactly three families for a keep-or-prune reading, or judges nothing.

The plant report has no judge: its verdicts come from fixed rules over what the gateway logged.

**Noise floor and minimum gap.** The same arm run twice (an A/A pair) shows how much scores move by chance.
`verdict.json` carries `noiseFloorPts` (5 points, the least noise ever assumed) and, per arm, `noise.pts` (the noise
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
keep-or-prune reading gives `cost.credits` and `cost.usd`.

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

Required items the bench does not write yet, by output:

- `report.json`: no judge family per judge (only model ids in `judges`; the family is derived by `familyOf`), no A/A
  noise floor or margin, no verdict word, and no explicit `anecdotal` flag (only `lowReplicates`).
- `verdict.json`: no judge families (`dirs[].judges` holds model ids), and the agent's family is not written.
- `orchestrator-pass.json`: no judges or judge families at all, and no diligence or anecdotal rating.
- `plant-report.json`: no cost, and no A/A noise (the plant uses a fixed 10% bound instead).
- three-arm statistic: written to `report.md` only; no JSON field holds it, so `unsettled` reaches a reader as text.
- keep-or-prune record: `capCall.decision` (`DELETE`, `PRUNE`, `KEEP`, `NEEDS DATA`) is in its own schema but not
  described in the verdict schema.

## Honesty rules

These are the rules the bench keeps. The reasons behind them are in [Scoring](scoring.md) and
[What keeps it honest](konductor-bench.md#what-keeps-it-honest); this list states them as rules, with where the code
holds each one.

1. **Refuse what the data cannot carry.** With too few runs, a stale baseline or no selection result, the answer is
   `NO DATA`, `NOT ENOUGH EVIDENCE` or `unsettled`, with the reason. The bench never turns these into a guess.
   A report with fewer than 3 runs per task flags it (`lowReplicates` in `report.json`, `report/aggregate.js`).
2. **Code scores first.** Checks and hidden tests score everything they can. Judges score only what code cannot.
3. **Measure the noise.** The same setup runs twice under two names (an A/A pair). A gap no larger than that noise
   is not a result.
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
