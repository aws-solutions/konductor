#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-owner-restart.sh: the owner's one command to move the waiting jobs onto the pass 8 arm (reports/v5q-pass6-2026-11-30.md).
# Run it only after Fable has checked the pass 8 arm. It spends nothing itself and has no cap: the queue and the studies keep their
# own caps and wait for the study chain and their locks as before.
#
#   bash run-owner-restart.sh --plan   free: what it would stop, move, check and start; writes nothing, stops nothing
#   bash run-owner-restart.sh          the restart, in this order, stopping at the first problem:
#     1. checks, before anything is stopped: the old owner queue and study R are each either not running or WAITING (their only
#        child is `sleep` and their log ends with their wait line), never mid-step; worktrees/v5p4 and worktrees/refs-split are
#        clean and fast-forward to this script's own commit, which holds pass 7; the arm built from this commit (the free
#        `v5q --plan` in a scratch folder) is the pass 7 hash; the kiro-cli pin; the AWS profile for the judge steps
#     2. stops study R, then the old queue: right before each TERM it checks again that the job still only waits (the arm build
#        takes minutes), and stops at once, saying what is stopped and what is not, when one has moved on; then it checks they
#        are gone, and moves a leftover queue summary.txt aside so a new study R does not read it and stop
#     3. fast-forwards both checkouts to this commit (`git merge --ff-only`; no force, no stash, no reset)
#     4. runs the new queue's and study R's --plan and stops on a failed check or a hash other than the pass 7 hash
#        (worktrees/refs-tail, study T's own checkout, moves the same way, when it exists; T must not have runs yet)
#     5. starts the queue and waits (at most QSTART_WAIT s) until its log shows `queue: start`, so study R never reads the old
#        queue's summary with no queue running (it would stop at once); then study R; then study T (approved, cap 300, gated on R:
#        it runs only if R's report shows models read a reference) when its script exists and its own --plan is ok
#     6. prints what runs and what waits; one line per event in $RESTART_LOG
# Test overrides (each needs a test RESTART_LOCK): RESTART_LOG, V5P4, REFS, SELF, PASS_COMMIT, QUEUE_PAT, REFS_PAT, QLOG, RLOG,
# ARMCHECK, KBIN, KBIN_SHA, STOP_WAIT, QSTART_WAIT, QDIR, EARLY_LOCK, TAIL, TAIL_RUNS.
set -u -o pipefail

REAL_LOCK=/var/tmp/konductor-owner-restart.lock
if [ -z "${RESTART_LOCK:-}" ] || [ "$RESTART_LOCK" = "$REAL_LOCK" ]; then
  for v in RESTART_LOG V5P4 REFS SELF PASS_COMMIT QUEUE_PAT REFS_PAT QLOG RLOG ARMCHECK KBIN KBIN_SHA STOP_WAIT QSTART_WAIT QDIR EARLY_LOCK TAIL TAIL_RUNS; do
    if [ -n "${!v:-}" ]; then echo "refusing: $v is set (a test override) but RESTART_LOCK is not a test lock" >&2; exit 2; fi
  done
fi
# The owner workspace (the folder that holds worktrees/) comes from KONDUCTOR_WS; no host path is committed (DEBT D-343).
[ -n "${KONDUCTOR_WS:-}" ] || { echo "STOP: set KONDUCTOR_WS to the owner workspace (the folder that holds worktrees/), then run this again" >&2; exit 2; }
WS=$KONDUCTOR_WS

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
RESTART_LOCK=${RESTART_LOCK:-$REAL_LOCK}
RESTART_LOG=${RESTART_LOG:-/var/tmp/konductor-owner-restart.log}
SELF=${SELF:-$(cd "$HERE/../../.." && pwd -P)}
V5P4=${V5P4:-$WS/worktrees/v5p4}
REFS=${REFS:-$WS/worktrees/refs-split}
# Study T runs from its own checkout (it reads study R's manifest there for the arm hash), so that checkout moves too; its runs folder.
TAIL=${TAIL:-$WS/worktrees/refs-tail}
TAIL_RUNS=${TAIL_RUNS:-/var/tmp/konductor-refs-tail/runs}
PASS_COMMIT=${PASS_COMMIT:-ee4a22e265234d01a7f647879c0e011205802f8e}
PASS_HASH=57e487c3199ad3fe0cd61337c1f8f6695682dc688e7de167b32b8bb9f938e420
QUEUE_PAT=${QUEUE_PAT:-worktrees/v5p4/bench/ops/workspace/run-owner-queue.sh --foreground}
REFS_PAT=${REFS_PAT:-worktrees/refs-split/bench/ops/workspace/run-refs-split.sh --foreground}
QLOG=${QLOG:-/var/tmp/konductor-owner-queue.log}
QDIR=${QDIR:-/var/tmp/konductor-owner-queue}
EARLY_LOCK=${EARLY_LOCK:-/var/tmp/konductor-judge-early.lock}
RLOG=${RLOG:-/var/tmp/konductor-refs-split/refs-split.log}
ARMCHECK=${ARMCHECK:-}
KBIN=${KBIN:-/var/tmp/k2x2/bin/kiro-cli-3.7.0/kiro-cli}
KBIN_SHA=${KBIN_SHA:-0ce273779a370e22d5ea1809a373d320c64c00dba0409a0ed9e9def2ab587874}
STOP_WAIT=${STOP_WAIT:-60}
QSTART_WAIT=${QSTART_WAIT:-120}
W=bench/ops/workspace
STUDY_T=$W/run-study-t.sh
PLAN=0

# lib.sh gives stop (say "STOP: ..." then exit 1); the say below replaces its say, so stop logs through it.
. "$HERE/../lib.sh"
say() { echo "[$(date -u +%Y-%m-%dT%H:%M)] $*"; [ "$PLAN" = 1 ] || echo "[$(date -u +%Y-%m-%dT%H:%M)] $*" >> "$RESTART_LOG"; }
refuse() { say "REFUSED: $*; nothing was stopped, moved or started"; exit 1; }

# pids_of PATTERN: the processes whose command line has PATTERN, one per line (this script left out).
pids_of() { pgrep -f -- "$1" | grep -vx "$$" || true; }

# waiting PID LOG LINE: true when PID's children are all `sleep` and LOG's last line holds LINE.
waiting() {
  local pid=$1 log=$2 line=$3 kids
  kids=$(ps -o comm= --ppid "$pid" 2> /dev/null | sort -u | paste -sd' ' -)
  [ -z "$kids" ] || [ "$kids" = sleep ] || return 1
  tail -n 1 "$log" 2> /dev/null | grep -qF -- "$line"
}

# check_job NAME PATTERN LOG LINE: sets JOB_PID; refuses when the job runs but is not waiting.
check_job() {
  local name=$1 pat=$2 log=$3 line=$4
  JOB_PID=$(pids_of "$pat")
  [ "$(echo "$JOB_PID" | grep -c .)" -le 1 ] || refuse "more than one process matches '$pat': $(echo "$JOB_PID" | paste -sd' ' -)"
  if [ -z "$JOB_PID" ]; then say "$name: not running"; return 0; fi
  waiting "$JOB_PID" "$log" "$line" || refuse "$name is not waiting (pid $JOB_PID; last log line: $(tail -n 1 "$log" 2> /dev/null)); let its step end first"
  say "$name: pid $JOB_PID waiting"
}

# stop_job NAME PID LOG LINE STOPPED: checks again that the job only waits, then TERM to it and its sleep child, and waits until it is
# gone. STOPPED names a job this restart already stopped ("" for none): then a job that moved on stops the restart with the state.
stop_job() {
  local name=$1 pid=$2 log=$3 line=$4 stopped=$5 n=0
  [ -n "$pid" ] || return 0
  if ! waiting "$pid" "$log" "$line"; then
    [ -n "$stopped" ] || refuse "$name is not waiting any more (pid $pid; last log line: $(tail -n 1 "$log" 2> /dev/null))"
    stop "$stopped is stopped, but the $name is no longer waiting (pid $pid; last log line: $(tail -n 1 "$log" 2> /dev/null)). Nothing else was changed: the $name runs on in its old checkout, on the pass 6 arm 128d88c721cb; stop it with kill $pid if that is not wanted. Checkouts not moved. Then restart study R by hand after the queue: bash $REFS/$W/run-refs-split.sh"
  fi
  pkill -TERM -P "$pid" 2> /dev/null; kill -TERM "$pid" 2> /dev/null
  while kill -0 "$pid" 2> /dev/null; do
    n=$((n + 1)); [ "$n" -le "$STOP_WAIT" ] || stop "$name (pid $pid) did not stop after TERM; nothing was moved or started"
    sleep 1
  done
  say "stopped $name (pid $pid)"
}

# tree_ok DIR: clean, and this script's commit is a fast-forward from its HEAD.
tree_ok() {
  local dir=$1
  [ -z "$(git -C "$dir" status --porcelain 2> /dev/null)" ] || refuse "$dir has local changes"
  git -C "$dir" fetch -q origin feat/bench-pilot-nk || refuse "git fetch failed in $dir"
  git -C "$dir" cat-file -e "$TARGET^{commit}" 2> /dev/null || refuse "$dir does not have $TARGET after the fetch; push it first"
  git -C "$dir" merge-base --is-ancestor HEAD "$TARGET" || refuse "$dir ($(git -C "$dir" rev-parse --short HEAD)) does not fast-forward to $TARGET"
}

# arm_hash: the variantHash the arm of this commit builds to (the free v5q --plan in a scratch study folder, removed afterwards).
arm_hash() {
  local s h
  if [ -n "$ARMCHECK" ]; then $ARMCHECK; return; fi
  s=$(mktemp -d /var/tmp/konductor-owner-restart-arm.XXXXXX) || return 1
  env -i HOME="$HOME" PATH="$PATH" USER="${USER:-}" LANG="${LANG:-C.UTF-8}" KONDUCTOR_WS="$WS" S="$s" OWN_LOCK="$s.lock" \
    nice -n 10 bash "$SELF/$W/run-v4-followups.sh" v5q --plan > "$s.log" 2>&1 9>&- || { echo "v5q --plan failed (see $s.log)"; return 1; }
  h=$(node -p "require('$s/followup/v5q/plan.json').variantHash" 2> /dev/null)
  rm -rf -- "$s" "$s.lock"
  echo "$h"
}

pin_ok() { [ -x "$KBIN" ] && [ "$(sha256sum "$KBIN" | cut -d' ' -f1)" = "$KBIN_SHA" ]; }

# 9>&-: no child gets the restart lock fd; the queue and the studies live on detached, and an inherited fd would hold the lock for them.
clean_env() { env -i HOME="$HOME" PATH="$PATH" USER="${USER:-}" LOGNAME="${LOGNAME:-}" LANG="${LANG:-C.UTF-8}" KONDUCTOR_WS="$WS" "$@" 9>&-; }

# plan_ok NAME DIR SCRIPT HASHLINE: the step's --plan passes: exit 0, no "check: ...: NO", and HASHLINE (if any) names the pass 7 hash.
plan_ok() {
  local name=$1 dir=$2 script=$3 want=$4 out
  out=$(clean_env bash "$dir/$script" --plan 2>&1) || stop "$name --plan failed: $(echo "$out" | tail -1)"
  echo "$out" | grep -q '^check: .*: NO' && stop "$name --plan has a failed check: $(echo "$out" | grep '^check: .*: NO' | head -1)"
  [ -z "$want" ] || echo "$out" | grep -qF -- "$want" || stop "$name --plan does not name the pass 8 arm ${PASS_HASH:0:12}"
  say "$name --plan: ok"
}

# wait_queue_start FROM: the queue log has a `queue: start` line after its first FROM lines, within QSTART_WAIT seconds.
wait_queue_start() {
  local from=$1 n=0
  until tail -n +"$((from + 1))" "$QLOG" 2> /dev/null | grep -q 'queue: start'; do
    n=$((n + 1)); [ "$n" -le "$QSTART_WAIT" ] || stop "the new owner queue did not log 'queue: start' within $QSTART_WAIT s (see $QLOG); study R not started"
    sleep 1
  done
  say "owner queue logged queue: start"
}

start() {
  local name=$1 dir=$2 script=$3 out
  out=$(clean_env bash "$dir/$script" 2>&1) || stop "$name did not start: $(echo "$out" | tail -1)"
  say "started $name: $(echo "$out" | tail -1)"
}

restart() {
  local qpid rpid h qlines m t_out
  exec 9> "$RESTART_LOCK"
  flock -n 9 || { echo "another restart holds $RESTART_LOCK"; exit 1; }
  TARGET=$(git -C "$SELF" rev-parse HEAD)
  say "restart: start (target $TARGET)"
  if [ -e "$EARLY_LOCK" ] && ! flock -n "$EARLY_LOCK" true 2> /dev/null; then refuse "the early judge steps run ($EARLY_LOCK held); they run from worktrees/v5p4, so restart after they end"; fi
  git -C "$SELF" merge-base --is-ancestor "$PASS_COMMIT" "$TARGET" || refuse "this checkout ($TARGET) does not hold the pass 7 commit $PASS_COMMIT"
  check_job "study R" "$REFS_PAT" "$RLOG" "waiting for the owner queue"; rpid=$JOB_PID
  check_job "owner queue" "$QUEUE_PAT" "$QLOG" "waiting for the study chain"; qpid=$JOB_PID
  for m in l1probe skillprobe planonly v5q; do
    [ ! -e "$QDIR/$m.done" ] || refuse "the old queue already finished $m on the old arm ($QDIR/$m.done); look at it before any restart"
  done
  tree_ok "$V5P4"; tree_ok "$REFS"
  if [ -d "$TAIL" ]; then
    [ -z "$(ls -A "$TAIL_RUNS" 2> /dev/null)" ] || refuse "study T already has runs ($TAIL_RUNS); its checkout $TAIL must not move under them"
    tree_ok "$TAIL"
  fi
  pin_ok || refuse "$KBIN is not the pinned kiro-cli 3.7.0"
  aws sts get-caller-identity --profile default > /dev/null 2>&1 || refuse "AWS profile default is expired or missing; sign in (mwinit, keep-creds-fresh.sh) and run this again"
  h=$(arm_hash)
  [ "$h" = "$PASS_HASH" ] || refuse "the arm builds as ${h:0:12}, not the pass 8 arm ${PASS_HASH:0:12}"
  say "checks: ok (arm ${PASS_HASH:0:12})"
  stop_job "study R" "$rpid" "$RLOG" "waiting for the owner queue" ""
  stop_job "owner queue" "$qpid" "$QLOG" "waiting for the study chain" "${rpid:+study R}"
  if [ -e "$QDIR/summary.txt" ] && [ ! -e "$QDIR/v5q.done" ]; then
    mv -- "$QDIR/summary.txt" "$QDIR/summary.txt.before-restart-$(date -u +%Y%m%dT%H%M%S)" && say "moved the old queue summary aside ($QDIR/summary.txt.before-restart-*)"
  fi
  git -C "$V5P4" merge --ff-only -q "$TARGET" || stop "fast-forward of $V5P4 failed"
  git -C "$REFS" merge --ff-only -q "$TARGET" || stop "fast-forward of $REFS failed"
  if [ -d "$TAIL" ]; then git -C "$TAIL" merge --ff-only -q "$TARGET" || stop "fast-forward of $TAIL failed"; fi
  say "moved $V5P4, $REFS$([ -d "$TAIL" ] && echo " and $TAIL") to $(git -C "$SELF" rev-parse --short HEAD)"
  plan_ok "owner queue" "$V5P4" "$W/run-owner-queue.sh" "must freeze as ${PASS_HASH:0:12}"
  plan_ok "study R" "$REFS" "$W/run-refs-split.sh" "variant hash ${PASS_HASH:0:12}"
  qlines=$(wc -l < "$QLOG" 2> /dev/null || echo 0)
  start "owner queue" "$V5P4" "$W/run-owner-queue.sh"
  wait_queue_start "$qlines"
  start "study R" "$REFS" "$W/run-refs-split.sh"
  # T's --plan and its start come from the same checkout, its own.
  if [ ! -f "$TAIL/$STUDY_T" ]; then say "study T: not built ($TAIL/$STUDY_T); start it by hand when it exists"
  elif t_out=$(clean_env bash "$TAIL/$STUDY_T" --plan 2>&1) && ! echo "$t_out" | grep -q '^check: .*: NO'; then start "study T" "$TAIL" "$STUDY_T"
  else say "study T: NOT started (its --plan is not ok: $(echo "$t_out" | grep '^check: .*: NO' | head -1)); the queue and study R run; start T by hand once its plan is ok: bash $TAIL/$STUDY_T"; fi
  say "now: the owner queue waits for the study chain, then runs its 9 steps on arm ${PASS_HASH:0:12}; study R waits for the queue; study T (if started) waits for R. Watch: tail -f /var/tmp/konductor-owner-queue.log"
}

plan() {
  local p
  PLAN=1
  TARGET=$(git -C "$SELF" rev-parse HEAD)
  echo "owner restart (free plan: nothing stopped, moved or started)"
  echo "target: this checkout at $TARGET ($(git -C "$SELF" merge-base --is-ancestor "$PASS_COMMIT" "$TARGET" && echo "holds pass 7" || echo "does NOT hold pass 7"))"
  for p in "study R|$REFS_PAT|$RLOG|waiting for the owner queue" "owner queue|$QUEUE_PAT|$QLOG|waiting for the study chain"; do
    IFS='|' read -r name pat log line <<< "$p"
    JOB_PID=$(pids_of "$pat" | head -1)
    if [ -z "$JOB_PID" ]; then echo "$name: not running"
    elif waiting "$JOB_PID" "$log" "$line"; then echo "$name: pid $JOB_PID waiting (would stop it with TERM)"
    else echo "$name: pid $JOB_PID NOT waiting (a restart would refuse)"; fi
  done
  for d in "$V5P4" "$REFS" $([ -d "$TAIL" ] && echo "$TAIL"); do
    echo "would fast-forward $d from $(git -C "$d" rev-parse --short HEAD) to $(git -C "$SELF" rev-parse --short HEAD) ($([ -z "$(git -C "$d" status --porcelain)" ] && echo clean || echo "DIRTY: a restart would refuse"))"
  done
  echo "would check: the arm builds as ${PASS_HASH:0:12} (free v5q --plan in a scratch folder), the kiro-cli pin, the AWS profile, then both new --plan outputs"
  echo "would start: bash $V5P4/$W/run-owner-queue.sh (the owner queue: waits for the study chain, then its 9 steps on arm ${PASS_HASH:0:12})"
  echo "then, after its log shows 'queue: start': bash $REFS/$W/run-refs-split.sh (study R: waits for the queue to finish all 9 steps)"
  if [ -f "$SELF/$STUDY_T" ]; then
    echo "then, after R: bash $TAIL/$STUDY_T (study T, from its own checkout, only if its --plan there is ok after the fast-forward)"
    echo "study T --plan: $(clean_env bash "$SELF/$STUDY_T" --plan 2>&1 | head -1)"
    echo "gate: T runs only if R's report shows models read a reference (approved cap 300 credits)"
  else echo "study T: not built ($STUDY_T); nothing starts for T"; fi
  if pin_ok; then echo "check: kiro-cli pin: ok"; else echo "check: kiro-cli pin: NO"; fi
  if aws sts get-caller-identity --profile default > /dev/null 2>&1; then echo "check: AWS profile default: ok"; else echo "check: AWS profile default: expired (a restart would refuse)"; fi
}

case "$#:${1:-}" in
  0:) restart ;;
  1:--plan) plan ;;
  *) echo "usage: bash $0 [--plan]"; exit 64 ;;
esac
