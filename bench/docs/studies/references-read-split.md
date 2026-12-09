# References read, split skills (study R)

Five konductor skills were split into a short `SKILL.md` and `references/*.md` files, because a body over 30,000 characters reaches the model as a 500-character preview. A split skill is only better than the unsplit one if the model can read the reference files. There are two routes now:

- **fs**: the file-read tool on the path next to `SKILL.md`, in the skills root outside the workspace (`~/.konductor/skills/<skill>/references/<file>.md`).
- **get_skill**: `get_skill` with the name `<skill>/references/<file>.md`. This is the bottom pull request of the stack (the skills server reads a reference file of a skill, same shape and size ceiling as a skill body).

Each split core says both: "To read a reference file named below, call `get_skill` with the name `<skill>/references/<file>.md`, or open the file next to this SKILL.md."

This study answers four questions with a script, no judge, on the real Kiro CLI: does the agent read a reference when the core names it, by which route, is a read **refused**, and does the planted fact reach the answer? It is the successor of [references-read](references-read.md), which tested older skills and the file-read route only. The first run (cap 140, 19 runs) read neither WORKS nor NO-FOLLOW cleanly. Fable ruled on 2026-12-02, and this page now describes the **re-test**: (1) the step that needs the reference names the exact call, (2) the planted facts are made-up codes nobody can guess, (3) the test-mix task, which never loaded its skill in 9 runs (`test-coverage-analysis` is not in `k-architect`'s skill list), is replaced by a `policy-validation` task, (4) the decision counts runs whose every read failed apart from refusals and from never tried. Proposed cap 100 credits, never raised. It runs after the owner queue (v5q and the steps after it), with nothing else paid in between. Fable checks the plan before the owner runs it.

## What is tested

Two tasks, each built around one fact that lives only in a reference file of a split skill, and one control task.

| Task | Skill | Reference file | Planted fact (primary) |
|---|---|---|---|
| `refs-split-edge-tls` | `iam-policy-design` (STEP 4) | `references/security-controls.md` | the control ID of the edge TLS standard, `EDGE-TLS-QJ7W-2291` |
| `refs-split-policy-check` | `policy-validation` (STEP 2) | `references/validation-categories.md` | the finding code of a wildcard action, `PVR-WA-83QX` |
| `refs-split-edge-tls-readable` | `iam-policy-design` | an excerpt of the same section, inside the workspace | the same control ID |

The codes are made up, so a model cannot write them without the read; the public AWS values of the first run (`ELBSecurityPolicy-TLS-1-2-2017-01`, `TLSv1.2_2021`) no longer count. The manifest's `source.edits` lay them on the split skills of both reference arms (`refssplit.js` `applyEdit`: each anchor must appear exactly once), together with the pointer at the step: STEP 4 of `iam-policy-design` and STEP 2 of `policy-validation` say "call `get_skill` with the name `<skill>/references/<file>.md`, or open the file next to this SKILL.md". The name carries `.md`; the `.md`-less spelling (draft PR 476) is not tested.

The prompts never mention references, skills or files in a skill folder; they ask for "our standard's" control ID or finding code, which the model can only get from the reference. `bench/runner/test/references-read-split-suite.test.js` checks that each code is in the edited reference and in none of the five edited cores, not in the unsplit skill on main, not in the task text and not in the fixtures (outside the readable excerpt), that the step names the exact call, and that the unsplit skills on main are over the 30,000-character cut.

## Arms

All arms are the **frozen v5q arm** (variant hash `e978eb0f999a`, frozen by the owner queue, never rebuilt or written here) with changes on a copy:

| Arm | Role | What it is |
|---|---|---|
| `refs-split-fs` | reference | the five split skills (the head of the split pull request). The arm's own skills server knows no reference form, so the only route is the file-read tool. |
| `refs-split-get` | reference | the same, plus the skills server files of the bottom pull request. Both routes are open. |
| `refs-split-readable` | readable control | the `refs-split-fs` tree, with the reference excerpt inside the workspace (task `refs-split-edge-tls-readable`). It reads the file with the file tool. Shows whether the pointer is followed at all. |

No baseline arm: the codes are made up, so a run without the reference cannot carry them. Of the first run's 4 `get_skill` failures, 3 were in the readable control, where the file sits in the workspace and `get_skill` is not the route: correct behavior, and the report now lists them apart as misses, never as route failures (`readableCheck` `getSkillMisses`; the decision reads only the reference arms). The fourth was the `.md`-less name, fixed in draft PR 476 (not merged). Both reference arms carry the references in the skills folder; `refssplit.js` `routeGap` stops the build when the get arm has no `get_skill_reference` in its server (PR 438), or the fs arm or the readable control has it.

Besides the pointer at the step, each core keeps its read cue at the top, as written. In benchmark runs a model did not open a saved tool result on its own (19 of 19 loads of `humanize-writing`), so the study tests whether a model reads a reference at all: neither the prompts nor the forced-load prefix mention references or files, and a test pins that.

Every run starts with the forced-load prefix of the task's skill ("load the skill with `get_skill` first and follow it") so the skill reliably loads and the study measures the read, not the choice of skill. The entry agent is `k-architect`.

## Cells and cost

| Arm | Tasks | Reps | Runs |
|---|---|---:|---:|
| `refs-split-fs` | edge-tls, policy-check | 3 | 6 |
| `refs-split-get` | edge-tls, policy-check | 3 | 6 |
| `refs-split-readable` | edge-tls-readable | 3 | 3 |
| **Total** | | | **15** |

Mid forecast 75 credits (about 5 a run), high 120. Every run has a **hard limit of 7 credits** (`--run-credit-limit 7 --run-credit-limit-mode hard`); 15 runs at that limit would be 105, so the proposed cap of 100 holds the worst case: a run starts only while its limit (or the largest charge seen) is left under the cap, and a cap stop ends the study PARTIAL with the runs not run named. There is no cap flag. The cap stays 100, never raised. The runs are interleaved: get, fs, readable, then rep 2, and so on, so a cap stop leaves the arms even.

## What is recorded and the decision

`bench/report/refs.js` records, per run, from `stream.jsonl`: the skill load, each read attempt of a reference file with its **route** (the file-read tools, the shell, or `get_skill` with `<skill>/references/<file>`), its outcome (succeeded, refused, error), and whether the planted fact is in the artifact. The report adds a "Route of the read" table (fs, get_skill, both, none per arm, and the runs whose shell read returned the file). A shell read is found by the runner's parser (`shellReadPaths` in `bench/runner/lib/stream.js`): `cat`, `head`, `tail`, `sed`, `grep`, `rg` and the like, with `cd` and `~` followed, and a recursive grep of the skill folder counted; an `ls` is a listing, not a read. Before 2026-12-03 the scorer saw a shell read only when the full skills path was in the command, so the re-test's first report missed every read after a `cd` (DEBT D-359); the re-scored report is `report-rescored/` next to the first one. A `get_skill` reference answer of "not found", "resolves outside the references folder" or "too large" is an **error**, not a refusal: only permission or workspace-boundary wording counts as refused.

The decision is made **per arm, never pooled** (Fable, 2026-12-02): the get arm tests the route, the fs arm tests the file-tool read. In the fs arm only file-tool tries count; a `get_skill` try there fails by design and is listed as `getSkillByDesign`, never as READ FAILS. The report names each arm's loaded-run count first. An arm with fewer than 3 loaded runs reads INCONCLUSIVE, not NO-FOLLOW, and the report says each arm may show only about 3 loaded runs, a small sample. The headline is a refused arm, else the first arm that works, else the get arm. The rules, applied to each arm in this order: any refused read gives REFUSED; fewer than 3 loaded runs is inconclusive; at least half of the loaded runs reading, and half of those using the fact, is "works"; at least half of the loaded runs trying a read, not refused, with every try failed is **READ FAILS** (new for the re-test; the counts name how many of those runs failed through `get_skill`); at least half never trying is "does not follow the pointer"; anything else is mixed. A run that failed once and then read the file is a reader. Read next to it: the readable control (does the model follow the pointer to a file it can open?) and the route table (which tool it used, and whether the fs-only arm still gets there). A fs-arm run whose only try was `get_skill` counts as never tried the file tool.

## Stop and fix

If any run shows a **refused** reference read, the script writes `$RR/REFUSED` with the verbatim message and **stops**. It starts no further run and refuses to start again while the file exists. Studies S, F, T and K must not run until the cause is fixed (the install has to grant read access to the skills root) and the file is removed by hand. The guard is in code: `kiro_pinned` in `bench/ops/lib.sh`, which every paid script calls before a paid call, stops while the file exists (path from `REFS_REFUSED_FILE`, default `/var/tmp/konductor-refs-split/REFUSED`), so a script written later for S, F, T or K from this checkout cannot start. The lib test pins the guard; a paid script that does not call `kiro_pinned` must check the file itself. Any other failed run also stops the script; a rerun resumes at the first run without a `.done` mark.

## Run it

Everything before the last step is free.

```
bash bench/ops/workspace/run-refs-split.sh --plan            # the 15 runs, the cap, the waits and every check; writes nothing
bash bench/ops/workspace/run-refs-split.sh --prepare-only    # builds and trial-installs the arms; run only when no paid job runs
bash bench/ops/workspace/run-refs-split.sh                   # PAID: detaches, waits for the owner queue, then runs; tail -f the log it prints
```

The paid start waits, **holding no lock**, while the owner queue holds `/var/tmp/konductor-owner-queue.lock` or the study chain holds its lock, checking every 5 minutes. It starts only when the queue summary ends with `queue: all N steps done` (N is the queue's step count, 8 since 2026-12-01) and v5q is marked done (`/var/tmp/konductor-owner-queue/`); a queue that ended any other way stops it, because a queue that has to be run again must finish first and must not be restarted while this study runs. It then holds the queue's lock for the whole study, so a queue started meanwhile stops at its own `flock`. It takes the study lock `/var/tmp/konductor-prompt-fix.lock`, waits for no other bench run, a free heavy lock and a load under 4, and runs. It never edits the owner queue's files or the frozen v5q tree.

Run it from a clean checkout of the bench branch that holds the runner fixes (D-314, D-315), not from the checkout the owner queue runs in. After the last run it writes `$RR/report/refs-report.md` with `node bench/bench.js refs-report --run $RR/runs --out $RR/report --manifest bench/packs/konductor/suites/references-read-split.manifest.json` (free). `RR` is the manifest's `folder`, `/var/tmp/konductor-refs-split-2`; the first run's folder `/var/tmp/konductor-refs-split` is never written. The REFUSED guard of `lib.sh` still reads the first run's folder (`REFS_REFUSED_FILE`), so a refusal in the re-test stops the re-test but not other scripts.

## What this cannot show

- It tests the Kiro read tool as configured in the benchmark (`--trust-all-tools`, a scratch HOME) on the pinned 3.7.0. A user's session has no `--trust-all-tools`; there the agent's `fs_read` allow rule decides, and every konductor agent has one with no path limit. The saved runs on 3.5.0 read files under the skills root; there is no 3.7.0 evidence yet.
- The planted facts are two made-up codes, one per skill. They show the read reached the answer, not that the model used the rest of the reference well.
- The two commit ids in the manifest are the heads of the two pull requests when this was written. Update them to the final heads before the run and re-run `--plan`.
- With three reps a cell is a small sample. Read the counts, not the percentages.
