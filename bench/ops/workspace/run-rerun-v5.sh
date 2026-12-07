#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-rerun-v5.sh: the bench's LITE and STANDARD runs, vanilla against konductor built from one main commit (konductor-main), and the
# full pass (both runs, the blind judges, the reports) in one command. Owner terminal only; a paid start needs the owner's cap.
# Plan: reports/clean-lite-standard-run-plan-2026-12-02.md.
#
#   ARM_FROM=<main sha> bash run-rerun-v5.sh lite|standard|full --plan          free: runs, forecast against the cap, hard limits, time,
#                                                                              the arm and pins, and every reason a paid start would refuse
#   ARM_FROM=<main sha> bash run-rerun-v5.sh lite|standard|full --prepare-only  free: one bench call a gate that installs both arms; no agent
#   ARM_FROM=<main sha> CAP=<credits> [JUDGE_CAP=<USD>] bash run-rerun-v5.sh lite|standard|full
#                                         PAID: detaches (setsid nohup) and logs to $LOG; --foreground runs it in this terminal
# MODE:
#   lite      the LITE tasks the current gate lets run (run-lite-konductor-v2.sh's list; a reduced LITE is refused, D-334), 3 reps
#   standard  the STANDARD tasks (standard/helper.js plan), 1 rep; STD_REPS=2 runs rep 2 too, after a clean check of rep 1
#   full      lite, then standard, then the blind quality pack on every lite run, then on every standard run, then the reports, in
#             that order. CAP covers both runs' credits, JUDGE_CAP (USD) both judge passes; a CAP under the expected total is refused.
#
# The arm: ARM_FROM is a konductor commit on origin/main; the arm is the bench's git-ref arm konductor-main=<full sha>. The first paid
# start freezes it in $S/arm/plan.json with the checkout's commit; every later start and every run checks both (the checkout pin).
# ARM_NAME=<name> (not konductor-main) runs a commit off main instead, such as open PRs stacked on main, as <name>=<full sha>; the
# commit must sit on a branch. Run it beside a konductor-main study of the main commit it stacks on to compare the two.
# The study folder: $S, default /var/tmp/konductor-bench-<sha12> of ARM_FROM, so each main commit gets its own; old study folders
# are refused. Before each run: the pinned kiro-cli 3.7.0 (sha256), the checkout pin, the spend of this mode under CAP with the run's
# hard limit (from 60% of CAP, also the runs left), no run of unknown cost, and a quiet host (no other bench run, the heavy lock
# free, load under 4; waits up to WAIT_MAX s, then stops, and a rerun resumes). Before the step it waits, holding no lock, for the
# paid queue (the owner queue, the study chain, studies R and T, the chain batches, every ctx test) and stops when one of them
# ended without its report. A transient kiro-cli service error is retried inside the runner (runner/lib/transient.js, RETRY_FIX
# must be in the checkout). After each LITE rep and each step, every run is scanned for a refused reference read; one stops the
# mode and writes $RR/REFUSED (remove it by hand after the install is fixed). The judge panel is $PANEL (three families, none
# Claude, the agent's). Every step is resumable: a done run, a judged run and a finished step are skipped; the reports are rebuilt.
# Test overrides (each needs a test OWN_LOCK, D-332): everything run-v4-followups.sh takes, plus ARM_SPEC (an arm spec, no freeze),
# GATE_LITE, GATE_STD (gate files), STAGE_JS, HEAVY_LOCK, WAIT_MAX, WAIT_STEP, QUEUE_LOCK, REST_LOCK, QW_RR, QW_RT, DBROOT,
# TEST_DIRS, POLL_S, QWAIT_MAX.
set -u -o pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
ARM_FROM=${ARM_FROM:-}
ARM_SHA=
if [ -n "$ARM_FROM" ]; then
  ARM_SHA=$(git -C "$HERE" rev-parse --verify -q "$ARM_FROM^{commit}") || { echo "STOP: ARM_FROM $ARM_FROM is not a commit in this checkout (git fetch origin first)"; exit 1; }
fi
export FOLLOWUP_LIB=1 FOLLOWUP_DEFAULT_S=/var/tmp/konductor-bench${ARM_SHA:+-${ARM_SHA:0:12}}
. "$HERE/run-v4-followups.sh"

for v in ARM_SPEC QUEUE_LOCK REST_LOCK QW_RR QW_RT DBROOT TEST_DIRS; do
  if [ -n "${!v:-}" ] && [ "$OWN_LOCK" = "$REAL_LOCK" ]; then echo "refusing: $v is set (a test override) but OWN_LOCK is not a test lock; set OWN_LOCK too (D-332)" >&2; exit 2; fi
done

RR=$S/rerun
LOG=$S/rerun.log
ARMD=$S/arm
ARM_NAME=${ARM_NAME:-konductor-main}
ARM_SPEC=${ARM_SPEC:-}
ARM=
RP=$R/bench/ops/prompt-fixes/rerun-plan.js
LITE_HELPER=$R/bench/ops/workspace/lite-helper.js
STD_HELPER=$R/bench/scenarios/konductor/standard/helper.js
STAGE_JS=${STAGE_JS:-$STD_HELPER}
COST=${COST:-${KONDUCTOR_WS:-}/reports/lock-table-and-lite-proposal-2026-11-21-data/lite.json}
HEAVY_LOCK=${HEAVY_LOCK:-/var/tmp/konductor-heavy.lock}
WAIT_MAX=${WAIT_MAX:-3600}; WAIT_STEP=${WAIT_STEP:-60}
# The paid queue this mode runs after (the locks run-ctx-test.sh waits on, and every ctx test's folder).
QUEUE_LOCK=${QUEUE_LOCK:-/var/tmp/konductor-owner-queue.lock}
REST_LOCK=${REST_LOCK:-/var/tmp/konductor-prompt-fix-v4/rest.lock}
QW_RR=${QW_RR:-/var/tmp/konductor-refs-split}
QW_RT=${QW_RT:-/var/tmp/konductor-refs-tail}
DBROOT=${DBROOT:-/var/tmp/konductor-debt}
CHAIN_BATCHES='P1 P2 P3 P4 CC OC CA'
TEST_DIRS=${TEST_DIRS:-$(node -e 'const fs = require("fs"), d = process.argv[1]; for (const f of fs.readdirSync(d).filter((x) => x.endsWith(".manifest.json")).sort()) { const m = JSON.parse(fs.readFileSync(d + "/" + f, "utf8")); if (m.folder) console.log(m.folder); }' "$R/bench/suites" 2> /dev/null)}
POLL_S=${POLL_S:-300}; QWAIT_MAX=${QWAIT_MAX:-0}
# The runner's retry of a transient kiro-cli service error (list-models, whoami), 3 tries.
RETRY_FIX=cb216048b
CAP=${CAP:-}
JUDGE_CAP=${JUDGE_CAP:-}
OLD_STUDIES="/var/tmp/konductor-standard-v2 /var/tmp/konductor-standard-v1 /var/tmp/konductor-prompt-fix-v4 /var/tmp/konductor-rerun-v5"
MODES_ALL="lite standard full"
GATE_FILE=
MODE_ARG=
STEP=
MODE=paid

# steps_of MODE: the run steps of a mode, in paid order. The step names are rerun-plan.js's (standard is its standard-a, rep 1).
# STD_REPS=2 adds rep 2 (standard-b) after a clean standard-a, the 2 runs a task of the last STANDARD study.
STD_REPS=${STD_REPS:-1}
case "$STD_REPS" in 1) STD_STEPS=standard-a ;; 2) STD_STEPS="standard-a standard-b" ;; *) echo "STOP: STD_REPS must be 1 or 2, not $STD_REPS"; exit 1 ;; esac
steps_of() { case "$1" in lite) echo lite ;; standard) echo "$STD_STEPS" ;; *) echo "lite $STD_STEPS" ;; esac; }
# gate_name STEP: lite or standard.
gate_name() { case "$1" in lite) echo lite ;; *) echo standard ;; esac; }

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
  # One temp folder for the process: a gate made in a $(...) subshell is reused and still removed on exit.
  GATE_FILE=$GATE_TMP/gate-$name.json
  [ -s "$GATE_FILE" ] || make_gate "$name" "$GATE_FILE"
}
GATE_TMP=$(mktemp -d "${TMPDIR:-/tmp}/rerun-gates.XXXXXX")
trap 'rm -rf -- "$GATE_TMP"' EXIT

# freeze_gate STEP: the first paid start copies the gate into the study folder; later starts read that copy.
freeze_gate() {
  local name; name=$(gate_name "$1")
  mkdir -p "$RR"
  if [ ! -s "$RR/gate-$name.json" ]; then cp -- "$GATE_FILE" "$RR/gate-$name.json"; say "the $name task gate is frozen: $RR/gate-$name.json"; fi
  GATE_FILE=$RR/gate-$name.json
}

# gate_js EXPR: prints EXPR evaluated over the gate file as g.
gate_js() { node -p "const g = JSON.parse(require('fs').readFileSync('$GATE_FILE', 'utf8')); $1"; }
# plan_js STEP EXPR: prints EXPR over rerun-plan.js's plan of STEP (p) on the current gate.
plan_js() { node -p "const p = require('$RP').plan('$1', JSON.parse(require('fs').readFileSync('$GATE_FILE', 'utf8'))); $2"; }

# ---- the arm and the pins
arm_get() { node -p "JSON.parse(require('fs').readFileSync('$ARMD/plan.json', 'utf8'))['$1']"; }
bench_head() { git -C "$R" rev-parse HEAD 2> /dev/null; }

# arm_why: empty when the arm can be used now, else why not (no ARM_FROM, not on main, a study frozen for another commit, R moved).
arm_why() {
  [ -z "$ARM_SPEC" ] || return 0
  [ -n "$ARM_SHA" ] || { echo "no ARM_FROM: set it to the konductor main commit the arm is built from"; return 0; }
  if ! [[ "$ARM_NAME" =~ ^[a-z0-9][a-z0-9._-]{0,40}$ ]] || [ "$ARM_NAME" = vanilla ] || [ "$ARM_NAME" = main ] || [[ "$ARM_NAME" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    echo "ARM_NAME $ARM_NAME is reserved or not a bench arm name (use [a-z0-9][a-z0-9._-], not vanilla, main or vX.Y.Z)"; return 0
  fi
  if [ "$ARM_NAME" = konductor-main ]; then
    [ "$GIT_CHECK" = 0 ] || git -C "$R" merge-base --is-ancestor "$ARM_SHA" origin/main 2> /dev/null || { echo "ARM_FROM ${ARM_SHA:0:12} is not on origin/main (git fetch origin, or pick a main commit)"; return 0; }
  else
    # A named arm off main (say open PRs stacked on main) must sit on a branch, so git gc cannot drop it mid-study.
    [ "$GIT_CHECK" = 0 ] || [ -n "$(git -C "$R" for-each-ref --contains "$ARM_SHA" --count=1 refs/heads refs/remotes 2> /dev/null)" ] || { echo "ARM_FROM ${ARM_SHA:0:12} (arm $ARM_NAME) is on no branch: create one for it first"; return 0; }
  fi
  [ -s "$ARMD/plan.json" ] || return 0
  [ "$(arm_get konductorSha)" = "$ARM_SHA" ] || { echo "the study $S is frozen for konductor $(arm_get konductorSha | cut -c1-12), not ${ARM_SHA:0:12}: use that commit or a new S"; return 0; }
  [ "$(arm_get arm)" = "$ARM_NAME=$ARM_SHA" ] || { echo "the study $S is frozen for the arm $(arm_get arm | cut -d= -f1), not $ARM_NAME: use that ARM_NAME or a new S"; return 0; }
  [ "$GIT_CHECK" = 0 ] || [ "$(bench_head)" = "$(arm_get benchSha)" ] || echo "$R is at $(bench_head | cut -c1-9), not the commit the study was frozen at ($(arm_get benchSha | cut -c1-9)); check it out again"
}

# main_arm: sets ARM; a paid start freezes the arm and the checkout commit once ($ARMD/plan.json). Stops on arm_why.
main_arm() {
  local why
  why=$(arm_why); [ -z "$why" ] || stop "$why; nothing started"
  if [ -n "$ARM_SPEC" ]; then ARM=$ARM_SPEC; return 0; fi
  ARM=$ARM_NAME=$ARM_SHA
  if [ ! -s "$ARMD/plan.json" ] && [ "$MODE" != plan ] && [ "$MODE" != prep ]; then
    mkdir -p "$ARMD"
    node -e 'const [f, arm, k, b, pin] = process.argv.slice(1); require("fs").writeFileSync(f, JSON.stringify({ created: new Date().toISOString(), arm, konductorSha: k, benchSha: b, kiroPin: pin }, null, 2) + "\n")' \
      "$ARMD/plan.json" "$ARM" "$ARM_SHA" "$(bench_head)" "$KBIN_PIN" || stop "cannot freeze the arm"
    say "arm frozen: $ARM (bench checkout $(bench_head | cut -c1-9)), $ARMD/plan.json"
  fi
}

# quiet_why: empty when the host is free for one run, else why not.
quiet_why() {
  flock -n "$HEAVY_LOCK" true 2> /dev/null || { echo "the heavy lock $HEAVY_LOCK is held"; return 0; }
  [ "$HOST_CHECK" = 0 ] && return 0
  pgrep -f 'bench/runner/bench[.]js run' > /dev/null && { echo "another bench.js run is running"; return 0; }
  awk -v l="$(cut -d' ' -f1 /proc/loadavg)" 'BEGIN { exit !(l >= 4) }' && echo "load $(cut -d' ' -f1 /proc/loadavg) is 4 or more"
  return 0
}

# spent_mode: the credits this mode spent (every run step of MODE_ARG), and the count of runs of unknown cost: "<spent> <unknown>".
spent_mode() {
  local st total=0 unknown=0 s u
  for st in $(steps_of "$MODE_ARG"); do
    read -r s u < <(node "$STUDY" spent "$RR/$st")
    total=$(calc "$total + ${s:-0}"); unknown=$((unknown + ${u:-0}))
  done
  echo "$total $unknown"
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

# refused_lines DIR: one line per refused reference read in the runs under DIR (report/refs.js's reading, any skill); exit 1 when any.
refused_lines() {
  node -e '
const fs = require("fs"), p = require("path"), [r, dir] = process.argv.slice(1);
const { runDirsUnder, referenceReads } = require(r + "/bench/report/refs.js"), { kiroTimeline } = require(r + "/bench/runner/lib/trace.js");
let n = 0;
for (const d of fs.existsSync(dir) ? runDirsUnder(dir) : []) {
  let ev; try { ev = fs.readFileSync(p.join(d, "stream.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)); } catch { continue; }
  for (const x of referenceReads(kiroTimeline(ev), null)) if (x.outcome === "refused") { n++; console.log(p.relative(dir, d) + ": " + x.path + ": " + String(x.text).slice(0, 200)); }
}
process.exit(n ? 1 : 0);' "$R" "$1"
}
# refused_check WHAT DIR: stops, writing $RR/REFUSED, when a run under DIR had a reference read refused.
refused_check() {
  local lines
  lines=$(refused_lines "$2") && { say "$1: no refused reference read"; return 0; }
  { echo "a reference read was REFUSED in $1 ($(date -u +%FT%TZ)); fix the install, then remove this file by hand"; echo "$lines"; } > "$RR/REFUSED"
  stop "$1: a reference read was refused (see $RR/REFUSED); nothing more started"
}

# cell_arm ARM: the --arms value of a cell. rerun-plan.js names the konductor slot konductor-adaptive-v5q (so its run folders do);
# the arm that runs in it is $ARM.
cell_arm() {
  case "$1" in
    vanilla) echo vanilla ;;
    konductor-adaptive-v5q) echo "$ARM" ;;
    *) stop "unknown arm $1" ;;
  esac
}

# run_cell STEP BATCH TASK ARM REP: one paid run after every check; a refusal stops the mode.
run_cell() {
  local step=$1 batch=$2 task=$3 arm=$4 rep=$5 U here unknown why lim left rc=0
  local -a A=() LOCK=()
  U=$RR/$step/$batch/$task/$arm/r$rep
  [ -e "$U.done" ] && return 0
  [ ! -e "$RR/REFUSED" ] || stop "$RR/REFUSED exists: a refused read stopped this study; fix the install, then remove it by hand"
  wait_free quiet_why
  kiro_pinned "$KBIN" "$KBIN_PIN"
  why=$(arm_why); [ -z "$why" ] || stop "$why; nothing more started"
  read -r here unknown < <(spent_mode)
  [ "${unknown:-0}" = 0 ] || stop "a run of unknown cost is in the ledger; check $RR before going on"
  # shortcut: in full, the 60% rule sees only this step's runs left (rerun-plan.js plans one step); the start refuses a CAP under the
  # expected total and the hard-limit check holds the cap. Upgrade when full gets a mode-wide remaining() in rerun-plan.js.
  why=$(node "$RP" may-start "$step" "$GATE_FILE" "$RR/$step" "$here" "$arm" "$task" "$CAP") || stop "$why; nothing more started"
  lim=$(node "$RP" limit "$step" "$GATE_FILE" "$task" "$arm")
  left=$(calc "$CAP - $here")
  [ "$HOST_CHECK" = 0 ] || "$KBIN" whoami > /dev/null 2>&1 || stop "Kiro login expired: run '$KBIN login', then this script again (it resumes)"
  A=(--suite pack --tasks "$task" --arms "$(cell_arm "$arm")" --replicates 1 --replicate-offset $((rep - 1)) --parallel 1 --repo-root "$R" --hide "$R"
    --isolate unshare --seed "$SEED" --model claude-sonnet-5.5 --effort high --agent-engine v3 --kiro-bin "$KBIN" --python "$PY312"
    --cache "$CACHE" --budget-credits "$left" --run-credit-limit "$lim" --run-credit-limit-mode hard --out "$U")
  [ -f "$U/run-config.json" ] && A+=(--resume)
  [ "$batch" = t9 ] && LOCK=(flock -x "$HEAVY_LOCK")
  mkdir -p "$(dirname "$U")"
  say "$step $batch $task $arm r$rep: start (spent $here of $CAP, hard limit $lim)"
  "${LOCK[@]}" nice -n 10 node "$BENCH_JS" run "${A[@]}" >> "$U.log" 2>&1 || rc=$?
  say "$step $batch $task $arm r$rep: exit $rc, spent $(spent_mode | cut -d' ' -f1)"
  cell_exit "$rc" "$step $task $arm r$rep" "$U"
}

# ---- plan
# fixes_why: the runner fixes a paid run needs in R, one missing a line.
fixes_why() {
  [ "$GIT_CHECK" = 0 ] && return 0
  git -C "$R" merge-base --is-ancestor "$RETRY_FIX" HEAD 2> /dev/null || echo "$R does not hold the service-error retry ($RETRY_FIX)"
}
# panel_why: empty when PANEL (env, default in run-v4-followups.sh) is one to three judges (fewer than three: the rest is "second
# judge pending", see run-ergo-rejudge.sh), one family each, none Claude (the agent's
# family), and none parked in judge-models.json (the judge step runs on opencode only).
panel_why() {
  local n j
  case ",$PANEL," in *claude*) echo "the judge panel $PANEL has a Claude judge (the agent's family)" ;; esac
  n=$(echo "$PANEL" | tr ',' '\n' | wc -l)
  { [ "$n" -le 3 ] && [ "$(echo "$PANEL" | tr ',' '\n' | sed 's/-.*//' | sort -u | wc -l)" = "$n" ]; } || echo "the judge panel $PANEL is not one to three families"
  for j in ${PANEL//,/ }; do
    [ "$(node -p "Boolean((require('$R/bench/plugins/opencode/judge-models.json')['$j'] || {}).disabled)")" = false ] || echo "$j is parked on opencode (bench/plugins/opencode/judge-models.json); the judge step runs on opencode only"
  done
}

# expected_total MODE: the forecast credits of the mode's run steps on the current gates.
expected_total() {
  local st total=0
  for st in $(steps_of "$1"); do gate_for "$st"; total=$(calc "$total + $(plan_js "$st" p.expected.total)"); done
  echo "$total"
}

# refusals: every free check a paid start of MODE_ARG makes, one reason a line on stdout (none when all pass).
refusals() {
  local why st exp
  [ -n "$CAP" ] || echo "no cap approved: set CAP (credits; the proposed cap is above)"
  if [ -n "$CAP" ]; then exp=$(expected_total "$MODE_ARG"); node -e "process.exit($CAP >= $exp ? 0 : 1)" || echo "CAP $CAP is under the expected $exp credits: the mode would stop part way"; fi
  if [ "$MODE_ARG" = full ]; then
    [ -n "$JUDGE_CAP" ] || echo "no judge cap approved: set JUDGE_CAP (USD)"
    [ "$GIT_CHECK" = 0 ] || git -C "$R" merge-base --is-ancestor "$BLIND_FIX" HEAD 2> /dev/null || echo "$R does not hold the blind-bundle fix D-324 ($BLIND_FIX)"
    [ "$HOST_CHECK" = 0 ] || aws sts get-caller-identity --profile "$PROFILE" > /dev/null 2>&1 || echo "AWS profile $PROFILE (judges) is missing or expired (run mwinit)"
    why=$(panel_why); [ -z "$why" ] || echo "$why"
  fi
  why=$(arm_why); [ -z "$why" ] || echo "$why"
  why=$(runner_why); [ -z "$why" ] || echo "$why"
  why=$(fixes_why); [ -z "$why" ] || echo "$why"
  { [ -f "$KBIN" ] && [ "$(sha256sum "$KBIN" | cut -d' ' -f1)" = "$KBIN_PIN" ]; } || echo "$KBIN is not the pinned kiro-cli 3.7.0 (sha256 ${KBIN_PIN:0:12})"
  [ ! -e "$RR/REFUSED" ] || echo "$RR/REFUSED exists: a refused read stopped this study"
  lock_free || echo "$OWN_LOCK is held by another prompt-fix step"
  why=$(queue_busy); [ -z "$why" ] || echo "the paid queue is busy now: $why (a paid start waits for it, holding no lock)"
  why=$(queue_chain_why); [ -z "$why" ] || echo "$why"
  why=$(quiet_why); [ -z "$why" ] || echo "the host is busy now: $why (each run waits up to ${WAIT_MAX}s for it)"
  [ -x "$PY312" ] || echo "no Python 3.12: set PY312"
  [ "$HOST_CHECK" = 0 ] || "$KBIN" whoami > /dev/null 2>&1 || echo "kiro-cli login: run '$KBIN login'"
  for st in $(steps_of "$MODE_ARG"); do [ "$st" = lite ] && { gate_for lite; reduced_lite lite; }; done
  return 0
}

print_refusals() {
  local r
  r=$(refusals)
  if [ -z "$r" ]; then echo "a paid start: no refusal"; else echo "a paid start would refuse or wait:"; echo "$r" | sed 's/^/  - /'; fi
}

# rerun_plan_mode: --plan of MODE_ARG. Writes nothing.
rerun_plan_mode() {
  local st name n exp high ceil runs=0
  if [ -z "$(arm_why)" ]; then main_arm; else ARM="$ARM_NAME=(none: see the refusals)"; fi
  echo "$MODE_ARG (free plan: nothing started, no model call, nothing written)"
  echo "arm: $ARM$([ -s "$ARMD/plan.json" ] && echo " (frozen $(arm_get created), checkout $(arm_get benchSha | cut -c1-9))" || echo " (frozen at the first paid start with the checkout $(bench_head | cut -c1-9))")"
  echo "study folder: $S (runs under $RR; the old studies $OLD_STUDIES are never opened)"
  echo "pins: kiro-cli $KBIN sha256 ${KBIN_PIN:0:12}; the checkout commit; the arm commit"
  for st in $(steps_of "$MODE_ARG"); do
    name=$(gate_name "$st")
    gate_for "$st"
    node "$RP" lines "$st" "$GATE_FILE"
    n=$(gate_js "(g.skipped || []).length")
    echo "task gate ($name): $(gate_js "g.run.length") run, $n skipped$([ -s "$RR/gate-$name.json" ] && echo ' (frozen)' || echo ' (fresh, frozen at the first paid start)')"
    gate_js "(g.skipped || []).map((s) => '  skipped ' + s.id + ': ' + s.why).join('\n')"
    runs=$((runs + $(plan_js "$st" p.runs)))
  done
  exp=$(expected_total "$MODE_ARG")
  high=0; ceil=0
  for st in $(steps_of "$MODE_ARG"); do gate_for "$st"; high=$(calc "$high + $(plan_js "$st" p.high)"); ceil=$(calc "$ceil + $(plan_js "$st" p.ceiling)"); done
  echo "forecast against the cap: expected $exp, high $high, every run at its hard limit $ceil credits; CAP ${CAP:-not set} (the runs stop at it)"
  if [ "$MODE_ARG" = full ]; then
    echo "judges (after both runs): panel $PANEL, $runs runs, USD $(calc "$runs * 0.0204") mean to $(calc "$runs * 0.0297") at p90; proposed JUDGE_CAP USD $(node -p "Math.ceil($runs * 0.0297 * 1.3)"); JUDGE_CAP ${JUDGE_CAP:-not set}"
    [ "$(echo "$PANEL" | tr ',' '\n' | wc -l)" -ge 2 ] || echo "second judge pending: the panel is $PANEL alone; Ergo judges the same stored runs later with run-ergo-rejudge.sh under its own credit cap (owner approval pending)"
    echo "paid order: lite, standard, judge lite, judge standard, reports (each resumes where it stopped)"
  fi
  print_refusals
}

# prepare_only: one bench call per gate that builds and trial-installs both arms (--prepare-only), no agent.
prepare_only() {
  local st po rc=0 tasks
  find_py312
  main_arm
  for st in $(steps_of "$MODE_ARG"); do
    gate_for "$st"
    tasks=$(gate_js "g.run.map((t) => t.id).join(',')")
    po=$(mktemp -d "${TMPDIR:-/tmp}/rerun-prepare.XXXXXX")
    say "prepare-only $st (no agent started)"
    nice -n 10 node "$BENCH_JS" run --suite pack --tasks "$tasks" --replicates 1 --parallel 1 --repo-root "$R" --hide "$R" --isolate unshare --seed "$SEED" \
      --arms "vanilla,$ARM" --model claude-sonnet-5.5 --effort high --agent-engine v3 --kiro-bin "$KBIN" --python "$PY312" --cache "$CACHE" --budget-credits 1000 --run-credit-limit 30 \
      --out "$po" --prepare-only || rc=$?
    rmdir -- "$po" 2> /dev/null
    [ "$rc" = 0 ] || { say "prepare-only FAILED (exit $rc)"; return "$rc"; }
  done
  say "prepare-only passed (both arms prepared, no agent started)"
  return 0
}

# run_step STEP: one paid run step; skipped when it finished before.
run_step() {
  local step=$1 why batch task arm rep prev=
  [ -e "$RR/$step.finished" ] && { say "$step: finished before; skipped"; return 0; }
  gate_for "$step"
  why=$(reduced_lite "$step"); [ -z "$why" ] || stop "$why"
  [ "$step" != standard-b ] || clean_check standard-a "vanilla,${ARM%%=*}" "$RR/standard-a"
  freeze_gate "$step"
  mkdir -p "$RR/$step"
  while read -r batch task arm rep; do
    if [ "$step" = lite ] && [ -n "$prev" ] && [ "$rep" != "$prev" ]; then
      refused_check "lite rep $prev" "$RR/lite"
      clean_check "lite rep $prev" "vanilla,${ARM%%=*}" "$RR/lite"
    fi
    prev=$rep
    run_cell "$step" "$batch" "$task" "$arm" "$rep"
  done < <(node "$RP" cells "$step" "$GATE_FILE")
  refused_check "$step" "$RR/$step"
  touch "$RR/$step.finished"
  say "$step done: $(spent_mode | cut -d' ' -f1) of $CAP"
}

# run_mode: the paid mode, every step in order.
run_mode() {
  local why st exp
  [ -n "$CAP" ] || stop "no cap approved: set CAP (see --plan for the proposed cap); nothing started"
  [ ! -e "$RR/REFUSED" ] || stop "$RR/REFUSED exists: a refused read stopped this study; fix the install, then remove it by hand"
  why=$(runner_why); [ -z "$why" ] || stop "$why"
  why=$(fixes_why); [ -z "$why" ] || stop "$why"
  kiro_pinned "$KBIN" "$KBIN_PIN"
  find_py312
  main_arm
  if [ "$MODE_ARG" = full ]; then
    [ -n "$JUDGE_CAP" ] || stop "no judge cap approved: set JUDGE_CAP (USD); nothing started"
    why=$(panel_why); [ -z "$why" ] || stop "$why"
  fi
  exp=$(expected_total "$MODE_ARG")
  node -e "process.exit($CAP >= $exp ? 0 : 1)" || stop "CAP $CAP is under the expected $exp credits: the mode would stop part way; nothing started"
  for st in $(steps_of "$MODE_ARG"); do run_step "$st"; done
  if [ "$MODE_ARG" = full ]; then judge_all; for st in $(steps_of full); do report_for "$st"; done; fi
}

# ---- judging (full only)
# finished_in ROOT: the finished runs under $RR/ROOT as BATCH/TASK/ARM/rN, one a line.
finished_in() { find "$RR/$1" -name 'r*.done' 2> /dev/null | sed "s#^$RR/$1/##; s#\\.done\$##" | sort; }

# judge_all: the blind quality pack on every finished lite run, then every standard run; each run once, both under JUDGE_CAP.
judge_all() {
  local root rel j others jcap total=0
  STEP=judge
  git_checks "the blind-bundle fix D-324" "$BLIND_FIX"; host_checks
  for root in $(steps_of full); do
    mapfile -t RUNS < <(finished_in "$root")
    [ "${#RUNS[@]}" -gt 0 ] || continue
    cue_check "$RR/$root"
    for rel in "${RUNS[@]}"; do
      others=0
      for j in $(steps_of full); do [ "$j" = "$root" ] || others=$(calc "$others + $(node "$HELPER" spent "$RR/$j" "$(since)")"); done
      jcap=$(calc "$JUDGE_CAP - $others")
      judge_one "$RR/$root" "$rel" "$jcap"
      total=$((total + 1))
    done
    say "judged the $root runs"
  done
  [ "$total" -gt 0 ] || stop "no finished run under $RR to judge"
}

# report_for ROOT: the bench report of one run step against vanilla, with the quality pack. No model call; rebuilt on every pass.
report_for() {
  local root=$1 out=$RR/report-$1 runs
  runs=$(finished_in "$root" | sed "s#^#$RR/$root/#" | paste -sd, -)
  [ -n "$runs" ] || return 0
  mkdir -p "$out"
  [ "$(echo "$PANEL" | tr ',' '\n' | wc -l)" -ge 2 ] || echo "second judge pending: judged by $PANEL alone; Ergo rejudge later (run-ergo-rejudge.sh)" > "$out/SECOND-JUDGE-PENDING.txt"
  node "$BENCH_JS" report --run "$runs" --baseline vanilla --extra-tasks "$(extra_of x)" --criteria-pack quality --out "$out/kiro" > "$out/kiro.log" 2>&1 || stop "report failed (see $out/kiro.log)"
  say "report: $out/kiro"
}

usage() { echo "usage: bash $0 $(echo "$MODES_ALL" | tr ' ' '|') [--plan | --prepare-only | --foreground]"; exit 64; }
[ $# -ge 1 ] || usage
MODE_ARG=$1; shift
case " $MODES_ALL " in *" $MODE_ARG "*) ;; *) usage ;; esac
for a in "$@"; do
  case "$a" in --plan) MODE=plan ;; --prepare-only) MODE=prep ;; --foreground) MODE=fg ;; *) usage ;; esac
done
for d in $OLD_STUDIES; do
  case "$S/" in "$d"/*) echo "the study folder $S must not be an old study folder"; exit 1 ;; esac
done
find_py312
RERUN_LOCK_MSG="another prompt-fix or rerun step holds $OWN_LOCK; nothing started. Wait for it to end (tail $LOG), then rerun"
case "$MODE" in
  plan) rerun_plan_mode ;;
  prep) prepare_only ;;
  fg)
    mkdir -p "$S"; exec 8> "$S/wait.lock"; flock -n 8 || stop "another start of this study is waiting or running ($S/wait.lock); nothing started"
    queue_wait
    trace_lock; exec 9> "$OWN_LOCK"; flock -n 9 || stop "$RERUN_LOCK_MSG"
    run_mode ;;
  paid)
    [ -n "$CAP" ] || { echo "STOP: no cap approved: set CAP (see --plan for the proposed cap); nothing started"; exit 1; }
    [ "$MODE_ARG" != full ] || [ -n "$JUDGE_CAP" ] || { echo "STOP: no judge cap approved: set JUDGE_CAP (USD); nothing started"; exit 1; }
    mkdir -p "$S"
    FU_CHILD=1 setsid nohup bash "$0" "$MODE_ARG" --foreground >> "$LOG" 2>&1 < /dev/null &
    echo "$MODE_ARG started (pid $!). Watch: tail -f $LOG" ;;
esac
