#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-restart-all.sh: the owner's one command to start again, in order, every job that stopped when the owner queue
# stopped (2026-12-01 14:14 UTC, skillprobe: bench exit 5 on a run that reached its hard credit limit). Run it once,
# from a NEW terminal (one opened after the Kiro Crew update, so PATH holds no removed runtime). It spends nothing
# itself and has no cap: each job keeps its own approved caps and resumes from its own done marks and ledgers.
#
#   bash run-restart-all.sh --plan   free: each job, its checkout, its state and what would happen; starts nothing
#   bash run-restart-all.sh          the restart
#   bash run-restart-all.sh --switch-kp [--plan]   stop the waiting KP batch (only while its log's last line is the waiting line and its
#                                    work folder is empty), fast-forward worktrees/ops to this script's commit (clean and unused only), start KP again
#
# Order: the owner queue (worktrees/v5p4), study R (worktrees/refs-split), study T (worktrees/study-t-ready), P1 to P4
# (worktrees/debt-batches), then CC, OC and CA (worktrees/plant-runs), then KP (worktrees/ops, `stages`). Each starts through its workspace launcher
# (<workspace>/scripts/<script>, make-launchers.sh) with KONDUCTOR_OPS naming its checkout, in a clean environment
# (db_clean_run), and detaches itself; each then waits for the ones before it as it always does. A job that is running
# or waiting (it holds its lock) is skipped, so a waiting OC is never started twice; a job that is done is skipped.
# The queue goes first and this script waits until it holds its lock, so no waiter reads the old 'queue: stopped' summary.
# It refuses when a paid step runs now (a bench.js run or the Claude Code kit), when PATH names a removed Kiro Crew
# runtime, when a checkout is not at its pin or not clean, or when a launcher is missing.
# Second restart (2026-12-01 17:08 UTC: the queue stopped on skillprobe's own cap): the checkouts move from 8e3c1470f and
# f85074435 to the cap-stop fix (a step that stops at its cap with runs left ends partial, exit 4, and the queue goes on).
# Every waiter must expect the queue's own step count (all 9 at these pins; Fable's Q1): ra_steps_why checks it at the
# commits the jobs will run, and debt-batches and plant-runs are not moved.
# Before anything starts (Fable 2026-12-01: rebuild the arm first, restart once):
#  1. Three checkouts move by `git merge --ff-only` only, each from the commit its job stopped on to the commit that holds the
#     D-347 fix (a run killed at its hard credit limit is a result; a run starts only while the credits left cover the larger of
#     its limit and the largest charge seen; skillprobe 30 a run, owner 2026-12-01, total 270) and the frozen arm hash:
#     worktrees/v5p4 and worktrees/refs-split to NEW_Q (branch crew/mate/v5p4-d347), study T's checkout to NEW_T (since
#     2026-12-03 worktrees/study-t-ready at 0e893a588, branch feat/bench-pilot-nk). A checkout moves only while its job holds no lock, and R or T only while it has no runs.
#  2. The old frozen v5q arm (followup/v5q, 9d4b704dec83) and the skillprobe runs made on it move aside, kept as a record, never
#     deleted. Skillprobe starts fresh on the new arm, but the spend of the old runs stays counted against its approved 270: a
#     carried ledger line under the new runs folder holds it (study.js counts it in spent and leaves it out of largest).
#  3. The queue's ARM_HASH and study R's manifest baseArmHash in the moved checkouts must be the new hash NEW_HASH, or nothing
#     starts; the queue then freezes the new arm itself and stops on any other hash.
# Third restart (2026-12-02 05:20 UTC: the queue stopped at its D-334 recheck because debt-paid/run.sh counted the waiting run-cc-plant.sh
# as a paid job, and every waiter then stopped on 'queue: stopped'). The fix (a paid job is a paid call in flight, lib.sh PAID_CALL_PAT) is
# on crew/mate/v5p4-d347 (f61f2a81c: 040d3a114 plus the fix) for the queue and study R, and on crew/mate/debt-batches-d334 (71a34c749:
# 2ac0ac123 plus the fix) for P1 to P4, whose P3 calls debt-paid/run.sh. The context-fix test (worktrees/ctx-test, run-ctx-test.sh) is the
# last job: it waits for every job before it. The queue skips its done steps (v5q, carddemo, skillprobe, planonly, ...) and starts at D-334.
# Safe to run again: a checkout moves only when it is behind its target (fast-forward), from wherever it is; the v5q arm moves aside only
# while it is the pass 8 arm; a job that runs, waits or is done is skipped.
# Fourth restart (2026-12-02 15:17 UTC: study R stopped on a transient kiro-cli 'service error' at bench's model list; T, the batches and
# the plant jobs then stopped, and the context-fix test started ahead of them). The retry fix (runner/lib/transient.js) is laid on each
# checkout's commit: refs-split 5d70d484c (crew/mate/v5p4-d347), refs-tail c6a3e998e (crew/mate/refs-tail-d347), debt-batches 94187d16d
# (crew/mate/debt-batches-d334), plant-runs 74855cfcb (crew/mate/plant-runs-svc). worktrees/v5p4 stays at f61f2a81c: the queue is done.
# worktrees/ctx-test is never moved: the ctx test runs from it. Study R resumes from its finished runs, so its checkout may move under them,
# but only to a commit whose change touches the kiro-cli preflight files alone (RA_SAFE). While the ctx test runs (it holds the queue lock
# and its own), the queue and the ctx test are skipped and every other job starts as a waiter behind them.
# Fifth restart (2026-12-02 21:50 UTC: P3's job D-81 stopped on 'the load is 4 or more' and P4 refused). debt-paid/run.sh now waits for a busy host
# (wait_free, 07bb0c99e on feat); the three files are laid on debt-batches' commit as 113734aba (crew/mate/debt-batches-d334, a fast-forward of
# 94187d16d). Only worktrees/debt-batches moves; the others stay at their pins.
# Sixth restart (2026-12-03 00:22 UTC: P3's job D-81 W1 did its work but left rewrite.json inside tasks/<id>/, so the engine stopped with NORESULT).
# debt-paid keeps such a result and reads an already counted call again before any new call (799356432 on feat); the three files are laid on
# debt-batches' commit as 252f7740b (crew/mate/debt-batches-d334, a fast-forward of 113734aba). Only worktrees/debt-batches moves.
# Study T (2026-12-03, Fable AGREE): T's checkout is worktrees/study-t-ready at 0e893a588 (feat/bench-pilot-nk: T reads the re-test's re-scored
# report and builds its own arms without study R's edits). It is already at its target, so nothing moves; the old refs-tail checkout (c6a3e998e) is no
# longer used, and a later restart starts T from study-t-ready.
# Seventh restart (2026-12-03 05:40 UTC: P3's job D-115 ended on a cap refusal, which the batches branch treated as a failure, so P3 stopped
# and P4 refused). The planned partial end of feat (ab17249fa) is laid on debt-batches' commit as 37f9adc6e (crew/mate/debt-batches-d334, a
# fast-forward of 252f7740b): a cap refusal ends the job partial (exit 4), db_step records it done (partial) and the batch goes on.
# Only worktrees/debt-batches moves.
# Eighth restart (2026-12-03, Fable AGREE with changes on the P3 partial fix): debt-batches moves 37f9adc6e to 27c4bb2ce (a done mark
# names every call whose kiro-cli exit was not 0; a batch waits while study T's re-test runs), and worktrees/plant-runs moves 74855cfcb
# to 387402af4, the same planned partial end on crew/mate/plant-runs-svc. The CC, OC and CA waiters run from it, so they are stopped first (see
# PLANT_JOBS), the checkout moves by fast-forward, and they start again in order.
# Ninth restart (2026-12-03 15:24 UTC: P4's wave 1 found the quiet-host container's /work/konductor empty, its host checkout removed).
# After quiet-host.sh renew, debt-batches moves 27c4bb2ce to eea625a52: run-plant-wave1.sh stops early when that checkout is empty or
# its plant-wave.sh differs (cmp) from the pin's. Only worktrees/debt-batches moves; P4 has not started its wave.
# Tenth restart (2026-12-03 17:15 UTC: P4's wave 1 stopped on SR-12 before any trial, D-363). After quiet-host.sh renew from a
# checkout with the fix (the wave dir mounts at /work/plant-counted-r1, and check runs the SR-12 step), debt-batches moves
# eea625a52 to adbcb6908: its quiet-host.sh checks the new mount, and run-plant-wave1.sh counts 0 for a wave with no agent
# call and moves its out dir aside. Only worktrees/debt-batches moves; P4's ledger carries the reversal of the 45.
# Eleventh restart (2026-12-03 21:30 UTC: P4's Strands step stopped on the quiet-host gate; the owner's host is never quiet,
# D-366). debt-batches moves adbcb6908 to ae2fab0cf: P4 runs the Strands trial with --not-counted (gates reported, the load
# gate kept, unsandboxed, the verdict asks for a trial not counted only for the sandbox and the host). Wave 1 stays done.
# Then (Fable's two changes) to 27483f31c: P4's Strands lines and done mark say NOT COUNTED, and the verdict requires the
# run's HOME to be its own (startup.json homeIsolated). Then (22:08, D-367) to bcf8272f4: no --prepare-only on the Strands
# paid path, which bench refuses for Strands arms. Twelfth restart (P4 ended 23:12 on a void Strands trial, D-368): debt-batches
# moves to e43b2e939 (the verdict needs a successful run with a plant call; a free sts gate checks the bench-strands key), and
# the void trial's marks move aside (ra_p4_void below) so P4 resumes at its Strands step only.
# NEW_HASH is the pass 9 arm e978eb0f999a (built 2026-12-01 from the stack top 289ceaabc, PR 430; pass 8 57e487c3199a is retired and moves aside); NEW_Q and NEW_T hold it. The
# owner runs this only after Fable's AGREE FREEZE of that hash; set to PENDING, the restart refuses.
# Test overrides (each needs a test OWN_LOCK, D-332): RA_KP_TO, RA_KP_WORK (--switch-kp), RA_QSTART_WAIT, RA_OLD, RA_OLD_T, RA_NEW_Q, RA_NEW_T, RA_NEW_HASH, RA_FU,
# and lib.sh's (QDIR, QUEUE_LOCK, RR, RT, DBROOT, HOST_CHECK, GIT_CHECK).
set -u -o pipefail

BATCH=RA
NEEDS=
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
. "$HERE/debt-batch/lib.sh"
WS=${KONDUCTOR_WS:-}
QSTART_WAIT=${RA_QSTART_WAIT:-120}
OLD_Q=${RA_OLD:-8e3c1470fd9b9ea79a5b29ffe28cd6197623310e}
OLD_T=${RA_OLD_T:-f85074435d36f6488f97699ce5ed89e2d1975c75}
NEW_Q=${RA_NEW_Q:-f61f2a81c9441d91be12c19c1192436a6beda416}
NEW_T=${RA_NEW_T:-0e893a58834480d66be191aa30c35380aff093ad}
NEW_R=${RA_NEW_R:-5d70d484c946b5c6f268155f8de18625fd1389e0}
NEW_DB=${RA_NEW_DB:-e43b2e939910af44d42e6989e29f1d945d9ff5ab}
NEW_PR=${RA_NEW_PR:-387402af45a71182444c03f0bdad5dd74f08487f}
# RA_SAFE: the files a move may change under a study's finished runs (the kiro-cli preflight retry), one extended regex.
RA_SAFE='^bench/(plugins/kiro-cli/harness[.]js|runner/lib/login-check[.]js|runner/lib/transient[.]js|runner/test/kiro-preflight-retry[.]test[.]js|sdk/index[.]js)$'
NEW_CTX=${RA_NEW_CTX:-d3954d9b9328855df2374526e53388096733a312}
CT=${RA_CT:-/var/tmp/konductor-ctx-test}
# OLD_HASH: the arm frozen now, which moves aside (pass 8; the earlier arm 9d4b704dec83 moved aside in the first restart).
OLD_HASH=57e487c3199ad3fe0cd61337c1f8f6695682dc688e7de167b32b8bb9f938e420
NEW_HASH=${RA_NEW_HASH:-e978eb0f999a1ed9de04ca3468ebbdb07b79f879e71b7f6b5252b6b79f4be8d0}
FU=${RA_FU:-/var/tmp/konductor-prompt-fix-v4/followup}
V5Q=$FU/v5q
SPR=$FU/skillprobe/runs
# The moves: checkout, the commit of the first restart (for the plan's words only), the target, the branch that holds the target, the job
# whose lock must be free. A checkout at its target stays; one behind it moves by fast-forward; any other refuses.
MOVES="worktrees/v5p4 $OLD_Q $NEW_Q crew/mate/v5p4-d347 queue
worktrees/refs-split $OLD_Q $NEW_R crew/mate/v5p4-d347 R
worktrees/study-t-ready $OLD_T $NEW_T feat/bench-pilot-nk T
worktrees/debt-batches - $NEW_DB crew/mate/debt-batches-d334 batch
worktrees/plant-runs - $NEW_PR crew/mate/plant-runs-svc plant
worktrees/ctx-test - $NEW_CTX feat/bench-pilot-nk ctx"
# Checkouts that must be at a fixed commit and are never moved (none now: every checkout is in MOVES).
PINS=''
# The jobs in order: name, checkout, launcher, how to tell it is running (its lock), how to tell it is done, then the launcher's arguments if any.
JOBS='queue worktrees/v5p4 run-owner-queue.sh queue
R worktrees/refs-split run-refs-split.sh R
T worktrees/study-t-ready run-study-t.sh T
P1 worktrees/debt-batches run-debt-p1.sh batch
P2 worktrees/debt-batches run-debt-p2.sh batch
P3 worktrees/debt-batches run-debt-p3.sh batch
P4 worktrees/debt-batches run-debt-p4.sh batch
CC worktrees/plant-runs run-cc-plant.sh batch
OC worktrees/plant-runs run-oc-plant.sh batch
CA worktrees/plant-runs run-cc-arms-resume.sh batch
KP worktrees/ops run-skill-keep-prune.sh batch stages
ctx worktrees/ctx-test run-ctx-test.sh ctx'

# job_state NAME KIND: running (it holds its lock: running or waiting), done, or todo.
job_state() {
  case "$2" in
    queue) held "$QUEUE_LOCK" && { echo running; return; }; [ "$(queue_state)" = finished ] && { echo 'done'; return; } ;;
    R) held "$RR/wait.lock" && { echo running; return; }; [ "$(r_state)" = 'done' ] && { echo 'done'; return; } ;;
    T) held "$RT/wait.lock" && { echo running; return; }; [ "$(t_state)" = 'done' ] && { echo 'done'; return; } ;;
    batch) held "$DBROOT/$1/wait.lock" && { echo running; return; }; [ -e "$DBROOT/$1/done" ] && { echo 'done'; return; } ;;
    ctx) held "$CT/wait.lock" && { echo running; return; }; [ -s "$CT/report/report.md" ] && { echo 'done'; return; } ;;
  esac
  echo todo
}

# ra_paid_here: the first paid call in flight (lib.sh PAID_CALL_PAT) run from a checkout this restart may move (a process up its parent
# chain names $WS/<checkout>/), as "PID COMMAND", or nothing. Paid calls of other jobs (the ctx test from worktrees/ctx-test, which is never
# moved, or a judge test from its own pin) do not touch these checkouts, so they do not stop the restart.
ra_paid_here() {
  local pid p hit co
  for pid in $(pgrep -f "$PAID_CALL_PAT"); do
    p=$pid hit=
    while [ -n "$p" ] && [ "$p" -gt 1 ] 2> /dev/null; do
      for co in $(awk '$5 != "ctx" { print $1 }' <<< "$MOVES"); do
        tr '\0' ' ' < "/proc/$p/cmdline" 2> /dev/null | grep -qF -- "$WS/$co/" && { hit=1; break 2; }
      done
      p=$(ps -o ppid= -p "$p" 2> /dev/null | tr -d ' ')
    done
    [ -z "$hit" ] || { ps -o pid=,args= -p "$pid" 2> /dev/null | sed 's/^ *//' | cut -c1-80; return; }
  done
}

# why_not: empty when the restart may go on, else the first reason it may not.
why_not() {
  local d c pin
  [ -n "$WS" ] || { echo "set KONDUCTOR_WS to the owner workspace (the launcher sets it)"; return; }
  if [ "$HOST_CHECK" != 0 ]; then
    IFS=: read -r -a d <<< "$PATH"
    for c in "${d[@]}"; do
      case "$c" in */kirocrew-internal/runtime/*) [ -d "$c" ] || { echo "this terminal's PATH names a removed Kiro Crew runtime ($c): open a new terminal"; return; } ;; esac
    done
    c=$(ra_paid_here); [ -z "$c" ] || { echo "a paid call runs now from a checkout this restart moves ($c): wait for it to end"; return; }
  fi
  while read -r c pin; do
    [ -n "$c" ] || continue
    [ "$GIT_CHECK" = 0 ] && break
    [ "$(git -C "$WS/$c" rev-parse --short=9 HEAD 2> /dev/null)" = "$pin" ] || { echo "$WS/$c is not at $pin"; return; }
    [ -z "$(git -C "$WS/$c" status --porcelain)" ] || { echo "$WS/$c has local changes"; return; }
  done <<< "$PINS"
  while read -r _ _ s _; do [ -x "$WS/scripts/$s" ] || { echo "no launcher $WS/scripts/$s (write it: bash bench/ops/make-launchers.sh $WS workspace/$s)"; return; }; done <<< "$JOBS"
  ra_move_why
}

# rec FIELD: one field of the v5q freeze record, empty when there is none.
rec() { [ -s "$V5Q/plan.json" ] && node -p "require('$V5Q/plan.json').$1" 2> /dev/null; }
ra_pending() { [ "$NEW_HASH" = PENDING ] || [ "$NEW_Q" = PENDING ] || [ "$NEW_T" = PENDING ]; }
# ra_job_lock KIND: the lock file of a moved checkout's job.
ra_job_lock() { case "$1" in queue) echo "$QUEUE_LOCK" ;; R) echo "$RR/wait.lock" ;; T) echo "$RT/wait.lock" ;; ctx) echo "$CT/wait.lock" ;; esac; }
ra_job_runs() { case "$1" in R) echo "$RR/runs" ;; T) echo "$RT/runs" ;; ctx) echo "$CT/runs" ;; *) echo /nonexistent ;; esac; }
# ra_job_held KIND: true while the job of a moved checkout holds its lock (for the batches: any of P1 to P4).
ra_job_held() {
  local b
  if [ "$1" = batch ]; then for b in P1 P2 P3 P4; do held "$DBROOT/$b/wait.lock" && return 0; done; return 1; fi
  if [ "$1" = plant ]; then for b in CC OC CA; do held "$DBROOT/$b/wait.lock" && return 0; done; return 1; fi
  held "$(ra_job_lock "$1")"
}
# The plant jobs CC, OC and CA run from worktrees/plant-runs. Their waiters are live bash processes that read their script while it runs,
# so that checkout never moves under them (Fable, 2026-12-03). When it must move and some of them wait, the restart stops exactly those
# waiters first, moves the checkout, and starts the jobs again in order. A waiter is stopped only when, for its job: exactly one process
# runs the job's script from worktrees/plant-runs; the last line of its log is the waiting line; its folder holds nothing but run.log and
# wait.lock (no step begun, nothing spent); and no other process runs from worktrees/plant-runs. Else the restart refuses.
PLANT_JOBS='CC OC CA'
# ra_plant_switch: true when worktrees/plant-runs must move and a plant job holds its wait.lock.
ra_plant_switch() {
  [ "$(git -C "$WS/worktrees/plant-runs" rev-parse HEAD 2> /dev/null)" != "$NEW_PR" ] && ra_job_held plant
}
# ra_plant_pids JOB: the pids that run JOB's script from worktrees/plant-runs, one a line.
ra_plant_pids() {
  local s
  s=$(awk -v j="$1" '$1 == j { print $3 }' <<< "$JOBS")
  pgrep -f "$WS/worktrees/plant-runs/bench/ops/workspace/$s" | grep -vxF -e "$$" -e "$PPID" | sort -u
}
# ra_plant_lines: what the switch would do, one line a job (and a refusal line where a check fails); exit 1 when any check fails.
ra_plant_lines() {
  local j pids n last left all='' bad=0 other p f
  local -a skip
  for j in $PLANT_JOBS; do
    held "$DBROOT/$j/wait.lock" || continue
    pids=$(ra_plant_pids "$j"); n=$(grep -c . <<< "$pids")
    [ "$n" = 1 ] || { echo "  $j: $n processes run its script from worktrees/plant-runs, not exactly one: nothing is stopped"; bad=1; continue; }
    all="$all $pids"
    last=$(grep -v '^[[:space:]]*$' "$DBROOT/$j/run.log" 2> /dev/null | tail -n 1)
    [[ "$last" == *"waiting ("* ]] || { echo "  $j: pid $pids: the last log line is not the waiting line ($last): it has begun a step; nothing is stopped"; bad=1; continue; }
    left=$(cd "$DBROOT/$j" && for f in .[!.]* ..?* *; do [ -e "$f" ] || [ -L "$f" ] || continue; case "$f" in run.log | wait.lock) ;; *) echo "$f" ;; esac; done | paste -sd' ' -)
    [ -z "$left" ] || { echo "  $j: pid $pids: its folder holds $left: it has begun or spent; nothing is stopped"; bad=1; continue; }
    echo "  $j: pid $pids waits (nothing begun, nothing spent): would be stopped, then started again after the move"
  done
  skip=(-e 0)
  for p in $all; do skip+=(-e "$p"); done
  other=$(pgrep -f "$WS/worktrees/plant-runs/" | grep -vxF -e "$$" -e "$PPID" | grep -vxF "${skip[@]}" | head -n 1)
  [ -z "$other" ] || { echo "  another process runs from worktrees/plant-runs (pid $other: $(ps -o args= -p "$other" | cut -c1-80)): nothing is stopped"; bad=1; }
  return "$bad"
}
# ra_plant_stop: stops every waiting plant job (each pid with its sleeping child), then waits up to 20 s for each wait.lock to be free.
ra_plant_stop() {
  local j pid n
  for j in $PLANT_JOBS; do
    held "$DBROOT/$j/wait.lock" || continue
    pid=$(ra_plant_pids "$j")
    pkill -TERM -P "$pid" 2> /dev/null; kill -TERM "$pid" 2> /dev/null
    n=0
    while held "$DBROOT/$j/wait.lock"; do
      [ "$n" -lt 20 ] || stop "$j's wait.lock is still held 20 s after the stop; worktrees/plant-runs is not moved and nothing more started"
      sleep 1; n=$((n + 1))
    done
    say "$j: the waiter (pid $pid) is stopped; wait.lock is free"
  done
}
# ra_pins_job KIND: true for the jobs whose checkout must pin the frozen arm (the queue and studies R and T).
ra_pins_job() { case "$1" in queue | R | T) return 0 ;; esac; return 1; }
# arm_pins_of CHECKOUT: "<queue ARM_HASH> <R manifest baseArmHash>" in that checkout. The manifest sits in the pack of a
# checkout from after the split and in bench/suites of an older one, and the pinned study checkouts are of both kinds.
arm_pins_of() {
  echo "$(sed -n 's/^ARM_HASH=//p' "$WS/$1/bench/ops/workspace/run-owner-queue.sh" 2> /dev/null) $(node -p "require(['$WS/$1/bench/packs/konductor/suites', '$WS/$1/bench/suites'].map((d) => d + '/references-read-split.manifest.json').find((f) => require('fs').existsSync(f))).source.baseArmHash" 2> /dev/null)"
}

# ra_steps_of CHECKOUT COMMIT: the owner queue's step count in CHECKOUT's run-owner-queue.sh at COMMIT (its STEPS lines).
ra_steps_of() {
  git -C "$WS/$1" show "$2:bench/ops/workspace/run-owner-queue.sh" 2> /dev/null \
    | awk "/^STEPS='/ { f = 1 } f { n++ } f && /'\$/ && !/^STEPS='\$/ { print n; exit }"
}
# ra_waits_of CHECKOUT COMMIT: the end lines CHECKOUT's waiters wait for at COMMIT ("queue: all N steps done", or "any" when
# they read it with is_queue_done, Q1), one a line.
ra_waits_of() {
  local f
  for f in run-refs-split.sh run-study-t.sh debt-batch/lib.sh refs-study-lib.sh; do
    git -C "$WS/$1" show "$2:bench/ops/workspace/$f" 2> /dev/null | grep -o 'queue: all [0-9]* steps done\|is_queue_done' | sed 's/^is_queue_done$/any/'
  done | sort -u
}
# ra_steps_why: empty when the queue's step count at the commit it will run is the count every checkout's waiters wait for
# (at the commit each will run: a move's target, else its HEAD); else why not. Nothing may mix a queue of 8 with waiters of 9.
ra_steps_why() {
  local n co at w bad=
  n=$(ra_steps_of worktrees/v5p4 "$NEW_Q")
  [ -n "$n" ] || { [ "$GIT_CHECK" = 0 ] && return 0; echo "no STEPS in run-owner-queue.sh at ${NEW_Q:0:9}"; return; }
  for co in worktrees/v5p4 worktrees/refs-split worktrees/study-t-ready worktrees/debt-batches worktrees/plant-runs; do
    at=$(awk -v c="$co" '$1 == c { print $3 }' <<< "$MOVES"); [ -n "$at" ] || at=HEAD
    # A move's target may not be fetched into that checkout yet: fetch its branch (refs only; nothing moves here).
    git -C "$WS/$co" cat-file -e "$at^{commit}" 2> /dev/null || git -C "$WS/$co" fetch -q origin "$(awk -v c="$co" '$1 == c { print $4 }' <<< "$MOVES")" 2> /dev/null
    [ -n "$(ra_waits_of "$co" "$at")" ] || { [ "$GIT_CHECK" = 0 ] || [ ! -d "$WS/$co" ] || bad="$bad $co has no readable wait at ${at:0:9}"; continue; }
    for w in $(ra_waits_of "$co" "$at" | sed 's/^queue: all \([0-9]*\) steps done$/\1/'); do
      [ "$w" = any ] || [ "$w" = "$n" ] || bad="$bad $co waits for $w"
    done
  done
  [ -z "$bad" ] || echo "the queue at ${NEW_Q:0:9} has $n steps, but$bad"
}

# ra_move_why: empty when every move is done or may be done now and the arm folders are as expected; else why not.
ra_move_why() {
  local co from to br job head h
  ra_pending && { echo "the new arm is not rebuilt and agreed yet (its hash and commits are placeholders): the queue stays stopped"; return; }
  while read -r co from to br job; do
    head=$(git -C "$WS/$co" rev-parse HEAD 2> /dev/null)
    [ -n "$head" ] || { echo "no checkout at $WS/$co"; return; }
    [ -z "$(git -C "$WS/$co" status --porcelain 2> /dev/null)" ] || { echo "$co has local changes"; return; }
    if [ "$head" = "$to" ]; then
      ! ra_pins_job "$job" || [ "$(arm_pins_of "$co")" = "$NEW_HASH $NEW_HASH" ] || { echo "$co is at ${to:0:9} but pins arm '$(arm_pins_of "$co")', not ${NEW_HASH:0:12} twice"; return; }
      continue
    fi
    git -C "$WS/$co" cat-file -e "$to^{commit}" 2> /dev/null || git -C "$WS/$co" fetch -q origin "$br" 2> /dev/null
    git -C "$WS/$co" merge-base --is-ancestor "$head" "$to" 2> /dev/null || { echo "$co at ${head:0:9} is not behind ${to:0:9} (no fast-forward)"; return; }
    if [ "$job" = plant ] && ra_job_held plant; then
      ra_plant_lines > /dev/null || { echo "a plant job holds its lock and is not a waiter that may be stopped (see --plan): $co is not moved"; return; }
    else
      ra_job_held "$job" && { echo "the $job job holds its lock: $co is not moved while it runs"; return; }
    fi
    [ ! -e "$(ra_job_runs "$job")" ] || [ -z "$(git -C "$WS/$co" diff --name-only "$head" "$to" | grep -vE "$RA_SAFE")" ] \
      || { echo "study $job has runs ($(ra_job_runs "$job")): $co is not moved under them"; return; }
  done <<< "$MOVES"
  ra_steps_why
  h=$(rec variantHash)
  [ -z "$h" ] || [ "$h" = "$OLD_HASH" ] || [ "$h" = "$NEW_HASH" ] || { echo "the frozen v5q arm is $h, neither the old ${OLD_HASH:0:12} nor the new ${NEW_HASH:0:12}"; return; }
  if [ "$h" = "$OLD_HASH" ]; then
    [ ! -e "$V5Q.old-${OLD_HASH:0:12}" ] && [ ! -e "$SPR.old-${OLD_HASH:0:12}" ] || { echo "$V5Q.old-${OLD_HASH:0:12} or $SPR.old-${OLD_HASH:0:12} exists already"; return; }
  fi
}

# ra_move: the fast-forwards, then the old arm and its skillprobe runs aside with their spend carried.
ra_move() {
  local co from to br job carried
  while read -r co from to br job; do
    [ "$(git -C "$WS/$co" rev-parse HEAD)" = "$to" ] && continue
    if ! git -C "$WS/$co" cat-file -e "$to^{commit}" 2> /dev/null; then
      git -C "$WS/$co" fetch -q origin "$br" || stop "could not get $br into $co; nothing started"
    fi
    git -C "$WS/$co" merge-base --is-ancestor HEAD "$to" || stop "${to:0:9} is not a fast-forward of $co; nothing started"
    [ "$job" != plant ] || ! ra_job_held plant || { ra_plant_lines > /dev/null || stop "a plant waiter changed since the checks; nothing moved"; ra_plant_stop; }
    from=$(git -C "$WS/$co" rev-parse HEAD)
    git -C "$WS/$co" merge --ff-only -q "$to" || stop "the fast-forward of $co failed; nothing started"
    ! ra_pins_job "$job" || [ "$(arm_pins_of "$co")" = "$NEW_HASH $NEW_HASH" ] || stop "$co moved to ${to:0:9} but pins arm '$(arm_pins_of "$co")', not ${NEW_HASH:0:12}; nothing started"
    say "$co: moved ${from:0:9} -> ${to:0:9} by fast-forward"
  done <<< "$MOVES"
  [ "$(rec variantHash)" = "$OLD_HASH" ] || return 0
  mv -- "$V5Q" "$V5Q.old-${OLD_HASH:0:12}" || stop "could not move $V5Q aside; nothing started"
  carried=0
  if [ -e "$SPR" ]; then
    mv -- "$SPR" "$SPR.old-${OLD_HASH:0:12}" || stop "could not move $SPR aside; nothing started"
    carried=$(node "$HERE/../prompt-fixes/study.js" spent "$SPR.old-${OLD_HASH:0:12}" | cut -d' ' -f1)
  fi
  mkdir -p "$SPR/carried-${OLD_HASH:0:12}"
  printf '{"at":"%s","kind":"run","unit":"credits","credits":%s,"charged":%s,"censored":false,"carried":true,"note":"skillprobe runs on arm %s, moved to %s; their spend still counts against the cap"}\n' \
    "$(date -u +%Y-%m-%dT%H:%M:%S.000Z)" "$carried" "$carried" "${OLD_HASH:0:12}" "$SPR.old-${OLD_HASH:0:12}" > "$SPR/carried-${OLD_HASH:0:12}/credit-ledger.jsonl"
  say "v5q: the old arm ${OLD_HASH:0:12} and its skillprobe runs moved aside (kept); $carried credits carried against skillprobe's 270"
}

# P4's Strands trial of 2026-12-03 23:12 is void (D-368): its one Bedrock call failed on a stale bench-strands key
# (UnrecognizedClientException), 0 plant calls, yet the old verdict printed PASS and P4 marked itself done. The restart moves
# P4's done, steps/strands.done and steps/read.done aside to .void-<stamp> (kept, never removed), logs why in P4's run.log and
# adds a VOID line of 0 to strands-usd: the USD 0.0073 bench reserved and charged for that call stays counted. wave1 stays
# done with its 40.8 credits, so P4 resumes at its Strands step only. It acts only while P4 holds no lock, is done, and its
# strands-usd's last line names this attempt with no VOID line yet, so it runs once.
P4_VOID=strands-attempt-20261203T231211.log
# ra_p4_void_due: true when P4's 23:12 trial is still to be voided.
ra_p4_void_due() {
  local p=$DBROOT/P4
  ! held "$p/wait.lock" && [ -e "$p/done" ] && [ -e "$p/steps/strands.done" ] && [ -s "$p/strands-usd" ] \
    && tail -n 1 "$p/strands-usd" | grep -qF " $P4_VOID NOT COUNTED" && ! grep -qF " $P4_VOID VOID" "$p/strands-usd"
}
# ra_p4_void: the move aside, the log line and the VOID ledger line.
ra_p4_void() {
  local p=$DBROOT/P4 stamp f
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  for f in 'done' steps/strands.done steps/read.done; do
    [ ! -e "$p/$f" ] || mv -- "$p/$f" "$p/$f.void-$stamp" || stop "could not move $p/$f aside; nothing started"
  done
  echo "0 $P4_VOID VOID: errored on a stale bench-strands key (UnrecognizedClientException), 0 plant calls; its USD 0.0073 stays counted as reserved (D-368)" >> "$p/strands-usd"
  echo "[$(date -u +%H:%M)] P4: void Strands trial $P4_VOID moved aside (done, steps/strands.done, steps/read.done -> .void-$stamp): it errored on a stale bench-strands key with 0 plant calls (D-368); wave1 stays done; the trial runs again" >> "$p/run.log"
  say "P4: void Strands trial $P4_VOID moved aside (.void-$stamp); P4 resumes at its Strands step"
}

# ra_start NAME CHECKOUT SCRIPT [ARGS]: the job's launcher, which detaches the job, in a clean environment.
ra_start() { db_clean_run KONDUCTOR_WS="$WS" KONDUCTOR_OPS="$WS/$2" bash "$WS/scripts/$3" ${4:-}; }

ra_plan() {
  local name co s kind why
  why=$(why_not)
  echo "restart all (free plan: nothing started)"
  local co from to br job left n at spent
  if ra_pending; then echo "  new arm: not rebuilt and agreed yet; the restart refuses until its hash and commits are set"; fi
  while read -r co from to br job; do
    at=$(git -C "$WS/$co" rev-parse HEAD 2> /dev/null)
    if [ "$at" = "$to" ]; then echo "  $co: at ${to:0:9}"; else echo "  $co: would move ${at:0:9} -> ${to:0:9} by fast-forward"; fi
  done <<< "$MOVES"
  if ra_plant_switch; then echo "  plant waiters (worktrees/plant-runs moves, so each is stopped first, then started again in order):"; ra_plant_lines; fi
  spent=$(node "$HERE/../prompt-fixes/study.js" spent "$SPR" 2> /dev/null | cut -d' ' -f1); spent=${spent:-0}
  left=$(node -p "Math.round((270 - $spent) * 100) / 100")
  if [ "$(rec variantHash)" = "$OLD_HASH" ]; then
    echo "  v5q: the old frozen arm ${OLD_HASH:0:12} ($V5Q) and the skillprobe runs made on it ($SPR: $(find "$SPR" -name 'r*.done' 2> /dev/null | wc -l) runs done, $spent credits) move aside, kept as a record, not deleted"
    echo "  skillprobe: starts fresh on the new arm (all 18 runs); the $spent credits spent so far stay counted against its approved 270, so $left are left, at 30 a run: $(node -p "Math.max(0, Math.floor($left / 30))") runs are sure to start, the rest only while earlier runs cost less; no spend past 270"
  else
    echo "  v5q: the frozen arm $(rec variantHash | cut -c1-12) stays (its runs are kept; the queue skips a done v5q step)"
    echo "  skillprobe: resumes on the frozen arm: $(find "$SPR" -name 'r*.done' 2> /dev/null | wc -l) of 18 runs done, $(node "$HERE/../prompt-fixes/study.js" spent "$SPR" 2> /dev/null | cut -d' ' -f1) of 270 credits spent; a run starts only while its worst case fits, else the step ends partial (exit 4) and the queue goes on"
  fi
  n=$(ra_steps_of worktrees/v5p4 "$NEW_Q")
  echo "  queue steps: ${n:-unknown} at ${NEW_Q:0:9}; the waiters wait for: $(for co in worktrees/v5p4 worktrees/refs-split worktrees/study-t-ready worktrees/debt-batches worktrees/plant-runs; do at=$(awk -v c="$co" '$1 == c { print $3 }' <<< "$MOVES"); printf '%s %s; ' "${co#worktrees/}" "$(ra_waits_of "$co" "${at:-HEAD}" | sed 's/^queue: all \([0-9]*\) steps done$/\1/' | paste -sd/ -)"; done)"
  if ra_p4_void_due; then
    echo "  P4: the Strands trial $P4_VOID is void (errored on a stale bench-strands key, 0 plant calls): done, steps/strands.done and steps/read.done would move to .void-<stamp> (kept), strands-usd gets a VOID line of 0 (its USD 0.0073 stays counted as reserved)"
  fi
  while read -r name co s kind args; do
    if [ "$name" = P4 ] && ra_p4_void_due; then echo "  P4: would resume at its Strands step (wave1 stays done): KONDUCTOR_OPS=$WS/$co bash $WS/scripts/$s${args:+ $args}"; continue; fi
    case "$(job_state "$name" "$kind")" in
      running) if [ "$co" = worktrees/plant-runs ] && ra_plant_switch; then echo "  $name: waiting: would be stopped, then start: KONDUCTOR_OPS=$WS/$co bash $WS/scripts/$s${args:+ $args}"; else echo "  $name: running or waiting: skipped"; fi ;;
      done) echo "  $name: done: skipped" ;;
      *) echo "  $name: would start: KONDUCTOR_OPS=$WS/$co bash $WS/scripts/$s${args:+ $args}" ;;
    esac
  done <<< "$JOBS"
  if [ -z "$why" ]; then echo "check: no paid step runs, PATH, checkouts at their pins and clean, launchers: ok"; else echo "check: $why (the restart would stop)"; fi
}

# ra_switch_kp PLAN: moves the waiting KP batch to the new order (Fable, 2026-12-02). KP waited on P7, which nothing starts, so the
# owner stops it and starts it again from a worktrees/ops at the commit this script runs from (RA_KP_TO). Every check comes first and
# is printed; PLAN=1 stops after them (nothing killed, moved or started). Checks: exactly one process runs the KP script of
# worktrees/ops (Fable, 2026-12-02; its pid and command line are printed), the KP log's last line is still the waiting line;
# its work folder is empty (nothing spent); worktrees/ops is clean, behind the target by fast-forward and used by no other process.
# Then: stop it and its sleeping child, confirm wait.lock is free, fast-forward, start it through its launcher. It never touches a
# KP that has begun a step.
ra_switch_kp() {
  local plan=$1 ops="$WS/worktrees/ops" log="$DBROOT/KP/run.log" lock="$DBROOT/KP/wait.lock" work="${RA_KP_WORK:-/var/tmp/konductor-skill-kp}"
  local to="${RA_KP_TO:-$(git -C "$HERE" rev-parse HEAD 2> /dev/null)}" at pids pid last other n bad=0 s args
  [ -n "$WS" ] || stop "set KONDUCTOR_WS to the owner workspace (the launcher sets it)"
  [ -d "$ops" ] || stop "no checkout at $ops"
  at=$(git -C "$ops" rev-parse HEAD 2> /dev/null)
  pids=$(pgrep -f "$ops/bench/ops/workspace/run-skill-keep-prune.sh stages" | grep -vxF -e "$$" -e "$PPID" | sort -u)
  n=$(grep -c . <<< "$pids")
  if [ "$n" = 1 ]; then
    echo "  KP: exactly one process matches: pid $pids: $(tr '\0' ' ' < "/proc/$pids/cmdline" 2> /dev/null | sed 's/ $//')"
    echo "  KP: pid $pids would be stopped (with its sleeping child)"
    last=$(grep -v '^[[:space:]]*$' "$log" 2> /dev/null | tail -n 1)
    if [[ "$last" == *"waiting ("* ]]; then echo "  KP log: the last line is the waiting line: ok"
    else echo "  KP log: the last line is not the waiting line ($last): KP has begun a step; nothing is stopped"; bad=1; fi
  else
    echo "  KP: $n processes match, not exactly one: nothing is stopped$(for pid in $pids; do printf ' (pid %s)' "$pid"; done)"; bad=1
  fi
  if [ -z "$(find "$work" -mindepth 1 -print -quit 2> /dev/null)" ]; then echo "  KP work folder $work is empty (nothing spent): ok"
  else echo "  KP work folder $work is not empty: KP has spent or written; nothing is stopped"; bad=1; fi
  if [ -n "$(git -C "$ops" status --porcelain 2> /dev/null)" ]; then echo "  worktrees/ops has local changes"; bad=1; fi
  if [ "$at" = "$to" ]; then echo "  worktrees/ops: at ${to:0:9}"
  elif git -C "$ops" cat-file -e "$to^{commit}" 2> /dev/null && git -C "$ops" merge-base --is-ancestor "$at" "$to"; then echo "  worktrees/ops: would move ${at:0:9} -> ${to:0:9} by fast-forward"
  else echo "  ${to:0:9} is not ahead of worktrees/ops at ${at:0:9} (no fast-forward)"; bad=1; fi
  other=$(pgrep -f "$ops/" | grep -vxF -e "$$" -e "$PPID" | grep -vxF -e "${pids:-0}" | head -n 1)
  [ -z "$other" ] || { echo "  another process runs from worktrees/ops (pid $other: $(ps -o args= -p "$other" | cut -c1-80))"; bad=1; }
  s=$(awk '$1 == "KP" { print $3 }' <<< "$JOBS"); args=$(awk '$1 == "KP" { print $5 }' <<< "$JOBS")
  [ -x "$WS/scripts/$s" ] || { echo "  no launcher $WS/scripts/$s"; bad=1; }
  echo "  KP: would start: KONDUCTOR_OPS=$ops bash $WS/scripts/$s $args"
  [ "$bad" = 0 ] || { echo "check: the switch would stop; nothing killed, moved or started"; return 1; }
  [ "$plan" = 1 ] && { echo "check: every check ok (plan only: nothing killed, moved or started)"; return 0; }
  for pid in $pids; do
    pkill -TERM -P "$pid" 2> /dev/null; kill -TERM "$pid" 2> /dev/null
  done
  n=0
  while held "$lock"; do
    [ "$n" -lt 20 ] || stop "KP's wait.lock is still held 20 s after the stop ($lock); nothing moved or started"
    sleep 1; n=$((n + 1))
  done
  say "KP: stopped; wait.lock is free"
  if [ "$at" != "$to" ]; then
    git -C "$ops" merge --ff-only -q "$to" || stop "the fast-forward of worktrees/ops failed; KP is stopped and not started again"
    say "worktrees/ops: moved ${at:0:9} -> ${to:0:9} by fast-forward"
  fi
  mkdir -p "$DB"
  say "KP: start (worktrees/ops)"
  ra_start KP worktrees/ops "$s" "$args" < /dev/null | sed 's/^/    /' || stop "KP's launcher failed; it is stopped and not started again"
  say "switch done: KP waits for the order in batches.json"
}

ra_restart() {
  local name co s kind args why n
  why=$(why_not); [ -z "$why" ] || stop "$why; nothing started"
  mkdir -p "$DB"
  ra_move
  if ra_p4_void_due; then ra_p4_void; fi
  while read -r name co s kind args; do
    case "$(job_state "$name" "$kind")" in
      running) say "$name: running or waiting: skipped"; continue ;;
      done) say "$name: done: skipped"; continue ;;
    esac
    say "$name: start ($co)"
    ra_start "$name" "$co" "$s" "$args" < /dev/null | sed 's/^/    /' || stop "$name: its launcher failed; the jobs after it were not started"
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

case "$#:${1:-}:${2:-}" in
  0::) ra_restart ;;
  1:--plan:) ra_plan ;;
  1:--switch-kp:) ra_switch_kp 0 ;;
  2:--switch-kp:--plan) ra_switch_kp 1 ;;
  *) echo "usage: bash $0 [--plan | --switch-kp [--plan]]  (it has no cap: each job keeps its own)"; exit 64 ;;
esac
