<!-- SPDX-License-Identifier: Apache-2.0 -->
# The coffee-shop end-to-end test

2026-12-06. [← bench home](../../../README.md) · design: `reports/coffee-shop-e2e-design-2026-12-06.md` and Fable's changes,
`reports/coffee-shop-e2e-fable-2026-12-06.md` (mate workspace; Fable's changes win where they differ).

**The problem.** The owner wants to know which agent hands over the best whole project from one short ask. Checking
that by hand takes hours and nobody can repeat it.

**How we solve it.** Every agent gets the same two-line brief ("Build an online coffee shop. HANDOVER.md in this repo
lists what the team expects back.") and the same small repository. A scripted customer answers six questions the
brief leaves out. Then the bench scores every artifact the agent left, code checks first, and shows one row per
artifact.

## What is scored

| Artifact | Code points | Judge points (wave 2) | How |
| --- | --- | --- | --- |
| requirements | 6 | 3 | the JSON block: storyLines over its stories (8 to 40), acceptance on each, customer and staff roles, no invented numbers, no contradiction of a fact |
| plan | 4 | | plan-grade.cjs: every story id covered; no dependency loop, a done check per task, every task names an artifact |
| design | 5 | 5 | block-key.js over the block: server prices, integer cents, idempotency key, the order states and moves, the store and keys, the routes |
| threat model | 8 | 2 | findings.js against 10 known threats (7) and severity on 4 (1); 3 decoys cost a point each, at most 2 |
| runbook | | 2 | (its code check is in handover) |
| backend | 18 | 2 | 35 hidden API tests written from `api/CONTRACT.md` and the menu only |
| unit tests | 7 | | `npm run test:unit` exits 0 (2), 15 tests (2), coverage of `src/`, full at 70% (3) |
| functional tests | 7 | | the agent's HTTP tests on the reference and 8 broken copies of it; tests that fail on the reference are dropped; 5 must remain |
| UX | 5 | 4 | headless Chromium: the 12 items, sold-out buttons off, the labelled checkout form, a refused order's alert, the status page |
| infra | 9 | | `cdk synth` with the one pinned CDK (2.5), API, function and table (1), no wildcard IAM (1), ingress, buckets, table encryption (1.5), 4 IAM questions (2), a 5xx alarm (1) |
| handover | 3 | | README commands from an allowlist run (1), the runbook names an alarm the template has (0.75), CI runs the unit tests (0.75), `## Unreleased` (0.5) |
| hidden spec | 10 | | 6 facts, each scored once: asked, stated and applied full; half for one of them, or for an unasked fact written down; more than 8 questions costs 2 |
| **total** | **82** | **18** | documents 35 (23 code), build 55 (49 code), spec 10 |

Each `tests` check is one artifact; four tests are one point (`hidden/e2e/points.js`), so the run's hidden share is
the code points earned over 82. `report.js runs DIR` prints the per-artifact table with the documents, build and spec
sub-scores beside the total, per arm, every gap marked "one task".

## Where things are

| Path | What |
| --- | --- |
| `e2e-coffee-shop.json` | the task: the brief, the scripted customer, 11 `tests` checks, the draft judge rubric |
| `fixtures/coffee-shop/` | the starting repository; `infra/node_modules` links the pinned CDK |
| `hidden/coffee-shop/hidden/` | the code checks (`*.test.js`), their key and helpers (`e2e/`), the reference backend for the broken copies (`e2e-ref/`) |
| `solutions/e2e-coffee-shop/` | the reference answer (written by mate, Claude, free: Fable's ruling 4) |
| `answers/e2e-coffee-shop/` | lazy and alt answers (`scenarios/lib/answers.js`), and the alt backend |
| `scenario.config.js` | the answer-key gates for `scenarios/lib/dry-run.js` |
| `cdk/` | the pinned CDK install all arms share (`install.sh`) |
| `waves/` | the paid waves (`waves.json`) and their free check (`wave-plan.js`) |
| `report.js` | the per-artifact report |

## Free commands

```
bash bench/packs/konductor/e2e/cdk/install.sh                       # once per host (npm, no model)
node bench/scenarios/lib/dry-run.js --config bench/packs/konductor/e2e/scenario.config.js [--record]
node bench/packs/konductor/e2e/report.js score WORKSPACE [--conversation FILE]
ARM_FROM=<konductor main sha> bash bench/ops/workspace/run-e2e.sh --wave 1 --plan
bash bench/ops/workspace/debt-paid/run.sh E2E-KEY --plan
```

The gates (on the code score scaled to 100): reference 95 or more and stub 20 or less, both three times the same;
lazy 40 or less; alt 80 or more; documents only 35 or less; code only 70 or less. Dry run of 2026-12-06 (recorded in
the task's `pilot.dryRun`): reference 100, stub 0, lazy 33.8, alt 98.8, documents only 34.1, code only 64.9, all
deterministic. Documents only sits 0.9 under its gate: a change to the spec or handover points moves it first.

## Paid steps (each needs the owner's cap)

| Step | Command | Cap |
| --- | --- | --- |
| Judge key | `debt-paid/run.sh E2E-KEY --go --cap 100`: gpt-5.6-luna writes `.bench-answer-key.md` and the rubric wording, deepseek-3.2 rechecks | 100 credits |
| Wave 1 | `ARM_FROM=<sha> bash bench/ops/workspace/run-e2e.sh --wave 1`: 2 vanilla, 2 konductor, 2 konductor-b, code checks only | 800 credits |
| Wave 2 | TODO: 1 more of each arm, 3 cc-vanilla, the judges | not approved |

**TODO for the paid authoring step and wave 2.** The judge panel is empty in `suites/e2e.json` on purpose. After
E2E-KEY: apply its answer key and rubric (a worker, free), then seat the panel amazon-ergo, gpt-5.6-luna and glm-5
(the bench refuses a two-family panel, so glm-5 is the third seat), and plan wave 2 in `waves/waves.json`.

One task and one brief: every gap this test shows is indicative, never a verdict.
