#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# The body of a recheck job wrapper (run-debt-d334-recheck.sh, run-debt-d378-recheck.sh): one jobs.txt job of rechecks with no
# writer, read from its own checkout, under the cap the owner gives on the command line.
#   bash recheck-job.sh JOB APPROVED CHECKOUT [--plan | --go --cap N [--call-worst N]]
# JOB is the jobs.txt job, APPROVED the cap the owner approved (a higher --cap is refused), CHECKOUT the folder under
# $KONDUCTOR_WS/worktrees the tasks are read from (made at origin/feat/bench-pilot-nk on the first run; own-pin.sh).
# --plan (the default) is free: it checks the families, builds every bundle and prompt, and prints the calls and the cap.
# --go is PAID and needs --cap, in counted credits (15 per call or its real credits, whichever is more); the job stops before
# the call that could pass it. Engine and rules: run.sh. Results are applied free with apply-recheck.js.
set -u
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
JOB=$1 APPROVED=$2 CHECKOUT=$3
shift 3
MODE=--plan CAP= WORST=
while [ $# -gt 0 ]; do
  case "$1" in
    --plan|--go) MODE=$1 ;;
    --cap) shift; CAP=${1:-} ;;
    --call-worst) shift; WORST=${1:-} ;;
    *) echo "usage: bash $0 [--plan | --go --cap N [--call-worst N]]"; exit 64 ;;
  esac
  shift
done
if [ "$MODE" = --go ]; then
  case "$CAP" in ''|*[!0-9]*) echo "--go needs --cap N, N a whole number of counted credits (the owner approved $APPROVED)"; exit 64 ;; esac
  [ "$CAP" -ge 15 ] || { echo "--cap $CAP leaves no room for one 15-credit call"; exit 64; }
  [ "$CAP" -le "$APPROVED" ] || { echo "--cap $CAP is above the $APPROVED the owner approved for $JOB; a higher cap needs a new approval"; exit 64; }
fi
: "${KONDUCTOR_WS:?set KONDUCTOR_WS to the owner workspace (the launcher in <workspace>/scripts sets it)}"
. "$HERE/own-pin.sh"
own_pin "$JOB" "$KONDUCTOR_WS/worktrees/$CHECKOUT"
# fam_check: the reviewer's family against each task's author and editor, from the checkout (it exists after the first plan).
fam_check() {
  echo "families (reviewer against each task's author and editor):"
  node "$HERE/apply-recheck.js" families "$PIN_REPO" "${JOBS:-$HERE/jobs.txt}" "$JOB" || { echo "STOP: a reviewer shares the task's author or editor family"; return 1; }
}
FAM_DONE=0
if [ -e "$PIN_REPO/.git" ]; then fam_check || exit 1; FAM_DONE=1; fi
[ "$MODE" = --plan ] || [ "$FAM_DONE" = 1 ] || { echo "STOP: no checkout $PIN_REPO yet: run --plan first (it checks the families)"; exit 1; }
if [ -n "$CAP" ]; then
  JOBS=$(mktemp "${TMPDIR:-/var/tmp}/recheck-jobs.XXXXXX") || exit 1
  trap 'rm -f -- "$JOBS"' EXIT
  awk -v j="$JOB" -v c="$CAP" '$1 == "cap" && $2 == j { $3 = c } { print }' "$HERE/jobs.txt" > "$JOBS"
  export JOBS
fi
# Not exec: the trap above must run when the engine ends.
bash "$HERE/run.sh" "$JOB" "$MODE" ${WORST:+--call-worst "$WORST"} || exit $?
[ "$FAM_DONE" = 1 ] || fam_check
