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
# one after the other, each with --go --call-worst 23 and its own checkout ($KONDUCTOR_WS/worktrees/p3-<job>):
#   D-81   225: a hidden tests check for each of the 5 probe tasks (qwen3-coder-next writes), then a deepseek-3.2 recheck of each
#   D-102  230: one plausible but wrong fix (shallow/) for each of the 10 T4 code and policy calls (the twin shares its base's call)
#   D-115  120: 15 more mutants for each of 5 T5 kits
# The job caps add up to the batch cap, and the engine stops a job before a call that could pass its own cap; this script also
# starts a job only while 23 credits are left under 575. Results: $KONDUCTOR_WS/reports/debt-paid/<job>/results; a worker applies
# them (free) after: D-81 into probe/build-tasks.js and the lint baseline, D-102 into t4/answers/<id>/shallow and the pilot table,
# D-115 into the kits and the T5 dry run.
set -u -o pipefail

BATCH=P3
NEEDS=kiro
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
. "$HERE/debt-batch/lib.sh"
. "$HERE/debt-paid/own-pin.sh"
ENGINE=${ENGINE:-$HERE/debt-paid/run.sh}
JOBS_FILE=${JOBS:-$HERE/debt-paid/jobs.txt}
P3_JOBS="D-81 D-102 D-115"
WORST=23

job_cap() { awk -v j="$1" '$1 == "cap" && $2 == j { print $3 }' "$JOBS_FILE"; }
job_calls() { awk -v j="$1" '$1 == j' "$JOBS_FILE"; }
paid_root() { echo "${PAID_ROOT:-${KONDUCTOR_WS:-}/reports/debt-paid}"; }

# This batch spends only through the engine's ledgers ("NAME MODEL COUNTED ..."), not bench ledgers: their sum, and no USD.
spent_of() {
  local j f n=0
  [ "$1" = usd ] && { echo 0; return; }
  for j in $P3_JOBS; do
    f=$(paid_root)/$j/ledger
    [ -s "$f" ] && n=$(calc "$n + $(awk '{ s += $3 } END { printf "%g", s + 0 }' "$f")")
  done
  echo "$n"
}

caps_line() {
  local j sum=0 parts=
  for j in $P3_JOBS; do sum=$((sum + $(job_cap "$j"))); parts="$parts${parts:+ + }$(job_cap "$j")"; done
  if [ "$sum" = "$(bj cap "$BATCH" credits)" ]; then echo "job caps $parts = $sum, the batch cap: ok"; else echo "job caps $parts = $sum, NOT the batch cap $(bj cap "$BATCH" credits)"; return 1; fi
}

# p3_job JOB: one engine job on its own checkout (a subshell, so each job sets its own PIN_REPO).
p3_job() (
  own_pin "$1" "$KONDUCTOR_WS/worktrees/p3-$(echo "$1" | tr 'A-Z' 'a-z')"
  bash "$ENGINE" "$1" --go --call-worst "$WORST"
)

batch_plan() {
  local j
  for j in $P3_JOBS; do
    echo "step job-$j: $(job_calls "$j" | wc -l) calls ($(job_calls "$j" | awk '$3 == "write"' | wc -l) write, $(job_calls "$j" | awk '$3 == "recheck"' | wc -l) recheck), job cap $(job_cap "$j"), on $(job_calls "$j" | awk '{ print $4 }' | sort -u | paste -sd, -): bash debt-paid/run.sh $j --go --call-worst $WORST"
  done
  caps_line || true
  if grep -E "^D-(81|102|115) " "$JOBS_FILE" | awk '{ print $4 }' | grep -qiE 'claude|anthropic'; then echo "check: a Claude model in the jobs (the engine would stop)"; else echo "check: no Claude model: ok"; fi
  echo "forecast: 25 calls, at least 375 counted (15 a call), about 270 real; worst case 23 a call, under the cap"
  if [ -n "${KONDUCTOR_WS:-}" ]; then echo "check: KONDUCTOR_WS $KONDUCTOR_WS: ok"; else echo "check: KONDUCTOR_WS is not set (the launcher in <workspace>/scripts sets it; a paid start would stop)"; fi
  echo "the engine's own free plan of a job (it builds every bundle and prompt): KONDUCTOR_WS=<workspace> bash debt-paid/run.sh D-81 --plan"
}

batch_run() {
  local j
  : "${KONDUCTOR_WS:?set KONDUCTOR_WS to the owner workspace (the launcher in <workspace>/scripts sets it)}"
  export KONDUCTOR_WS JOBS=$JOBS_FILE
  caps_line > /dev/null || stop "$(caps_line)"
  for j in $P3_JOBS; do
    [ -e "$DB/steps/job-$j.done" ] || { need_left credits "$WORST" "the $j job's next call"; db_quiet; }
    db_step "job-$j" p3_job "$j"
  done
}

db_main "$@"
