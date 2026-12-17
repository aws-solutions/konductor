// SPDX-License-Identifier: Apache-2.0
'use strict';

// The --help text of `rows` and `run-row` (the owner's run-sheet entry point). Raw template text: keep the \` escapes.
module.exports = `  node bench/runner/bench.js rows [--json]
       (the run-sheet rows of bench/ops/rows.json, one line each: id, state (ready, waiting, running, done, stopped, locked, superseded), caps, title and why; then the next row to run.
       Free. State is read from the row's lock file, its done file and the record run-row keeps in <workspace>/reports/rows/. Needs KONDUCTOR_WS, which the owner scripts/ launchers set)
  node bench/runner/bench.js run-row ID [--plan] [--again] [--parallel N] [--override-merged] [--prep]
       (starts one row: its script from the row's checkout, the row's fixed env and its approved caps. --plan runs the row's free plan check instead and then says whether a start would refuse.
       A start refuses, and runs nothing, when the row's cap is not approved, a row it needs is not done, a file it needs is missing, the row or any other paid row is running, or the row is done
       (--again runs it anyway). --parallel N sets the row's own parallel env var, for the rows that name one. --override-merged starts a row that waits for a pull request merge, without the merge (the record says so). A row that stops can be started again and resumes.
       --prep runs the row's free owner step instead (row field prep, such as cutting and signing a release again), --prep --plan its dry run; not a start, no record. Exit code: the script's)`;
