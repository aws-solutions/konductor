// SPDX-License-Identifier: Apache-2.0
'use strict';

// The --help text of `recheck` (B-016). Raw template text: keep the \` escapes.
module.exports = `  node bench/runner/bench.js recheck --run DIR [--bench-dir DIR] [--dry-run] [--extra-tasks DIR,DIR] [--strict-env]
       (re-evaluates the current task checks against each run's saved workspace; the first results are kept
       under checksOriginal in result.json; stream.jsonl and credit fields are never touched; safe to repeat.
       Warns when this shell's node, python3, python or pytest major.minor differs from the run's env.json;
       --strict-env then skips every run instead)`;
