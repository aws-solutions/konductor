#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-rejudge-v4.sh: the paid re-judge of the prompt-fix v4 rubric pass (DEBT D-321; workspace
# reports/judge-read-failure-2026-11-30.md). In v4 only gpt-5.6-luna read the copy in the read view, so the rubric had
# one reading family. Owner approval 2026-11-30 ~11:45 UTC: a probe capped at USD 10, then the re-judge capped at USD 20.
#
#   bash run-rejudge-v4.sh --plan        free: the checks, the probe runs and judges, the caps; no model call, no write
#   bash run-rejudge-v4.sh               PAID: detaches itself (setsid nohup) and logs to $S/rejudge.log
#   bash run-rejudge-v4.sh --foreground  PAID, in this terminal
#
# 1. Checks: this script's own checkout R (not worktrees/ops, not worktrees/prompt-fix-v4) holds the judge fix
#    JUDGE_FIX (the 90% per-family rule) and is clean; AWS profile default works; user namespaces (the read view runs
#    under --isolate unshare); the bench's own opencode pin (1.19.5) resolves in CACHE; the v4 judge step of the
#    run-study-rest chain is not running (its rest.log, a run-prompt-fix-arms.sh judge process, its lock).
# 2. Probe: the 4 PROBE_RUNS (two small, two with long files), read view, judges PROBE_JUDGES, one bench judge call per
#    run, hard cap PROBE_CAP USD. Prints per judge: runs read in full, tool calls made, runs scored. Picks the two
#    non-gpt families that read at least 90% of the runs (4 of 4); with fewer than two it stops and step 3 never starts.
# 3. Re-judge: the v4 rubric pass on every finished v4 run (137) with gpt-5.6-luna and the two picked judges, hard cap
#    REJUDGE_CAP USD; gpt's answers come from the copied judge cache. Then the report, to $S/report-rejudge, and its
#    families row.
# Caps: before each run's judge call, spend since this script's first start plus RESERVE (the worst single call) must
# stay within the cap, and the bench gets --budget-usd of what is left minus RESERVE, so a call in flight past the
# bench's guard still ends under the cap. Probe RESERVE 1.10 (deepseek's v4 max was 1.05); re-judge RESERVE is the
# larger of 1.10 and 1.5 times the dearest probe call of the picked judges.
# Nothing under $S/runs or $S/report is written: each run is copied (without judge/raw and judgments.json) into
# $S/rejudge/probe/runs or $S/rejudge/runs, and judged there. Rerun to resume: copied and judged runs are skipped.
# Concurrency 1: the Claude Code arms of the chain may run beside it.
# Test overrides: S, BENCH_JS, HOST_CHECK=0 (no AWS, namespace or opencode check), GIT_CHECK=0, REST_LOG, OWN_LOCK,
# PROBE_RUNS, PROBE_CAP, REJUDGE_CAP, PROBE_RESERVE, CACHE.
set -u -o pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
R=$(cd "$HERE/../../.." && pwd -P)
WS=${KONDUCTOR_WS:-}
S=${S:-/var/tmp/konductor-prompt-fix-v4}
OLD=$S/runs
NEW=$S/rejudge
REPORT=$S/report-rejudge
LOG=$S/rejudge.log
BENCH_JS=${BENCH_JS:-$R/bench/runner/bench.js}
HELPER=$R/bench/ops/prompt-fixes/rejudge.js
CACHE=${CACHE:-/tmp/b-cache}
PROFILE=default
JUDGE_FIX=bdc201ab6
HOST_CHECK=${HOST_CHECK:-1}; GIT_CHECK=${GIT_CHECK:-1}
REST_LOG=${REST_LOG:-$S/rest.log}
OWN_LOCK=${OWN_LOCK:-/var/tmp/konductor-prompt-fix.lock}
GPT=gpt-5.6-luna
PROBE_JUDGES=qwen3-coder-next,deepseek-3.2,glm-5,minimax-m2.5
PROBE_RUNS=${PROBE_RUNS:-A/t1-bug-date-range/vanilla/r1 smoke8/t12-split-shared-file/vanilla/r1 C/cx-carddemo-batchday/konductor-adaptive/r1 B/t12-parallel-backlog/konductor-coordinator/r2}
# The owner's caps (2026-11-30); the test overrides shrink them, never the paid path.
PROBE_CAP=${PROBE_CAP:-10}
REJUDGE_CAP=${REJUDGE_CAP:-20}
PROBE_RESERVE=${PROBE_RESERVE:-1.10}
MODE=paid

. "$HERE/../lib.sh"
# The detached child's stdout is the log already; a foreground run also writes it.
say() { if [ "${REJ_CHILD:-0}" = 1 ]; then echo "[$(date -u +%H:%M)] $*"; else echo "[$(date -u +%H:%M)] $*" | tee -a "$LOG"; fi; }
stop() { say "STOP: $*"; exit 1; }

# calc EXPR: EXPR in node, rounded to 1/10000.
calc() { node -p "Math.round(($1) * 10000) / 10000"; }

# The time of the first paid start: copied ledgers keep the old pass's lines, and spend counts only lines after it.
since() {
  [ -s "$NEW/started-at" ] || { mkdir -p "$NEW"; date -u +%Y-%m-%dT%H:%M:%S.000Z > "$NEW/started-at"; }
  cat "$NEW/started-at"
}

# extra_of TASK: the --extra-tasks list the v4 judge step used for TASK.
extra_of() {
  if [ "$1" = cx-carddemo-batchday ]; then echo "$S/tasks-c/tasks"; return; fi
  node -p "require('$R/bench/suites/pack.json').extraTasks.map((d) => '$R/bench/' + d).join(',')"
}

# chain_idle: stops while the run-study-rest chain's judge step runs (its last judge line is a start).
chain_idle() {
  local last
  last=$(grep -E '\] judge: ' "$REST_LOG" 2>/dev/null | tail -1)
  case "$last" in *"judge: start"*) stop "the run-study-rest chain is mid-judge ($REST_LOG: $last); wait for its 'judge: ok'" ;; esac
  if [ "$HOST_CHECK" != 0 ] && ps -eo args= | grep -v grep | grep -q 'run-prompt-fix-arms.sh judge'; then
    stop "a run-prompt-fix-arms.sh judge process is running"
  fi
}

checks() {
  local real ws_ops ws_v4
  real=$(cd "$R" && pwd -P)
  if [ -n "$WS" ]; then
    ws_ops=$(cd "$WS/worktrees/ops" 2>/dev/null && pwd -P); ws_v4=$(cd "$WS/worktrees/prompt-fix-v4" 2>/dev/null && pwd -P)
    [ "$real" != "${ws_ops:-/nonexistent}" ] && [ "$real" != "${ws_v4:-/nonexistent}" ] || stop "$R is the ops or the frozen v4 checkout; run from its own worktree (worktrees/rejudge)"
  fi
  if [ "$GIT_CHECK" != 0 ]; then
    git -C "$R" merge-base --is-ancestor "$JUDGE_FIX" HEAD 2>/dev/null || stop "$R does not hold the judge fix $JUDGE_FIX"
    [ -z "$(git -C "$R" status --porcelain)" ] || stop "$R has local changes: use a clean checkout"
  fi
  say "judge code: $R at $( [ "$GIT_CHECK" = 0 ] && echo test || git -C "$R" rev-parse --short=9 HEAD ) (holds $JUDGE_FIX)"
  [ -d "$OLD" ] || stop "no v4 runs at $OLD"
  chain_idle
  [ "$HOST_CHECK" = 0 ] && return 0
  aws sts get-caller-identity --profile "$PROFILE" > /dev/null 2>&1 || stop "AWS profile $PROFILE is missing or expired; refresh it and rerun"
  unshare -Urm true 2> /dev/null || stop "user namespaces are blocked in this shell (the read view needs --isolate unshare)"
  node -e 'const h = require(process.argv[1]); const r = h.resolveOpencode({ cacheDir: process.argv[2] }); console.log(`opencode ${r.version} ${r.bin}`);' \
    "$R/bench/plugins/opencode/harness.js" "$CACHE" > /dev/null 2>&1 || stop "the bench's pinned opencode does not resolve in $CACHE"
  say "aws profile $PROFILE: ok; user namespaces: ok; opencode: the bench pin, in $CACHE"
}

# copy_run REL DEST_ROOT: the old run REL under DEST_ROOT, without its raw transcripts and judgments.json (the new pass
# writes its own), once. The judge cache comes along, so cached answers are reused.
copy_run() {
  local src=$OLD/$1 dst=$2/$1
  [ -d "$dst" ] && return 0
  [ -d "$src" ] || stop "no v4 run $src"
  mkdir -p "$(dirname "$dst")"
  mkdir -p "$dst.part"
  tar -C "$src" -cf - --exclude=./judge/raw --exclude=./judgments.json . | tar -C "$dst.part" -xf - || stop "copy of $src failed"
  mv "$dst.part" "$dst"
}

# judge_one DIR JUDGES CAP RESERVE ROOT: one bench judge call on DIR after the cap check; spend counts under ROOT.
judge_one() {
  local U=$1 judges=$2 cap=$3 reserve=$4 root=$5 task spent left rc=0
  [ -e "$U.judged" ] && return 0
  task=$(basename "$(dirname "$(dirname "$U")")")
  spent=$(node "$HELPER" spent "$root" "$(since)")
  left=$(calc "$cap - $spent - $reserve")
  node -e "process.exit($left > 0 ? 0 : 1)" || stop "cap: USD $spent spent of $cap, and one more call may cost up to $reserve; nothing more started"
  say "judge $U ($judges): USD $spent spent of $cap, bench budget $left"
  nice -n 10 node "$BENCH_JS" judge --run "$U" --judges "$judges" --judge-backend opencode --aws-export-profile "$PROFILE" \
    --extra-tasks "$(extra_of "$task")" --budget-usd "$left" --concurrency 1 --mode rubric --judge-view read --isolate unshare \
    --hide "$R" --cache "$CACHE" >> "$U.judge-rubric.log" 2>&1 || rc=$?
  [ "$rc" = 0 ] || stop "judge exit $rc on $U (see $U.judge-rubric.log); rerun to resume"
  touch "$U.judged"
}

probe() {
  local rel n=0 out rc=0
  for rel in $PROBE_RUNS; do
    copy_run "$rel" "$NEW/probe/runs"
    judge_one "$NEW/probe/runs/$rel" "$PROBE_JUDGES" "$PROBE_CAP" "$PROBE_RESERVE" "$NEW/probe/runs"
    n=$((n + 1))
  done
  say "probe spent USD $(node "$HELPER" spent "$NEW/probe/runs" "$(since)") of $PROBE_CAP"
  out=$(node "$HELPER" probe "$NEW/probe/runs" "$n") || rc=$?
  if [ "${REJ_CHILD:-0}" = 1 ]; then printf '%s\n' "$out"; else printf '%s\n' "$out" | tee -a "$LOG"; fi
  [ "$rc" = 0 ] || stop "the probe found fewer than 2 reading families; the re-judge does not start (no spend on step 3)"
  PICK=$(printf '%s\n' "$out" | sed -n 's/^PICK //p')
  say "picked: $PICK"
}

rejudge() {
  local U rel maxc reserve runs
  local -a dirs=()
  maxc=$(node "$HELPER" max-call "$NEW/probe/runs" "$(since)" "$PICK")
  reserve=$(calc "Math.max($PROBE_RESERVE, 1.5 * $maxc)")
  say "re-judge: $GPT,$PICK on the v4 runs, cap USD $REJUDGE_CAP, reserve $reserve a call"
  mapfile -t dirs < <(find "$OLD" -name 'r*.done' 2> /dev/null | sed 's/\.done$//' | sort)
  [ "${#dirs[@]}" -gt 0 ] || stop "no finished v4 run under $OLD"
  for U in "${dirs[@]}"; do
    rel=${U#"$OLD"/}
    copy_run "$rel" "$NEW/runs"
    judge_one "$NEW/runs/$rel" "$GPT,$PICK" "$REJUDGE_CAP" "$reserve" "$NEW/runs"
  done
  say "re-judged ${#dirs[@]} runs: USD $(node "$HELPER" spent "$NEW/runs" "$(since)") of $REJUDGE_CAP"
  runs=$(printf "$NEW/runs/%s\n" "${dirs[@]#"$OLD"/}" | paste -sd, -)
  node "$BENCH_JS" report --run "$runs" --baseline vanilla --extra-tasks "$(extra_of x),$S/tasks-c/tasks" --criteria-pack quality \
    --out "$REPORT" > "$NEW/report.log" 2>&1 || stop "report failed (see $NEW/report.log)"
  say "report: $REPORT/report.md"
  say "families row: $(grep -m1 'Judge families' "$REPORT/report.md" || echo 'not found')"
}

plan() {
  local n
  n=$(find "$OLD" -name 'r*.done' 2> /dev/null | wc -l)
  echo "re-judge of the prompt-fix v4 rubric pass (free plan: no model call, nothing written)"
  echo "judge code: $R; v4 runs: $OLD ($n finished); new output: $NEW; report: $REPORT; log: $LOG"
  echo "step 1 checks: judge fix $JUDGE_FIX in R, AWS profile $PROFILE, user namespaces, opencode pin in $CACHE, chain not mid-judge"
  echo "step 2 probe: judges $PROBE_JUDGES on $(echo $PROBE_RUNS | wc -w) runs ($(echo $PROBE_RUNS | tr ' ' ',')), read view, cap USD $PROBE_CAP, reserve $PROBE_RESERVE a call"
  echo "        worst case: 4 x 1.10 + 12 x 0.25 = USD 7.40; picks the 2 non-gpt families that read >= 90% of the runs, else stops"
  echo "step 3 re-judge: $GPT + the 2 picked on $n runs, read view, cap USD $REJUDGE_CAP, reserve max($PROBE_RESERVE, 1.5 x dearest probe call); then the report and its families row"
  echo "concurrency 1; old outputs ($OLD/*, $S/report) are never written"
  if [ "$GIT_CHECK" = 0 ] || git -C "$R" merge-base --is-ancestor "$JUDGE_FIX" HEAD 2> /dev/null; then echo "check: R holds $JUDGE_FIX: yes"
  else echo "check: R holds $JUDGE_FIX: NO (a paid start would stop)"; fi
  case "$(grep -E '\] judge: ' "$REST_LOG" 2>/dev/null | tail -1)" in *"judge: start"*) echo "check: chain mid-judge: YES (a paid start would stop)" ;; *) echo "check: chain mid-judge: no" ;; esac
  [ "$HOST_CHECK" = 0 ] && return 0
  if aws sts get-caller-identity --profile "$PROFILE" > /dev/null 2>&1; then echo "check: AWS profile $PROFILE: ok"; else echo "check: AWS profile $PROFILE: NO (refresh it)"; fi
  if unshare -Urm true 2> /dev/null; then echo "check: user namespaces: ok"; else echo "check: user namespaces: NO"; fi
  node -e 'const r = require(process.argv[1]).resolveOpencode({ cacheDir: process.argv[2] }); console.log(`check: opencode ${r.version} (the bench pin) at ${r.bin}`);' \
    "$R/bench/plugins/opencode/harness.js" "$CACHE" 2> /dev/null || echo "check: opencode pin: NO (does not resolve in $CACHE)"
}

main() {
  mkdir -p "$NEW"
  exec 9> "$OWN_LOCK"
  flock -n 9 || stop "another prompt-fix step holds $OWN_LOCK"
  checks
  if [ -s "$NEW/probe/picked" ]; then PICK=$(cat "$NEW/probe/picked"); say "probe done before: picked $PICK"
  else probe; printf '%s\n' "$PICK" > "$NEW/probe/picked"; fi
  rejudge
  say "all done"
}

for a in "$@"; do
  case "$a" in
    --plan) MODE=plan ;;
    --foreground) MODE=fg ;;
    *) echo "usage: bash $0 [--plan | --foreground]"; exit 64 ;;
  esac
done
case "$NEW/" in "$OLD"/*) echo "new output must not be under the old runs"; exit 1 ;; esac
[ "$REPORT" != "$S/report" ] || { echo "the new report must not replace $S/report"; exit 1; }
case "$MODE" in
  plan) plan ;;
  fg) mkdir -p "$S"; main ;;
  paid)
    mkdir -p "$S"
    REJ_CHILD=1 setsid nohup bash "$0" --foreground >> "$LOG" 2>&1 < /dev/null &
    echo "re-judge started (pid $!): probe (cap USD $PROBE_CAP), then re-judge (cap USD $REJUDGE_CAP). Watch: tail -f $LOG" ;;
esac
