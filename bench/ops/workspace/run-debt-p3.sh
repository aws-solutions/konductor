#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-debt-p3.sh: paid debt batch P3, the second writers (DEBT D-81, D-102, D-115), signed by the owner on 2026-12-01 with cap
# 575 counted credits (reports/debt-signoff-pack-2026-12-01.md). Owner terminal only; it starts after batch P2 is done.
#
#   bash run-debt-p3.sh --plan         free, writes nothing: the jobs, their calls and caps, what it waits for and every check
#   bash run-debt-p3.sh                PAID (Kiro credits): detaches (setsid nohup) and logs to /var/tmp/konductor-debt/P3/run.log
#   bash run-debt-p3.sh --foreground   the same in this terminal
#
# Three jobs of the debt-paid engine (debt-paid/run.sh; calls and caps in debt-paid/jobs.txt, briefs in debt-paid/prompts/JOB.md),
# one after the other, each with --go and its own checkout ($KONDUCTOR_WS/worktrees/p3-<job>). Each call's worst case is the highest
# measured cost of its model, kind and bundle size (debt-paid/measured.txt; a 'measured JOB' line per job), and the engine starts a
# call only when the job's spend plus that worst case fits the job cap. The engine plans show 205, 213 and 90 at worst:
#   D-81   225: a hidden tests check for each of the 5 probe tasks (qwen3-coder-next writes), then a deepseek-3.2 recheck of each
#   D-102  230: one plausible but wrong fix (shallow/) for each of the 10 T4 code and policy calls (the twin shares its base's call)
#   D-115  120: 15 more mutants for each of 5 T5 kits
# The job caps add up to the batch cap, and the engine stops a job before a call that could pass its own cap; this script also
# starts a job only while 15 credits are left under 575. Results: $KONDUCTOR_WS/reports/debt-paid/<job>/results; a worker applies
# them (free) after: D-81 into probe/build-tasks.js and the lint baseline, D-102 into t4/answers/<id>/shallow and the pilot table,
# D-115 into the kits and the T5 dry run.
set -u -o pipefail

BATCH=P3
NEEDS=kiro
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
. "$HERE/debt-batch/lib.sh"
DB_JOBS="D-81 D-102 D-115"
DB_WORST=15
spent_of() { engine_spent "$1"; }

batch_plan() {
  local j
  for j in $DB_JOBS; do engine_plan_job "$j"; done
  echo "forecast: 25 calls, at least 375 counted (15 a call), about 270 real; worst case 205 + 213 + 90 = 508 by measured.txt, under the cap"
  engine_plan_checks
}

batch_run() {
  local j
  engine_start
  for j in $DB_JOBS; do engine_step "$j"; done
}

db_main "$@"
