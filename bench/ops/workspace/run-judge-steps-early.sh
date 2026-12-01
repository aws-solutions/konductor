#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-judge-steps-early.sh: run the owner queue's two judge-only steps now, while the study chain (the Claude Code arms) still runs
# and the queue waits for it (reports/judge-steps-early-2026-11-30.md). Each step runs through its own script in this script's checkout
# (one that holds the commit the queue started at), with the cap the queue gives it, and leaves the queue's own done mark, so the queue
# skips it later.
#
#   bash run-judge-steps-early.sh --plan         free: the steps, the caps, the done marks and the checks; writes nothing, runs nothing
#   bash run-judge-steps-early.sh                PAID (USD, the two approved caps): detaches (setsid nohup); watch $EARLY_LOG
#   bash run-judge-steps-early.sh --foreground   the same in this terminal
#
# The pack rejudge left this list (Fable's N5, 2026-12-01): its old e1daa0ab7c06 step is done, and the rejudge on 7a4704facfda
# is two owner steps, run-pack-rejudge.sh A and B, started by hand after the panel is chosen, not by a queue.
#   2 explain probe  USD 1   run-explain-probe.sh
#   3 pairwise       USD 5   run-v4-followups.sh pairwise --foreground
#
# The steps make judge calls only (one local `opencode run` at a time, on Amazon Bedrock); no kiro-cli and no bench run. Each step takes
# the prompt-fix study lock itself, which neither the study chain nor the Claude Code kit uses. No cap flag: the caps are the queue's
# own (a test checks they are the same strings), in a clean environment (env -i), so an exported cap never reaches a step.
# Order: run it after the pass 7 restart. It refuses unless the running owner queue is the pass 7 one, the one that waits while this
# script's lock is held and then re-reads the done mark (its log's last `queue: start` names the head of R, and R's queue script has
# that wait), so a chain that ends mid-step never starts the same step twice. It refuses unless the study chain still holds $REST_LOCK
# (when the chain is over, the queue runs these steps itself) and the queue's log ends with its wait line (it has not started a step).
# Timing rule (the owner's, read strictly): every step runs at nice 19, and with JUDGE_LOAD_MAX=4 each of its judge calls waits to
# start while the host load is 4 or more (bench/runner/lib/load-gate.js); each pause is logged to $EARLY_LOG. Before each step: the chain still runs, and the AWS profile is
# fresh, else it stops cleanly (no retry). The first failed step stops it. A step whose done mark exists is skipped.
# Test overrides (each needs a test EARLY_LOCK): R, QDIR, QLOG, REST_LOCK, EARLY_LOG.
set -u -o pipefail

REAL_LOCK=/var/tmp/konductor-judge-early.lock
if [ -z "${EARLY_LOCK:-}" ] || [ "$EARLY_LOCK" = "$REAL_LOCK" ]; then
  for v in R QDIR QLOG REST_LOCK EARLY_LOG; do
    if [ -n "${!v:-}" ]; then echo "refusing: $v is set (a test override) but EARLY_LOCK is not a test lock" >&2; exit 2; fi
  done
fi
# The owner workspace (the folder that holds worktrees/) comes from KONDUCTOR_WS; no host path is committed (DEBT D-343).
[ -n "${KONDUCTOR_WS:-}" ] || { echo "STOP: set KONDUCTOR_WS to the owner workspace (the folder that holds worktrees/), then run this again" >&2; exit 2; }
WS=$KONDUCTOR_WS
EARLY_LOCK=${EARLY_LOCK:-$REAL_LOCK}
# The steps run from this script's own checkout, so a judge-side fix that came after the queue started is used (the arm is not
# involved: the two steps only judge). The queue's checkout, worktrees/v5p4, is never moved by this script.
R=${R:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd -P)}
QDIR=${QDIR:-/var/tmp/konductor-owner-queue}
QLOG=${QLOG:-/var/tmp/konductor-owner-queue.log}
REST_LOCK=${REST_LOCK:-/var/tmp/konductor-prompt-fix-v4/rest.lock}
EARLY_LOG=${EARLY_LOG:-/var/tmp/konductor-judge-early.log}
PROFILE=default
W=$R/bench/ops/workspace
# NAME|CAP TEXT|ENV|SCRIPT ARGS, as in run-owner-queue.sh STEPS (the done mark is the name with '-' for ' ').
STEPS='explain probe|USD 1|EXPLAIN_CAP=1.00|run-explain-probe.sh
pairwise|USD 5|PAIR_CAP=5|run-v4-followups.sh pairwise --foreground'

say() { echo "[$(date -u +%Y-%m-%dT%H:%M)] $*" >> "$EARLY_LOG"; }
stop() { say "STOP: $*"; echo "STOP: $*" >&2; exit 1; }
refuse() { echo "REFUSED: $*; nothing run"; exit 1; }
mark_of() { echo "$QDIR/$(echo "$1" | tr ' ' '-').done"; }
chain_running() { [ -e "$REST_LOCK" ] && ! flock -n "$REST_LOCK" true 2> /dev/null; }
queue_waiting() { [ ! -e "$QLOG" ] || tail -n 1 "$QLOG" | grep -q 'waiting for the study chain'; }
# queue_start_head: the head the running queue started at (its log's last `queue: start (R ... at <head>)`), or empty.
queue_start_head() { grep 'queue: start (R ' "$QLOG" 2> /dev/null | tail -n 1 | sed -n 's/.* at \([0-9a-f]*\))$/\1/p'; }
# queue_is_pass7: the running queue started at a commit R holds (R's head or before it), and the queue script of that very commit
# waits for this script's lock, so the running queue re-reads each done mark this script writes.
queue_is_pass7() {
  local h
  h=$(queue_start_head)
  [ -n "$h" ] && git -C "$R" merge-base --is-ancestor "$h" HEAD 2> /dev/null \
    && git -C "$R" show "$h:bench/ops/workspace/run-owner-queue.sh" 2> /dev/null | grep -q 'konductor-judge-early.lock'
}
# The same clean environment the steps get, so a stale AWS variable in the owner's shell neither passes nor fails this check.
aws_ok() { env -i HOME="$HOME" PATH="$PATH" aws sts get-caller-identity --profile "$PROFILE" > /dev/null 2>&1; }

run_step() {
  local name=$1 cap=$2 envs=$3 cmd=$4 rc=0 out
  local -a A=() E=()
  out=$QDIR/early-$(echo "$name" | tr ' ' '-').log
  if [ -e "$(mark_of "$name")" ]; then say "$name: skipped (done)"; return 0; fi
  chain_running || stop "the study chain ended before $name; the queue runs it now"
  aws_ok || stop "AWS profile $PROFILE is expired or missing before $name; refresh it (keep-creds-fresh.sh or aws login), then run this again; done steps are skipped"
  read -r -a A <<< "$cmd"
  read -r -a E <<< "HOME=$HOME PATH=$PATH USER=${USER:-} LOGNAME=${LOGNAME:-} LANG=${LANG:-C.UTF-8} KONDUCTOR_WS=$WS JUDGE_LOAD_MAX=4 JUDGE_PAUSE_LOG=$EARLY_LOG $envs"
  say "$name ($cap): start"
  env -i "${E[@]}" nice -n 19 bash "$W/${A[0]}" "${A[@]:1}" >> "$out" 2>&1 || rc=$?
  [ "$rc" = 0 ] || { say "$name ($cap): FAILED (exit $rc); see $out"; exit 1; }
  touch "$(mark_of "$name")"
  say "$name ($cap): ok"
}

checks() {
  chain_running || refuse "the study chain is not running ($REST_LOCK is free); the owner queue runs these steps itself"
  queue_waiting || refuse "the owner queue is not waiting (last log line: $(tail -n 1 "$QLOG")); it runs these steps itself"
  queue_is_pass7 || refuse "the running owner queue started at $(queue_start_head), which is not in $R ($(git -C "$R" rev-parse --short HEAD 2> /dev/null)) or has no early-lock wait; run the pass 7 restart (run-owner-restart.sh) first"
}

run_all() {
  local name cap envs cmd
  exec 9> "$EARLY_LOCK"
  flock -n 9 || refuse "another run of this script holds $EARLY_LOCK"
  checks
  mkdir -p "$QDIR"
  say "judge steps early: start (R $R at $(git -C "$R" rev-parse --short HEAD 2> /dev/null))"
  while IFS='|' read -r name cap envs cmd; do run_step "$name" "$cap" "$envs" "$cmd"; done <<< "$STEPS"
  say "all 2 judge steps done; the owner queue will skip them"
}

plan() {
  local name cap envs cmd
  echo "judge steps early (free plan: nothing written, nothing run)"
  echo "order: run this after the pass 7 restart (run-owner-restart.sh), never before: the queue must wait for this script's lock"
  if queue_is_pass7; then echo "owner queue: the pass 7 version (started at $(queue_start_head), waits for the early lock)"; else echo "owner queue: NOT the pass 7 version (started at $(queue_start_head)); it would refuse"; fi
  echo "timing: each step at nice 19; each judge call waits while the load is 4 or more, and every pause is logged to $EARLY_LOG"
  while IFS='|' read -r name cap envs cmd; do
    echo "  $name: $cap ($([ -e "$(mark_of "$name")" ] && echo done || echo todo)) -- $cmd in $W; done mark $(mark_of "$name")"
  done <<< "$STEPS"
  if chain_running; then echo "the study chain: running ($REST_LOCK held)"; else echo "the study chain: NOT running (it would refuse)"; fi
  if queue_waiting; then echo "owner queue: waiting (its log ends with its wait line)"; else echo "owner queue: NOT waiting (it would refuse)"; fi
  if aws_ok; then echo "check: AWS profile $PROFILE: ok"; else echo "check: AWS profile $PROFILE: expired or missing (it would stop before step 1)"; fi
}

case "$#:${1:-}" in
  1:--plan) plan ;;
  1:--foreground) run_all ;;
  0:)
    checks
    setsid nohup bash "$0" --foreground >> "$EARLY_LOG.out" 2>&1 < /dev/null &
    echo "judge steps early started (pid $!). Watch: tail -f $EARLY_LOG" ;;
  *) echo "usage: bash $0 [--plan | --foreground]  (the caps are fixed; there is no cap flag)"; exit 64 ;;
esac
