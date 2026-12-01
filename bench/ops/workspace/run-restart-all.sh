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
# Before the queue starts, it moves worktrees/v5p4 from the queue's commit (f06f2f9bf) to the D-347 fix built on it (6f1816770,
# branch crew/mate/v5p4-d347: a run killed at its hard credit limit is a result, not an infra exit 5; skillprobe 30 a run, owner
# 2026-12-01, total 270 unchanged), by `git merge --ff-only` only, only while the queue holds no lock and no paid step runs, and
# only while the v5q freeze record ($V5Q/plan.json) holds the approved arm hash. That record pins the bench commit the arm was
# frozen at (v5q_pinned in run-v4-followups.sh), so its benchSha moves with the checkout; the old record is kept beside it as
# plan.json.before-d347. The fix touches only the bench runner, the result schema and the two queue scripts: the arm tree is
# the frozen one under $V5Q, so its hash does not change. Anything else refuses, and nothing is started.
# Test overrides (each needs a test OWN_LOCK, D-332): RA_QSTART_WAIT, RA_FIX, RA_OLD, RA_V5Q, RA_ARM_HASH, and lib.sh's (QDIR,
# QUEUE_LOCK, RR, RT, DBROOT, HOST_CHECK, GIT_CHECK).
set -u -o pipefail

BATCH=RA
NEEDS=
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
. "$HERE/debt-batch/lib.sh"
WS=${KONDUCTOR_WS:-}
QSTART_WAIT=${RA_QSTART_WAIT:-120}
# worktrees/v5p4: the queue's commit, and the D-347 fix on top of it that it is moved to (see the header).
OLD=${RA_OLD:-f06f2f9bfa817c9469b8e7c5ff9319ff3c74dd7a}
FIX=${RA_FIX:-6f1816770a3067a6a5dfec630cf7b05cd6850a39}
FIX_BRANCH=crew/mate/v5p4-d347
V5Q=${RA_V5Q:-/var/tmp/konductor-prompt-fix-v4/followup/v5q}
ARM_HASH=${RA_ARM_HASH:-9d4b704dec8349d4c538b009648915922ae9f2bf397039ecdc83eae414ae9c6e}
V5P4=$WS/worktrees/v5p4
# The other checkouts and the commit each must be at (the ones the stopped jobs ran from; none of them is moved).
PINS='worktrees/refs-split f06f2f9bf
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
  v5p4_why
}

# rec FIELD: one field of the v5q freeze record.
rec() { node -p "require('$V5Q/plan.json').$1" 2> /dev/null; }

# v5p4_why: empty when worktrees/v5p4 is at the fix, or at the queue's commit and may be moved to it now; else why not.
v5p4_why() {
  local head
  head=$(git -C "$V5P4" rev-parse HEAD 2> /dev/null)
  [ "$head" = "$OLD" ] || [ "$head" = "$FIX" ] || { echo "worktrees/v5p4 is at neither the queue's commit ${OLD:0:9} nor the fix ${FIX:0:9} (${head:0:9})"; return; }
  [ -z "$(git -C "$V5P4" status --porcelain)" ] || { echo "worktrees/v5p4 has local changes"; return; }
  [ "$(rec variantHash)" = "$ARM_HASH" ] || { echo "the frozen v5q arm is $(rec variantHash), not ${ARM_HASH:0:12}; v5p4 not moved"; return; }
  [ "$(rec benchSha)" = "$head" ] || { echo "the v5q freeze record pins $(rec benchSha), not worktrees/v5p4's ${head:0:9}; v5p4 not moved"; return; }
  if [ "$head" = "$OLD" ] && held "$QUEUE_LOCK"; then echo "the owner queue holds its lock: worktrees/v5p4 is not moved while it runs"; return; fi
}

# repin: the freeze record's benchSha from the queue's commit to the fix, the old record kept as plan.json.before-d347.
repin() {
  node -e "
    const fs = require('fs'); const f = process.argv[1]; const p = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (p.variantHash !== process.argv[2] || p.benchSha !== process.argv[3]) process.exit(1);
    fs.copyFileSync(f, f + '.before-d347'); p.benchSha = process.argv[4]; fs.writeFileSync(f, JSON.stringify(p, null, 2) + '\n');" \
    "$V5Q/plan.json" "$ARM_HASH" "$OLD" "$FIX"
}

# ra_move: worktrees/v5p4 to the fix by fast-forward, and the freeze record's bench commit with it.
ra_move() {
  [ "$(git -C "$V5P4" rev-parse HEAD)" = "$FIX" ] && return 0
  if ! git -C "$V5P4" cat-file -e "$FIX^{commit}" 2> /dev/null; then
    git -C "$V5P4" fetch -q origin "$FIX_BRANCH" || stop "could not get $FIX_BRANCH into worktrees/v5p4; nothing started"
  fi
  git -C "$V5P4" merge-base --is-ancestor HEAD "$FIX" || stop "${FIX:0:9} is not a fast-forward of worktrees/v5p4; nothing started"
  git -C "$V5P4" merge --ff-only -q "$FIX" || stop "the fast-forward of worktrees/v5p4 failed; nothing started"
  repin || stop "the v5q freeze record changed under the move: worktrees/v5p4 is at ${FIX:0:9}, the record is not re-pinned; nothing started"
  say "v5p4: moved ${OLD:0:9} -> ${FIX:0:9} by fast-forward; v5q freeze record re-pinned (arm ${ARM_HASH:0:12} unchanged; old record in plan.json.before-d347)"
}

# ra_start NAME CHECKOUT SCRIPT: the job's launcher, which detaches the job, in a clean environment.
ra_start() { db_clean_run KONDUCTOR_WS="$WS" KONDUCTOR_OPS="$WS/$2" bash "$WS/scripts/$3"; }

ra_plan() {
  local name co s kind why
  why=$(why_not)
  echo "restart all (free plan: nothing started)"
  if [ "$(git -C "$V5P4" rev-parse HEAD 2> /dev/null)" = "$OLD" ]; then
    echo "  v5p4: would move ${OLD:0:9} -> ${FIX:0:9} by fast-forward (the D-347 fix); the v5q freeze record's bench commit moves with it, arm ${ARM_HASH:0:12} unchanged"
  else
    echo "  v5p4: at the D-347 fix ${FIX:0:9}"
  fi
  echo "  skillprobe: hard run limit 30 a run (owner 2026-12-01, was 15), total cap 270 unchanged; the queue logs how many of the runs left fit when the step starts"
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
  ra_move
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
