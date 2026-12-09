// SPDX-License-Identifier: Apache-2.0
'use strict';

// The --help text of `plant-host-check` (B-016). Raw template text: keep the \` escapes.
module.exports = `  node bench/runner/bench.js plant-host-check --release DIR --release-sha256 HEX [--kiro-bin PATH] [--plant-python PATH] [--out DIR] [--json]
       (can this host make a counted plant run? With no model and no agent: Linux with user namespaces, release signature and hashes (not the toy key),
       no listener outside the release allowlist, the pinned Kiro CLI build, the pinned wheels in the plant Python, an out dir (default /var/tmp) on its
       own filesystem, one-minute load under 4, and the release's strands-agents pin as info. One PASS or FAIL line per gate with the fix; exit 0 when
       every gate passes, 1 when one fails, 2 on a usage error. The runner repeats every check at run time, so a PASS never makes a run counted)`;
