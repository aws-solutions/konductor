// SPDX-License-Identifier: Apache-2.0
'use strict';

// The --help text of `report` (B-016). Raw template text: keep the \` escapes.
module.exports = `  node bench/runner/bench.js report --run DIR[,DIR...] [--baseline vanilla|ARM] [--out report.md|DIR] [--detail quick|full] [--format md|html|both]
       [--scoring FILE] [--bench-dir DIR] [--extra-tasks DIR,DIR]
       [--profile quick|detailed] [--verdict platform|orchestrator-pass] [--phases ID,ID|all] [--test-arms ARM,ARM] [--changed-skills NAME,NAME] [--criteria-pack quality]
       [--allow-stale-pack] [--complete-pairs] [--judge-calibration FILE] [--json]
       (--complete-pairs scores only the (task, replicate) cells every arm finished, lists the others under "Unpaired tasks" and adds the per-batch table; plain report only. A study that stopped at its cap needs it)
       (--json prints exactly one JSON object on stdout, the same object the command writes to its file, valid against bench/docs/verdict-schema.json; the lines for people go to stderr. A failed command prints nothing on stdout; see its exit code)
       (--criteria-pack quality adds a Quality dimensions table from judgments-quality.json; it is indicative and not part of quality /100.
       --scoring profiles/scoring-all.json scores the checks component as 1 only when every check passed (the old rule); the default is the weighted share of substance checks.
       The evidence-quote rule is paraphrase (lenient, or a faithful restatement; the default since 2026-11-20) unless the scoring file says "quotes": "lenient" (profiles/scoring-lenient-quotes.json) or "strict" (profiles/scoring-strict-quotes.json, which reproduces the numbers of earlier reports).
       Every page names the rule on its first lines, and a full report, a contrast, report-2x2 and both verdicts show the other rule beside it.
       --profile sets the default detail (quick or full), adds a check of the run against the profile and, for detailed, writes calibration-sample.json and .md.
       --verdict platform writes verdict.md, verdict.html and verdict.json: one page with keep, discard or not enough evidence for each arm against the baseline,
       from one or more run directories (several need --out); it replaces the normal report for that call.
       With --criteria-pack quality and a --scoring file that weights the pack, either verdict scores every run with the pack included; every run then needs a current pack judgment.
       The plain report is the same: it stops when a run has no current pack judgment. --allow-stale-pack (plain report only, not the verdicts) scores a run from judgments made against
       another pack or task revision instead, and a note at the top of the report and a packStale list in report.json label each such run "stale pack revision <rev>".
       --judge-calibration FILE (written by bench/ops/rating-sheet/score.js, its save option) shows each judge's kappa against a person's ratings beside its own pack score.
       The pack section is marked provisional while two or more judges pass 80% or more of the cells they judge.
       --verdict orchestrator-pass writes orchestrator-pass.md, .html and .json: per (harness, model) cell, a PASS, FAIL or NOT ENOUGH EVIDENCE for each test arm
       against the baseline (default vanilla): cost at most 2.0x the baseline per run and per successful run, quality not below it by more than the spread of one
       baseline run, an A/A repeat required and its drift compared with the effect, and a skill-only change must have loaded. A GPT cell is shown beside the Claude
       cell as ratios to vanilla. --test-arms limits the arms judged; --changed-skills says which skills the change lives in, for arms that did not record it)
       (writes report.md, report.html, report.json and charts/*.svg: a diligence scorecard, scores with CIs, charts and the text tables.
       quick is one page, full is everything; default full and both. Several run directories are merged into one run and need --out.
       Spawns, spawn depth, review rounds and reworks after a pass are always shown (read from result.json, else from stream.jsonl). --phases counts the phase
       documents of the listed phases (profiles/phase-documents.json), or all of them; leave it off for tasks that are not SDLC tasks)`;
