// SPDX-License-Identifier: Apache-2.0
'use strict';

// The --help text of `pr-plan` (B-016). Raw template text: keep the \` escapes.
module.exports = `  node bench/runner/bench.js pr-plan --ref name=<git ref>|name=dir:<path>|cc-name=... [--ref ...] [--base v1.2.0] [--suite lite|real|hard|autonomy|pilot]
       [--replicates N] [--no-vanilla] [--budget-credits X] [--budget-usd X] [--out DIR] [--seed N] [--repo-root DIR] [--bench-dir DIR]
       (prints the run, contrast, judge and report commands for one or more refs against a release; runs nothing. Repeat --ref for several arms;
       a cc- arm is a Claude Code arm, planned as its own run against cc-vanilla and capped by --budget-usd, which it needs since no USD figure
       is measured for the suites. --out sets the run directory (default under the temp dir); with both harnesses each run gets OUT/kiro-cli and
       OUT/claude-code)`;
