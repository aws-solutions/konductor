#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-pack-rejudge.sh: the one blind quality-pack rejudge of study v4 and v5q on the frozen pack 7a4704facfda (Fable's AGREE
# FREEZE, 2026-12-01; owner approved a cap of about USD 4 to 10, top of the range). Owner terminal only.
#
#   bash run-pack-rejudge.sh --plan        free: the runs of both studies, the live judge calls, the estimate from the last blind
#                                          pass's ledgers, the panel state, the cue check and every check; no write
#   bash run-pack-rejudge.sh               PAID (USD, one hard cap of USD 10 for both studies together): detaches (setsid nohup),
#                                          logs to $LOG, waits holding no lock, then judges
#   bash run-pack-rejudge.sh --foreground  the same in this terminal
#
# The panel is CHOSEN LATER, by the panel test (Fable's step 4): the paid step waits until $PANEL_FILE exists and passes
# ops/pack-rescore/panel.js (three judges of three families, none Claude, on the pinned pack, written after its panel test),
# and until study v5q is over (its report exists). It stops at once on a refused reference read (REFUSED), a panel file
# that fails the check, a pack in R that does not hash to the pin, a dirty checkout or an expired AWS profile.
# Runs: every blind v4 run ($SRC_V4) and every finished v5q run ($SRC_V5Q, the never-judged probe task left out), each copied
# into $OUT/runs/<study>/... without judgments*.json or judge/raw and judged there; the sources are only read. Before each run
# the USD spent since the first start plus PACK_RESERVE must stay within the cap; bench judge gets the rest as --budget-usd.
# A rerun resumes (a judged run has a .judged mark). The judging holds OWN_LOCK, the lock of the prompt-fix study steps.
# One report per study ($OUT/report-v4, $OUT/report-v5q). The bundles are cue-checked by bench judge (arms stay blind); the
# rating-sheet key is never read here.
# Test overrides (each needs a test OWN_LOCK, D-332): S, R, BENCH_JS, HOST_CHECK=0, GIT_CHECK=0, PACK_REV, PACK_CAP, PANEL_FILE,
# POLL_S, QWAIT_MAX, REFS_REFUSED_FILE.
set -u -o pipefail

# A test override needs a test OWN_LOCK, so a stub run never takes the owner's real study lock (DEBT D-332).
REAL_LOCK=/var/tmp/konductor-prompt-fix.lock
if [ -z "${OWN_LOCK:-}" ] || [ "$OWN_LOCK" = "$REAL_LOCK" ]; then
  for v in S R BENCH_JS PACK_REV PACK_CAP PANEL_FILE POLL_S QWAIT_MAX REFS_REFUSED_FILE; do
    if [ -n "${!v:-}" ]; then echo "refusing: $v is set (a test override) but OWN_LOCK is not a test lock; set OWN_LOCK too (D-332)" >&2; exit 2; fi
  done
  if [ "${HOST_CHECK:-1}" = 0 ] || [ "${GIT_CHECK:-1}" = 0 ]; then echo "refusing: HOST_CHECK=0 or GIT_CHECK=0 (a test override) without a test OWN_LOCK (D-332)" >&2; exit 2; fi
fi

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
R=${R:-$(cd "$HERE/../../.." && pwd -P)}
S=${S:-/var/tmp/konductor-prompt-fix-v4}
PACK_REV=${PACK_REV:-7a4704facfda}
PACK_CAP=${PACK_CAP:-10}
PACK_RESERVE=0.20
SRC_V4=$S/followup/blind/runs
SRC_V5Q=$S/followup/v5q/runs
V5Q_DONE=$S/followup/v5q/report/report.md
V5Q_PROBE=probe-e2e-explicit-yes
OUT=$S/followup/pack-$PACK_REV
LOG=$S/followup/pack-$PACK_REV.log
PANEL_FILE=${PANEL_FILE:-$OUT/panel.json}
REFUSED=${REFS_REFUSED_FILE:-/var/tmp/konductor-refs-split/REFUSED}
BENCH_JS=${BENCH_JS:-$R/bench/runner/bench.js}
SPENT_JS=$R/bench/ops/prompt-fixes/rejudge.js
EST_JS=$R/bench/ops/pack-rescore/estimate.js
PANEL_JS=$R/bench/ops/pack-rescore/panel.js
# Used only to count the calls in --plan before the panel is chosen; never used to judge.
STAND_IN=gpt-5.6-luna,deepseek-3.2,qwen3-coder-next
PROFILE=${AWS_PROFILE_NAME:-default}
OWN_LOCK=${OWN_LOCK:-$REAL_LOCK}
HOST_CHECK=${HOST_CHECK:-1}; GIT_CHECK=${GIT_CHECK:-1}
POLL_S=${POLL_S:-300}; QWAIT_MAX=${QWAIT_MAX:-0}
TASKS_C=$S/tasks-c/tasks

. "$HERE/../lib.sh"
say() { if [ "${PR_CHILD:-0}" = 1 ] || [ ! -d "$(dirname "$LOG")" ]; then echo "[$(date -u +%H:%M)] $*"; else echo "[$(date -u +%H:%M)] $*" | tee -a "$LOG"; fi; }
calc() { node -p "Math.round(($1) * 10000) / 10000"; }
lock_free() { [ ! -e "$OWN_LOCK" ] || (exec 8> "$OWN_LOCK" && flock -n 8); }
LOCK_MSG="another prompt-fix step holds $OWN_LOCK; nothing started. Wait for it to end, then rerun"

# runs: v4/BATCH/TASK/ARM/rN and v5q/V5Q/TASK/ARM/rN, one per line (a v5q run only when it is done, never the probe task).
runs() {
  find "$SRC_V4" -mindepth 4 -maxdepth 4 -type d -name 'r[0-9]*' 2> /dev/null | sed "s#^$SRC_V4/#v4/#" | sort
  find "$SRC_V5Q" -mindepth 4 -maxdepth 4 -name 'r[0-9]*.done' 2> /dev/null | sed "s#^$SRC_V5Q/#v5q/#; s#\.done\$##" | grep -v "/$V5Q_PROBE/" | sort
}
src_of() { case "$1" in v4/*) echo "$SRC_V4/${1#v4/}" ;; v5q/*) echo "$SRC_V5Q/${1#v5q/}" ;; esac; }
extra_of() { pack_extra_tasks "$R" "$TASKS_C"; }
pack_rev() { quality_pack_rev "$R"; }
since() { local f=$OUT.started-at; [ -s "$f" ] || date -u +%Y-%m-%dT%H:%M:%S.000Z > "$f"; cat "$f"; }
panel_ok() { node "$PANEL_JS" check "$PANEL_FILE" "$PACK_REV" 2>&1; }

checks() {
  [ ! -e "$REFUSED" ] || stop "a refused reference read is recorded ($REFUSED); fix the install and remove that file by hand first. Nothing started"
  [ "$(pack_rev)" = "$PACK_REV" ] || stop "the pack in $R hashes to $(pack_rev), not the pinned $PACK_REV"
  [ "$GIT_CHECK" = 0 ] || [ -z "$(git -C "$R" status --porcelain)" ] || stop "$R has local changes: use a clean checkout"
  [ "$HOST_CHECK" = 0 ] || aws sts get-caller-identity --profile "$PROFILE" > /dev/null 2>&1 || stop "AWS profile $PROFILE is missing or expired; refresh it and rerun"
}

judge_args() { echo --judges "$1" --judge-backend opencode --aws-export-profile "$PROFILE" --extra-tasks "$(extra_of)" --criteria-pack quality --concurrency 1; }

plan() {
  local rel out l live=0 cued= n=0 panel judges
  mapfile -t RUNS < <(runs)
  if panel=$(panel_ok); then judges=$panel; echo "panel: $panel (from $PANEL_FILE)"; else judges=$STAND_IN; echo "panel: NOT CHOSEN YET ($PANEL_FILE: $panel); the calls below are counted with three stand-in judges; a paid start waits for the panel file"; fi
  echo "pack rejudge (free plan: bench judge --plan on each run, read only; nothing written)"
  echo "runs: $(printf '%s\n' "${RUNS[@]}" | grep -c '^v4/') v4 (under $SRC_V4), $(printf '%s\n' "${RUNS[@]}" | grep -c '^v5q/') v5q (finished, under $SRC_V5Q, probe left out); pack $PACK_REV; output $OUT/runs"
  [ -s "$V5Q_DONE" ] && echo "study v5q: over (report at $V5Q_DONE)" || echo "study v5q: NOT OVER (no $V5Q_DONE); a paid start waits for it"
  for rel in "${RUNS[@]}"; do
    out=$(node "$BENCH_JS" judge --run "$(src_of "$rel")" $(judge_args "$judges") --plan 2>&1) || stop "plan failed on $rel: $(echo "$out" | tail -1)"
    echo "$out" | grep -q "revision $PACK_REV" || stop "bench judge --plan on $rel does not use pack $PACK_REV"
    l=$(echo "$out" | sed -n 's/.*live calls: \([0-9]*\).*/\1/p' | tail -1)
    live=$((live + ${l:-0}))
    echo "$out" | grep -q '^arm cues: none' || cued="$cued $rel"
    n=$((n + 1))
  done
  echo "judge calls: $live ($n runs x 3 judges, runs with nothing to ask left out)"
  echo "estimate: $(node "$EST_JS" "$SRC_V4" "$live") (USD, from the last blind pass's own ledgers; the new panel's prices may differ)"
  echo "cap: USD $PACK_CAP for the whole rejudge, both studies together (fixed; no cap flag), reserve USD $PACK_RESERVE before each run"
  if [ -z "$cued" ]; then echo "check: arm cues in the bundles: none"; else echo "check: arm cues: STILL PRESENT in${cued} (a paid start would stop)"; fi
  if [ -e "$REFUSED" ]; then echo "check: $REFUSED: PRESENT (a start would stop)"; else echo "check: no refused read recorded: ok"; fi
  if [ "$(pack_rev)" = "$PACK_REV" ]; then echo "check: pack in R hashes to the pinned $PACK_REV: yes"; else echo "check: pack in R hashes to $(pack_rev), not $PACK_REV (a paid start would stop)"; fi
  if [ "$GIT_CHECK" = 0 ] || [ -z "$(git -C "$R" status --porcelain)" ]; then echo "check: clean checkout: yes"; else echo "check: clean checkout: NO"; fi
  if lock_free; then echo "check: $OWN_LOCK: free"; else echo "check: $OWN_LOCK: HELD by another prompt-fix step (the paid step stops if it is still held when the wait ends)"; fi
  [ "$HOST_CHECK" = 0 ] && return 0
  if aws sts get-caller-identity --profile "$PROFILE" > /dev/null 2>&1; then echo "check: AWS profile $PROFILE: ok"; else echo "check: AWS profile $PROFILE: NO (refresh it)"; fi
}

# wait_for_panel: holding no lock, until the panel file passes its check and study v5q is over; stops on a refused read or a bad panel.
wait_for_panel() {
  local n=0 why panel
  while true; do
    [ ! -e "$REFUSED" ] || stop "a refused reference read is recorded ($REFUSED); fix the install and remove that file by hand first. Nothing started"
    why=
    if [ ! -e "$PANEL_FILE" ]; then why="no panel file yet ($PANEL_FILE; the panel test chooses it)"
    elif ! panel=$(panel_ok); then stop "the panel file fails its check: $panel. Nothing started"
    fi
    [ -n "$why" ] || [ -s "$V5Q_DONE" ] || why="study v5q is not over (no $V5Q_DONE)"
    [ -z "$why" ] && return 0
    [ "$n" = 0 ] || [ $((n % 12)) = 0 ] && say "waiting: $why; checking every ${POLL_S}s"
    n=$((n + 1))
    [ "$QWAIT_MAX" = 0 ] || [ "$n" -le "$QWAIT_MAX" ] || stop "still waiting after $QWAIT_MAX checks ($why); nothing started"
    sleep "$POLL_S"
  done
}

judge_one() {
  local U=$OUT/runs/$1 spent left rc=0
  [ -e "$U.judged" ] && return 0
  spent=$(node "$SPENT_JS" spent "$OUT/runs" "$(since)")
  left=$(calc "$PACK_CAP - $spent - $PACK_RESERVE")
  node -e "process.exit($left > 0 ? 0 : 1)" || stop "cap: USD $spent spent of $PACK_CAP, and one more run may cost up to $PACK_RESERVE; nothing more started"
  say "judge $1: USD $spent of $PACK_CAP"
  nice -n 10 node "$BENCH_JS" judge --run "$U" $(judge_args "$PANEL") --budget-usd "$left" >> "$U.judge-quality.log" 2>&1 || rc=$?
  [ "$rc" = 0 ] || stop "judge exit $rc on $1 (see $U.judge-quality.log); rerun to resume"
  touch "$U.judged"
}

report_of() {
  local study=$1 csv
  csv=$(printf '%s\n' "${RUNS[@]}" | grep "^$study/" | sed "s#^#$OUT/runs/#" | paste -sd, -)
  [ -n "$csv" ] || return 0
  node "$BENCH_JS" report --run "$csv" --baseline vanilla --extra-tasks "$(extra_of)" --criteria-pack quality --out "$OUT/report-$study" > "$OUT/report-$study.log" 2>&1 || stop "report $study failed (see $OUT/report-$study.log)"
  say "report: $OUT/report-$study/report.md"
}

paid() {
  local rel
  mkdir -p "$OUT/runs"
  exec 9> "$OWN_LOCK"; flock -n 9 || stop "$LOCK_MSG"
  checks
  PANEL=$(panel_ok) || stop "the panel file fails its check: $PANEL. Nothing started"
  mapfile -t RUNS < <(runs)
  [ "${#RUNS[@]}" -gt 0 ] || stop "no run under $SRC_V4 or $SRC_V5Q"
  say "pack rejudge: ${#RUNS[@]} runs (v4 and v5q), pack $PACK_REV, panel $PANEL, cap USD $PACK_CAP"
  for rel in "${RUNS[@]}"; do copy_run_clean "$(src_of "$rel")" "$OUT/runs/$rel"; judge_one "$rel"; done
  say "judged ${#RUNS[@]} runs: USD $(node "$SPENT_JS" spent "$OUT/runs" "$(since)") of $PACK_CAP"
  report_of v4
  report_of v5q
}

MODE=paid
case "$#:${1:-}" in 0:) ;; 1:--plan) MODE=plan ;; 1:--foreground) MODE=fg ;; *) echo "usage: bash $0 [--plan | --foreground]  (the cap is fixed at USD 10; there is no cap flag)"; exit 64 ;; esac
[ -d "$SRC_V4" ] || stop "no blind runs at $SRC_V4"
case "$MODE" in
  plan) plan ;;
  fg) mkdir -p "$(dirname "$LOG")"; wait_for_panel; paid ;;
  paid)
    [ ! -e "$REFUSED" ] || stop "a refused reference read is recorded ($REFUSED); nothing started"
    checks
    mkdir -p "$(dirname "$LOG")"
    PR_CHILD=1 setsid nohup bash "$0" --foreground >> "$LOG" 2>&1 < /dev/null &
    echo "pack rejudge started (pid $!): it waits for the panel file and the end of study v5q, then judges. Watch: tail -f $LOG" ;;
esac
