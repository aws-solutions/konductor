// SPDX-License-Identifier: Apache-2.0
'use strict';

// The --help text of `skills` (B-016). Raw template text: keep the \` escapes.
module.exports = `  node bench/runner/bench.js skills --run DIR [--bench-dir DIR] [--repo-root DIR] [--json] [--extra-tasks DIR,DIR]
       (skill and SOP loads recomputed from stream.jsonl; read-only, works on old and in-progress runs)`;
