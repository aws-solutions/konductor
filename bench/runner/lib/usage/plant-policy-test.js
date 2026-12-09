// SPDX-License-Identifier: Apache-2.0
'use strict';

// The --help text of `plant-policy-test` (B-016). Raw template text: keep the \` escapes.
module.exports = `  node bench/runner/bench.js plant-policy-test --release DIR [--python PATH]
       (runs the gateway-only truth table of a plant release with no model: a test-mode gateway decides every row of truth-table.json, then a wrong-token
       frame must be refused. Prints one PASS or FAIL line per cell; exit 1 when any cell fails. --python names the interpreter with cedarpy, default python3.
       A policy test only, never a counted result)`;
