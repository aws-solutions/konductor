// SPDX-License-Identifier: Apache-2.0
'use strict';

// The --help text of `tasks` (12-18, Harbor gap 1). Raw template text: keep the \` escapes.
module.exports = `  node bench/runner/bench.js tasks export --format harbor --out DIR [--tasks id,id] [--image REF] [--bench-dir DIR]
       (writes each task as a Harbor task directory: instruction.md, task.toml with a separate verifier, environment/ with the
       fixture as /app, tests/test.sh writing /logs/verifier/reward.txt from the hidden tests, solution/. Without --tasks, every
       task with a fixture and a hidden tests check; any other task exits 2. --image is the base image of both containers
       (default node:22.12.0-bookworm-slim; give IMAGE@sha256:... for a lint-clean task); see bench/docs/harbor.md)
  node bench/runner/bench.js tasks import --format harbor DIR [--out DIR]
       (turns the Harbor task in DIR, or each task folder under DIR, into a bench task in --out (default ./harbor-tasks):
       instruction.md as the prompt, the image's WORKDIR as the fixture, tests/test.sh as a harbor check whose reward
       passes at 1. Needs docker and python3 3.11+; builds environment/Dockerfile or finds the local docker_image. A field
       with no bench form exits 2 and names the field. A run reads the folder as extra tasks, graded by the container grader)`;
