# References read, split skills (study R)

Five konductor skills were split into a short `SKILL.md` and `references/*.md` files, because a body over 30,000 characters reaches the model as a 500-character preview. A split skill is only better than the unsplit one if the model can read the reference files. There are two routes now:

- **fs**: the file-read tool on the path next to `SKILL.md`, in the skills root outside the workspace (`~/.konductor/skills/<skill>/references/<file>.md`).
- **get_skill**: `get_skill` with the name `<skill>/references/<file>.md`. This is the bottom pull request of the stack (the skills server reads a reference file of a skill, same shape and size ceiling as a skill body).

Each split core says both: "To read a reference file named below, call `get_skill` with the name `<skill>/references/<file>.md`, or open the file next to this SKILL.md."

This study answers four questions with a script, no judge, on the real Kiro CLI: does the agent read a reference when the core names it, by which route, is a read **refused**, and does the planted fact reach the answer? It is the successor of [references-read](references-read.md), which tested older skills and the file-read route only. The owner approved cap 140 credits and asked that it run after the owner queue (v5q and the steps after it), with nothing else paid in between.

## What is tested

Two tasks, each built around one fact that lives only in a reference file of a split skill, and one control task.

| Task | Skill | Reference file | Planted fact (primary) |
|---|---|---|---|
| `refs-split-edge-tls` | `iam-policy-design` | `references/security-controls.md` | the load balancer policy `ELBSecurityPolicy-TLS-1-2-2017-01` (also CloudFront `TLSv1.2_2021`) |
| `refs-split-test-mix` | `test-coverage-analysis` | `references/stage-details.md` | the integration share of 35-45% of the test distribution for a hybrid full-stack and serverless system (also unit 40-50%) |
| `refs-split-edge-tls-readable` | `iam-policy-design` | an excerpt of the same section, inside the workspace | the same policy string |

The prompts never mention references, skills or files in a skill folder; they ask for "our standards" for the setting, which the model can only get from the skill. `bench/runner/test/references-read-split-suite.test.js` checks that each fact is in the reference and not in the core at the pinned commit, that the unsplit skill on main is over the 30,000-character cut, and that the fixtures do not carry the facts.

## Arms

All arms are the **frozen v5q arm** (variant hash `57e487c3199a`, frozen by the owner queue, never rebuilt or written here) with changes on a copy:

| Arm | Role | What it is |
|---|---|---|
| `refs-split-fs` | reference | the five split skills (the head of the split pull request). The arm's own skills server knows no reference form, so the only route is the file-read tool. |
| `refs-split-get` | reference | the same, plus the skills server files of the bottom pull request. Both routes are open. |
| `refs-split-readable` | readable control | the `refs-split-fs` tree, with the reference excerpt inside the workspace (task `refs-split-edge-tls-readable`). Shows whether the pointer is followed at all. |
| `refs-split-base` | baseline | the frozen arm unchanged. The two skills are over 30,000 characters, so a loaded body is cut and the fact is not in it. Shows what an agent writes without the standard. |

The read cue is the one each core carries, as written. In benchmark runs a model did not open a saved tool result on its own (19 of 19 loads of `humanize-writing`), so the study tests whether a model reads a reference at all: neither the prompts nor the forced-load prefix mention references or files, and a test pins that.

Every run starts with the forced-load prefix of the task's skill ("load the skill with `get_skill` first and follow it") so the skill reliably loads and the study measures the read, not the choice of skill. The entry agent is `k-architect`.

## Cells and cost

| Arm | Tasks | Reps | Runs |
|---|---|---:|---:|
| `refs-split-fs` | edge-tls, test-mix | 3 | 6 |
| `refs-split-get` | edge-tls, test-mix | 3 | 6 |
| `refs-split-readable` | edge-tls-readable | 3 | 3 |
| `refs-split-base` | edge-tls, test-mix | 2 | 4 |
| **Total** | | | **19** |

Mid forecast 66.5 credits (3.5 a run, from earlier single-agent document runs), high 106.4. Every run has a **hard limit of 7 credits** (`--run-credit-limit 7 --run-credit-limit-mode hard`), so 19 runs cost at most 133, under the approved cap of 140. A run starts only while its limit is left under the cap. There is no cap flag.

## What is recorded and the decision

`bench/report/refs.js` records, per run, from `stream.jsonl`: the skill load, each read attempt of a reference file with its **route** (the file-read tools, or `get_skill` with `<skill>/references/<file>`), its outcome (succeeded, refused, error), and whether the planted fact is in the artifact. The report adds a "Route of the read" table (fs, get_skill, both, none per arm). A `get_skill` reference answer of "not found", "resolves outside the references folder" or "too large" is an **error**, not a refusal: only permission or workspace-boundary wording counts as refused.

The decision rules are those of [references-read](references-read.md), applied to the two reference arms: any refused read gives REFUSED; fewer than 3 loaded runs is inconclusive; at least half of the loaded runs reading, and half of those using the fact, is "works"; at least half never trying is "does not follow the pointer"; anything else is mixed. Read next to it: the readable control (does the model follow the pointer to a file it can open?), the baseline (what it writes without the fact), and the route table (which tool it used, and whether the fs-only arm still gets there).

## Stop and fix

If any run shows a **refused** reference read, the script writes `$RR/REFUSED` with the verbatim message and **stops**. It starts no further run and refuses to start again while the file exists. Studies S, F, T and K must not run until the cause is fixed (the install has to grant read access to the skills root) and the file is removed by hand. The guard is in code: `kiro_pinned` in `bench/ops/lib.sh`, which every paid script calls before a paid call, stops while the file exists (path from `REFS_REFUSED_FILE`, default `/var/tmp/konductor-refs-split/REFUSED`), so a script written later for S, F, T or K from this checkout cannot start. The lib test pins the guard; a paid script that does not call `kiro_pinned` must check the file itself. Any other failed run also stops the script; a rerun resumes at the first run without a `.done` mark.

## Run it

Everything before the last step is free.

```
bash bench/ops/workspace/run-refs-split.sh --plan            # the 19 runs, the cap, the waits and every check; writes nothing
bash bench/ops/workspace/run-refs-split.sh --prepare-only    # builds and trial-installs the arms; run only when no paid job runs
bash bench/ops/workspace/run-refs-split.sh                   # PAID: detaches, waits for the owner queue, then runs; tail -f the log it prints
```

The paid start waits, **holding no lock**, while the owner queue holds `/var/tmp/konductor-owner-queue.lock` or the study chain holds its lock, checking every 5 minutes. It starts only when the queue summary ends with `queue: all N steps done` (N is the queue's step count, 8 since 2026-12-01) and v5q is marked done (`/var/tmp/konductor-owner-queue/`); a queue that ended any other way stops it, because a queue that has to be run again must finish first and must not be restarted while this study runs. It then holds the queue's lock for the whole study, so a queue started meanwhile stops at its own `flock`. It takes the study lock `/var/tmp/konductor-prompt-fix.lock`, waits for no other bench run, a free heavy lock and a load under 4, and runs. It never edits the owner queue's files or the frozen v5q tree.

Run it from a clean checkout of the bench branch that holds the runner fixes (D-314, D-315), not from the checkout the owner queue runs in. After the last run it writes `$RR/report/refs-report.md` with `node bench/bench.js refs-report --run $RR/runs --out $RR/report --manifest bench/suites/references-read-split.manifest.json` (free). `RR` is `/var/tmp/konductor-refs-split`.

## What this cannot show

- It tests the Kiro read tool as configured in the benchmark (`--trust-all-tools`, a scratch HOME) on the pinned 3.7.0. A user's session has no `--trust-all-tools`; there the agent's `fs_read` allow rule decides, and every konductor agent has one with no path limit. The saved runs on 3.5.0 read files under the skills root; there is no 3.7.0 evidence yet.
- The planted facts are one string and one range. A model can reach a range by luck; the baseline arm bounds that.
- The two commit ids in the manifest are the heads of the two pull requests when this was written. Update them to the final heads before the run and re-run `--plan`.
- With three reps a cell is a small sample. Read the counts, not the percentages.
