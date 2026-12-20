// SPDX-License-Identifier: Apache-2.0
'use strict';

// The --help text of `runs` (12-20, run records). Raw template text: keep the \` escapes.
module.exports = `  node bench/runner/bench.js runs index [--studies FILE] [--ws DIR] [--rows DIR] [--out DIR] [--study ID] [--json]
       (free: reads the studies named in --studies (default bench/ops/run-studies.json) and writes the run index to --out: index.json and
       one runs/<id>.json per run (docs/run-record.md). A {WS} in a study's folder is --ws, else KONDUCTOR_WS. --rows is where bench run-row
       keeps its row records (default <ws>/reports/rows); --out defaults to <ws>/reports/run-index, else ./run-index, and must be empty or
       hold an earlier index. --study ID builds one study. A missing folder or an unknown source exits 2 and writes nothing)`;
