// SPDX-License-Identifier: Apache-2.0
'use strict';

// The --help text of `explain` (B-016). Raw template text: keep the \` escapes.
module.exports = `  node bench/runner/bench.js explain --run DIR [--arm A] [--task T] [--rep N] [--brief] [--scoring FILE] [--bench-dir DIR] [--extra-tasks DIR,DIR]
       (how the quality number of saved runs was computed: every check with what was observed, hidden tests, the rubric per judge with its evidence and downgrade
       notes, the weights and their renormalisation, the final number, and the number if checks were scored as a fraction. --run takes a run directory with
       several arms, a 2x2 cell directory, or a 2x2 root (then --arm may name a cell). --brief prints one line per run. Reads files only; no model, no writes)`;
