#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-pack-rejudge.sh: the blind quality-pack rejudge on the fixed pack (DEBT D-329 to D-331, reports/quality-pack-fixes-2026-11-30.md).
# Owner terminal only; the owner approves the cap before the paid step.
#
#   bash run-pack-rejudge.sh --plan        free: the runs, the live judge calls (bench judge --plan), the estimate from the last
#                                          pass's ledgers, the cue check and the checks; no write
#   bash run-pack-rejudge.sh               PAID (USD, hard cap PACK_CAP 4): detaches (setsid nohup) and logs to $LOG
#   bash run-pack-rejudge.sh --foreground  the paid step in this terminal
#
# It copies each run of the blind v4 rejudge ($SRC, only read) into $OUT without judgments*.json and judge/raw, and judges the
# copy with the panel on pack revision PACK_REV. R must be a clean checkout whose quality pack hashes to PACK_REV (the pin), so
# the records name the revision the owner approved. Before each run the USD spent since the first start plus PACK_RESERVE must
# stay within PACK_CAP; bench judge gets the rest as its own --budget-usd. A rerun resumes (a judged run has an .judged mark).
# The step holds OWN_LOCK, the lock of the prompt-fix study steps, and refuses at once while another step holds it.
# Test overrides: S, R, BENCH_JS, HOST_CHECK=0, GIT_CHECK=0, OWN_LOCK, PACK_REV, PACK_CAP.
set -u -o pipefail

# A test override needs a test OWN_LOCK, so a stub run never takes the owner's real study lock (DEBT D-332).
REAL_LOCK=/var/tmp/konductor-prompt-fix.lock
if [ -z "${OWN_LOCK:-}" ] || [ "$OWN_LOCK" = "$REAL_LOCK" ]; then
  for v in S R BENCH_JS; do
    if [ -n "${!v:-}" ]; then echo "refusing: $v is set (a test override) but OWN_LOCK is not a test lock; set OWN_LOCK too (D-332)" >&2; exit 2; fi
  done
  if [ "${HOST_CHECK:-1}" = 0 ] || [ "${GIT_CHECK:-1}" = 0 ]; then echo "refusing: HOST_CHECK=0 or GIT_CHECK=0 (a test override) without a test OWN_LOCK (D-332)" >&2; exit 2; fi
fi

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
R=${R:-$(cd "$HERE/../../.." && pwd -P)}
S=${S:-/var/tmp/konductor-prompt-fix-v4}
SRC=$S/followup/blind/runs
PACK_REV=${PACK_REV:-92bb30cda39a}
OUT=$S/followup/pack-$PACK_REV/runs
LOG=$S/followup/pack-$PACK_REV.log
BENCH_JS=${BENCH_JS:-$R/bench/runner/bench.js}
SPENT_JS=$R/bench/ops/prompt-fixes/rejudge.js
EST_JS=$R/bench/ops/pack-rescore/estimate.js
PANEL=gpt-5.6-luna,deepseek-3.2,qwen3-coder-next
PROFILE=${AWS_PROFILE_NAME:-default}
PACK_CAP=${PACK_CAP:-4}
PACK_RESERVE=${PACK_RESERVE:-0.20}
OWN_LOCK=${OWN_LOCK:-$REAL_LOCK}
HOST_CHECK=${HOST_CHECK:-1}; GIT_CHECK=${GIT_CHECK:-1}
TASKS_C=$S/tasks-c/tasks

. "$HERE/../lib.sh"
say() { if [ "${PR_CHILD:-0}" = 1 ]; then echo "[$(date -u +%H:%M)] $*"; else echo "[$(date -u +%H:%M)] $*" | tee -a "$LOG"; fi; }
calc() { node -p "Math.round(($1) * 10000) / 10000"; }
lock_free() { [ ! -e "$OWN_LOCK" ] || (exec 8> "$OWN_LOCK" && flock -n 8); }
LOCK_MSG="another prompt-fix step holds $OWN_LOCK; nothing started. Wait for it to end, then rerun"

# runs: every run of the blind rejudge, BATCH/TASK/ARM/rN, one per line.
runs() { find "$SRC" -mindepth 4 -maxdepth 4 -type d -name 'r[0-9]*' 2> /dev/null | sed "s#^$SRC/##" | sort; }
extra_of() { node -p "require('$R/bench/suites/pack.json').extraTasks.map((d) => '$R/bench/' + d).concat(['$TASKS_C']).join(',')"; }
pack_rev() { (cd "$R/bench" && node -p "require('./judge/pack/load.js').loadPack('quality').revision"); }
since() { local f=$S/followup/pack-$PACK_REV.started-at; [ -s "$f" ] || date -u +%Y-%m-%dT%H:%M:%S.000Z > "$f"; cat "$f"; }

checks() {
  [ "$(pack_rev)" = "$PACK_REV" ] || stop "the pack in $R hashes to $(pack_rev), not the pinned $PACK_REV"
  [ "$GIT_CHECK" = 0 ] || [ -z "$(git -C "$R" status --porcelain)" ] || stop "$R has local changes: use a clean checkout"
  [ "$HOST_CHECK" = 0 ] || aws sts get-caller-identity --profile "$PROFILE" > /dev/null 2>&1 || stop "AWS profile $PROFILE is missing or expired; refresh it and rerun"
}

judge_args() { echo --judges "$PANEL" --judge-backend opencode --aws-export-profile "$PROFILE" --extra-tasks "$(extra_of)" --criteria-pack quality --concurrency 1; }

plan() {
  local rel out l live=0 cued= n=0
  mapfile -t RUNS < <(runs)
  echo "pack rejudge (free plan: bench judge --plan on each blind run, read only; nothing written)"
  echo "runs: ${#RUNS[@]} under $SRC; panel $PANEL; pack $PACK_REV; output $OUT"
  for rel in "${RUNS[@]}"; do
    out=$(node "$BENCH_JS" judge --run "$SRC/$rel" $(judge_args) --plan 2>&1) || stop "plan failed on $rel: $(echo "$out" | tail -1)"
    echo "$out" | grep -q "revision $PACK_REV" || stop "bench judge --plan on $rel does not use pack $PACK_REV"
    l=$(echo "$out" | sed -n 's/.*live calls: \([0-9]*\).*/\1/p' | tail -1)
    live=$((live + ${l:-0}))
    echo "$out" | grep -q '^arm cues: none' || cued="$cued $rel"
    n=$((n + 1))
  done
  echo "judge calls: $live ($n runs x 3 judges, runs with nothing to ask left out)"
  echo "estimate: $(node "$EST_JS" "$SRC" "$live") (USD, from the blind pass's own ledgers)"
  echo "cap: USD $PACK_CAP (hard), reserve USD $PACK_RESERVE before each run (3 calls and their retries at the dearest past call)"
  if [ -z "$cued" ]; then echo "check: arm cues in the bundles: none"; else echo "check: arm cues: STILL PRESENT in${cued} (a paid start would stop)"; fi
  if [ "$(pack_rev)" = "$PACK_REV" ]; then echo "check: pack in R hashes to the pinned $PACK_REV: yes"; else echo "check: pack in R hashes to $(pack_rev), not $PACK_REV (a paid start would stop)"; fi
  if [ "$GIT_CHECK" = 0 ] || [ -z "$(git -C "$R" status --porcelain)" ]; then echo "check: clean checkout: yes"; else echo "check: clean checkout: NO"; fi
  if lock_free; then echo "check: $OWN_LOCK: free"; else echo "check: $OWN_LOCK: HELD by another prompt-fix step (a paid start would refuse)"; fi
  [ "$HOST_CHECK" = 0 ] && return 0
  if aws sts get-caller-identity --profile "$PROFILE" > /dev/null 2>&1; then echo "check: AWS profile $PROFILE: ok"; else echo "check: AWS profile $PROFILE: NO (refresh it)"; fi
}

copy_run() {
  local src=$SRC/$1 dst=$OUT/$1
  [ -d "$dst" ] && return 0
  mkdir -p "$(dirname "$dst")" "$dst.part"
  tar -C "$src" -cf - --exclude=./judge/raw --exclude=./judgments.json --exclude=./judgments-quality.json . | tar -C "$dst.part" -xf - || stop "copy of $src failed"
  mv "$dst.part" "$dst"
}

judge_one() {
  local U=$OUT/$1 spent left rc=0
  [ -e "$U.judged" ] && return 0
  spent=$(node "$SPENT_JS" spent "$OUT" "$(since)")
  left=$(calc "$PACK_CAP - $spent - $PACK_RESERVE")
  node -e "process.exit($left > 0 ? 0 : 1)" || stop "cap: USD $spent spent of $PACK_CAP, and one more run may cost up to $PACK_RESERVE; nothing more started"
  say "judge $1: USD $spent of $PACK_CAP"
  nice -n 10 node "$BENCH_JS" judge --run "$U" $(judge_args) --budget-usd "$left" >> "$U.judge-quality.log" 2>&1 || rc=$?
  [ "$rc" = 0 ] || stop "judge exit $rc on $1 (see $U.judge-quality.log); rerun to resume"
  touch "$U.judged"
}

paid() {
  local rel runs_csv
  checks
  mapfile -t RUNS < <(runs)
  [ "${#RUNS[@]}" -gt 0 ] || stop "no blind run under $SRC"
  say "pack rejudge: ${#RUNS[@]} runs, pack $PACK_REV, panel $PANEL, cap USD $PACK_CAP"
  for rel in "${RUNS[@]}"; do copy_run "$rel"; judge_one "$rel"; done
  say "judged ${#RUNS[@]} runs: USD $(node "$SPENT_JS" spent "$OUT" "$(since)") of $PACK_CAP"
  runs_csv=$(printf "$OUT/%s\n" "${RUNS[@]}" | paste -sd, -)
  node "$BENCH_JS" report --run "$runs_csv" --baseline vanilla --extra-tasks "$(extra_of)" --criteria-pack quality --out "$OUT/../report" > "$OUT/../report.log" 2>&1 || stop "report failed (see $OUT/../report.log)"
  say "report: $OUT/../report/report.md"
}

MODE=paid
case "${1:-}" in --plan) MODE=plan ;; --foreground) MODE=fg ;; "") ;; *) echo "usage: bash $0 [--plan | --foreground]"; exit 64 ;; esac
[ -d "$SRC" ] || stop "no blind runs at $SRC"
case "$MODE" in
  plan) plan ;;
  fg) mkdir -p "$OUT"; exec 9> "$OWN_LOCK"; flock -n 9 || stop "$LOCK_MSG"; paid ;;
  paid)
    lock_free || stop "$LOCK_MSG"
    checks
    mkdir -p "$OUT"
    PR_CHILD=1 setsid nohup bash "$0" --foreground >> "$LOG" 2>&1 < /dev/null &
    echo "pack rejudge started (pid $!). Watch: tail -f $LOG" ;;
esac
