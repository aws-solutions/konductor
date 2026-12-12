// SPDX-License-Identifier: Apache-2.0
'use strict';

// The answer-key gates of the word-count pack: `node bench/authoring/lib/dry-run.js --config <this file>` scores the
// reference (solutions/), the stub (the untouched fixture), the lazy answer and the second correct answer (answers/).
// prefix '' takes every task file in this folder.
module.exports = { dir: __dirname, prefix: '' };
