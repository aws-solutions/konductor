#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-v4-followups.sh: the two paid follow-ups of the prompt-fix v4 judging review (reports/fable-judging-review-v4-2026-11-30.md,
# DEBT D-323). Owner terminal only; each step needs the owner's approval of its cap before it starts.
#
#   bash run-v4-followups.sh blind-rejudge --plan   free: how many judge calls are live, the estimate, the checks; no write
#   bash run-v4-followups.sh blind-rejudge          PAID (USD, cap BLIND_CAP 6): the quality pack again on vanilla and
#                                                   konductor-adaptive, on bundles without konductor's protocol lines
#   bash run-v4-followups.sh arms --plan            free: the runs, the credit forecast, the checks; no write
#   bash run-v4-followups.sh arms                   PAID (credits, cap ARMS_CAP 550): t6-req-data-export with a 1200 s limit and
#                                                   t12-parallel-backlog with 3 more reps, vanilla and konductor-adaptive
#   add --foreground to run in this terminal; without it a paid step detaches (setsid nohup) and logs to $S/followup.log
#
# blind-rejudge copies each finished vanilla and adaptive run of A, B and C (not the cmux task, not the probe) into
# $S/followup/blind/runs without judgments*.json and judge/raw, and judges the copy. The judge cache comes along, so a bundle
# that did not change (nearly every vanilla one) costs nothing. Before each run the spend since the first start plus a reserve
# (the dearest single call, USD 1.10) must stay within the cap. The old runs and $S/report are never written.
# arms runs each cell as its own bench call with the frozen v4 adaptive arm (plan.json), the pinned kiro-cli 3.7.0 (sha256
# checked before every run) and the bench checkout R, which must hold the D-315 fix so a `pkill -f "node --test"` cannot end
# a run. t6 gets --timeout-sec 1200 for both arms (v4 used 600 s, which cut the adaptive runs during their last review).
# Before each run: credits spent plus the per-run limit (100) must stay within ARMS_CAP. New runs go to $S/followup/arms/runs;
# they are scored by their hidden tests; a quality pack pass on them is a separate, small judge call (about USD 0.6).
# Test overrides: S, R, BENCH_JS, HOST_CHECK=0 (no AWS, login or namespace check), GIT_CHECK=0, KBIN, KBIN_PIN, OWN_LOCK.
set -u -o pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
R=${R:-$(cd "$HERE/../../.." && pwd -P)}
S=${S:-/var/tmp/konductor-prompt-fix-v4}
OLD=$S/runs
FU=$S/followup
LOG=$S/followup.log
BENCH_JS=${BENCH_JS:-$R/bench/runner/bench.js}
HELPER=$R/bench/ops/prompt-fixes/rejudge.js
STUDY=$R/bench/ops/prompt-fixes/study.js
CACHE=${CACHE:-/tmp/b-cache}
PROFILE=${AWS_PROFILE_NAME:-default}
PANEL=gpt-5.6-luna,deepseek-3.2,qwen3-coder-next
BLIND_FIX=29a4d449b
D315_FIX=52602f523
BLIND_CAP=${BLIND_CAP:-6}
RESERVE=${RESERVE:-1.10}
ARMS_CAP=${ARMS_CAP:-550}
RUN_LIMIT=${RUN_LIMIT:-100}
HOST_CHECK=${HOST_CHECK:-1}; GIT_CHECK=${GIT_CHECK:-1}
OWN_LOCK=${OWN_LOCK:-/var/tmp/konductor-prompt-fix.lock}
KBIN=${KBIN:-/var/tmp/k2x2/bin/kiro-cli-3.7.0/kiro-cli}
KBIN_PIN=${KBIN_PIN:-0ce273779a370e22d5ea1809a373d320c64c00dba0409a0ed9e9def2ab587874}
SEED=${SEED:-20261127}
# The arm cells: TASK ARM FIRST_REP COUNT EXTRA_FLAGS. Reps are numbered from FIRST_REP; backlog adds reps 4 to 6.
CELLS=(
  "t6-req-data-export vanilla 1 3 --timeout-sec:1200"
  "t6-req-data-export konductor-adaptive 1 3 --timeout-sec:1200"
  "t12-parallel-backlog vanilla 4 3 -"
  "t12-parallel-backlog konductor-adaptive 4 3 -"
)
STEP=
MODE=paid

. "$HERE/../lib.sh"
say() { if [ "${FU_CHILD:-0}" = 1 ]; then echo "[$(date -u +%H:%M)] $*"; else echo "[$(date -u +%H:%M)] $*" | tee -a "$LOG"; fi; }
stop() { say "STOP: $*"; exit 1; }
calc() { node -p "Math.round(($1) * 10000) / 10000"; }

# since: the time of the first paid start of this step; copied ledgers keep the old pass's lines, and spend counts only lines after it.
since() {
  local f=$FU/$STEP.started-at
  [ -s "$f" ] || { mkdir -p "$FU"; date -u +%Y-%m-%dT%H:%M:%S.000Z > "$f"; }
  cat "$f"
}

# extra_of TASK: the --extra-tasks list the v4 judge step used for TASK.
extra_of() {
  if [ "$1" = cx-carddemo-batchday ]; then echo "$S/tasks-c/tasks"; return; fi
  node -p "require('$R/bench/suites/pack.json').extraTasks.map((d) => '$R/bench/' + d).join(',')"
}

# finished_runs: the relative path of every finished vanilla and adaptive run to rejudge, one per line.
finished_runs() {
  find "$OLD" -name 'r*.done' 2> /dev/null | sed "s#^$OLD/##; s#\.done\$##" \
    | grep -E '^(A|B|C)/' | grep -E '/(vanilla|konductor-adaptive)/r[0-9]+$' | grep -v -E '/(t12-cmux-parallel-merge|probe-e2e-explicit-yes)/' | sort
}

copy_run() {
  local src=$OLD/$1 dst=$FU/blind/runs/$1
  [ -d "$dst" ] && return 0
  [ -d "$src" ] || stop "no v4 run $src"
  mkdir -p "$(dirname "$dst")" "$dst.part"
  tar -C "$src" -cf - --exclude=./judge/raw --exclude=./judgments.json --exclude=./judgments-quality.json . | tar -C "$dst.part" -xf - || stop "copy of $src failed"
  mv "$dst.part" "$dst"
}

# git_checks WHAT FIX: R is a clean checkout that holds FIX.
git_checks() {
  [ "$GIT_CHECK" = 0 ] && return 0
  git -C "$R" merge-base --is-ancestor "$2" HEAD 2> /dev/null || stop "$R does not hold $1 ($2)"
  [ -z "$(git -C "$R" status --porcelain)" ] || stop "$R has local changes: use a clean checkout"
}

host_checks() {
  [ "$HOST_CHECK" = 0 ] && return 0
  aws sts get-caller-identity --profile "$PROFILE" > /dev/null 2>&1 || stop "AWS profile $PROFILE is missing or expired; refresh it and rerun"
}

# cue_check: stops unless every bundle of the runs is blind (bench judge --plan prints `arm cues: none` or the count). No model call.
cue_check() {
  local rel out bad=0
  for rel in "${RUNS[@]}"; do
    out=$(node "$BENCH_JS" judge --run "$OLD/$rel" --judges "$PANEL" --judge-backend opencode --aws-export-profile "$PROFILE" \
      --extra-tasks "$(extra_of "$(echo "$rel" | cut -d/ -f2)")" --criteria-pack quality --concurrency 1 --plan 2>&1) || stop "the cue check failed on $rel: $(echo "$out" | tail -1)"
    echo "$out" | grep -q '^arm cues: none' || { say "arm cues still in the bundle of $rel: $(echo "$out" | grep -m1 '^arm cues')"; bad=$((bad + 1)); }
  done
  [ "$bad" = 0 ] || stop "$bad of ${#RUNS[@]} bundles still carry an arm cue (D-324); the blind rejudge does not start"
  say "arm cue check: all ${#RUNS[@]} bundles are blind"
}

blind_one() {
  local U=$FU/blind/runs/$1 task spent left rc=0
  [ -e "$U.judged" ] && return 0
  task=$(echo "$1" | cut -d/ -f2)
  spent=$(node "$HELPER" spent "$FU/blind/runs" "$(since)")
  left=$(calc "$BLIND_CAP - $spent - $RESERVE")
  node -e "process.exit($left > 0 ? 0 : 1)" || stop "cap: USD $spent spent of $BLIND_CAP, and one more call may cost up to $RESERVE; nothing more started"
  say "blind judge $1: USD $spent of $BLIND_CAP, bench budget $left"
  nice -n 10 node "$BENCH_JS" judge --run "$U" --judges "$PANEL" --judge-backend opencode --aws-export-profile "$PROFILE" \
    --extra-tasks "$(extra_of "$task")" --criteria-pack quality --budget-usd "$left" --concurrency 1 >> "$U.judge-quality.log" 2>&1 || rc=$?
  [ "$rc" = 0 ] || stop "judge exit $rc on $1 (see $U.judge-quality.log); rerun to resume"
  touch "$U.judged"
}

blind_rejudge() {
  local rel n runs
  STEP=blind
  git_checks "the blind-bundle fix D-323" "$BLIND_FIX"; host_checks
  mapfile -t RUNS < <(finished_runs)
  n=${#RUNS[@]}
  [ "$n" -gt 0 ] || stop "no finished v4 run under $OLD"
  cue_check
  say "blind rejudge: $n runs, panel $PANEL, cap USD $BLIND_CAP, reserve $RESERVE a call"
  for rel in "${RUNS[@]}"; do copy_run "$rel"; blind_one "$rel"; done
  say "judged $n runs: USD $(node "$HELPER" spent "$FU/blind/runs" "$(since)") of $BLIND_CAP"
  runs=$(printf "$FU/blind/runs/%s\n" "${RUNS[@]}" | paste -sd, -)
  node "$BENCH_JS" report --run "$runs" --baseline vanilla --extra-tasks "$(extra_of x),$S/tasks-c/tasks" --criteria-pack quality \
    --out "$FU/blind/report" > "$FU/blind/report.log" 2>&1 || stop "report failed (see $FU/blind/report.log)"
  say "report: $FU/blind/report/report.md"
}

blind_plan() {
  local rel n=0 live=0 high=0 out h l c cued=
  STEP=blind
  mapfile -t RUNS < <(finished_runs)
  echo "blind quality rejudge (free plan: bench judge --plan on each old run, read only; nothing written)"
  echo "runs: ${#RUNS[@]} finished vanilla and adaptive runs under $OLD; panel $PANEL; cap USD $BLIND_CAP; reserve $RESERVE a call"
  for rel in "${RUNS[@]}"; do
    out=$(node "$BENCH_JS" judge --run "$OLD/$rel" --judges "$PANEL" --judge-backend opencode --aws-export-profile "$PROFILE" \
      --extra-tasks "$(extra_of "$(echo "$rel" | cut -d/ -f2)")" --criteria-pack quality --concurrency 1 --plan 2>&1) || stop "plan failed on $rel: $(echo "$out" | tail -1)"
    l=$(echo "$out" | sed -n 's/.*live calls: \([0-9]*\).*/\1/p' | tail -1)
    live=$((live + ${l:-0}))
    c=$(echo "$out" | grep -m1 '^arm cues: [0-9]' || true)
    [ -z "$c" ] || cued="$cued $rel"
    h=$(echo "$out" | sed -n 's/.*high \$\([0-9.]*\) USD.*/\1/p' | tail -1)
    high=$(node -p "$high + ${h:-0}")
    n=$((n + 1))
  done
  echo "live judge calls: $live (the rest come from the cache); estimate high: USD $(calc "$high") (every call at its p90)"
  echo "within the cap: $(node -p "$high <= $BLIND_CAP ? 'yes' : 'NO'")"
  if [ -z "$cued" ]; then echo "check: arm cues in the bundles: none ($n runs, every bundle blind)"; else echo "check: arm cues in the bundles: STILL PRESENT in${cued} (a paid start would stop)"; fi
  plan_checks "$BLIND_FIX" aws
}

plan_checks() {
  if [ "$GIT_CHECK" = 0 ] || git -C "$R" merge-base --is-ancestor "$1" HEAD 2> /dev/null; then echo "check: R holds $1: yes"; else echo "check: R holds $1: NO (a paid start would stop)"; fi
  [ "$HOST_CHECK" = 0 ] && return 0
  if [ "${2:-aws}" = kiro ]; then
    if "$KBIN" whoami > /dev/null 2>&1; then echo "check: kiro-cli login: ok"; else echo "check: kiro-cli login: NO (run '$KBIN login')"; fi
    return 0
  fi
  if aws sts get-caller-identity --profile "$PROFILE" > /dev/null 2>&1; then echo "check: AWS profile $PROFILE: ok"; else echo "check: AWS profile $PROFILE: NO (refresh it)"; fi
}

arm_flags() {
  case "$1" in
    vanilla) echo "--arms vanilla" ;;
    konductor-adaptive) echo "--arms $(node -p "require('$S/plan.json').adaptiveArm")" ;;
    *) stop "unknown arm $1" ;;
  esac
}

# arm_cell TASK ARM REP EXTRA: one paid run after the cap, pin and login checks.
arm_cell() {
  local task=$1 arm=$2 rep=$3 extra=$4 U here unknown left rc=0
  local -a A=()
  U=$FU/arms/runs/$task/$arm/r$rep
  [ -e "$U.done" ] && return 0
  kiro_pinned "$KBIN" "$KBIN_PIN"
  [ "$HOST_CHECK" = 0 ] || "$KBIN" whoami > /dev/null 2>&1 || stop "Kiro login expired: run '$KBIN login', then this script again (it resumes)"
  read -r here unknown < <(node "$STUDY" spent "$FU/arms/runs")
  [ "${unknown:-0}" = 0 ] || stop "a run of unknown cost is in the ledger; check $FU/arms/runs before going on"
  node -e "process.exit($here + $RUN_LIMIT <= $ARMS_CAP ? 0 : 1)" || stop "cap: $here credits spent of $ARMS_CAP, and one more run may cost up to $RUN_LIMIT"
  left=$(calc "$ARMS_CAP - $here")
  # shellcheck disable=SC2207
  A=($(arm_flags "$arm"))
  A+=(--suite pack --tasks "$task" --replicates 1 --replicate-offset $((rep - 1)) --parallel 1 --repo-root "$R" --hide "$R"
    --isolate unshare --seed "$SEED" --model claude-sonnet-5.5 --effort high --agent-engine v3 --kiro-bin "$KBIN"
    --cache "$CACHE" --budget-credits "$left" --run-credit-limit "$RUN_LIMIT" --out "$U")
  [ "$extra" = - ] || A+=("${extra%%:*}" "${extra#*:}")
  [ -f "$U/run-config.json" ] && A+=(--resume)
  mkdir -p "$(dirname "$U")"
  say "$task $arm r$rep: start (spent $here of $ARMS_CAP credits, run limit $RUN_LIMIT)"
  # shellcheck disable=SC2086
  nice -n 10 node "$BENCH_JS" run "${A[@]}" >> "$U.log" 2>&1 || rc=$?
  say "$task $arm r$rep: exit $rc"
  case "$rc" in
    0) touch "$U.done" ;;
    3) stop "bench credit guard stopped $task $arm r$rep (exit 3)" ;;
    6) stop "login failures (exit 6): run '$KBIN login', then this script again" ;;
    *) stop "bench exit $rc on $task $arm r$rep (see $U.log); rerun to resume" ;;
  esac
}

arms_run() {
  local c
  git_checks "the D-315 self-kill fix" "$D315_FIX"; host_checks
  kiro_pinned "$KBIN" "$KBIN_PIN"
  [ -s "$S/plan.json" ] || stop "no frozen v4 plan at $S/plan.json"
  for c in "${CELLS[@]}"; do
    read -r task arm first count extra <<< "$c"
    for ((k = first; k < first + count; k++)); do arm_cell "$task" "$arm" "$k" "$extra"; done
  done
  say "arms done: $(node "$STUDY" spent "$FU/arms/runs" | cut -d' ' -f1) credits of $ARMS_CAP"
}

arms_plan() {
  local c n=0 runs=0
  echo "t6 with a longer limit and t12-parallel-backlog with more reps (free plan: nothing written, no model call)"
  for c in "${CELLS[@]}"; do
    read -r task arm first count extra <<< "$c"
    echo "  $task $arm r$first..r$((first + count - 1)) $( [ "$extra" = - ] || echo "($extra)" )"
    runs=$((runs + count))
  done
  echo "runs: $runs, one bench call each, parallel 1; pinned kiro-cli $KBIN (sha256 ${KBIN_PIN:0:12}); model claude-sonnet-5.5, effort high"
  echo "cap: $ARMS_CAP credits, run limit $RUN_LIMIT; forecast from v4 means (vanilla t6 7.5, adaptive t6 about 35, vanilla backlog 9, adaptive backlog 33 to 55 a run): about $(node -p "3*7.5+3*35+3*9+3*45") credits"
  echo "new runs: $FU/arms/runs (the v4 runs are never written)"
  kiro_pinned "$KBIN" "$KBIN_PIN" && echo "check: kiro-cli pin: ok"
  plan_checks "$D315_FIX" kiro
  [ -s "$S/plan.json" ] && echo "check: frozen v4 plan: ok" || echo "check: frozen v4 plan: NO"
}

usage() { echo "usage: bash $0 blind-rejudge|arms [--plan | --foreground]"; exit 64; }
[ $# -ge 1 ] || usage
CMD=$1; shift
case "$CMD" in blind-rejudge|arms) ;; *) usage ;; esac
for a in "$@"; do
  case "$a" in --plan) MODE=plan ;; --foreground) MODE=fg ;; *) usage ;; esac
done
case "$FU/" in "$OLD"/*) echo "follow-up output must not be under the old runs"; exit 1 ;; esac
run_step() { if [ "$CMD" = arms ]; then arms_run; else blind_rejudge; fi; }
case "$MODE" in
  plan) if [ "$CMD" = arms ]; then arms_plan; else blind_plan; fi ;;
  fg) mkdir -p "$FU"; exec 9> "$OWN_LOCK"; flock -n 9 || stop "another prompt-fix step holds $OWN_LOCK"; run_step ;;
  paid)
    mkdir -p "$FU"
    FU_CHILD=1 setsid nohup bash "$0" "$CMD" --foreground >> "$LOG" 2>&1 < /dev/null &
    echo "$CMD started (pid $!). Watch: tail -f $LOG" ;;
esac
