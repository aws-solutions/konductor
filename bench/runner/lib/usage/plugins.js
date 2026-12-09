// SPDX-License-Identifier: Apache-2.0
'use strict';

// The --help text of `plugins` (B-016). Raw template text: keep the \` escapes.
module.exports = `  node bench/runner/bench.js plugins [--json]
       (free: every harness and judge backend, built-in or from bench/plugins, with each plugin's version, api and hash, and any refused plugin folder with its reason)`;
