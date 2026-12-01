#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-restart-all.sh: the owner's one command to start again, in order, every job that stopped when the owner queue
# stopped (2026-12-01 14:14 UTC, skillprobe: bench exit 5 on a run that reached its hard credit limit). Run it once,
# from a NEW terminal (one opened after the Kiro Crew update, so PATH holds no removed runtime). It spends nothing
# itself and has no cap: each job keeps its own approved caps and resumes from its own done marks and ledgers.
#
#   bash run-restart-all.sh --plan   free: each job, its checkout, its state and what would happen; starts nothing
#   bash run-restart-all.sh          the restart
#
# Order: the owner queue (worktrees/v5p4), study R (worktrees/refs-split), study T (worktrees/refs-tail), P1 to P4
# (worktrees/debt-batches), then CC, OC and CA (worktrees/plant-runs). Each starts through its workspace launcher
# (<workspace>/scripts/<script>, make-launchers.sh) with KONDUCTOR_OPS naming its checkout, in a clean environment
# (db_clean_run), and detaches itself; each then waits for the ones before it as it always does. A job that is running
# or waiting (it holds its lock) is skipped, so a waiting OC is never started twice; a job that is done is skipped.
# The queue goes first and this script waits until it holds its lock, so no waiter reads the old 'queue: stopped' summary.
# It refuses when a paid step runs now (a bench.js run or the Claude Code kit), when PATH names a removed Kiro Crew
# runtime, when a checkout is not at its pin or not clean, or when a launcher is missing.
# Test overrides (each needs a test OWN_LOCK, D-332): RA_QSTART_WAIT, and lib.sh's (QDIR, QUEUE_LOCK, RR, RT, DBROOT, HOST_CHECK, GIT_CHECK).
set -u -o pipefail

BATCH=RA
NEEDS=
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
. "$HERE/debt-batch/lib.sh"
WS=${KONDUCTOR_WS:-}
QSTART_WAIT=${RA_QSTART_WAIT:-120}
# Each checkout and the commit it must be at (the ones the stopped jobs ran from; none is moved here).
PINS='worktrees/v5p4 f06f2f9bf
worktrees/refs-split f06f2f9bf
worktrees/refs-tail 7e1755fd0
worktrees/debt-batches 2ac0ac123
worktrees/plant-runs 36af1fbca'
# The jobs in order: name, checkout, launcher, how to tell it is running (its lock), how to tell it is done.
JOBS='queue worktrees/v5p4 run-owner-queue.sh queue
R worktrees/refs-split run-refs-split.sh R
T worktrees/refs-tail run-study-t.sh T
P1 worktrees/debt-batches run-debt-p1.sh batch
P2 worktrees/debt-batches run-debt-p2.sh batch
P3 worktrees/debt-batches run-debt-p3.sh batch
P4 worktrees/debt-batches run-debt-p4.sh batch
CC worktrees/plant-runs run-cc-plant.sh batch
OC worktrees/plant-runs run-oc-plant.sh batch
CA worktrees/plant-runs run-cc-arms-resume.sh batch'

# job_state NAME KIND: running (it holds its lock: running or waiting), done, or todo.
job_state() {
  case "$2" in
    queue) held "$QUEUE_LOCK" && { echo running; return; }; [ "$(queue_state)" = finished ] && { echo done; return; } ;;
    R) held "$RR/wait.lock" && { echo running; return; }; [ "$(r_state)" = done ] && { echo done; return; } ;;
    T) held "$RT/wait.lock" && { echo running; return; }; [ "$(t_state)" = done ] && { echo done; return; } ;;
    batch) held "$DBROOT/$1/wait.lock" && { echo running; return; }; [ -e "$DBROOT/$1/done" ] && { echo done; return; } ;;
  esac
  echo todo
}

# why_not: empty when the restart may go on, else the first reason it may not.
why_not() {
  local d c pin
  [ -n "$WS" ] || { echo "set KONDUCTOR_WS to the owner workspace (the launcher sets it)"; return; }
  if [ "$HOST_CHECK" != 0 ]; then
    pgrep -f 'bench/runner/bench[.]js run|claude-standard[.]sh' > /dev/null && { echo "a paid step runs now (a bench.js run or the Claude Code kit): wait for it to end"; return; }
    IFS=: read -r -a d <<< "$PATH"
    for c in "${d[@]}"; do
      case "$c" in */kirocrew-internal/runtime/*) [ -d "$c" ] || { echo "this terminal's PATH names a removed Kiro Crew runtime ($c): open a new terminal"; return; } ;; esac
    done
  fi
  while read -r c pin; do
    [ "$GIT_CHECK" = 0 ] && break
    [ "$(git -C "$WS/$c" rev-parse --short=9 HEAD 2> /dev/null)" = "$pin" ] || { echo "$WS/$c is not at $pin"; return; }
    [ -z "$(git -C "$WS/$c" status --porcelain)" ] || { echo "$WS/$c has local changes"; return; }
  done <<< "$PINS"
  while read -r _ _ s _; do [ -x "$WS/scripts/$s" ] || { echo "no launcher $WS/scripts/$s (write it: bash bench/ops/make-launchers.sh $WS workspace/$s)"; return; }; done <<< "$JOBS"
}

# ra_start NAME CHECKOUT SCRIPT: the job's launcher, which detaches the job, in a clean environment.
ra_start() { db_clean_run KONDUCTOR_WS="$WS" KONDUCTOR_OPS="$WS/$2" bash "$WS/scripts/$3"; }

ra_plan() {
  local name co s kind why
  why=$(why_not)
  echo "restart all (free plan: nothing started)"
  while read -r name co s kind; do
    case "$(job_state "$name" "$kind")" in
      running) echo "  $name: running or waiting: skipped" ;;
      done) echo "  $name: done: skipped" ;;
      *) echo "  $name: would start: KONDUCTOR_OPS=$WS/$co bash $WS/scripts/$s" ;;
    esac
  done <<< "$JOBS"
  if [ -z "$why" ]; then echo "check: no paid step runs, PATH, checkouts at their pins and clean, launchers: ok"; else echo "check: $why (the restart would stop)"; fi
}

ra_restart() {
  local name co s kind why n
  why=$(why_not); [ -z "$why" ] || stop "$why; nothing started"
  mkdir -p "$DB"
  while read -r name co s kind; do
    case "$(job_state "$name" "$kind")" in
      running) say "$name: running or waiting: skipped"; continue ;;
      done) say "$name: done: skipped"; continue ;;
    esac
    say "$name: start ($co)"
    ra_start "$name" "$co" "$s" < /dev/null | sed 's/^/    /' || stop "$name: its launcher failed; the jobs after it were not started"
    if [ "$kind" = queue ]; then
      n=0
      until held "$QUEUE_LOCK"; do
        [ "$n" -lt "$QSTART_WAIT" ] || stop "the queue did not take $QUEUE_LOCK within ${QSTART_WAIT}s (see its log); the jobs after it were not started"
        sleep 1; n=$((n + 1))
      done
      say "queue: holds its lock"
    fi
  done <<< "$JOBS"
  say "restart done: every job is running, waiting or done"
}

case "$#:${1:-}" in
  0:) ra_restart ;;
  1:--plan) ra_plan ;;
  *) echo "usage: bash $0 [--plan]  (it has no cap: each job keeps its own)"; exit 64 ;;
esac
