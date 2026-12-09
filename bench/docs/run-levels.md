<!-- SPDX-License-Identifier: Apache-2.0 -->
# Run levels: LITE, STANDARD and FULL

[← bench home](../README.md) · [how Konductor is benchmarked](konductor-bench.md) · [scoring](scoring.md) ·
[safety and caps](safety-and-caps.md)

**The problem.** A study of Konductor can run a handful of tasks or the whole pack, one arm or three, with or
without judges. Calling a small run a verdict is the easiest way to mislead. So bench defines three levels, and only
the largest one may say who wins.

## The three levels

| | LITE | STANDARD | FULL |
| --- | --- | --- | --- |
| Use it for | a quick check after any change | a broader look; the only level where tuning is allowed | the pre-registered verdict |
| Tasks | about 16: one DEV task per phase, plus a twin and a control, plus every task changed since the last LITE | every DEV task that passes its gate (64 in the plan of 2026-11-24) | the whole pack; the verdict from HELD-OUT tasks only |
| Arms | `konductor` against `vanilla` | `vanilla`, `konductor`, `konductor-noskills`, `konductor-list` (konductor plus a hook that lists every skill name) | `vanilla`, `konductor`, `konductor-noskills`, plus a drop-one arm per unit and a forced-load arm for units that load in under half of their runs |
| Runtime | Kiro CLI | Kiro CLI, plus the same four arms on Claude Code (`cc-` prefix) | Kiro CLI and Claude Code |
| Runs | 1 per task | 2 per arm per task | 3 per arm per task |
| Scoring | code-scored parts only | code parts plus the three-judge rubric | the same, after a person's calibration of 40 outputs |
| May say | "no regression seen", "this skill failed to load", "this task is broken" | a direction, labelled "DEV, not a verdict" | one verdict word ("beats by the margin", "beats", "ties", "loses", "loses by the margin", "unsettled"), and keep-or-prune evidence per unit, signed off by a person |
| May not say | any comparison beyond the stored baseline; any verdict | any verdict or margin claim | anything beyond one model and the pack version |
| Expected cost | about 80 credits | about 3,160 real credits (two stages of 1,581, the plan of 2026-11-24), USD 6.50 to 7.89 of judges, about USD 74 a stage of Claude Code | about 19,500 credits and USD 1,400 |
| Caps | the `--budget-credits N` you give | 1,600 real credits per stage, USD 25 for judges, USD 110 a stage for Claude Code (USD 1.5 a run) | not set yet |

The definition is the owner's decision of 2026-11-19. The STANDARD caps are the kit's defaults (`STAGE_CAP` in
`run-standard.sh`, `CAP_USD` in `judge-standard.sh`, `CC_STAGE_CAP_USD` and `RUN_CAP_USD` in `claude-standard.sh`,
all in `bench/packs/konductor/scenarios/konductor/standard/`). They were raised after the owner's approval sheet of 2026-11-23, when
the fourth arm and the Claude Code arms on the whole plan were added; the code is the source of truth. This is the one
table of run levels; other pages link here. `run --level lite|standard|full` picks a suite's tasks by
level; FULL also needs `--prereg FILE`, the frozen pre-registration lock.

> [!WARNING]
> `--suite lite` is an older five-task suite, not the LITE level.

## Where each level stands (2026-12-01)

| Level | State |
| --- | --- |
| LITE | ran on 2026-11-21 (konductor against vanilla on Kiro CLI); its results are a check, not a verdict |
| STANDARD | the study of 2026-11-24 (64 tasks, four arms): both Kiro CLI stages ran, and the judge report of 2026-11-27 is a direction only ("DEV, not a verdict"). Claude Code stage 1 finished; stage 2 stopped at batch t5 on 2026-12-01 and waits to resume (DEBT D-346). A rerun against the v5q arm is planned |
| FULL | not run. The pre-registration lock is not frozen, and the person's 40-output calibration is not done |

No verdict has been published. Do not describe any other run as LITE, STANDARD or FULL.

## How to run each level

Each level runs from your own terminal, never from an agent shell: the paid stages need the sandbox (`unshare`).
Each script has a free first step that makes no model call.

| Level | Command | Free first step |
| --- | --- | --- |
| LITE | `node bench/runner/bench.js run --suite pack --level lite --arms vanilla,main --budget-credits N --out OUT` | the same with `--prepare-only` |
| STANDARD | `S=<study dir> R=<konductor worktree> KBIN=<kiro-cli 3.5.0> bash bench/packs/konductor/scenarios/konductor/standard/run-standard.sh`, then `judge-standard.sh` and `claude-standard.sh` | `run-standard.sh --prepare-only`, `judge-standard.sh --plan` |
| FULL | not packaged yet | `scenarios prereg` freezes and checks the lock (see the [reference](reference.md)) |

[`bench/kit/README.md`](../kit/README.md) lists every kit script, its needs and its caps. [Repeat it
yourself](repeat-it-yourself.md) walks a first small run, and [safety and caps](safety-and-caps.md) explains the
budgets.
