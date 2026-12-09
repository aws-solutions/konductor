// SPDX-License-Identifier: Apache-2.0
'use strict';

// The --help text of `compare` (B-016). Raw template text: keep the \` escapes.
module.exports = `  node bench/runner/bench.js compare --base DIR --head DIR [--min-rel 0.15] [--rule both|any] [--force] [--allow-mixed-pass] [--aa ARM] [--bench-dir DIR]
       (exit 0 no regression, 1 regression, 2 refused or error. --aa ARM: ARM ran in both, so its gap is the A/A noise; every
       other gap prints beside its half-width and the detectable gap at 80% power, paired by task)`;
