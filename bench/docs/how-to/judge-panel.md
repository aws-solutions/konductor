<!-- SPDX-License-Identifier: Apache-2.0 -->
# The judge panel: pick judges, calibrate them, keep three families

[← bench home](../../README.md) · [scoring](../scoring.md) · [reference: judging](../reference.md#judging) ·
[benchmark a skill](../skills.md)

This guide is for you if you run judge passes: it shows how to pick three judges, check them against a person, and
judge a results folder.

## The problem

Some work cannot be checked by code, so bench asks judge models to score it. A judge from the same model family as
the agent may favour answers that sound like its own, and one judge alone is noisy. So every judged score comes from
three judges of three different families, none the agent's, and the score is their median. A judge is trusted only
after its scores have been compared with a person's ratings of the same outputs.

## Before you start

- A clone of the bench branch, Node 22 or newer, and a shell at the repository root.
- A finished, unjudged or judged results folder (`<run-dir>`) from `bench.js run`, for the judge and calibration steps.
- Free steps read files and call no model. Paid steps are marked **(paid)** and need an approved cap:
  - the `kiro` judge backend (the default) spends Kiro credits and needs a Kiro sign-in;
  - the `opencode` backend spends USD on Amazon Bedrock and needs an AWS profile that can call the models.
- Calibration needs a person who will rate outputs blind, about 25 to 40 of them.

## Steps

### 1. Check that your panel seats three families (free)

bench reads each model's family from its id (`bench/judge/family.js`). This prints `null` when the panel is
accepted for the agent model, else the reason it is refused:

```bash
node -e "const f=require('./bench/judge/family.js');console.log(f.panelRefusal({subjectModel:'claude-sonnet-5.5',judges:['gpt-5.6-luna','amazon-ergo']}))"
```

The default panel is the calibrated judges in `bench/judge/calibrated-panel.json`: `gpt-5.6-luna`, `amazon-ergo` and `grok-4.7` (kappa 0.63 against the reference ratings, on kiro-cli).
All three seats are filled. Claude models are never judges.

Callable, but `deepseek-3.2` failed calibration (kappa 0.09 against the 0.4 bar), as did `qwen3-coder-next`
(0.06), `glm-5` (0.07) and `minimax-m2.5` (0.0). Do not seat them; old reports keep the panels they used.

### 2. Add a judge model, if yours is new (free)

If `familyOf` returns `null` for your model id, bench will not seat it. Add the id to `MODEL_FAMILIES` in
`bench/judge/family.js`; a new family also needs a pattern in `FAMILIES`. Then run the rule's test:

```bash
nice -n 19 node --test --test-concurrency=1 bench/runner/test/judge-family-one-rule.test.js
```

A model neither backend can reach needs a judge-backend plugin: see [add a judge](../agents.md#add-a-judge) and
[write a plugin](../write-a-plugin.md#a-judge-backend).

### 3. Plan a judge pass (free)

```bash
node bench/runner/bench.js judge --run <run-dir> --judges gpt-5.6-luna,amazon-ergo,<third-calibrated-judge> --plan
```

The plan prints the backend, the panel, the calls per mode, how many are cached, whether any bundle still names the
arm (`arm cues: none` is what you want) and a low and high spend estimate. It calls no model and writes nothing.

### 4. Judge (paid)

```bash
node bench/runner/bench.js judge --run <run-dir> --judges gpt-5.6-luna,amazon-ergo,<third-calibrated-judge> --budget-credits <cap>
```

On Bedrock instead, add `--judge-backend opencode --aws-profile <profile> --aws-creds-file <creds-file>` and use
`--budget-usd <cap>`. A plain backend judges a whole results folder with one backend only.

To seat judges from both backends (luna on Bedrock, Ergo and grok-4.7 on kiro-cli), use the routed panel:

```bash
node bench/runner/bench.js judge --run <run-dir> --judges gpt-5.6-luna,amazon-ergo,grok-4.7 --judge-backend panel \
  --aws-export-profile <profile> --cap-usd <usd> --cap-credits <credits>
```

Each judge goes to the backend named for it in `bench/judge/calibrated-panel.json` (`backend`; a pending seat names its
judge and backend too). USD judges stop at `--cap-usd`; kiro-cli judges stop at `--cap-credits` and run on the pinned
kiro-cli 3.7.0 (its sha256 is checked before any call; `--kiro-bin` with `--kiro-sha` only for a test). Each call holds
its worst case first (15 credits for kiro-cli) and settles at the real cost, in `<run-dir>/judge/panel-ledger.jsonl`.
A missing cap refuses before any call, and `--plan` (free) prints the routing, one line per judge (a seat still open would be marked PENDING). A judge with
no backend on record is refused. Add `--mode graded` for 1 to 5 grades of
each pair, asked in both orders; graded grades are shown beside the quality score and never feed it.

### 5. Calibrate against a person (free, except the person's time)

Draw a blind sample, have a person rate it, then compare:

```bash
node bench/runner/bench.js calibrate export --run <run-dir> --n 25 --seed 1 --out <sheet-dir>
node bench/runner/bench.js calibrate score --labels <sheet-dir>/sheet.json --key <sheet-dir>/key.json
```

`export` writes `sheet.json` (blind, with empty labels), `sheet.md` (the same, readable) and `key.json` (which arm
each item is). The person fills `labels` in `sheet.json` with `pass`, `partial` or `fail`, without opening
`key.json`. For quality-pack criteria add `--criteria-pack quality` to both commands. For pack criteria that no run
has reached yet, `calibrate export-reference` builds a sheet from the tasks' reference solutions
([quality pack calibration](../quality-pack.md#calibration)).

A rater who prefers a page can use the side-by-side view instead:

```bash
node bench/runner/bench.js cap review --run <run-dir>
node bench/runner/bench.js cap review-import --ratings <ratings-file> --key <run-dir>/calibration/review-key/review-key.json
```

`cap review` writes one static HTML file to hand to the rater; Download ratings saves the file you import.

### 6. Judge in the skill benchmark (paid)

The skill benchmark at the repository root has its own judge stage, `scripts/bench/job.js judge`. It reads one
reading at a time: `--scale outcome` (reading A) or `--scale items` (reading B). Plan it first:

```bash
node scripts/bench/job.js judge --skills <skill> --scale outcome --run <run-id> --dry-run
```

You see the judge calls left per seat, and for each seat a `judge prompt cache:` line.

Every judge call there starts fresh: a new session with no earlier conversation. A provider can still reuse a
cached copy of a long prompt it has seen before (a prompt cache), so one call's start could be served from another's.
To stop that, each call on the opencode backend starts its system prompt with its own random text, and no cache can
match it; its plan line reads `per-call start`. A seat on kiro-cli keeps kiro-cli's own start, and its plan line says
so. Each judged call logs the cache tokens it read, and the report has a `Judge prompt cache:` line that names any
seat that read one.

If a report says a seat read a cache (judgments from before this rule), ask only those judgments again:

```bash
node scripts/bench/job.js judge --skills <skill> --scale outcome --run <run-id> --redo-cached <seat> --dry-run
```

The dry run lists the work and spends nothing. Drop `--dry-run` to set those judgments aside and ask them again.

A run sheet row with several judge stages can share one USD stop. Pass the three flags together:
`--row-cap <usd> --row-ledger <file> --call-worst <usd>`. Each call reserves 1.5 times the measured worst call in the
row ledger before it starts, and the plan refuses a call whose reserve does not fit.

## Reading the result

- **`calibrate score`** prints, per judge, agreement with the person, Cohen's kappa and Spearman, each with PASS or
  WARN. The defaults are kappa 0.6, agreement 0.7 and Spearman 0.6 (`--kappa-min`, `--agreement-min`,
  `--spearman-min`). It also prints judge-versus-judge agreement. Under about 30 rated criterion pairs the result is
  indicative only. A judge counts as calibrated when it passes; until then read its scores as a way to see where
  arms differ, not as a measure.
- **`judgments.json`** in `<run-dir>` holds every judge's record. In the report a run's score is the median of its
  judges, and each judge's own mean is shown beside it, so one judge that drifts is visible.
- **NO DATA** for a run means fewer than three judges scored it. A family that sat but scored under 90% of the runs
  does not count, and the scorecard's families row says FAIL with the short family named.
- **Refusals.** `judge` stops before any call when the panel has fewer than three eligible families, naming each
  judge it refused and why ("its model family is unknown", "it is in the agent's own family", "another seat already
  has the ... family").

## Appendix A: where the three-family rule is enforced

| Where | What it does |
| --- | --- |
| `bench/judge/family.js` `familyOf` | Reads a model id's family from the `MODEL_FAMILIES` table, then the `FAMILIES` patterns. An id that matches no family, or two, is unknown. It never guesses |
| `bench/judge/family.js` `judgeSeats` | Seats a judge only when its family is known, differs from the agent's, and no earlier seat has it. An agent of unknown family gets no judgment |
| `bench/judge/family.js` `panelRefusal`, `MIN_PANEL_FAMILIES = 3` | The pre-run check: the reason a panel is refused, or null when three judges are seated |
| `bench/judge/config.js` `checkJudgeModel`, `checkPanel` | Refuses `auto`, any Claude model, a judge of the agent's family, and two judges of one family |
| `bench/runner/eval-commands.js` `resolveJudges` (about line 131) | The `judge` command: `--judges`, else the suite file, else the default panel; throws when under three families are eligible unless `--allow-small-panel` |
| `bench/judge/score.js` `MIN_JUDGES` | The median needs three judges; fewer is NO DATA |
| `bench/cap/keepprune.js` (about lines 320 to 336) | Keep-or-prune seats judges with `judgeSeats` and writes NO DATA, "not enough judge families", when under three are seated |

Tests: `bench/runner/test/judge-family-one-rule.test.js` and `kp-family.test.js`.

## Appendix B: flags and edge cases

- **`--allow-small-panel`** lets `judge` run with fewer than three families. It prints a warning, records the flag in
  `judgments.json`, and every run it judges is NO DATA in the reports.
- **Agent of the judges' family.** When you do not pass `--judges` and the agent's family is on the default panel
  (for example a GPT agent), that judge is dropped and another family takes its seat. The swap is recorded.
- **Two families, one provider.** Amazon Ergo (`ergo`) and Nova (`nova`) are two families of one provider, so both
  may sit on one panel. The rule keys on the family.
- **Backends.** `kiro` adds its own agent prompt to every judge call; `opencode` sends a one-line system prompt with
  tools off. A plain backend keeps one backend per results folder; `--judge-backend panel` is the one way to mix them, with
  each judge's backend recorded in its calibration entry. To cross-check a judge on the other backend, judge a copy and
  compare the two `judgments.json` files. Details and the Bedrock model map: [judge backends](../reference.md#judge-backends).
- **Quote rule.** A verdict whose evidence quote is not in the output drops one level. See
  [judging](../reference.md#judging) for the rules and `--reask-unquoted`.
- **Calibration in a report.** `report --judge-calibration FILE` shows each judge's kappa against a person beside
  its pack score. The file is written by the maintainers' rating-sheet scorer (below).
- **A slow judge.** `--judge-timeout-sec N` sets how long one judge call may take before it counts as failed.
- **No stored verdicts.** With `--criteria-pack`, `--no-cache` serves no earlier verdict and stores none: every call
  is live and a new conversation.

## Appendix C: the maintainers' tools

These live in `bench/ops/` and are wrappers for the maintainers' host. They need `KONDUCTOR_WS` (the maintainers'
workspace), take host locks, wait for low load and write under `/var/tmp`. Read them; you do not need them to use
the steps above.

- `bench/ops/workspace/run-judge-panel-test.sh` judges a fixed 24-item rating sheet again with candidate judges
  (`--judges A,B`, `--judge-backend opencode|kiro`, `--cap`, `--plan` free; its `--refs` and `--plant-variants` passes send
  each judge to its calibrated backend and take `--cap` in USD plus `--cap-credits` when a kiro-cli judge sits on the
  panel). Each candidate sits with stored replies
  of judges from other families, so every item still has three families. The plain equivalent is steps 3 to 5 on
  your own run.
- `bench/ops/rating-sheet/` builds and scores that rating sheet: `sheet.js` writes it, `score.js` compares judges
  with a person's ratings (agreement and kappa; `--save FILE` writes the file `report --judge-calibration` reads),
  and `panel-test.js` is the free half of the panel test (items, cache seeding, the table).
- A person's spot-check of a judged study (row 63, after its judging ends; no model call). Build a small random
  sample of matched pairs from the study folder that holds the run folders (row 63's study is under
  `/var/tmp/konductor-bench-715c8f2d8205`; use the folder that holds its `lite` and `standard` run folders), then score the filled sheet:

  ```
  node bench/ops/rating-sheet/sheet.js --spot-check STUDY_DIR sheet.md key.json --n 12 --top 0 --seed 63
  node bench/ops/rating-sheet/score.js --spot-check sheet.md key.json
  ```

  `--n` is the number of pairs (default 20), `--top` how many of the largest judged gaps lead (default 5; 0 is a purely
  random sample) and `--seed` makes the sample repeatable. The sheet hides which answer is which; do not open `key.json`
  until every item is rated.
- `bench/ops/pack-rescore/` re-scores stored quality-pack verdicts against a newer pack wording with no model call,
  and estimates the paid rejudge for the criteria that changed.
