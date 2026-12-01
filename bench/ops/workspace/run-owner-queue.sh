#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-owner-queue.sh: one owner command that waits for the study chain (run-study-rest.sh), then runs every paid step the
# owner approved on 2026-11-30, one at a time, each through its own script, its own lock and its own approved cap.
#
#   bash run-owner-queue.sh --plan         free: the order, the caps, what is done and the checks; writes nothing, runs nothing
#   bash run-owner-queue.sh                PAID: detaches (setsid nohup), so it outlives the terminal; watch $QLOG
#   bash run-owner-queue.sh --foreground   the same in this terminal
#
# There is no cap flag: the caps below are the approved ones and each step gets them in a clean environment (env -i), so a
# cap or test override exported in the owner's shell never reaches a step. The steps, in order:
#   2 explain probe  USD 1      run-explain-probe.sh                             judge (AWS)
#   3 pairwise       USD 5      run-v4-followups.sh pairwise --foreground        judge (AWS)
#   4 l1probe        5 credits  run-v4-followups.sh l1probe --foreground         Kiro
#   5 skillprobe     270        run-v4-followups.sh skillprobe --foreground      Kiro (hard limit 30 a run: owner 2026-12-01, was 15)
#   6 planonly       30         run-v4-followups.sh planonly --foreground        Kiro (hard limit 10 a run)
#   7 v5q            1200 + USD 10 judges   run-v4-followups.sh v5q --foreground  Kiro, then judge (AWS)
#   8 carddemo       400        run-v4-followups.sh carddemo --foreground        Kiro (run limit 270)
#   9 D-334 recheck  90 counted run-debt-d334-recheck.sh --plan, then --go --cap 90   Kiro, non-Claude
# The pack rejudge left this list (Fable's N5, 2026-12-01): its old e1daa0ab7c06 step is done, and the rejudge on 7a4704facfda
# is two owner steps, run-pack-rejudge.sh A and B, started by hand after the panel is chosen, not by a queue.
# The judge-only steps go first: they are short and need the AWS sign-in, which is freshest then. The four v5q-arm steps run
# smallest first, so a broken arm costs at most the l1probe's 5 credits. carddemo uses the frozen v4 arm and its signed key.
# D-334 goes last: its engine refuses while any other paid job runs or the load is 4 or more.
#
# Before anything: the pinned kiro-cli 3.7.0 (sha256 checked), R must be worktrees/v5p4 and clean. Then it waits while the
# study chain holds $REST_LOCK, checking every 5 minutes. Then, while a v5q-arm step is not done, it runs the free
# `run-v4-followups.sh v5q --plan`, which builds and freezes the shared v5q arm, and stops unless the frozen arm is
# $ARM_HASH. Before each judge step it checks the AWS profile and stops cleanly when it is expired (no retry). Before D-334 it
# waits for a load under 4 (every 5 minutes, at most LOAD_WAIT_MAX checks). The first failed step stops the queue. A step
# whose done mark ($QDIR/<step>.done) exists is skipped, so after a stop, fix the cause and start the queue again.
# Log: one line per event in $QLOG; at the end $QDIR/summary.txt has one line per step (ok, done (partial: ...), FAILED, not run).
# A step that stops at its own cap with runs left exits 4 with a PARTIAL line: the queue marks it done (partial), keeps that line
# in the step's done mark and goes on to the next step; any other non-zero exit is a failure and stops the queue.
# While run-judge-steps-early.sh holds $EARLY_LOCK (it runs the judge-only steps beside the study chain), a step waits for it, then
# reads its done mark again, so a chain that ends mid-step never starts that step twice.
# Test overrides (each needs a test QUEUE_LOCK): R, S, QDIR, QLOG, REST_LOCK, POLL_S, KBIN, KBIN_SHA, LOAD_FILE, LOAD_WAIT_MAX, EARLY_LOCK.
set -u -o pipefail

REAL_QUEUE_LOCK=/var/tmp/konductor-owner-queue.lock
if [ -z "${QUEUE_LOCK:-}" ] || [ "$QUEUE_LOCK" = "$REAL_QUEUE_LOCK" ]; then
  for v in R S QDIR QLOG REST_LOCK POLL_S KBIN KBIN_SHA LOAD_FILE LOAD_WAIT_MAX EARLY_LOCK; do
    if [ -n "${!v:-}" ]; then echo "refusing: $v is set (a test override) but QUEUE_LOCK is not a test lock" >&2; exit 2; fi
  done
fi
# The owner workspace (the folder that holds worktrees/) comes from KONDUCTOR_WS; no host path is committed (DEBT D-343).
[ -n "${KONDUCTOR_WS:-}" ] || { echo "STOP: set KONDUCTOR_WS to the owner workspace (the folder that holds worktrees/), then run this again" >&2; exit 2; }
WS=$KONDUCTOR_WS

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
. "$HERE/../lib.sh"
QUEUE_LOCK=${QUEUE_LOCK:-$REAL_QUEUE_LOCK}
TESTING=0; [ "$QUEUE_LOCK" = "$REAL_QUEUE_LOCK" ] || TESTING=1
R=${R:-$(cd "$HERE/../../.." && pwd -P)}
R_WANT=$WS/worktrees/v5p4
S=${S:-/var/tmp/konductor-prompt-fix-v4}
QDIR=${QDIR:-/var/tmp/konductor-owner-queue}
QLOG=${QLOG:-/var/tmp/konductor-owner-queue.log}
REST_LOCK=${REST_LOCK:-/var/tmp/konductor-prompt-fix-v4/rest.lock}
POLL_S=${POLL_S:-300}
KBIN=${KBIN:-/var/tmp/k2x2/bin/kiro-cli-3.7.0/kiro-cli}
KBIN_SHA=${KBIN_SHA:-0ce273779a370e22d5ea1809a373d320c64c00dba0409a0ed9e9def2ab587874}
LOAD_FILE=${LOAD_FILE:-/proc/loadavg}
LOAD_WAIT_MAX=${LOAD_WAIT_MAX:-24}
EARLY_LOCK=${EARLY_LOCK:-/var/tmp/konductor-judge-early.lock}
ARM_HASH=57e487c3199ad3fe0cd61337c1f8f6695682dc688e7de167b32b8bb9f938e420
PROFILE=default
W=$R/bench/ops/workspace
# The steps: NAME|KIND|CAP TEXT|ENV ASSIGNMENTS|SCRIPT ARGS. KIND judge checks AWS first; arm marks a v5q-arm step.
STEPS='explain probe|judge|USD 1|EXPLAIN_CAP=1.00|run-explain-probe.sh
pairwise|judge|USD 5|PAIR_CAP=5|run-v4-followups.sh pairwise --foreground
l1probe|arm|5 credits|L1_CAP=5|run-v4-followups.sh l1probe --foreground
skillprobe|arm|270 credits, 30 a run|SP_CAP=270 SP_LIMIT=30|run-v4-followups.sh skillprobe --foreground
planonly|arm|30 credits, 10 a run|PO_CAP=30 PO_LIMIT=10|run-v4-followups.sh planonly --foreground
v5q|arm-judge|1200 credits and USD 10 judges|V5Q_CAP=1200 V5Q_JUDGE_CAP=10 V5Q_LIMIT_VANILLA=30 V5Q_LIMIT_ADAPTIVE=80|run-v4-followups.sh v5q --foreground
carddemo|kiro|400 credits, 270 a run|CARD_CAP=400 CARD_RUN_LIMIT=270|run-v4-followups.sh carddemo --foreground
D-334 recheck|load|90 counted credits|-|run-debt-d334-recheck.sh --go --cap 90'

say() { echo "[$(date -u +%Y-%m-%dT%H:%M)] $*" >> "$QLOG"; }
stop() { say "STOP: $*"; echo "STOP: $*" >&2; exit 1; }
mark_of() { local name=$1; echo "$QDIR/$(echo "$name" | tr ' ' '-').done"; }

# step_env: a clean environment for a step: only what the owner's own shell login gives, the workspace, and the caps.
step_env() { echo "HOME=$HOME" "PATH=$PATH" "USER=${USER:-}" "LOGNAME=${LOGNAME:-}" "LANG=${LANG:-C.UTF-8}" "KONDUCTOR_WS=$WS"; }

pin_ok() { [ -f "$KBIN" ] && [ -x "$KBIN" ] && [ "$(sha256sum "$KBIN" | cut -d' ' -f1)" = "$KBIN_SHA" ]; }
aws_ok() { aws sts get-caller-identity --profile "$PROFILE" > /dev/null 2>&1; }
load_ok() { awk -v l="$(cut -d' ' -f1 "$LOAD_FILE")" 'BEGIN { exit !(l < 4) }'; }
chain_running() { [ -e "$REST_LOCK" ] && ! flock -n "$REST_LOCK" true 2> /dev/null; }
frozen_hash() { node -p "require('$S/followup/v5q/plan.json').variantHash" 2> /dev/null; }

# run_in_env ENV SCRIPT ARGS...: the script under bash in a clean environment plus ENV (space-separated assignments or -).
run_in_env() {
  local envs=$1 script=$2
  local -a E=()
  shift 2
  read -r -a E <<< "$(step_env)"
  [ "$envs" = - ] || read -r -a E <<< "${E[*]} $envs"
  env -i "${E[@]}" nice -n 10 bash "$W/$script" "$@"
}

summary() {
  local name kind cap envs cmd state
  mkdir -p "$QDIR"
  : > "$QDIR/summary.txt"
  while IFS='|' read -r name kind cap envs cmd; do
    state='not run'
    [ -e "$(mark_of "$name")" ] && state=ok
    [ -s "$(mark_of "$name")" ] && state="done (partial: $(cat "$(mark_of "$name")"))"
    [ "$name" = "${FAILED_STEP:-}" ] && state=FAILED
    echo "$state $name ($cap)" >> "$QDIR/summary.txt"
  done <<< "$STEPS"
  echo "${END_LINE:-queue: stopped}" >> "$QDIR/summary.txt"
}

preflight() {
  [ "$TESTING" = 1 ] || [ "$R" = "$(cd "$R_WANT" && pwd -P)" ] || stop "run the copy in $R_WANT (this one is in $R): bash $R_WANT/bench/ops/workspace/run-owner-queue.sh"
  pin_ok || stop "$KBIN is not the pinned kiro-cli 3.7.0 (sha256 ${KBIN_SHA:0:12}); nothing started"
  [ -z "$(git -C "$R" status --porcelain 2> /dev/null)" ] || stop "$R has local changes; the steps need a clean checkout; nothing started"
}

wait_chain() {
  if chain_running; then
    say "waiting for the study chain ($REST_LOCK held); checking every $POLL_S s"
    while chain_running; do sleep "$POLL_S"; done
    say "study chain ended; last line of its log: $(tail -1 "$S/rest.log" 2> /dev/null)"
  fi
}

# arm_check: while a v5q-arm step is not done, build and freeze the shared arm (free) and check its hash.
arm_check() {
  local name kind cap envs cmd todo=0 h
  while IFS='|' read -r name kind cap envs cmd; do
    case "$kind" in arm*) [ -e "$(mark_of "$name")" ] || todo=1 ;; esac
  done <<< "$STEPS"
  [ "$todo" = 1 ] || return 0
  run_in_env - run-v4-followups.sh v5q --plan >> "$QDIR/v5q-plan.log" 2>&1 || stop "the free v5q --plan failed (see $QDIR/v5q-plan.log)"
  h=$(frozen_hash)
  [ "$h" = "$ARM_HASH" ] || stop "the frozen v5q arm is ${h:-missing}, not ${ARM_HASH:0:12}; no v5q-arm step started (see $QDIR/v5q-plan.log)"
  say "v5q arm frozen and checked: ${ARM_HASH:0:12}"
}

# wait_load: D-334's engine refuses at a load of 4 or more; wait for a lower load, then go on or stop.
wait_load() {
  local n=0
  until load_ok; do
    n=$((n + 1))
    [ "$n" -le "$LOAD_WAIT_MAX" ] || stop "the load stayed at 4 or more for $LOAD_WAIT_MAX checks; D-334 not started"
    [ "$n" = 1 ] && say "D-334 recheck: waiting for a load under 4 (now $(cut -d' ' -f1 "$LOAD_FILE"))"
    sleep "$POLL_S"
  done
}

# run_step NAME KIND CAP ENVS CMD: skips a done step; checks what the kind needs; runs it; marks it done or stops the queue.
run_step() {
  local name=$1 kind=$2 cap=$3 envs=$4 cmd=$5 rc=0 out
  local -a A=()
  out=$QDIR/$(echo "$name" | tr ' ' '-').log
  if [ -e "$EARLY_LOCK" ] && ! flock -n "$EARLY_LOCK" true 2> /dev/null; then
    say "$name: waiting for the early judge steps ($EARLY_LOCK held)"
    while ! flock -n "$EARLY_LOCK" true 2> /dev/null; do sleep "$POLL_S"; done
  fi
  if [ -e "$(mark_of "$name")" ]; then say "$name: skipped (done)"; return 0; fi
  pin_ok || stop "$KBIN is not the pinned kiro-cli before $name; the queue stops"
  case "$kind" in
    judge|arm-judge) aws_ok || stop "AWS profile $PROFILE is expired or missing before $name; refresh it (keep-creds-fresh.sh or aws login), then start the queue again; done steps are skipped" ;;
    load) wait_load
      run_in_env - run-debt-d334-recheck.sh --plan >> "$out" 2>&1 || { FAILED_STEP=$name; say "$name ($cap): FAILED (its free --plan, exit $?)"; return 1; } ;;
  esac
  read -r -a A <<< "$cmd"
  # The total cap holds at the higher per-run limit, so not every skillprobe run may fit: log how many do (its free --plan).
  if [ "$name" = skillprobe ]; then say "skillprobe $(run_in_env "$envs" run-v4-followups.sh skillprobe --plan 2>&1 | grep -m1 '^fit:' || echo 'fit: unknown (its --plan printed no fit line)')"; fi
  say "$name ($cap): start"
  run_in_env "$envs" "${A[@]}" >> "$out" 2>&1 || rc=$?
  # A step that stopped at its own cap with runs left (exit 4 and a PARTIAL line) ended as planned: done (partial), and the
  # queue goes on. The cap is not raised; the done mark keeps the PARTIAL line, and the summary prints it.
  if [ "$rc" = 4 ]; then
    grep -o 'PARTIAL: .*' "$out" | tail -n 1 | sed 's/^PARTIAL: //' > "$(mark_of "$name")"
    [ -s "$(mark_of "$name")" ] || echo "stopped at its cap (exit 4) with no PARTIAL line; see $out" > "$(mark_of "$name")"
    say "$name ($cap): done (partial: $(cat "$(mark_of "$name")"))"
    return 0
  fi
  if [ "$rc" != 0 ]; then FAILED_STEP=$name; say "$name ($cap): FAILED (exit $rc); see $out"; return 1; fi
  touch "$(mark_of "$name")"
  say "$name ($cap): ok"
}

run_queue() {
  local name kind cap envs cmd
  exec 9> "$QUEUE_LOCK"
  flock -n 9 || { echo "another owner queue holds $QUEUE_LOCK; nothing started"; exit 1; }
  mkdir -p "$QDIR"
  trap summary EXIT
  say "queue: start (R $R at $(git -C "$R" rev-parse --short HEAD 2> /dev/null))"
  preflight
  wait_chain
  arm_check
  while IFS='|' read -r name kind cap envs cmd; do
    run_step "$name" "$kind" "$cap" "$envs" "$cmd" || exit 1
  done <<< "$STEPS"
  END_LINE=$(queue_done_line "$(printf '%s\n' "$STEPS" | grep -c .)")
  say "$END_LINE"
}

plan() {
  local name kind cap envs cmd i=0 state h
  echo "owner queue (free plan: nothing written, nothing run)"
  echo "waits for: the study chain ($REST_LOCK; $(if chain_running; then echo "HELD now"; else echo "free now"; fi)), checking every $POLL_S s"
  echo "then, one at a time, each with its approved cap and in a clean environment (no cap flag exists):"
  while IFS='|' read -r name kind cap envs cmd; do
    i=$((i + 1)); state=todo; [ -e "$(mark_of "$name")" ] && state=done
    echo "  $i. $name: $cap ($state) -- $cmd"
  done <<< "$STEPS"
  echo "v5q arm: must freeze as ${ARM_HASH:0:12} (now: $(frozen_hash || echo "not frozen yet; the queue freezes it"))"
  echo "stops: the first failed step; an expired AWS profile before a judge step; a wrong arm hash or kiro-cli sha; a load of 4 or more for $LOAD_WAIT_MAX checks before D-334"
  echo "log: $QLOG (one line per event); summary: $QDIR/summary.txt"
  if pin_ok; then echo "check: kiro-cli pin: ok"; else echo "check: kiro-cli pin: NO (the queue would stop)"; fi
  if [ -z "$(git -C "$R" status --porcelain 2> /dev/null)" ]; then echo "check: $R clean: yes"; else echo "check: $R clean: NO"; fi
  if aws_ok; then echo "check: AWS profile $PROFILE: ok"; else echo "check: AWS profile $PROFILE: expired or missing (the first judge step would stop)"; fi
}

MODE=paid
case "$#:${1:-}" in
  0:) ;;
  1:--plan) MODE=plan ;;
  1:--foreground) MODE=fg ;;
  *) echo "usage: bash $0 [--plan | --foreground]  (the caps are fixed; there is no cap flag)"; exit 64 ;;
esac
case "$MODE" in
  plan) plan ;;
  fg) run_queue ;;
  paid)
    if (exec 8> "$QUEUE_LOCK" && flock -n 8); then :; else echo "another owner queue holds $QUEUE_LOCK; nothing started"; exit 1; fi
    setsid nohup bash "$0" --foreground >> "$QDIR.out" 2>&1 < /dev/null &
    echo "owner queue started (pid $!). Watch: tail -f $QLOG" ;;
esac
