// SPDX-License-Identifier: Apache-2.0
'use strict';

// The --help text of `quickstart`. Raw template text: keep the \` escapes.
module.exports = `  node bench/runner/bench.js quickstart [--run] [--json]
       (free: checks what the free toy plant and the free dry runs need (Node, git, Python, the plant venv with cedarpy, the toy script, and, marked optional, user namespaces, Strands and the agent CLIs), names the command that fixes each miss, and exits 1 when a required piece is missing. --run then starts the toy plant walkthrough. It starts no model and reads no credential file)`;
