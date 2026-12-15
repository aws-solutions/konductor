#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# D-334: a non-Claude recheck of the current version of the ten LITE tasks the gate blocks as "hand-edited, recheck missing"
# (t1-bug-event-listeners, t1-impl-job-retry, t1-ref-esm-migrate, t2-dr-notify-fanout, t5-qa-checkout-strategy,
# t5-qa-sync-strategy, t6-req-field-inspections, t9-review-checkout-ui, t11-wide-settings-refactor, t12-delegated-worker-fix).
# Four calls (deepseek-3.2, glm-5, qwen3-coder-next, deepseek-3.2), each by a family that is neither the task's author nor its
# editor. --plan (the default) is free: it checks the families, builds every bundle and prompt, and prints the calls and the
# cap. --go is PAID and needs your own cap, in counted credits (15 per call or its real credits, whichever is more); the
# job stops before the call that could pass it. The owner approved 90 on 2026-11-30; a higher --cap is refused.
#   bash run-debt-d334-recheck.sh [--plan]
#   bash run-debt-d334-recheck.sh --go --cap 90 [--call-worst N]
# After the calls, a worker applies the results (free): `node debt-paid/apply-recheck.js REPO jobs.txt D-334 RESULTS --write`
# records each all-pass task in review.recheck at its current version and lists any fail in the scenario's HAND-EDITS.md for
# Fable, without ruling on it. Engine and rules: debt-paid/run.sh. The tasks are read from its own checkout,
# $KONDUCTOR_WS/worktrees/d334-recheck (made at origin/feat/bench-pilot-nk on the first run), so push the task changes first.
set -u
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
MODE=--plan CAP='' WORST=''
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
  case "$CAP" in ''|*[!0-9]*) echo "--go needs --cap N, N a whole number of counted credits (the owner approved 90)"; exit 64 ;; esac
  [ "$CAP" -ge 15 ] || { echo "--cap $CAP leaves no room for one 15-credit call"; exit 64; }
  [ "$CAP" -le 90 ] || { echo "--cap $CAP is above the 90 the owner approved (2026-11-30); a higher cap needs a new approval"; exit 64; }
fi
: "${KONDUCTOR_WS:?set KONDUCTOR_WS to the owner workspace (the launcher in <workspace>/scripts sets it)}"
. "$HERE/../lib.sh"   # own_pin
own_pin D-334 "$KONDUCTOR_WS/worktrees/d334-recheck"
# fam_check: the reviewer's family against each task's author and editor, from the checkout (it exists after the first plan).
fam_check() {
  echo "families (reviewer against each task's author and editor):"
  node "$HERE/debt-paid/apply-recheck.js" families "$PIN_REPO" "${JOBS:-$HERE/debt-paid/jobs.txt}" D-334 || { echo "STOP: a reviewer shares the task's author or editor family"; return 1; }
}
FAM_DONE=0
if [ -e "$PIN_REPO/.git" ]; then fam_check || exit 1; FAM_DONE=1; fi
[ "$MODE" = --plan ] || [ "$FAM_DONE" = 1 ] || { echo "STOP: no checkout $PIN_REPO yet: run --plan first (it checks the families)"; exit 1; }
if [ -n "$CAP" ]; then
  JOBS=$(mktemp "${TMPDIR:-/var/tmp}/d334-jobs.XXXXXX") || exit 1
  trap 'rm -f -- "$JOBS"' EXIT
  awk -v c="$CAP" '$1 == "cap" && $2 == "D-334" { $3 = c } { print }' "$HERE/debt-paid/jobs.txt" > "$JOBS"
  export JOBS
fi
# Not exec: the trap above must run when the engine ends.
bash "$HERE/debt-paid/run.sh" D-334 "$MODE" ${WORST:+--call-worst "$WORST"} || exit $?
[ "$FAM_DONE" = 1 ] || fam_check
