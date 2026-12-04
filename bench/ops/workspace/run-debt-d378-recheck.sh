#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# D-378: the non-Claude review of the S1/S1b control task t6-twin-data-export-stories (written by mate, claude), which must
# finish before the first paid s1-power run (Fable 2026-12-04). Two four-item rechecks of its current version, task and
# hidden-test key: glm-5 (zhipu), then deepseek-3.2; neither is the author's family. --plan (the default) is free: it checks
# the families, builds both bundles and prompts, and prints the calls, their worst cases (measured.txt) and the cap. --go is
# PAID and needs your own cap, in counted credits (15 per call or its real credits, whichever is more); the job stops before
# the call that could pass it. The owner approved 45 on 2026-12-04; a higher --cap is refused.
#   bash run-debt-d378-recheck.sh [--plan]
#   bash run-debt-d378-recheck.sh --go --cap 45
# After the calls, a worker applies the results (free) with debt-paid/apply-recheck.js and fixes only what they find (a fix
# bumps the version and is rechecked once). The task is read from $KONDUCTOR_WS/worktrees/d378-recheck (made at
# origin/feat/bench-pilot-nk on the first run). Body: debt-paid/recheck-job.sh.
exec bash "$(dirname "$0")/debt-paid/recheck-job.sh" D-378 45 d378-recheck "$@"
