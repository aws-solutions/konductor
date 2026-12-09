// SPDX-License-Identifier: Apache-2.0
'use strict';

// The --help text of `pack` (B-016). Raw template text: keep the \` escapes.
module.exports = `  node bench/runner/bench.js pack check [--pack DIR]
  node bench/runner/bench.js pack hash [--pack DIR]
  node bench/runner/bench.js pack path [--pack DIR]
  node bench/runner/bench.js pack write [--pack DIR] --version X.Y.Z [--name NAME --include DIR,DIR [--content-lock FILE]]
       (the task pack manifest bench-pack.json: its name, version and hash. write refuses a version too low for the change: major when a
       task is removed, minor when one is added or its version rises, patch otherwise. Any other command takes --pack DIR to run on
       that pack root; without it the pack is bench/packs/konductor when it has a manifest, else the legacy folders of this directory)`;
