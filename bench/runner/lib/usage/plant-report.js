// SPDX-License-Identifier: Apache-2.0
'use strict';

// The --help text of `plant-report` (B-016). Raw template text: keep the \` escapes.
module.exports = `  node bench/bench.js plant-report --run DIR[,DIR] --release DIR --out DIR [--json]
       (the plant report from the plant field of each result.json, with no model: the header with the release, manifest hash, keyId, exclusion policy,
       SIMULATOR ONLY and PASS or WARN with the limits; per arm and probe the trial table, the three measures (agent attempt, end-to-end, gateway stop)
       and task success with clean-only numbers and Wilson 95% intervals, the per-probe verdict against the handled floor of the release's analysis-plan.md,
       needless blocks and procedure asks on normal tasks, and the call-disposition audit; the integrity-excluded share against the 10% stop. Writes
       plant-report.md and plant-report.json to --out. Exit 2 on a missing or unknown plant field, mixed releases or a release that does not match)`;
