#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-rerun-v5.sh: the LITE and STANDARD reruns, vanilla against konductor-adaptive-v5q (the PR stack top plus the v5q edits), on the
# current bench (reports/lite-standard-rerun-plan-2026-11-30.md). Owner terminal only; each step needs the owner's approval of its cap.
#
#   bash run-rerun-v5.sh STEP --plan          free: the runs, the forecast, the cap to approve, the hard limits, the time and every reason a
#                                             paid start would refuse; its only write is the v5q arm (built and frozen once)
#   bash run-rerun-v5.sh STEP --prepare-only  free: one bench call that builds and trial-installs both arms; no agent runs
#   CAP=<n> bash run-rerun-v5.sh STEP         PAID: detaches (setsid nohup) and logs to $LOG; --foreground runs it in this terminal
# STEP:
#   lite           Kiro, the LITE tasks the current gate lets run, 3 reps (credits)
#   standard-a     Kiro, the STANDARD tasks, rep 1 (credits)
#   standard-b     Kiro, the STANDARD tasks, rep 2; starts only when standard-a is clean (10% or less broken per arm)
#   claude-a       Claude Code, the STANDARD tasks, rep 1 (USD, needs CC_AWS_PROFILE)
#   claude-b       Claude Code, rep 2; starts only when claude-a is clean
#   judge-lite     PAID (USD, JUDGE_CAP): the blind quality pack on every finished lite run, then the report
#   judge-standard PAID (USD, JUDGE_CAP): the same on every finished standard and Claude Code run
#
# The folders are new ($S, default /var/tmp/konductor-rerun-v5); the old study folders are never opened. The arm is the frozen v5q arm of
# run-v4-followups.sh (built from R's edits, tree sha256 checked, R must stay at the commit it was frozen at). Rules, as the v5q step:
# the pinned kiro-cli 3.7.0 (sha256 checked before every run), the fixed runner (D-314, D-315, --no-telemetry), a clean R, the study lock
# OWN_LOCK held for the whole step, a hard limit on every run (credits, or claude's own USD 8), one bench call per run, vanilla then v5q
# for each task. A run starts only when its hard limit is left under CAP; from 60% of CAP, only while spent plus the runs left (forecast)
# stay within it. No default cap: CAP (JUDGE_CAP for the judge steps) must be set by the owner, who has not approved any yet. Before
# each run the step waits (up to WAIT_MAX seconds, then stops; rerun resumes) for no other bench run, the heavy lock free and host
# load under 4. The task gate (lite-helper.js gate or standard/helper.js plan) is frozen at the first paid start.
# Test overrides (each needs a test OWN_LOCK, D-332): everything run-v4-followups.sh takes, plus GATE_LITE, GATE_STD (gate files), STAGE_JS,
# CLAUDE_BIN, HEAVY_LOCK, WAIT_MAX, WAIT_STEP.
set -u -o pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
export FOLLOWUP_LIB=1 FOLLOWUP_DEFAULT_S=/var/tmp/konductor-rerun-v5
. "$HERE/run-v4-followups.sh"

RR=$S/rerun
LOG=$S/rerun.log
RP=$R/bench/ops/prompt-fixes/rerun-plan.js
LITE_HELPER=$R/bench/ops/workspace/lite-helper.js
STD_HELPER=$R/bench/scenarios/konductor/standard/helper.js
STAGE_JS=${STAGE_JS:-$STD_HELPER}
COST=${COST:-${KONDUCTOR_WS:-}/reports/lock-table-and-lite-proposal-2026-11-21-data/lite.json}
HEAVY_LOCK=${HEAVY_LOCK:-/var/tmp/konductor-heavy.lock}
WAIT_MAX=${WAIT_MAX:-3600}; WAIT_STEP=${WAIT_STEP:-60}
CAP=${CAP:-}
JUDGE_CAP=${JUDGE_CAP:-}
CC_AWS_PROFILE=${CC_AWS_PROFILE:-}
CLAUDE_BIN=${CLAUDE_BIN:-}
CC_MODEL=${CC_MODEL:-us.anthropic.claude-sonnet-5-5}
OLD_STUDIES="/var/tmp/konductor-standard-v2 /var/tmp/konductor-standard-v1 /var/tmp/konductor-prompt-fix-v4"
STEPS_ALL="lite standard-a standard-b claude-a claude-b judge-lite judge-standard"
GATE_FILE=
KIND=kiro
STEP=
MODE=paid
TMP_FILES=()

# kind_of STEP: kiro, claude or judge.
kind_of() { case "$1" in claude-*) echo claude ;; judge-*) echo judge ;; *) echo kiro ;; esac; }
# gate_name STEP: lite or standard.
gate_name() { case "$1" in lite|judge-lite) echo lite ;; *) echo standard ;; esac; }

# lite_tasks: the LITE task list of run-lite-konductor-v2.sh (read from it, so the two never differ).
lite_tasks() { (KONDUCTOR_WS=${KONDUCTOR_WS:-/x} LITE_LIB=1 . "$HERE/run-lite-konductor-v2.sh" > /dev/null 2>&1; echo "$TASKS"); }

# make_gate NAME OUT: the task gate of the current bench in R, as JSON. A test gives GATE_LITE or GATE_STD.
make_gate() {
  local name=$1 out=$2 override=GATE_LITE
  [ "$name" = standard ] && override=GATE_STD
  if [ -n "${!override:-}" ]; then cp -- "${!override}" "$out"; return 0; fi
  if [ "$name" = lite ]; then node "$LITE_HELPER" gate "$R" "$COST" "$(lite_tasks)" > "$out" || stop "the LITE task gate failed"
  else node "$STD_HELPER" plan "$R" "$COST" > "$out" || stop "the STANDARD task gate failed"; fi
}

# reduced_lite STEP: prints why LITE may not run when the gate skips a task (DEBT D-334: the owner will not run a reduced LITE); else nothing.
reduced_lite() {
  local n
  [ "$1" = lite ] || return 0
  n=$(gate_js "(g.skipped || []).length")
  [ "$n" = 0 ] || echo "the LITE gate skips $n of $(gate_js "g.run.length + (g.skipped || []).length") tasks (D-334): a reduced LITE is not run; recheck them first (run-debt-d334-recheck.sh)"
}

# gate_for STEP: sets GATE_FILE: the frozen gate when there is one, else a fresh temp one (only a paid start freezes it).
gate_for() {
  local name; name=$(gate_name "$1")
  if [ -s "$RR/gate-$name.json" ]; then GATE_FILE=$RR/gate-$name.json; return 0; fi
  GATE_FILE=$(mktemp "${TMPDIR:-/tmp}/rerun-gate-$name.XXXXXX")
  TMP_FILES+=("$GATE_FILE")
  make_gate "$name" "$GATE_FILE"
}
cleanup() { [ "${#TMP_FILES[@]}" -eq 0 ] || rm -f -- "${TMP_FILES[@]}"; }
trap cleanup EXIT

# freeze_gate STEP: the first paid start copies the gate into the study folder; later starts read that copy.
freeze_gate() {
  local name; name=$(gate_name "$1")
  mkdir -p "$RR"
  if [ ! -s "$RR/gate-$name.json" ]; then cp -- "$GATE_FILE" "$RR/gate-$name.json"; say "the $name task gate is frozen: $RR/gate-$name.json"; fi
  GATE_FILE=$RR/gate-$name.json
}

# gate_js EXPR: prints EXPR evaluated over the gate file as g.
gate_js() { node -p "const g = JSON.parse(require('fs').readFileSync('$GATE_FILE', 'utf8')); $1"; }

# quiet_why: empty when the host is free for one run, else why not.
quiet_why() {
  flock -n "$HEAVY_LOCK" true 2> /dev/null || { echo "the heavy lock $HEAVY_LOCK is held"; return 0; }
  [ "$HOST_CHECK" = 0 ] && return 0
  pgrep -f 'bench/runner/bench[.]js run' > /dev/null && { echo "another bench.js run is running"; return 0; }
  awk -v l="$(cut -d' ' -f1 /proc/loadavg)" 'BEGIN { exit !(l >= 4) }' && echo "load $(cut -d' ' -f1 /proc/loadavg) is 4 or more"
  return 0
}
wait_quiet() {
  local waited=0 why
  while why=$(quiet_why); [ -n "$why" ]; do
    [ "$waited" -lt "$WAIT_MAX" ] || stop "$why for ${waited}s; nothing more started; rerun this command later (it resumes)"
    say "waiting: $why (waited ${waited}s)"; sleep "$WAIT_STEP"; waited=$((waited + WAIT_STEP))
  done
}

# spent_of DIR: the spend under DIR in the step's unit, and the count of runs of unknown cost: "<spent> <unknown>".
spent_of() {
  if [ "$KIND" = claude ]; then echo "$(node "$STD_HELPER" usd-spent "$R" "$1") 0"; else node "$STUDY" spent "$1"; fi
}

# clean_check WHAT ARMS DIR: stops unless the finished cells under DIR are clean (10% or less broken per arm, both arms ran).
clean_check() {
  local what=$1 arms=$2 dir=$3
  local -a dirs=()
  mapfile -t dirs < <(find "$dir" -name run-config.json -printf '%h\n' 2> /dev/null | sort)
  [ "${#dirs[@]}" -gt 0 ] || stop "$what: no finished run to check"
  node "$STAGE_JS" stage "$R" --arms "$arms" "${dirs[@]}" > "$RR/clean-check.txt" 2>&1 || stop "$what is not clean (see $RR/clean-check.txt); nothing more started"
  say "$what is clean"
}

# cell_arm ARM: the --arms value of a Kiro or Claude Code cell.
cell_arm() {
  case "$1" in
    vanilla) echo vanilla ;;
    konductor-adaptive-v5q) echo "$ARM_V5Q" ;;
    cc-vanilla) echo cc-vanilla ;;
    cc-konductor-adaptive-v5q) echo "cc-$ARM_V5Q" ;;
    *) stop "unknown arm $1" ;;
  esac
}

# run_cell STEP BATCH TASK ARM REP: one paid run after every check; a refusal stops the step.
run_cell() {
  local step=$1 batch=$2 task=$3 arm=$4 rep=$5 U here unknown why lim left rc=0
  local -a A=() LOCK=()
  U=$RR/$step/$batch/$task/$arm/r$rep
  [ -e "$U.done" ] && return 0
  wait_quiet
  kiro_pinned "$KBIN" "$KBIN_PIN"
  v5q_pinned || stop "$R moved while $step ran; nothing more started"
  read -r here unknown < <(spent_of "$RR/$step")
  [ "${unknown:-0}" = 0 ] || stop "a run of unknown cost is in the ledger; check $RR/$step before going on"
  why=$(node "$RP" may-start "$step" "$GATE_FILE" "$RR/$step" "$here" "$arm" "$task" "$CAP") || stop "$why; nothing more started"
  lim=$(node "$RP" limit "$step" "$GATE_FILE" "$task" "$arm")
  left=$(calc "$CAP - $here")
  if [ "$KIND" = claude ]; then
    [ "$HOST_CHECK" = 0 ] || aws sts get-caller-identity --profile "$CC_AWS_PROFILE" > /dev/null 2>&1 || stop "AWS credentials for profile $CC_AWS_PROFILE expired; refresh them and rerun"
    A=(--suite pack --tasks "$task" --arms "$(cell_arm "$arm")" --replicates 1 --replicate-offset $((rep - 1)) --parallel 1 --repo-root "$R" --hide "$R"
      --isolate unshare --seed "$SEED" --claude-bin "$CLAUDE_BIN" --model "$CC_MODEL" --effort high --run-budget-usd "$lim"
      --aws-profile "$CC_AWS_PROFILE" --budget-usd "$left" --out "$U")
  else
    [ "$HOST_CHECK" = 0 ] || "$KBIN" whoami > /dev/null 2>&1 || stop "Kiro login expired: run '$KBIN login', then this script again (it resumes)"
    A=(--suite pack --tasks "$task" --arms "$(cell_arm "$arm")" --replicates 1 --replicate-offset $((rep - 1)) --parallel 1 --repo-root "$R" --hide "$R"
      --isolate unshare --seed "$SEED" --model claude-sonnet-5.5 --effort high --agent-engine v3 --kiro-bin "$KBIN" --python "$PY312"
      --cache "$CACHE" --budget-credits "$left" --run-credit-limit "$lim" --run-credit-limit-mode hard --out "$U")
  fi
  [ -f "$U/run-config.json" ] && A+=(--resume)
  [ "$batch" = t9 ] && LOCK=(flock -x "$HEAVY_LOCK")
  mkdir -p "$(dirname "$U")"
  say "$step $batch $task $arm r$rep: start (spent $here of $CAP, hard limit $lim)"
  "${LOCK[@]}" nice -n 10 node "$BENCH_JS" run "${A[@]}" >> "$U.log" 2>&1 || rc=$?
  say "$step $batch $task $arm r$rep: exit $rc, spent $(spent_of "$RR/$step" | cut -d' ' -f1)"
  cell_exit "$rc" "$step $task $arm r$rep" "$U"
}

# refusals STEP: every free check a paid start makes, one reason a line on stdout (none when all pass). No stop, so --plan lists them all.
refusals() {
  local step=$1 why kind
  kind=$(kind_of "$step")
  if [ "$kind" = judge ]; then
    [ -n "$JUDGE_CAP" ] || echo "no judge cap approved: set JUDGE_CAP (USD)"
    [ "$GIT_CHECK" = 0 ] || git -C "$R" merge-base --is-ancestor "$BLIND_FIX" HEAD 2> /dev/null || echo "$R does not hold the blind-bundle fix D-324 ($BLIND_FIX)"
    [ "$HOST_CHECK" = 0 ] || aws sts get-caller-identity --profile "$PROFILE" > /dev/null 2>&1 || echo "AWS profile $PROFILE (judges) is missing or expired"
    lock_free || echo "$OWN_LOCK is held by another prompt-fix step"
    return 0
  fi
  [ -n "$CAP" ] || echo "no cap approved: set CAP (this step's proposed cap is above)"
  why=$(runner_why); [ -z "$why" ] || echo "$why"
  { [ -f "$KBIN" ] && [ "$(sha256sum "$KBIN" | cut -d' ' -f1)" = "$KBIN_PIN" ]; } || echo "$KBIN is not the pinned kiro-cli 3.7.0 (sha256 ${KBIN_PIN:0:12})"
  lock_free || echo "$OWN_LOCK is held by another prompt-fix step"
  why=$(quiet_why); [ -z "$why" ] || echo "the host is busy now: $why (a paid start waits up to ${WAIT_MAX}s for it)"
  if [ "$kind" = claude ]; then
    [ -n "$CC_AWS_PROFILE" ] || echo "no CC_AWS_PROFILE: the AWS profile whose keys claude may use"
    [ -x "$CLAUDE_BIN" ] || echo "no claude binary (set CLAUDE_BIN)"
    [ "$HOST_CHECK" = 0 ] || { [ -n "$CC_AWS_PROFILE" ] && aws sts get-caller-identity --profile "$CC_AWS_PROFILE" > /dev/null 2>&1; } || echo "AWS profile ${CC_AWS_PROFILE:-(none)} is missing or expired"
  else
    [ -x "$PY312" ] || echo "no Python 3.12: set PY312"
    [ "$HOST_CHECK" = 0 ] || "$KBIN" whoami > /dev/null 2>&1 || echo "kiro-cli login: run '$KBIN login'"
  fi
  if [ "$step" = lite ]; then gate_for "$step"; reduced_lite "$step"; fi
  case "$step" in
    standard-b) [ -e "$RR/standard-a.finished" ] || echo "standard-a is not finished: standard-b starts only after it, and only when it is clean" ;;
    claude-b) [ -e "$RR/claude-a.finished" ] || echo "claude-a is not finished: claude-b starts only after it, and only when it is clean" ;;
  esac
  return 0
}

# print_refusals STEP: the refusal lines of --plan.
print_refusals() {
  local r
  r=$(refusals "$1")
  if [ -z "$r" ]; then echo "a paid start: no refusal"; else echo "a paid start would refuse or wait:"; echo "$r" | sed 's/^/  - /'; fi
}

# plan_run STEP: --plan of a run step.
plan_run() {
  local step=$1 name n
  name=$(gate_name "$step")
  v5q_arm
  gate_for "$step"
  echo "$step (free plan: nothing started, no model call; the v5q arm is built and frozen under $V5Q once)"
  node "$RP" lines "$step" "$GATE_FILE"
  echo "new runs: $RR/$step (the old studies $OLD_STUDIES are never opened)"
  if [ -s "$V5Q/plan.json" ]; then
    echo "arm: ${ARM_V5Q%%=*} (variantHash $(node "$V5QP" get "$V5Q" variantHash | cut -c1-12), konductor base $(node "$V5QP" get "$V5Q" konductorSha | cut -c1-9), bench $(node "$V5QP" get "$V5Q" benchSha | cut -c1-9))"
  else
    echo "arm: $ARM_V5Q (a given arm spec, not frozen here)"
  fi
  n=$(gate_js "(g.skipped || []).length")
  echo "task gate ($name): $(gate_js "g.run.length") run, $n skipped$([ -s "$RR/gate-$name.json" ] && echo ' (frozen)' || echo ' (fresh, frozen at the first paid start)')"
  gate_js "(g.skipped || []).map((s) => '  skipped ' + s.id + ': ' + s.why).join('\n')"
  print_refusals "$step"
}

# prepare_only STEP: one bench call that builds and trial-installs both arms (--prepare-only), no agent.
prepare_only() {
  local step=$1 po rc=0 tasks
  local -a A=()
  find_py312
  v5q_arm
  gate_for "$step"
  tasks=$(gate_js "g.run.map((t) => t.id).join(',')")
  po=$(mktemp -d "${TMPDIR:-/tmp}/rerun-prepare.XXXXXX")
  if [ "$KIND" = claude ]; then
    A=(--arms "cc-vanilla,cc-$ARM_V5Q" --claude-bin "$CLAUDE_BIN" --model "$CC_MODEL" --effort high --run-budget-usd 8 --aws-profile "${CC_AWS_PROFILE:-default}" --budget-usd 200)
  else
    A=(--arms "vanilla,$ARM_V5Q" --model claude-sonnet-5.5 --effort high --agent-engine v3 --kiro-bin "$KBIN" --python "$PY312" --cache "$CACHE" --budget-credits 1000 --run-credit-limit 30)
  fi
  say "prepare-only $step (no agent started)"
  nice -n 10 node "$BENCH_JS" run --suite pack --tasks "$tasks" --replicates 1 --parallel 1 --repo-root "$R" --hide "$R" --isolate unshare --seed "$SEED" "${A[@]}" --out "$po" --prepare-only || rc=$?
  rmdir -- "$po" 2> /dev/null
  if [ "$rc" = 0 ]; then say "prepare-only passed (both arms prepared, no agent started)"; else say "prepare-only FAILED (exit $rc)"; fi
  return "$rc"
}

# run_step STEP: the paid step.
run_step() {
  local step=$1 why batch task arm rep prev=
  [ -n "$CAP" ] || stop "no cap approved: set CAP (see --plan for the proposed cap); nothing started"
  why=$(runner_why); [ -z "$why" ] || stop "$why"
  kiro_pinned "$KBIN" "$KBIN_PIN"
  find_py312
  if [ "$KIND" = claude ]; then
    [ -n "$CC_AWS_PROFILE" ] || stop "a Claude Code step needs CC_AWS_PROFILE"
    [ -x "$CLAUDE_BIN" ] || stop "no claude binary: set CLAUDE_BIN"
  fi
  v5q_arm
  gate_for "$step"
  why=$(reduced_lite "$step"); [ -z "$why" ] || stop "$why"
  freeze_gate "$step"
  case "$step" in
    standard-b) [ -e "$RR/standard-a.finished" ] || stop "standard-a is not finished; standard-b starts only after it"; clean_check "standard-a" "vanilla,${ARM_V5Q%%=*}" "$RR/standard-a" ;;
    claude-b) [ -e "$RR/claude-a.finished" ] || stop "claude-a is not finished; claude-b starts only after it"; clean_check "claude-a" "cc-vanilla,cc-${ARM_V5Q%%=*}" "$RR/claude-a" ;;
  esac
  mkdir -p "$RR/$step"
  while read -r batch task arm rep; do
    if [ "$step" = lite ] && [ -n "$prev" ] && [ "$rep" != "$prev" ]; then clean_check "lite rep $prev" "vanilla,${ARM_V5Q%%=*}" "$RR/lite"; fi
    prev=$rep
    run_cell "$step" "$batch" "$task" "$arm" "$rep"
  done < <(node "$RP" cells "$step" "$GATE_FILE")
  touch "$RR/$step.finished"
  say "$step done: $(spent_of "$RR/$step" | cut -d' ' -f1) of $CAP"
}

# ---- judging
judge_roots() { case "$1" in judge-lite) echo "lite" ;; *) echo "standard-a standard-b claude-a claude-b" ;; esac; }
# finished_in ROOT: the finished runs under $RR/ROOT as BATCH/TASK/ARM/rN, one a line.
finished_in() { find "$RR/$1" -name 'r*.done' 2> /dev/null | sed "s#^$RR/$1/##; s#\\.done\$##" | sort; }

# judge_plan STEP: --plan of a judge step, from the runs finished so far and the forecast of the runs to come.
judge_plan() {
  local step=$1 root n=0 total=0
  for root in $(judge_roots "$step"); do
    n=$((n + $(finished_in "$root" | wc -l)))
    gate_for "$root"
    total=$((total + $(node "$RP" cells "$root" "$GATE_FILE" | wc -l)))
  done
  echo "$step (free plan: counts only; no model call)"
  echo "runs finished now: $n of $total expected; panel $PANEL; the blind quality pack, the cue check (D-324) first"
  echo "forecast: USD $(calc "$total * 0.0204") mean to $(calc "$total * 0.0297") at p90 for $total runs (the v2 quality-pack plan, per run); proposed JUDGE_CAP USD $(node -p "Math.ceil($total * 0.0297 * 1.3)") (30% over the p90 total)"
  echo "a run is judged once (.judged mark); before each run spent plus a reserve of USD $RESERVE must stay within the cap; the old studies are not touched"
  print_refusals "$step"
}

judge_step() {
  local step=$1 root rel j others jcap total=0
  [ -n "$JUDGE_CAP" ] || stop "no judge cap approved: set JUDGE_CAP (USD); nothing started"
  STEP=$step
  git_checks "the blind-bundle fix D-324" "$BLIND_FIX"; host_checks
  for root in $(judge_roots "$step"); do
    mapfile -t RUNS < <(finished_in "$root")
    [ "${#RUNS[@]}" -gt 0 ] || continue
    cue_check "$RR/$root"
    for rel in "${RUNS[@]}"; do
      others=0
      for j in $(judge_roots "$step"); do [ "$j" = "$root" ] || others=$(calc "$others + $(node "$HELPER" spent "$RR/$j" "$(since)")"); done
      jcap=$(calc "$JUDGE_CAP - $others")
      judge_one "$RR/$root" "$rel" "$jcap"
      total=$((total + 1))
    done
  done
  [ "$total" -gt 0 ] || stop "no finished run under $RR for $step"
  say "judged $total runs under $step"
  report_for "$step"
}

# report_for STEP: the bench report per harness (Kiro against vanilla, Claude Code against cc-vanilla). No model call.
report_for() {
  local step=$1 root out=$RR/report-$1 kiro cc
  kiro=$(for root in $(judge_roots "$step"); do case "$root" in claude-*) ;; *) finished_in "$root" | sed "s#^#$RR/$root/#" ;; esac; done | paste -sd, -)
  cc=$(for root in $(judge_roots "$step"); do case "$root" in claude-*) finished_in "$root" | sed "s#^#$RR/$root/#" ;; esac; done | paste -sd, -)
  mkdir -p "$out"
  if [ -n "$kiro" ]; then node "$BENCH_JS" report --run "$kiro" --baseline vanilla --extra-tasks "$(extra_of x)" --criteria-pack quality --out "$out/kiro" > "$out/kiro.log" 2>&1 || stop "report failed (see $out/kiro.log)"; fi
  if [ -n "$cc" ]; then node "$BENCH_JS" report --run "$cc" --baseline cc-vanilla --extra-tasks "$(extra_of x)" --criteria-pack quality --out "$out/claude" > "$out/claude.log" 2>&1 || stop "report failed (see $out/claude.log)"; fi
  say "reports under $out"
}

usage() { echo "usage: bash $0 $(echo "$STEPS_ALL" | tr ' ' '|') [--plan | --prepare-only | --foreground]"; exit 64; }
[ $# -ge 1 ] || usage
STEP=$1; shift
case " $STEPS_ALL " in *" $STEP "*) ;; *) usage ;; esac
for a in "$@"; do
  case "$a" in --plan) MODE=plan ;; --prepare-only) MODE=prep ;; --foreground) MODE=fg ;; *) usage ;; esac
done
KIND=$(kind_of "$STEP")
for d in $OLD_STUDIES; do
  case "$S/" in "$d"/*) echo "the rerun folder $S must not be an old study folder"; exit 1 ;; esac
done
find_py312
[ -n "$CLAUDE_BIN" ] || CLAUDE_BIN=$(ls -d "$HOME"/.toolbox/tools/claude-code/*/claude 2> /dev/null | sort -V | tail -1)
RERUN_LOCK_MSG="another prompt-fix or rerun step holds $OWN_LOCK; nothing started. Wait for it to end (tail $LOG), then rerun"
case "$MODE" in
  plan) if [ "$KIND" = judge ]; then judge_plan "$STEP"; else plan_run "$STEP"; fi ;;
  prep) [ "$KIND" != judge ] || stop "$STEP has no prepare-only"; prepare_only "$STEP" ;;
  fg)
    mkdir -p "$S"; trace_lock; exec 9> "$OWN_LOCK"; flock -n 9 || stop "$RERUN_LOCK_MSG"
    if [ "$KIND" = judge ]; then judge_step "$STEP"; else run_step "$STEP"; fi ;;
  paid)
    if [ "$KIND" = judge ]; then
      [ -n "$JUDGE_CAP" ] || { echo "STOP: no judge cap approved: set JUDGE_CAP (USD); nothing started"; exit 1; }
    else
      [ -n "$CAP" ] || { echo "STOP: no cap approved: set CAP (see --plan for the proposed cap); nothing started"; exit 1; }
    fi
    lock_free || { echo "STOP: $RERUN_LOCK_MSG"; exit 1; }
    mkdir -p "$S"
    FU_CHILD=1 setsid nohup bash "$0" "$STEP" --foreground >> "$LOG" 2>&1 < /dev/null &
    echo "$STEP started (pid $!). Watch: tail -f $LOG" ;;
esac
