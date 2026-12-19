#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-pack-rejudge.sh: the one blind quality-pack rejudge of studies v4 (step A, USD 4) and v5q (step B, USD 6) on the pinned
# pack PACK_REV (Fable's AGREE FREEZE and F2, F3, F5, 2026-12-01; owner approved USD 10). Owner terminal only; no cap flag.
#   bash run-pack-rejudge.sh A|B --plan        free: runs, live calls, estimate, panel, judge routing, caps and every check
#   bash run-pack-rejudge.sh A|B               PAID: detaches (setsid nohup), logs to $LOG, waits holding no lock, then judges
#   bash run-pack-rejudge.sh A|B --foreground  the same in this terminal
# Step A waits until $PANEL_FILE passes ops/pack-rescore/panel.js (three families, none Claude, the pinned pack, signed by the
# owner, each kappa 0.4 or more) and records its sha256; step B waits for the v5q report and needs step A's panel unchanged.
# Each judge runs on its calibrated backend (bench judge --judge-backend panel: luna on opencode in USD, Ergo and grok on the
# pinned kiro-cli in credits; 12-19, row 24a); a panel with a kiro-cli judge needs PACK_CREDITS, the owner's credit cap.
# A step stops at once on a refused reference read, a bad or unroutable panel, a pack that does not hash to the pin, a dirty
# checkout or an expired AWS profile. Runs (v4 blind runs; finished v5q runs, the probe left out) are copied to $OUT/runs and
# judged there; sources are only read. Spend: the panel ledgers' USD and credits since the step's first start (judge_one).
# A cap stop or a budget stop is a partial end (partial_end, exit 3); any other bench failure is an error (exit 1); a rerun
# resumes (a .judged mark per run). One report per study ($OUT/report-v4, $OUT/report-v5q). The judging holds OWN_LOCK.
# Test overrides (each needs a test OWN_LOCK, D-332; a test PACK_CAP only lowers a cap, N1): S, R, BENCH_JS, HOST_CHECK=0,
# GIT_CHECK=0, PACK_REV, PACK_CAP, PANEL_FILE, POLL_S, QWAIT_MAX, REFS_REFUSED_FILE.
set -u -o pipefail

# A test override needs a test OWN_LOCK, so a stub run never takes the owner's real study lock (DEBT D-332).
REAL_LOCK=/var/tmp/konductor-prompt-fix.lock
if [ -z "${OWN_LOCK:-}" ] || [ "$OWN_LOCK" = "$REAL_LOCK" ]; then
  for v in S R BENCH_JS PACK_REV PACK_CAP PANEL_FILE POLL_S QWAIT_MAX REFS_REFUSED_FILE; do
    if [ -n "${!v:-}" ]; then echo "refusing: $v is set (a test override) but OWN_LOCK is not a test lock; set OWN_LOCK too (D-332)" >&2; exit 2; fi
  done
  if [ "${HOST_CHECK:-1}" = 0 ] || [ "${GIT_CHECK:-1}" = 0 ]; then echo "refusing: HOST_CHECK=0 or GIT_CHECK=0 (a test override) without a test OWN_LOCK (D-332)" >&2; exit 2; fi
fi

usage() { echo "usage: bash $0 A|B [--plan | --foreground]  (step A: v4, USD 4; step B: v5q, USD 6; the caps are fixed; there is no cap flag)"; exit 64; }
STEP=${1:-}
case "$STEP" in A | B) ;; *) usage ;; esac
MODE=paid
case "$#:${2:-}" in 1:) ;; 2:--plan) MODE=plan ;; 2:--foreground) MODE=fg ;; *) usage ;; esac

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
R=${R:-$(cd "$HERE/../../.." && pwd -P)}
S=${S:-/var/tmp/konductor-prompt-fix-v4}
PACK_REV=${PACK_REV:-8f23b0b7ba9a}   # the shipped pack: 7a4704facfda plus the 19 taskArtifacts entries of D-441 (criteria and judge rules unchanged)
CAP_A=4; CAP_B=6
# min A B: the smaller number; NaN unless A is a number above 0, so a test PACK_CAP can only lower a cap (N1).
min() { node -p "const a = Number(process.argv[1]); a > 0 ? Math.min(a, $2) : NaN" "$1"; }
if [ "$STEP" = A ]; then STUDY=v4; CAP=$(min "${PACK_CAP:-$CAP_A}" "$CAP_A"); OTHER="step B has USD $CAP_B"; else STUDY=v5q; CAP=$(min "${PACK_CAP:-$CAP_B}" "$CAP_B"); OTHER="step A has USD $CAP_A"; fi
[ "$CAP" != NaN ] || { echo "refusing: PACK_CAP=${PACK_CAP:-} is not a number above 0" >&2; exit 2; }
PACK_RESERVE=0.20
SRC_V4=$S/followup/blind/runs
SRC_V5Q=$S/followup/v5q/runs
V5Q_DONE=$S/followup/v5q/report/report.md
V5Q_PROBE=probe-e2e-explicit-yes
OUT=$S/followup/pack-$PACK_REV
LOG=$S/followup/pack-$PACK_REV-$STEP.log
PANEL_FILE=${PANEL_FILE:-$OUT/panel.json}
PANEL_SHA=$OUT/panel-A.sha256
UNJUDGED=$OUT/unjudged-$STEP.txt
CHARGES=$OUT/charges-$STEP.txt
PARTIAL_DIR=$OUT/report-$STUDY.PARTIAL
REFUSED=${REFS_REFUSED_FILE:-/var/tmp/konductor-refs-split/REFUSED}
BENCH_JS=${BENCH_JS:-$R/bench/runner/bench.js}
PCLI=$R/bench/judge/panel-cli.js; EST_JS=$R/bench/ops/pack-rescore/estimate.js; PANEL_JS=$R/bench/ops/pack-rescore/panel.js
PARTIAL_JS=$R/bench/ops/pack-rescore/partial.js
# The credit cap the owner approved for the kiro-cli judges; the hold of one run: 2 kiro-cli judges x 2 calls (a re-ask) x 15.
CREDITS=${PACK_CREDITS:-}; CREDIT_RESERVE=60
# Used only to count the calls in --plan before the panel is chosen; never used to judge (the calibrated seats).
STAND_IN=gpt-5.6-luna,amazon-ergo,grok-4.7
PROFILE=${AWS_PROFILE_NAME:-default}
OWN_LOCK=${OWN_LOCK:-$REAL_LOCK}
HOST_CHECK=${HOST_CHECK:-1}; GIT_CHECK=${GIT_CHECK:-1}
POLL_S=${POLL_S:-300}; QWAIT_MAX=${QWAIT_MAX:-0}
TASKS_C=$S/tasks-c/tasks
# A test OWN_LOCK is for stub runs only: a paid or foreground start with the real bench.js must hold the study lock (N1).
if [ "$MODE" != plan ] && [ "$OWN_LOCK" != "$REAL_LOCK" ] && [ "$BENCH_JS" -ef "$R/bench/runner/bench.js" ]; then
  echo "refusing: a test OWN_LOCK ($OWN_LOCK) with the real bench.js; a paid run holds the study lock $REAL_LOCK (D-332)" >&2; exit 2
fi

. "$HERE/../lib.sh"
say() { if [ "${PR_CHILD:-0}" = 1 ] || [ ! -d "$(dirname "$LOG")" ]; then echo "[$(date -u +%H:%M)] $*"; else echo "[$(date -u +%H:%M)] $*" | tee -a "$LOG"; fi; }
lock_free() { [ ! -e "$OWN_LOCK" ] || (exec 8> "$OWN_LOCK" && flock -n 8); }
LOCK_MSG="another prompt-fix step holds $OWN_LOCK; nothing started. Wait for it to end, then rerun"

# runs: the step's runs, one per line: v4/BATCH/TASK/ARM/rN, or v5q/V5Q/TASK/ARM/rN (a v5q run only when it is done, never the probe).
runs() {
  if [ "$STUDY" = v4 ]; then find "$SRC_V4" -mindepth 4 -maxdepth 4 -type d -name 'r[0-9]*' 2> /dev/null | sed "s#^$SRC_V4/#v4/#" | sort
  else find "$SRC_V5Q" -mindepth 4 -maxdepth 4 -name 'r[0-9]*.done' 2> /dev/null | sed "s#^$SRC_V5Q/#v5q/#; s#\.done\$##" | grep -v "/$V5Q_PROBE/" | sort; fi
}
src_of() { case "$1" in v4/*) echo "$SRC_V4/${1#v4/}" ;; v5q/*) echo "$SRC_V5Q/${1#v5q/}" ;; esac; }
extra_of() { pack_extra_tasks "$R" "$TASKS_C"; }
pack_rev() { quality_pack_rev "$R"; }
since() { local f=$OUT/started-at-$STEP; [ -s "$f" ] || date -u +%Y-%m-%dT%H:%M:%S.000Z > "$f"; cat "$f"; }
step_spent() { node "$PCLI" spent "$OUT/runs/$STUDY" "$(since)"; }   # "USD credits"
usd_spent() { step_spent | cut -d' ' -f1; }
panel_ok() { node "$PANEL_JS" check "$PANEL_FILE" "$PACK_REV" 2>&1; }
panel_sha() { sha256sum "$PANEL_FILE" | cut -d' ' -f1; }
# run_reserve: the largest charge of one run so far in this step (from $CHARGES, so a rerun keeps it), at least PACK_RESERVE.
run_reserve() { node -p "Math.max($PACK_RESERVE, ...require('fs').readFileSync(0, 'utf8').split(/\s+/).filter(Boolean).map(Number))" < <(cat "$CHARGES" 2> /dev/null); }

# same_panel: stops unless the panel file is the one step A recorded (step B always; step A once it has recorded it).
same_panel() {
  if [ ! -s "$PANEL_SHA" ]; then [ "$STEP" = A ] || stop "step A has not recorded its panel ($PANEL_SHA); run step A first. Nothing started"; return 0; fi
  [ "$(panel_sha)" = "$(cat "$PANEL_SHA")" ] || stop "the panel file changed since step A ($PANEL_FILE no longer has the sha256 in $PANEL_SHA); both steps use one panel. Nothing started"
}

checks() {
  [ ! -e "$REFUSED" ] || stop "a refused reference read is recorded ($REFUSED); fix the install and remove that file by hand first. Nothing started"
  [ "$(pack_rev)" = "$PACK_REV" ] || stop "the pack in $R hashes to $(pack_rev), not the pinned $PACK_REV"
  [ "$GIT_CHECK" = 0 ] || [ -z "$(git -C "$R" status --porcelain)" ] || stop "$R has local changes: use a clean checkout"
  [ "$HOST_CHECK" = 0 ] || aws sts get-caller-identity --profile "$PROFILE" > /dev/null 2>&1 || stop "AWS profile $PROFILE is missing or expired; refresh it and rerun"
}

# judge_args JUDGES USD CREDITS: each judge on its calibrated backend, under the two caps, kiro-cli judges on the pinned build.
judge_args() { echo --judges "$1" --judge-backend panel --cap-usd "$2" --cap-credits "$3" --kiro-bin "$KIRO_PIN_BIN" --aws-export-profile "$PROFILE" --extra-tasks "$(extra_of)" --criteria-pack quality --concurrency 1; }
# routes PANEL: stops unless every judge resolves on its backend, and unless a panel with a kiro-cli judge has a credit cap.
routes() {
  local why; why=$(node "$PCLI" check "$1" 2>&1) || stop "the panel does not route: ${why#REFUSED: }. Nothing started"
  [ "$(node "$PCLI" backends "$1")" = opencode ] || node -e "process.exit(Number('$CREDITS') > 0 ? 0 : 1)" || stop "no credit cap: the panel has kiro-cli judges ($1); set PACK_CREDITS to the credits the owner approved. Nothing started"
}

plan() {
  local rel out l live=0 cued= n=0 panel judges
  mapfile -t RUNS < <(runs)
  echo "step $STEP: study $STUDY, ${#RUNS[@]} runs; cap USD $CAP (fixed; no cap flag; $OTHER, USD $((CAP_A + CAP_B)) in all)"
  if panel=$(panel_ok); then judges=$panel; echo "panel: $panel (from $PANEL_FILE)"; else judges=$STAND_IN; echo "panel: NOT CHOSEN YET ($PANEL_FILE: $panel); the calls below are counted with three stand-in judges; a paid start waits for the panel file"; fi
  echo "judge routing (bench judge --judge-backend panel, pinned kiro-cli $KIRO_PIN_BIN):"; node "$PCLI" route "$judges" || stop "the panel does not route"
  node "$PCLI" check "$judges" > /dev/null && echo "check: every judge resolves on its backend: yes" || stop "a judge does not resolve on its backend: $(node "$PCLI" check "$judges")"
  echo "pack rejudge (free plan: bench judge --plan on each run, read only; nothing written); pack $PACK_REV; output $OUT/runs/$STUDY"
  echo "credit cap: ${CREDITS:+$CREDITS credits (PACK_CREDITS)}${CREDITS:-NOT APPROVED (PACK_CREDITS unset; a paid start with a kiro-cli judge stops)}"
  if [ "$STEP" = B ]; then
    [ -s "$V5Q_DONE" ] && echo "study v5q: over (report at $V5Q_DONE)" || echo "study v5q: NOT OVER (no $V5Q_DONE); a paid start waits for it"
    [ -s "$PANEL_SHA" ] && echo "panel of step A: recorded ($PANEL_SHA)" || echo "panel of step A: NOT RECORDED (a paid start would stop; run step A first)"
  fi
  for rel in "${RUNS[@]}"; do
    out=$(node "$BENCH_JS" judge --run "$(src_of "$rel")" $(judge_args "$judges" "$CAP" "${CREDITS:-1}") --plan 2>&1) || stop "plan failed on $rel: $(echo "$out" | tail -1)"
    echo "$out" | grep -q "revision $PACK_REV" || stop "bench judge --plan on $rel does not use pack $PACK_REV"
    l=$(echo "$out" | sed -n 's/.*live calls: \([0-9]*\).*/\1/p' | tail -1)
    live=$((live + ${l:-0}))
    echo "$out" | grep -q '^arm cues: none' || cued="$cued $rel"
    n=$((n + 1))
  done
  echo "judge calls: $live ($n runs x 3 judges, runs with nothing to ask left out)"
  echo "estimate: $(node "$EST_JS" "$SRC_V4" "$live") (USD, from the last blind pass's own ledgers; the new panel's prices may differ)"
  echo "reserve: USD $PACK_RESERVE before the first run, then the largest charge of one run so far"
  if [ -z "$cued" ]; then echo "check: arm cues in the bundles: none"; else echo "check: arm cues: STILL PRESENT in${cued} (a paid start would stop)"; fi
  if [ -e "$REFUSED" ]; then echo "check: $REFUSED: PRESENT (a start would stop)"; else echo "check: no refused read recorded: ok"; fi
  if [ "$(pack_rev)" = "$PACK_REV" ]; then echo "check: pack in R hashes to the pinned $PACK_REV: yes"; else echo "check: pack in R hashes to $(pack_rev), not $PACK_REV (a paid start would stop)"; fi
  if [ "$GIT_CHECK" = 0 ] || [ -z "$(git -C "$R" status --porcelain)" ]; then echo "check: clean checkout: yes"; else echo "check: clean checkout: NO"; fi
  if lock_free; then echo "check: $OWN_LOCK: free"; else echo "check: $OWN_LOCK: HELD by another prompt-fix step (the paid step stops if it is still held when the wait ends)"; fi
  [ "$HOST_CHECK" = 0 ] && return 0
  if aws sts get-caller-identity --profile "$PROFILE" > /dev/null 2>&1; then echo "check: AWS profile $PROFILE: ok"; else echo "check: AWS profile $PROFILE: NO (refresh it)"; fi
}

# wait_for_panel: holding no lock, until the panel file passes its check (and, for step B, is step A's and study v5q is over);
# stops on a refused read, a bad panel or a changed panel.
wait_for_panel() {
  local n=0 why panel
  while true; do
    [ ! -e "$REFUSED" ] || stop "a refused reference read is recorded ($REFUSED); fix the install and remove that file by hand first. Nothing started"
    why=
    if [ ! -e "$PANEL_FILE" ]; then why="no panel file yet ($PANEL_FILE; the owner draws it from the blind30 calibration)"
    elif ! panel=$(panel_ok); then stop "the panel file fails its check: $panel. Nothing started"
    else same_panel
    fi
    [ -n "$why" ] || [ "$STEP" = A ] || [ -s "$V5Q_DONE" ] || why="study v5q is not over (no $V5Q_DONE)"
    [ -z "$why" ] && return 0
    [ "$n" = 0 ] || [ $((n % 12)) = 0 ] && say "waiting: $why; checking every ${POLL_S}s"
    n=$((n + 1))
    [ "$QWAIT_MAX" = 0 ] || [ "$n" -le "$QWAIT_MAX" ] || stop "still waiting after $QWAIT_MAX checks ($why); nothing started"
    sleep "$POLL_S"
  done
}

# judge_one REL: 0 judged, 3 the cap is reached, 4 bench judge stopped on its own budget; any other failure stops (exit 1).
# A failed run's judgments-quality.json may be half written: it becomes judgments-quality.partial.json, so score.js never reads it.
judge_one() {
  local U=$OUT/runs/$1 spent cspent res left cleft at rc=0 hit=0
  [ -e "$U.judged" ] && return 0
  read -r spent cspent < <(step_spent); res=$(run_reserve)
  left=$(calc "$CAP - $spent - $res"); cleft=$(calc "${CREDITS:-0} - $cspent - $CREDIT_RESERVE")
  if node -e "process.exit($left >= $res && $cleft >= $CREDIT_RESERVE ? 1 : 0)"; then say "cap: USD $spent spent of $CAP and $cspent credits of ${CREDITS:-0}, and one more run may cost up to USD $res or $CREDIT_RESERVE credits and run over its budget by as much; nothing more started"; return 3; fi
  say "judge $1: USD $spent of $CAP (reserve $res), $cspent credits of $CREDITS (reserve $CREDIT_RESERVE)"
  at=$(stat -c %s "$U.judge-quality.log" 2> /dev/null || echo 0)
  nice -n 10 node "$BENCH_JS" judge --run "$U" $(judge_args "$PANEL" "$left" "$cleft") >> "$U.judge-quality.log" 2>&1 || rc=$?
  node "$PCLI" spent "$U" "$(since)" | cut -d' ' -f1 >> "$CHARGES"
  # A guard stop (exit 3) or a call the panel caller refused at its cap ("budget reached (", the run goes on with judgeErrors).
  tail -c +$((at + 1)) "$U.judge-quality.log" | grep -qE 'guard: HARD STOP|budget reached \(' && hit=1
  [ "$rc" = 0 ] && [ "$hit" = 0 ] && { touch "$U.judged"; return 0; }
  [ ! -e "$U/judgments-quality.json" ] || mv -f "$U/judgments-quality.json" "$U/judgments-quality.partial.json"
  if [ "$hit" = 1 ] && { [ "$rc" = 3 ] || [ "$rc" = 0 ]; }; then say "bench judge stopped on its budget on $1"; return 4; fi
  stop "judge exit $rc on $1 (see $U.judge-quality.log); rerun to resume"
}

# report_of DIR REL...: one report of the given runs, written to DIR.
report_of() {
  local dir=$1 csv
  shift
  csv=$(printf '%s\n' "$@" | sed "s#^#$OUT/runs/#" | paste -sd, -)
  [ -n "$csv" ] || return 0
  node "$BENCH_JS" report --run "$csv" --baseline vanilla --extra-tasks "$(extra_of)" --criteria-pack quality --out "$dir" > "$dir.log" 2>&1 || stop "report failed (see $dir.log)"
  say "report: $dir/report.md"
}

# partial_end: a report of the whole tasks only (every arm and rep judged; runs go in TASK/ARM order, so a stop mid-task
# leaves one arm judged and --baseline vanilla must not compare it), in report-STUDY.PARTIAL, marked PARTIAL; every other
# run in unjudged-STEP.txt (a judged run of an unwhole task marked "unpaired"); the partial line; exit 3 ("partial, not a failure").
partial_end() {
  local rel whole=()
  local -A open=()
  for rel in "${RUNS[@]}"; do [ -e "$OUT/runs/$rel.judged" ] || open[${rel%/*/*}]=1; done
  rm -rf "$PARTIAL_DIR"
  : > "$UNJUDGED"
  for rel in "${RUNS[@]}"; do
    if [ -z "${open[${rel%/*/*}]:-}" ]; then whole+=("$rel")
    elif [ -e "$OUT/runs/$rel.judged" ]; then echo "$rel unpaired" >> "$UNJUDGED"
    else echo "$rel" >> "$UNJUDGED"; fi
  done
  if [ "${#whole[@]}" -gt 0 ]; then
    report_of "$PARTIAL_DIR" "${whole[@]}"
    node "$PARTIAL_JS" "$PARTIAL_DIR" "${#whole[@]}" "${#RUNS[@]}" "$UNJUDGED" || stop "marking $PARTIAL_DIR PARTIAL failed"
  fi
  say "partial: $(find "$OUT/runs/$STUDY" -name '*.judged' | wc -l) of ${#RUNS[@]} judged, USD $(usd_spent) spent; cap reached; the unjudged runs stay unjudged unless the owner approves more USD"
  exit 3
}

paid() {
  local rel rc
  mkdir -p "$OUT/runs"
  exec 9> "$OWN_LOCK"; flock -n 9 || stop "$LOCK_MSG"
  checks
  PANEL=$(panel_ok) || stop "the panel file fails its check: $PANEL. Nothing started"
  routes "$PANEL"; same_panel
  if [ ! -s "$OUT/started-at-$STEP" ] && { [ -s "$CHARGES" ] || [ -n "$(find "$OUT/runs/$STUDY" -name '*.judged' 2> /dev/null | head -1)" ]; }; then
    stop "$OUT/started-at-$STEP is missing but step $STEP has judged before ($CHARGES or a .judged mark); a new start time would give it a fresh USD $CAP. Nothing started"
  fi
  [ -s "$PANEL_SHA" ] || panel_sha > "$PANEL_SHA"
  mapfile -t RUNS < <(runs)
  [ "${#RUNS[@]}" -gt 0 ] || stop "no $STUDY run to judge"
  say "step $STEP: ${#RUNS[@]} runs of study $STUDY, pack $PACK_REV, panel $PANEL, cap USD $CAP and ${CREDITS:-0} credits"
  for rel in "${RUNS[@]}"; do
    copy_run_clean "$(src_of "$rel")" "$OUT/runs/$rel"
    rc=0; judge_one "$rel" || rc=$?
    [ "$rc" = 0 ] || partial_end
  done
  say "step $STEP judged ${#RUNS[@]} runs: USD and credits $(step_spent) of $CAP and ${CREDITS:-0}"
  report_of "$OUT/report-$STUDY" "${RUNS[@]}"
  rm -f "$UNJUDGED" "$PARTIAL_DIR.log"
  rm -rf "$PARTIAL_DIR"
}

[ -d "$SRC_V4" ] || stop "no blind runs at $SRC_V4"
case "$MODE" in
  plan) plan ;;
  fg) mkdir -p "$(dirname "$LOG")"; wait_for_panel; paid ;;
  paid)
    [ ! -e "$REFUSED" ] || stop "a refused reference read is recorded ($REFUSED); nothing started"
    checks
    mkdir -p "$(dirname "$LOG")"
    PR_CHILD=1 setsid nohup bash "$0" "$STEP" --foreground >> "$LOG" 2>&1 < /dev/null &
    echo "step $STEP started (pid $!): it waits for the panel file$([ "$STEP" = B ] && echo ", step A's panel and the end of study v5q"), then judges. Watch: tail -f $LOG" ;;
esac
