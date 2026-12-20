// SPDX-License-Identifier: Apache-2.0
'use strict';

// The --help text of `regrade` (12-20). Raw template text: keep the \` escapes.
module.exports = `  node bench/runner/bench.js regrade RUN --grader workspace|container [--grader-image IMAGE] [--extra-tasks DIR,DIR] [--bench-dir DIR] [--allow-no-git]
       (re-scores each saved workspace of RUN with the current checks and the chosen grader; the agent never runs again.
       result.json gets the new checks and one regrades[] entry with the old grade, and both graders with their hashes
       (check definitions, hidden tests, grader mode and image id). A cell with no saved workspace refuses the command,
       exit 2, and nothing is written. A git fixture needs --allow-no-git, since the saved workspace has no .git)`;
