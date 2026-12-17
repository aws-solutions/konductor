#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# The paid debt jobs of reports/debt-paid-runs-2026-11-24.md (D-132, D-167, D-123, D-159, D-137): one kiro-cli call
# at a time from jobs.txt, each in an empty HOME made by the bench's own sandbox helpers, on a bundle built from a
# pinned checkout. Owner terminal only. The six run-debt-*.sh scripts next to this folder each run one job.
#
#   bash run.sh JOB [--plan]   free: builds every call's prompt and bundle, checks the families, prints the calls,
#                              the counted floor and the cap; no model call, no ledger line, no pin
#   bash run.sh JOB --go       PAID (Kiro credits): runs the job's calls in order; rerun to resume (finished calls
#                              are skipped); touch STATE/STOP to stop before the next call
#   --call-worst N             (either mode) a call's worst case in counted credits, used in the pre-call check
#                              instead of 15 (default 15)
#   --cap N                    (either mode) the owner's cap for this run, at most the job's jobs.txt cap (a higher N is a
#                              usage error, exit 64); a job with an "own JOB DIR" line (D-378) reads its tasks from its own
#                              checkout <workspace>/worktrees/DIR (lib.sh own_pin) and its --go needs --cap
#
# Spend: every call counts as max(15, its real credits) against the job's cap in jobs.txt. A call starts only when
# the ledger leaves room for its worst case (spent + worst <= cap); its counted figure is written after it. The worst case
# is the larger of --call-worst (default 15, a floor) and (a settle job) WORST_MARGIN 1.5 x the higher of the ledger's highest real cost for
# the model and the measured worst of its model, kind and bundle size (measured.txt), rounded up (row 64, 12-16: 10.747 over a
# fixed 7); --plan stops a job whose cap is below one call's worst case, with the figure it needs. It is written to the ledger
# line as worst=N, and --plan prints each call's worst case and their sum against the cap. No
# retry: a call that leaves no result is counted and stops the job. --go refuses to start, and stops before a call,
# while another paid call runs (PAID_PAT, default lib.sh's PAID_CALL_PAT: a bench run, a kiro-cli call, the Claude Code kit or
# an opencode run; a script that only waits, such as the restart chain's, is not one), while
# another debt-paid run holds JOB_LOCK. While the heavy lock is held, another paid call runs or the load is 4 or more it waits (wait_free in
# ../../lib.sh: every WAIT_STEP seconds, 60, up to WAIT_MAX, 3600), before --go starts and before each call, then stops; a rerun resumes.
# Families: no Claude model; a recheck's family differs from its writer's, and a recheck with no writer (FROM -) of
# scenario tasks differs from each task's author and editor family (apply-recheck.js families). The results are a worker's to apply
# (free): a map is compared with the task's targets and changes one only on the owner's yes; a rewrite or a new task
# goes into the pack with its version bumped, its free gates run and the recheck recorded in review.recheck.
#
# State: STATE (ledger, pin, results; default <workspace>/reports/debt-paid/JOB) and WORK (call dirs and HOMEs;
# default /var/tmp/konductor-debt-paid/JOB, outside HOME so the call loads no workspace steering).
# kiro-cli: KIRO (default the lib.sh pin, KIRO_PIN_BIN) must have sha256 KIRO_SHA (default KIRO_PIN_SHA); --go and
# every call stop on any other build (D-312).
# Test hooks: ROOT (both STATE and WORK), JOBS, PIN_REPO, PIN_CLEAN=0, KIRO, KIRO_SHA, PAID_PAT, JOB_LOCK, HEAVY_LOCK,
# HOST_CHECK=0 (skip the load check), LOADAVG (a load file for it), WAIT_MAX, WAIT_STEP, MEASURED (another measured-cost file), LARGE_KB. Test: test-run.sh.
set -u
: "${KONDUCTOR_WS:?set KONDUCTOR_WS to the owner workspace (the launcher in <workspace>/scripts sets it)}"
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
WS=$KONDUCTOR_WS
JOB=${1:-}
MODE=${2:---plan}
CALL_WORST='' OWNER_CAP=''
[ $# -gt 2 ] && shift 2 || set --
while [ $# -gt 0 ]; do
  case "$1" in
    --call-worst) CALL_WORST=${2:-x} ;;
    --cap) case "${2:-}" in ''|*[!0-9]*) echo "--cap needs a whole number of counted credits"; exit 64 ;; esac; OWNER_CAP=$2 ;;
    *) echo "usage: bash $0 JOB [--plan|--go] [--call-worst N] [--cap N]"; exit 64 ;;
  esac
  shift 2 2>/dev/null || shift
done
JOBS=${JOBS:-$HERE/jobs.txt}
# A job with an "own JOB DIR" line reads its tasks from its own checkout $WS/worktrees/DIR (lib.sh own_pin), and its --go needs --cap.
OWN=$(awk -v j="$JOB" '$1 == "own" && $2 == j { print $3 }' "$JOBS")
if [ -n "$OWN" ]; then . "$HERE/../../lib.sh"; own_pin "$JOB" "$WS/worktrees/$OWN"; fi
# A job with a "settle JOB" line reserves each call at its worst case and counts its real credits (no 15 floor; owner 12-08, D-256).
SETTLE=$(awk -v j="$JOB" '$1 == "settle" && $2 == j { f = 1 } END { print f + 0 }' "$JOBS")
PIN_REPO=${PIN_REPO:-$WS/worktrees/debt-paid}
STATE=${ROOT:-$WS/reports/debt-paid/$JOB}
WORK=${ROOT:-/var/tmp/konductor-debt-paid/$JOB}
LEDGER=$STATE/ledger
JOB_LOCK=${JOB_LOCK:-/var/tmp/konductor-debt-paid.lock}
HEAVY_LOCK=${HEAVY_LOCK:-/var/tmp/konductor-heavy.lock}
COUNT_MIN=15
case "$CALL_WORST" in '') CALL_WORST=$COUNT_MIN ;; *[!0-9]*|0) echo "--call-worst needs a whole number above 0"; exit 64 ;; esac
. "$(dirname "$0")/../../lib.sh"   # say, stop and fail (B-005), the kiro-cli pin (D-312)
PAID_PAT=${PAID_PAT:-$PAID_CALL_PAT}
KIRO=${KIRO:-$KIRO_PIN_BIN}
KIRO_SHA=${KIRO_SHA:-$KIRO_PIN_SHA}
prep() { BENCH_REPO=$PIN_REPO node "$HERE/prep.js" "$@"; }
spent() { touch "$LEDGER"; awk '{ s += $3 } END { printf "%g", s + 0 }' "$LEDGER"; }
# A job uses measured.txt only when its jobs file has a "measured JOB" line (the P3 and P5 jobs); others keep the 15 floor.
if awk -v j="$JOB" '$1 == "measured" && $2 == j { f = 1 } END { exit !f }' "$JOBS"; then MEASURED=${MEASURED:-$HERE/measured.txt}; else MEASURED=${MEASURED:-/dev/null}; fi
LARGE_KB=${LARGE_KB:-500}
# size_of DIR: small or large by the bundle's size; a missing dir (a recheck whose writer has not run) is large. measured_of is ../../lib.sh's.
size_of() { [ -d "$1" ] && [ "$(du -sk "$1" | cut -f1)" -lt "$LARGE_KB" ] && echo small || echo large; }
# worst_of MODEL KIND DIR: the call's worst case (header: Spend), from the ledger's costs for MODEL and measured.txt for KIND and DIR's size.
worst_of() {
  touch "$LEDGER"
  awk -v m="$1" -v w="$CALL_WORST" -v k="$([ "$SETTLE" = 1 ] && echo "${WORST_MARGIN:-1.5}" || echo 1)" -v x="$(measured_of "$MEASURED" "$1" "$2" "$(size_of "$3")")" \
    '$2 == m { r = substr($4, 6) + 0; if (r > x) x = r } END { x *= k; if (x > int(x)) x = int(x) + 1; if (x > w) w = x; printf "%g", w }' "$LEDGER"
}
calls_of() { awk -v j="$JOB" '$1 == j' "$JOBS"; }
cap_holds() { awk -v w="$2" -v c="$CAP" 'BEGIN { exit !(w > c) }' && stop "the $CAP cap is below one call's worst case ($1, $2): it needs at least $2"; return 0; }
# done_calls and left_calls: the names of the calls with and without a result, one a line / joined by ", ".
has_result() { [ -e "$STATE/results/$1" ] || [ -e "$STATE/results/$1.json" ]; }
done_calls() { calls_of | while read -r _j c _r; do has_result "$c" && echo "$c"; done; }
left_calls() { calls_of | while read -r _j c _r; do has_result "$c" || echo "$c"; done | paste -sd, - | sed 's/,/, /g'; }
# rc_calls: the ledger's calls whose kiro-cli exit was not 0, as "W1 rc=124" joined by ", " (a timeout that still left a result
# counts as done; Fable 2026-12-03: name it, so a cap refusal after it does not hide it).
rc_calls() { touch "$LEDGER"; awk '{ for (i = 4; i <= NF; i++) if ($i ~ /^rc=/ && $i != "rc=0") print $1 " " $i }' "$LEDGER" | paste -sd, - | sed 's/,/, /g'; }

# Why a paid call may not start now, or nothing.
busy() {   # BENCH_BESIDE_ROW (run-row sets it only for a row whose approval says "beside <id>"): no other-paid-job check, load limit 6
  [ -z "${BENCH_BESIDE_ROW:-}" ] && pgrep -f "$PAID_PAT" >/dev/null && { echo "another paid job runs ($(pgrep -af "$PAID_PAT" | head -n 1 | cut -c1-80))"; return 0; }
  flock -n "$HEAVY_LOCK" true 2>/dev/null || { echo "the heavy lock $HEAVY_LOCK is held"; return 0; }
  [ "${HOST_CHECK:-1}" = 0 ] && [ -z "${LOADAVG:-}" ] && return 1; local max=4; [ -n "${BENCH_BESIDE_ROW:-}" ] && max=6   # LOADAVG (a test override) replaces /proc/loadavg, read even with HOST_CHECK=0
  awk -v l="$(cut -d' ' -f1 "${LOADAVG:-/proc/loadavg}")" -v m="$max" 'BEGIN { exit !(l >= m) }' && { echo "load $(cut -d' ' -f1 "${LOADAVG:-/proc/loadavg}") is $max or more"; return 0; }
  return 1
}

# Family checks of one call line; prints nothing and returns 0 when it may run.
check_line() {
  local name=$1 kind=$2 model=$3 from=$4 wmodel
  case "$model" in *claude*|*anthropic*) stop "$name uses a Claude family ($model)" ;; esac
  case "$kind" in map|write|recheck|doc) ;; *) stop "$name: unknown kind $kind" ;; esac
  if [ "$kind" = recheck ] && [ "$from" != - ]; then
    wmodel=$(calls_of | awk -v n="$from" '$2 == n { print $4 }')
    [ -n "$wmodel" ] || stop "$name rechecks $from, which is not a call of $JOB"
    [ "$(prep family "$model")" != "$(prep family "$wmodel")" ] || stop "$name rechecks $from with the writer's own family ($model)"
  fi
}

# from_dir FROM: the result dir a call reads: "" for -, another job's for JOB/NAME (a fix attempt reads the earlier writer of
# D-81, D-81/W2), else this job's own.
from_dir() {
  case "$1" in -) echo "" ;; */*) echo "$(dirname "$STATE")/${1%%/*}/results/${1#*/}" ;; *) echo "$STATE/results/$1" ;; esac
}

# call NAME KIND MODEL FROM ID...: one paid call. Returns 4 when its worst case no longer fits the cap (a planned partial
# end, CAP_PARTIAL_EXIT in ../../lib.sh), 3 when the job must stop for any other reason.
call() {
  local name=$1 kind=$2 model=$3 from=$4 w h prompt real counted rc=0 out worst
  shift 4
  w=$WORK/calls/$name
  out=$STATE/results/$name; [ "$kind" = write ] || out=$out.json
  # A doc call with a 'docout JOB NAME PATH' line also writes its reply to that workspace reports/ file (prep.js keepResult).
  DOC_OUT=$(awk -v j="$JOB" -v n="$name" '$1 == "docout" && $2 == j && $3 == n { print $4 }' "$JOBS"); export DOC_OUT
  # A call already counted in the ledger whose output is still on disk but kept no result (D-81 W1, 2026-12-03: the writer did the work and
  # left rewrite.json where the engine did not look) is read again first, free: a result found keeps the call, counted once, and no new call is made.
  mkdir -p "$STATE/results"
  if grep -q "^$name " "$LEDGER" && [ -s "$w/call.out" ] && prep result "$kind" "$w/call.out" "$w/work" "$out"; then
    say "kept the result of the earlier $name (already counted)"; return 0
  fi
  wait_free busy
  rm -rf -- "$w"; mkdir -p "$w/work" "$STATE/results"
  prompt=$(FROM=$(from_dir "$from") prep prompt "$kind" "$JOB" "$name" "$w/work" "$@") || { say "prompt or bundle failed for $name"; return 3; }
  # The bundle is built (free), so the worst case knows its size; no model call has started.
  worst=$(worst_of "$model" "$kind" "$w/work")
  awk -v s="$(spent)" -v c="$CAP" -v m="$worst" 'BEGIN { exit !(s + m > c) }' && { say "REFUSED $name: spent $(spent) of the $CAP cap leaves no room for its worst case $worst"; return "$CAP_PARTIAL_EXIT"; }
  h=$(mktemp -d "$WORK/home.XXXXXX")
  BENCH_REPO=$PIN_REPO node "$HERE/../standard-recheck/rc-home.js" make "$h" || { say "cannot make an isolated HOME for $name"; return 3; }
  kiro_pinned "$KIRO" "$KIRO_SHA"
  # D-369: the call's worst case is held in the ledger before it starts, under a lock (a second job on this ledger cannot take the
  # same room); the settle row after it replaces the hold. A call killed in between keeps its hold counted.
  held=$(ledger_reserve "$LEDGER" "$name" "$model" "$worst" "$CAP" 2>&1) || {
    BENCH_REPO=$PIN_REPO node "$HERE/../standard-recheck/rc-home.js" clean "$h"
    say "REFUSED $name: $held"; return "$CAP_PARTIAL_EXIT"; }
  say "start $name $kind $model: $*"
  (cd "$w/work" && HOME=$h TMPDIR=$h timeout 2400 nice -n 19 "$KIRO" chat --no-interactive --trust-all-tools --model "$model" \
    --output-format stream-json "$prompt" < /dev/null > "$w/call.out" 2> "$w/call.err") || rc=$?
  BENCH_REPO=$PIN_REPO node "$HERE/../standard-recheck/rc-home.js" clean "$h"
  real=$(prep credits "$w/call.out")
  # A 'settle' job (reserve and settle) counts the real credits with no floor; a call with no reading (NaN, or 0: a stream
  # with no metering line reads 0, and no real model call is free) counts its reserve.
  if [ "$SETTLE" = 1 ]; then counted=$(awk -v r="$real" -v w="$worst" 'BEGIN { if (r == "NaN" || r + 0 <= 0) print w; else print r + 0 }')
  else counted=$(awk -v r="$real" -v m="$COUNT_MIN" 'BEGIN { if (r == "NaN" || r + 0 < m) print m; else print r + 0 }'); fi
  ledger_settle "$LEDGER" "$name" "$model" "$counted" "$worst" "real=$real rc=$rc worst=$worst"
  if prep result "$kind" "$w/call.out" "$w/work" "$out"; then say "ok $name: counted $counted (real $real)"
  else say "NORESULT $name (exit $rc, see $w/call.err); the job stops, no retry"; return 3; fi
}

main() {
  local name kind model from ids n=0 pin rc=0 _j wsum=0 cw reserves=""
  [ -n "$JOB" ] || { echo "usage: bash $0 JOB [--plan|--go] (JOB: $(awk '$1 == "cap" { printf "%s ", $2 }' "$JOBS"))"; exit 64; }
  case "$MODE" in --plan|--go) ;; *) echo "usage: bash $0 JOB [--plan|--go]"; exit 64 ;; esac
  CAP=$(awk -v j="$JOB" '$1 == "cap" && $2 == j { print $3 }' "$JOBS")
  [ -n "$CAP" ] || stop "no job $JOB in $JOBS"
  # --cap N: the owner's own cap for this run, at most the approved jobs.txt cap; a job with an "own" line needs it for --go.
  if [ -n "$OWNER_CAP" ]; then
    [ "$OWNER_CAP" -le "$CAP" ] || { echo "--cap $OWNER_CAP is above the $CAP the owner approved for $JOB (jobs.txt); a higher cap needs a new approval"; exit 64; }
    # A settle job counts real credits (no 15 floor), so its cap need only hold one call's reserve, --call-worst (row 58, 12-13).
    least=$COUNT_MIN; [ "$SETTLE" = 1 ] && least=$CALL_WORST
    [ "$OWNER_CAP" -ge "$least" ] || { echo "--cap $OWNER_CAP leaves no room for one $least-credit call"; exit 64; }
    CAP=$OWNER_CAP
  elif [ -n "$OWN" ] && [ "$MODE" = --go ]; then
    echo "--go for $JOB needs --cap N, N a whole number of counted credits (the owner approved $CAP)"; exit 64
  fi
  [ -n "$(calls_of)" ] || stop "job $JOB has no calls"
  if [ ! -e "$PIN_REPO/.git" ]; then
    git -C "$WS/worktrees/ops" fetch -q origin feat/bench-pilot-nk || stop "fetch failed"
    git -C "$WS/worktrees/ops" worktree add -q --detach "$PIN_REPO" origin/feat/bench-pilot-nk || stop "cannot add $PIN_REPO"
  fi
  [ "${PIN_CLEAN:-1}" = 0 ] || [ -z "$(git -C "$PIN_REPO" status --porcelain)" ] || stop "$PIN_REPO has local changes"
  pin=$(git -C "$PIN_REPO" rev-parse HEAD)
  mkdir -p "$STATE" "$WORK"
  if [ -s "$STATE/pin.txt" ] && [ "$(cat "$STATE/pin.txt")" != "$pin" ]; then
    if [ "$(spent)" = 0 ]; then echo "$pin" > "$STATE/pin.txt"; say "re-pinned to ${pin:0:8}: nothing spent yet"
    else stop "$PIN_REPO is at ${pin:0:8}, not the job's pin $(cut -c1-8 "$STATE/pin.txt"): check it out there, or start a new STATE"; fi
  fi
  # How a call counts, in the plan's words: a settle job counts real credits; the others count 15 at least.
  if [ "$SETTLE" = 1 ]; then counts="settles to its real credits"; rule="each call settles to its real credits, no $COUNT_MIN floor"
  else counts="counted $COUNT_MIN or more"; rule="$COUNT_MIN per call at least"; fi
  say "job $JOB: pin ${pin:0:8}; cap $CAP counted ($rule); spent so far $(spent)"
  while read -r _j name kind model from ids; do check_line "$name" "$kind" "$model" "$from"; n=$((n + 1)); done <<EOF
$(calls_of)
EOF
  # A recheck with no writer reviews the tasks as they are, so its family must differ from each one's author and editor.
  if calls_of | awk '$3 == "recheck" && $5 == "-" && $6 !~ /^cx-/ { f = 1 } END { exit !f }'; then
    fam=$(node "$HERE/apply-recheck.js" families "$PIN_REPO" "$JOBS" "$JOB" 2>&1) || { printf '%s\n' "$fam" | grep -v ': ok$'; stop "a reviewer shares a task's author or editor family, or a task is missing"; }
    say "families: $(printf '%s\n' "$fam" | grep -c ': ok$') ok (reviewer against each task's author and editor)"
  fi
  if [ "$MODE" = --plan ]; then
    mkdir -p "$WORK/plan"
    while read -r _j name kind model from ids; do
      if [ "$kind" = recheck ] && [ "$from" != - ]; then
        cw=$(worst_of "$model" recheck "$WORK/plan/no-bundle-yet"); wsum=$(awk -v a="$wsum" -v b="$cw" 'BEGIN { printf "%g", a + b }'); cap_holds "$name recheck $model" "$cw"
        reserves="${reserves:+$reserves
}$name $cw"
        say "would call $name recheck on $model ($(prep family "$model")): $ids, reading $from's files; $counts, $([ "$SETTLE" = 1 ] && echo reserve || echo worst) $cw (its bundle counts as large)"
        continue
      fi
      # A write that starts from an earlier writer's result (a fix attempt) needs that result now.
      if [ "$kind" = write ] && [ "$from" != - ]; then [ -d "$(from_dir "$from")" ] || stop "$name: no writer result $from ($(from_dir "$from"))"; fi
      # shellcheck disable=SC2086
      rm -rf -- "${WORK:?}/plan/$name"; FROM=$(from_dir "$from") prep prompt "$kind" "$JOB" "$name" "$WORK/plan/$name" $ids > "$WORK/plan/$name.prompt" 2> "$WORK/plan/$name.err" \
        || stop "the prompt or bundle of $name does not build (see $WORK/plan/$name.err)"
      cw=$(worst_of "$model" "$kind" "$WORK/plan/$name"); wsum=$(awk -v a="$wsum" -v b="$cw" 'BEGIN { printf "%g", a + b }'); cap_holds "$name $kind $model" "$cw"
      reserves="${reserves:+$reserves
}$name $cw"
      say "would call $name $kind on $model ($(prep family "$model")): $ids; prompt $(wc -c < "$WORK/plan/$name.prompt") bytes, bundle $(size_of "$WORK/plan/$name"); $counts, $([ "$SETTLE" = 1 ] && echo reserve || echo worst) $cw"
    done <<EOF
$(calls_of)
EOF
    if [ "$SETTLE" = 1 ]; then
      say "sum of the reserves: $wsum; this job settles to real credits, so that figure is not its spend"
      say "reserve and settle: $(printf '%s\n' "$reserves" | awk -v c="$CAP" '{ if (!stop && s + $2 <= c) { s += $2; n++; l = l (l ? ", " : "") $2 } else if (!stop) { stop = $1 " reserves " $2 } }
        END { printf "%d of %d calls fit the %s cap at their reserves (%s)%s", n, NR, c, l, (stop ? ", " stop : "") }'); each call settles to its real credits (no 15 floor), and one whose reserve could pass the cap stops the job"
    fi
    [ "$SETTLE" = 1 ] || { awk -v n="$n" -v m="$COUNT_MIN" -v c="$CAP" 'BEGIN { exit !(n * m > c) }' && stop "$n calls at $COUNT_MIN each pass the $CAP cap"; }
    if [ "$SETTLE" = 1 ]; then tally="each settled to its real credits, reserved within the $CAP cap"
    else tally="at least $((n * COUNT_MIN)) counted of the $CAP cap"; fi
    say "plan: $n calls, $tally; no model call made. Paid: bash $0 $JOB --go${OWN:+ --cap $CAP}"
    if awk -v w="$wsum" -v c="$CAP" 'BEGIN { exit !(w > c) }'; then say "worst case: $wsum counted, over the $CAP cap: a call that would pass it is refused before it starts"
    else say "worst case: $wsum counted, within the $CAP cap"; fi
    [ "$SETTLE" != 1 ] && [ "$((n * COUNT_MIN))" = "$CAP" ] && say "note: the cap leaves no room above 15 a call; a call that costs more stops the job before its last call (raise the cap only with the owner's approval)"
    why=$(busy) && say "now: $why, so --go would wait for it (up to WAIT_MAX)"
    return 0
  fi
  exec 9> "$JOB_LOCK"
  flock -n 9 || stop "another debt-paid run holds $JOB_LOCK"
  if [ -n "${BENCH_BESIDE_ROW:-}" ]; then say "runs beside row $BENCH_BESIDE_ROW (its approval allows it)"; fi; wait_free busy
  kiro_pinned "$KIRO" "$KIRO_SHA"
  "$KIRO" whoami >/dev/null 2>&1 || stop "kiro-cli is not signed in: run '$KIRO login', then this script again"
  [ -s "$STATE/pin.txt" ] || echo "$pin" > "$STATE/pin.txt"
  while read -r _j name kind model from ids; do
    [ -f "$STATE/STOP" ] && { say "STOP file: stopped before $name"; break; }
    [ -e "$STATE/results/$name" ] || [ -e "$STATE/results/$name.json" ] && { say "$name: done, skipped"; continue; }
    # shellcheck disable=SC2086
    call "$name" "$kind" "$model" "$from" $ids || { rc=$?; [ "$rc" = "$CAP_PARTIAL_EXIT" ] || rc=1; break; }
  done <<EOF
$(calls_of)
EOF
  say "spent $(spent) counted of $CAP; results in $STATE/results"
  [ "$rc" = "$CAP_PARTIAL_EXIT" ] && partial_end "job $JOB: $(done_calls | wc -l) of $n calls done, spent $(spent) of $CAP counted credits; not done: $(left_calls)$(r=$(rc_calls); [ -z "$r" ] || echo "; rc not 0: $r")"
  return "$rc"
}
main
