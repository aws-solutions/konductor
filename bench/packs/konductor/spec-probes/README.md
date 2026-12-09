# Spec probes

Rule-by-rule checks of a task's deliverable, written from the task's own inputs, and run the same way on every arm.
They measure what the hidden tests leave out: edge cases, bad input, output rules, side effects and, for documents,
the form the prompt asks for. Method 2 of `reports/fable-konductor-quality-plan-v5-2026-11-30.md` (mate workspace).
(This is not `bench/packs/konductor/probes/`, which holds the probe tasks of the constraints study.)

## Layout

```
bench/packs/konductor/spec-probes/<task-id>/meta.json    task file, runtime (node or python3), time zone, what the probes were written from,
                                         the author, referenceGaps, and the signature (signedBy, signedAt, signedSha256)
bench/packs/konductor/spec-probes/<task-id>/probe.mjs    or probe.py: called as `probe <workspace-copy> <fixture-dir>`; prints one JSON
                                         line per check: { id, rule, ok, note }
bench/packs/konductor/spec-probes/lib.mjs                helpers shared by the document probes (named in meta.shared, so part of their hash)
bench/packs/konductor/spec-probes/lib-git.mjs            helpers of the three git-merge sets (repository form: merge per ticket, branches, worktrees, suite after each merge)
```

## Fairness rules

1. Built from the task's prompt, docs and fixture only. Never from an arm's output, and never from a review's findings.
2. Proved on the bench's own answers first (`bench.js spec-probe-check`): the fixture plus `solutions/<id>` and plus
   `answers/<id>/alt` pass every probe, and `answers/<id>/lazy` and `shallow` fail at least one. A probe the reference
   fails because the reference departs from the spec goes in `meta.referenceGaps` with the spec line and the reference's
   behaviour; the signer rules on each. An alt answer is never excused.
3. Written by hand, or by a model family that is neither the agent's (Claude) nor one of the judge families.
4. Hashed into `bench/packs/konductor/scenarios/content-lock.json` (`specProbes`) and into a new `PREREG.json`, and signed by a person
   (`bench.js spec-probe-sign --task ID --by NAME`, then `node bench/scenarios/content-lock.js --write`). An edit after
   signing leaves the set unsigned; a report marks an unsigned set as a pilot.

## Use

```
node bench/bench.js spec-probe-check                       # the gate for every set (free)
node bench/bench.js measures-report --run DIR --out DIR     # probes and test strength on a study's runs (free)
```

`measures-report` copies each workspace to scratch first and refuses an `--out` inside a run folder.

## Sets

| task | runtime | probes | scope | wrong answer in the gate |
|---|---|---|---|---|
| `t1-bug-date-range` | node, Europe/Berlin | 19 | the three date rules and the helpers the prompt names | lazy |
| `t9-impl-cart-summary` | node | 24 | each promo rule, minimums, shop-zone dates, discount order, bad input, progress record | lazy |
| `t12-parallel-backlog` | node | 15 | A1 to A6 on the repository root, the docs left alone, tests pass | lazy, shallow |
| `cx-carddemo-batchday` | python3 | 30 | usage, files, keys, digits, signs, control characters, P7, P12, I2, R3, R6, R7, no card number in errors | lazy (no duplicate-key check: K1 to K4 fail; hidden tests 127 of 130), shallow (reject records not padded: P12 fails; hidden tests 115 of 130) |
| `t2-dr-rate-limits` | node | 6 | the json list, its fields and severities, real section numbers, inputs untouched | lazy (a REVIEW.md with severity `urgent`, section 9.9 and a missing field: W3, W4 and W5 fail) |
| `t4-threat-model-webhooks` | node | 7 | one final json array, exact fields, severities, component spelling, no file or dependency changed | lazy |
| `t6-req-data-export` | node | 11 | the json form, unique ids, the six topics, sources untouched | lazy |
| `t12-split-three-modules` | node | 33 | slugify, roman and word-stats rule by rule from the three specs, the exported names, one test file per helper, specs left alone | lazy (slugify only), shallow (stubs) |
| `t12-split-shared-file` | node | 19 | FMT-7 accounting style, FMT-9 long dates (also in other time zones), the two CHANGELOG lines, a test per ticket, nothing else touched | lazy, shallow |
| `t12-split-four-jobs` | node | 28 | interest, dormant, late-fee and statement rule by rule from the four docs, UTC day counts across a clock change, a test for every step | lazy, shallow |
| `t8-bug-retry-storm` | node | 8 | form and side effects only: the `ops/` evidence untouched, a new test that fails on the old code, the client contract (response shape, attempt, no retry of a 400, `random`), no dependency; the root cause is left to the hidden tests | lazy |
| `t12-mux-parallel-merge` | node | 28 | MUX-1 threshold, MUX-2 zero quantity, MUX-3 report text, then the git form of the prompt (G1 to G11) | lazy, shallow (no merges) |
| `t12-cmux-parallel-merge` | node | 32 | CMX-1 reading times, CMX-2 tag, CMX-3 stats, the shared registry (help lists every command), then the git form | lazy, shallow |
| `t12-delegated-worker-fix` | node | 29 | PD-41 pounds and units, PD-44 business days and holidays, both in `quote()` (Date or string), then the git form | lazy, shallow |

The three git-merge sets (D-327 c) run on the repository the gate plays from the answer's `PLAY.json` (fixture `dotgit` becomes `.git`; `candidate()` in `report/spec-probes.js`). Whether the workers ran side by side, in their own tmux or cmux window, or were reviewed stays with the judged rubric: the repository cannot show it.

The first seven were signed by the owner on 2026-11-30; a set added later is unsigned until he signs it (`sign-spec-probes.sh`). CardDemo has six reference gaps; the owner ruled on 2026-11-30 to keep them (the spec wins; the reference fix is DEBT D-326).

To sign, the owner runs `bash bench/ops/workspace/sign-spec-probes.sh` in his own terminal: a summary and a y/N question per set, then one content-lock write.
