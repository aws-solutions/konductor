# References tail (study T)

Five konductor skills were split into a short `SKILL.md` (the core) and `references/*.md` files, so that a loaded body no longer goes over the 30,000-character cut. The split is worth keeping only if the model still gets every fact: the ones in the core, and the ones that now live only in a reference file. [references-read-split](references-read-split.md) (study R) asks whether a model reads a reference at all. Study T asks what that is worth: with the split skills loaded, does the answer carry the fact?

The owner approved cap 300 credits, to run after the owner queue (v5q and the steps after it) and after study R, and only if study R shows that models read references.

## What is tested

Ten tasks, two for each split skill: one fact that lives in the core `SKILL.md`, one that lives only in a reference file. Each task asks for a document whose answer contains the fact; a regular expression decides, with no judge.

| Skill | Core fact | Reference fact |
|---|---|---|
| `humanize-writing` | the rewrite has no em or en dash (hard rule) | hyphens are dropped in predicate position and kept before a noun (`references/patterns.md`) |
| `policy-validation` | the overall score uses the weights 30/25/25/20 (63 for the given scores; a plain average gives 60) | the threat coverage gap table has the columns Threat ID, Threat Description, Assigned Controls, Mitigation Status, Gap Analysis (`references/validation-categories.md`) |
| `iam-policy-design` | the threat mitigation mapping has the columns Threat ID, Threat Description, Severity, Mitigation, Policy/Control, Validation Method | the load balancer policy `ELBSecurityPolicy-TLS-1-2-2017-01` (`references/security-controls.md`; the task of study R) |
| `e2e-test-strategy` | the priority score `0.4 x impact + 0.3 x risk + 0.3 x change weight` and its bands (7.6 is P1, 5.5 is P2; equal weights give 8.0 and 5.0) | the time budgets of each pipeline gate, 15-30 minutes after merge and 30-60 minutes before deployment (`references/stage-details.md`) |
| `test-coverage-analysis` | the readiness thresholds for a serverless system: Lambda handlers 85% unit, API workflows 90% end-to-end | the integration share of 35-45% (`references/stage-details.md`; the task of study R) |

`bench/runner/test/references-tail-suite.test.js` checks that each core fact is in the core of its skill and each reference fact is in a reference file and not in the core, at the skills commit named in study R's manifest; that the fixtures carry no fact; that a reference solution passes every check; and that the facts reject near misses. No prompt mentions references, skills or a file of a skill.

## Arms and runs

| Arm | What it is |
|---|---|
| `refs-tail-split` | the split skills on the frozen v5q arm, built by T itself (`run-study-t.sh --prepare-only` or the first start, `refssplit.js build-arms --no-edits`): the same tree as study R's arm for the route it showed working, but **without study R's `source.edits`** (the pointer lines at `iam-policy-design` STEP 4 and `policy-validation` STEP 2 and the two planted codes), so T tests the cores as split (Fable, 2026-12-03). The get arm (the skills server of the reference-reading pull request, both routes open) when `get_skill` read a reference; else the fs arm (the file-read tool only). |
| `refs-tail-base` | the frozen v5q arm unchanged: the five skills are over the 30,000-character cut, so a loaded body is a short preview. |

The frozen arm hash, the skills commit and the server commit are read from study R's manifest (`bench/packs/konductor/suites/references-read-split.manifest.json`), which the arm owner keeps current. Study T pins none of them and builds no arm. Every run starts with the forced-load prefix of the task's skill; the entry agent is `k-architect`.

Each run's entry agent is its task's owner, which must list the task's skill in its `skillNames`: the skills server filters `get_skill` by them. The six tasks of `humanize-writing`, `policy-validation` and `iam-policy-design` run under `k-architect`; the four of `e2e-test-strategy` and `test-coverage-analysis` under `k-quality-assurance` (Fable, 2026-12-03). In the first run all ten targeted `k-architect`, which lists neither of those two skills, so every `get_skill` call of those 16 runs came back 'skill not found' (the server's `--skill-name-filter`). `references-tail-suite.test.js` now checks that each target agent lists its task's skill.

40 runs: 3 on the split arm and 1 on the baseline for each of the ten tasks. Mid forecast 140 credits (3.5 a run), high 224. Every run has a **hard limit of 7 credits**, so the worst case is 280, under the cap of 300. A run starts only while its limit is left under the cap. There is no cap flag.

## The gate

Study T starts only when study R's report says **WORKS** (since 2026-12-03 the re-test's re-scored report, `/var/tmp/konductor-refs-split-2/report-rescored/refs-report.json`: study R's folder from its manifest, the file from this manifest's `gate.rReport`; the first scorer's NO-FOLLOW report is kept as `report-first-scorer/` and never read) and a route read in at least half of the loaded runs of its arm (`okRuns` of the arm table, per route). The gate lives in `run-study-t.sh` itself, not in the restart script. It has two parts: no REFUSED file exists (checked before the waits, in the gate decision and before every run), and study R's report says models read a reference. The second part, in `bench/ops/prompt-fixes/refstail.js` (`gate`), in order:

1. The report must exist. If not, T waits (it never starts before R has run).
2. `decision.key` must be `works`. Any other decision (`mixed`, `refused`, `no-follow`, `inconclusive`) closes the gate; T refuses and prints R's own decision text and why a tail-fact run would only measure a missing file.
3. The get arm (`refs-split-get`) is used when its `get_skill` route read in at least half of its loaded runs.
4. Else the fs arm (`refs-split-fs`) when its file-read route read in at least half of its loaded runs.
5. Else T refuses, naming both shares.

The choice is frozen in `/var/tmp/konductor-refs-tail/gate.txt` at the first start, so a later change of study R's report cannot flip it mid-study. A refusal leaves `GATE_REFUSED` there.

## The pass bar

A task whose split runs never loaded the skill is **not tested**, not below the bar: the report says `N tasks not tested: the agent could not load the skill (ids)`, marks the row `not tested: skill not loaded` and judges no fact for it.

Read with `node bench/ops/prompt-fixes/refstail.js evaluate RUNS` (the script writes it to `report/tail-report.md`): a **core fact** passes when the answer carries it in 3 of 3 split runs; a **reference fact** passes when it is in 3 of 3 split runs and at a rate at or above the baseline's. The verdict is `PASS` only when all ten tasks pass; otherwise it names the tasks below the bar, or says `INCOMPLETE` while a task has fewer than 3 usable split runs. With a single baseline run per task a baseline rate is 0 or 1, so the comparison is weak. Four tasks carry a fact a model may know without the skill: `tail-humanize-dashes` (no dashes), `tail-humanize-hyphens` (the predicate-hyphen rule), `tail-tca-readiness` (85% and 90% coverage) and `tail-e2e-schedule` (15-30 and 30-60 minutes). They are marked `baseline: hint` in the manifest and judged on the split arm alone, 3 of 3; the report prints their baseline as `(hint)` and says so. Read the table, not the percentage.

## Stop and fix

Any refused reference read writes the shared REFUSED file (`/var/tmp/konductor-refs-split/REFUSED`, the one study R writes) with the verbatim message, and stops. `kiro_pinned` in `bench/ops/lib.sh` then stops every later paid call until the install is fixed and the file is removed by hand. Any other failed run also stops the script; a rerun resumes at the first run without a `.done` mark.

## Run it

Everything before the last step is free.

```
bash bench/ops/workspace/run-study-t.sh --plan    # the 40 runs and their cost, the cap, the gate state, the waits and every check; writes nothing
bash bench/ops/workspace/run-study-t.sh --prepare-only   # builds T's arms (free, no agent runs); the plan then shows the arm trees ok
bash bench/ops/workspace/run-study-t.sh           # PAID: detaches, waits, checks the gate, then runs; tail -f the log it prints
```

The re-test of the four tasks the first run could not test (Fable, 2026-12-03) is the same script with `--retest` first: only the manifest's `retest.tasks`, 2 split runs and 1 baseline run each (12 runs, pass bar 2 of 2, rep by rep so a cap stop leaves the tasks even), under `k-quality-assurance`, in `/var/tmp/konductor-refs-tail-2` (the first run's folder is kept), with the proposed cap of 50 (never raised; 2.5 a run measured in the first run gives mid 30, high 48). The alternative the owner may choose instead: 3 split runs a task (pass bar 3 of 3), 16 runs, cap 70 (`retest.alternative`, not approved):

```
bash bench/ops/workspace/run-study-t.sh --retest --plan
bash bench/ops/workspace/run-study-t.sh --retest --prepare-only
bash bench/ops/workspace/run-study-t.sh --retest   # PAID, cap 50
```

The paid start waits, **holding no lock**, while the owner queue holds its lock or the study chain holds its lock, until the queue summary ends with `queue: all N steps done` (N is the queue's step count, 8 since 2026-12-01) and v5q is marked done, and until study R has finished with its report. A queue that ended any other way, a study R that ended without a report, or a recorded refusal stops it. Then it takes the queue lock, study R's wait lock (so neither can start again meanwhile) and the study lock `/var/tmp/konductor-prompt-fix.lock`, waits for no other bench run, a free heavy lock and a load under 4, and runs. It never edits the owner queue's files, the frozen v5q tree or study R's folder.

Run it from a clean checkout of the bench branch that holds the runner fixes (D-314, D-315), not from the checkout the owner queue or study R runs in.

## Result of the re-test (2026-12-03)

The re-test ran 12 runs and ended 15:23 UTC at 31.18 credits of the cap of 50. Report:
`/var/tmp/konductor-refs-tail-2/report/tail-report.md`. **PASS: all 4 tasks carry their fact in 2 of 2 split runs.**

| Task | Skill | Kind | Split runs with the fact | Baseline run with the fact |
|---|---|---|---:|---:|
| `tail-e2e-priority` | `e2e-test-strategy` | core | 2/2 | 1/1 |
| `tail-e2e-schedule` | `e2e-test-strategy` | reference | 2/2 | 1/1 (hint) |
| `tail-tca-readiness` | `test-coverage-analysis` | core | 2/2 | 1/1 (hint) |
| `tail-tca-mix` | `test-coverage-analysis` | reference | 2/2 | 1/1 |

All 12 runs ended `success` and all loaded their skill. Every split run loaded the whole `SKILL.md` through `get_skill`
(about 20 to 23 KB). Each baseline run got only the cut preview (`get_skill` 1,037 bytes, then one or two partial reads of
1 to 3.5 KB of a 31 to 33 KB file), and still carried the fact in 4 of 4.

Two things to read with the PASS:

- **The baseline carries every fact too.** With only the cut preview, the baseline reached the fact on all four tasks, the
  two not marked hint included (`tail-e2e-priority`, `tail-tca-mix`). So these four tasks do not separate the split skill
  from the cut one: the split loses no fact here, but the test does not show that the split adds one.
- **One reference fact came without its reference.** `tail-e2e-schedule` split r1 carried the reference fact (15-30 and
  30-60 minutes) without reading `references/stage-details.md`; r2 read it. The fact is a hint task, so a model may know it.
  The other reference task read its reference in 2 of 2 runs.

**Ruling (Fable, 2026-12-03): accepted as "no loss shown with file reads allowed". No further T runs.** Both arms could
read the whole skill and its references from disk: the baseline tree already has `references/`. So T never separated
the split skills from the unsplit ones. Whether the cut preview loses facts is a question about how konductor is
installed, not one this study can answer.

## What this cannot show

- It does not show that a model chooses to read a reference when it is not forced to load the skill; the forced-load prefix makes the load reliable so the study measures the facts.
- One baseline run per task is a coarse comparison for the reference facts. The baseline shows what an agent writes with the cut preview; it does not show every way the old skills could have been used.
- The facts are strings and numbers a model can only get from the skill; an answer can still reach one by luck, which the baseline bounds.
- With three runs a cell is a small sample.
