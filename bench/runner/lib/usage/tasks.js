// SPDX-License-Identifier: Apache-2.0
'use strict';

// The --help text of `tasks` (12-18, Harbor gap 1). Raw template text: keep the \` escapes.
module.exports = `  node bench/runner/bench.js tasks export --format harbor --out DIR [--tasks id,id] [--image REF] [--bench-dir DIR]
       (writes each task as a Harbor task directory: instruction.md, task.toml with a separate verifier, environment/ with the
       fixture as /app, tests/test.sh writing /logs/verifier/reward.txt from the hidden tests, solution/. Without --tasks, every
       task with a fixture and a hidden tests check; any other task exits 2. --image is the base image of both containers
       (default node:22.12.0-bookworm-slim; give IMAGE@sha256:... for a lint-clean task); see bench/docs/harbor.md)`;
