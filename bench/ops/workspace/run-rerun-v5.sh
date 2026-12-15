#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-rerun-v5.sh: the bench's LITE and STANDARD runs, vanilla against konductor built from one main commit (konductor-main), and the
# full pass (both runs, the blind judges, the reports) in one command. Owner terminal only; a paid start needs the owner's cap.
# Plan: reports/clean-lite-standard-run-plan-2026-12-02.md.
#
#   ARM_FROM=<main sha> bash run-rerun-v5.sh lite|standard|full --plan          free: runs, forecast against the cap, hard limits, time,
#                                                                              the arm and pins, and every reason a paid start would refuse
#   ARM_FROM=<main sha> bash run-rerun-v5.sh lite|standard|full --prepare-only  free: one bench call a gate that installs both arms; no agent
#   ARM_FROM=<main sha> CAP=<credits> [JUDGE_CAP=<USD>] [JUDGE_CAP_CREDITS=<credits>] bash run-rerun-v5.sh lite|standard|full
#                                         (JUDGE_CAP_CREDITS is needed when PANEL has a kiro-cli judge, e.g. PANEL=gpt-5.6-luna,amazon-ergo,grok-4.7:
#                                         the cue check, the judge calls and the spend all go through `bench judge --judge-backend panel`, each judge on the backend
#                                         calibrated-panel.json names; --plan runs `panel-cli.js check PANEL` (a free dry resolve) and refuses a judge that does not resolve)
#                                         PAID: detaches (setsid nohup) and logs to $LOG; --foreground runs it in this terminal
# MODE:
#   lite      the LITE tasks the current gate lets run (run-lite-konductor-v2.sh's list; a reduced LITE is refused, D-334), 3 reps
#   standard  the STANDARD tasks (standard/helper.js plan), 1 rep; STD_REPS=2 runs rep 2 too, after a clean check of rep 1
#   full      lite, then standard, then the blind quality pack on every lite run, then on every standard run, then the reports, in
#             that order. CAP covers both runs' credits, JUDGE_CAP (USD) both judge passes; a CAP under the expected total is refused.
#   judge     for a study whose runs stopped at their cap: no run, no CAP (no run credits). The blind quality pack on the finished runs of
#             complete pairs only (a task and replicate both arms finished), then the reports with report --complete-pairs, which list
#             the unpaired tasks apart. JUDGE_CAP (USD) as in full; it resumes after a judge-cap stop: a judged run is skipped and the
#             spend counts from the first judge start, as in full.
#             It runs from a clean checkout NEWER than the commit the study froze (that commit has no judge mode): the exact-head check
#             becomes "the checkout holds the frozen commit and no judge input changed since" (rerun-plan.js judge-head: prompt, bundle,
#             pack, criteria, rubrics and answer keys; a changed one refuses the start), so the judges read what the study froze.
#               ARM_FROM=<main sha> JUDGE_CAP=<USD> [JUDGE_CAP_CREDITS=<credits>] bash run-rerun-v5.sh judge
#             REDO_TASKS=<file of task ids, one a line> (D-441, row 48b) with judge: judges again only the runs of those tasks, on the shipped
#             pack revision (pool-cli --pack-revision: a score on an older revision does not count). The pack may differ from the frozen one in
#             new taskArtifacts entries only (judge-head ... redo); the bundles, prompts and the other runs' scores are not touched, the study's
#             reports are not rebuilt, and the pool's manifest and status file get a -redo name. Fresh sessions and --no-cache as in every judge pass.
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
#
# ERGO MODE (D-425; was run-ergo-rejudge.sh): `bash run-rerun-v5.sh ergo [--plan | --foreground | --report]` is Amazon Ergo's judging of a
# finished study (STUDY = its rerun folder) after the study's own luna judge step. Ergo is parked on opencode
# (bench/plugins/opencode/judge-models.json) and judges on kiro-cli, whose spend is in credits, and one results folder keeps one backend.
# One judge is a small panel for the bench (it needs three families), so the pass takes --allow-small-panel and its scores are NO DATA on
# their own. Every finished run is copied whole (with its own luna judge folder), luna's stored replies are seeded into the copy's cache
# under the kiro key (ops/rating-sheet/panel-test.js seed: served at 0 credits, never called), and the copy is judged by gpt-5.6-luna and
# amazon-ergo on the pinned kiro-cli 3.7.0: luna from the cache, Ergo live. The merged copy is kept under OUT/judged. The study's own
# runs and judge results are never written. `--report` builds the study's report over the merged copies (free, no model call).
#   STUDY=<the rerun folder, e.g. /var/tmp/konductor-bench-<sha12>/rerun> bash run-rerun-v5.sh ergo [--plan]
#   ERGO_CAP=<credits> STUDY=... bash run-rerun-v5.sh ergo --foreground      (PAID; owner terminal; needs the owner's own cap)
#   STUDY=... bash run-rerun-v5.sh ergo --report                              (free; the report over the merged copies, in OUT/report)
# One logical call a run (the bench asks once more when a reply fails its checks). Measured price of an Ergo call, per call, on the
# 26k-token prompts of the 2026-12-04 panel test (27 live rows over 24 runs): 0.94 to 5.11 credits, mean 2.73, p90 5.04, and 1.17
# calls a run. Spend check: before a run, settled spend plus its reserve must fit ERGO_CAP; the reserve is 11 credits (the highest
# measured call, 5.11, twice: one call and its one re-ask). After the run its real credits (the sum of its judge ledger rows) are
# settled, with a line appended to OUT/spend.log (reserve REL N, settle REL REAL; never edited), also after a failed call. A call
# dearer than its reserve is settled and stops the job. An open reserve (a crash) counts. Resumable: a judged run is skipped.
# Ergo-mode test overrides: STUDY, OUT, BENCH_JS, KBIN, KBIN_PIN, SEED_JS, R.
set -u -o pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)

# ergo_main [--plan | --foreground | --report]: the Ergo rejudge of STUDY (see ERGO MODE above). Exits; never returns.
ergo_main() {
  set +o pipefail   # the cache check below pipes grep into grep -q
  local R=${R:-$(cd "$HERE/../../.." && pwd -P)} STUDY=${STUDY:-} MODE=--plan n done_n left_n rel dst sp work rc real why runs EXTRA
  local OUT=${OUT:-${STUDY%/}-ergo} BENCH_JS=${BENCH_JS:-} KBIN=${KBIN:-} KBIN_PIN=${KBIN_PIN:-} SEED_JS=${SEED_JS:-} PANEL=gpt-5.6-luna,amazon-ergo SPEND
  local ERGO_CAP=${ERGO_CAP:-} CALL_LOW=0.94 CALL_EXP=3.2 CALL_HIGH=5.9 RESERVE=11   # a run's credits: low, expected (2.73 x 1.17), high (p90 5.04 x 1.17); the reserve
  BENCH_JS=${BENCH_JS:-$R/bench/runner/bench.js}
  . "$HERE/../lib.sh"   # say, stop, calc, and the kiro-cli pin
  KBIN=${KBIN:-$KIRO_PIN_BIN}
  KBIN_PIN=${KBIN_PIN:-$KIRO_PIN_SHA}
  SEED_JS=${SEED_JS:-$R/bench/ops/rating-sheet/panel-test.js}
  SPEND=$OUT/spend.log
  case "${1:-}" in --foreground | --report) MODE=$1 ;; esac
  { [ $# -eq 0 ] || [ "$1" = --plan ] || [ "$1" = --foreground ] || [ "$1" = --report ]; } || { echo "usage: bash $0 ergo [--plan | --foreground | --report]"; exit 64; }
  # Both judges must be marked as passed in the calibration record, so a record change that fails one stops this job (D-354).
  node "$HERE/../../judge/suite-panel.js" --pass "$PANEL" || stop "the panel $PANEL holds a judge that did not pass calibration (bench/judge/calibrated-panel.json)"
  [ -n "$STUDY" ] && [ -d "$STUDY" ] || stop "STUDY must be the study's rerun folder (it holds the finished runs, r*.done)"
  # study_runs: every finished run as BATCH/TASK/ARM/rN relative to STUDY, one a line.
  # Only runs luna judged (a judge folder): a study that stopped at its cap leaves unpaired runs unjudged, and seeding luna's replies for one would miss the cache.
  study_runs() { local rel; while read -r rel; do [ -d "$STUDY/$rel/judge" ] && echo "$rel"; done < <(find "$STUDY" -name 'r*.done' 2> /dev/null | sed "s#^$STUDY/##; s#\\.done\$##" | sort); return 0; }
  # extra_tasks: the task folders of the pack, as the study's own judge step passes them.
  extra_tasks() { node -p "require('$R/bench/packs/konductor/suites/pack.json').extraTasks.map((d) => '$R/bench/packs/konductor/' + d).join(',')"; }
  # ergo_spent: credits counted in SPEND: per run its settle line, else its open reserve.
  ergo_spent() {
    [ -s "$SPEND" ] || { echo 0; return; }
    node -e '
      const m = new Map(); for (const l of require("fs").readFileSync(process.argv[1], "utf8").split("\n").filter(Boolean)) { const [k, rel, n] = l.split(" "); if (k === "settle" || !m.has(rel)) m.set(rel, Number(n)); }
      console.log(Math.round([...m.values()].reduce((a, b) => a + b, 0) * 10000) / 10000)' "$SPEND"
  }
  # settle REL WORK: append the real credits of the run's amazon-ergo ledger rows (an unpriced row counts at RESERVE); echoes them.
  # Luna's rows (opencode USD, or cached at 0) are not Ergo's spend.
  settle() {
    local real
    real=$(cat "$2"/judge/*/credit-ledger.jsonl 2> /dev/null | node -e '
      let t = 0; for (const l of require("fs").readFileSync(0, "utf8").split("\n").filter(Boolean)) { const e = JSON.parse(l); if (e.kind !== "judge" || e.judge !== "amazon-ergo") continue; t += Number(e.credits) > 0 ? Number(e.credits) : '"$RESERVE"'; } console.log(Math.round(t * 10000) / 10000)')
    [ -n "$real" ] || real=$RESERVE
    echo "settle $1 $real" >> "$SPEND"
    echo "$real"
  }
  # frozen_why: when the study has an arm/plan.json, why this checkout's judge inputs are not the ones the study froze (rerun-plan.js judge-head); else nothing.
  frozen_why() {
    local plan pin
    plan=$(dirname "${STUDY%/}")/arm/plan.json
    [ -s "$plan" ] || return 0
    pin=$(node -p "require('$plan').benchSha")
    node "${RP:-$R/bench/ops/prompt-fixes/rerun-plan.js}" judge-head "$R" "$pin" || true
  }
  kbin_why() { { [ -f "$KBIN" ] && [ "$(sha256sum "$KBIN" | cut -d' ' -f1)" = "$KBIN_PIN" ]; } || echo "$KBIN is not the pinned kiro-cli 3.7.0 (sha256 ${KBIN_PIN:0:12})"; }

  n=$(study_runs | wc -l)
  [ "$n" -gt 0 ] || stop "no finished run under $STUDY"
  done_n=$(find "$OUT/judged" -name '.ergo-judged' 2> /dev/null | wc -l)
  left_n=$((n - done_n))

  if [ "$MODE" = --plan ]; then
    echo "ergo rejudge of $STUDY: $n finished runs, $done_n judged, $left_n to judge, one amazon-ergo call each, on kiro-cli 3.7.0 (credits), results under $OUT$(skipped=$(( $(find "$STUDY" -name 'r*.done' 2> /dev/null | wc -l) - n )); [ "$skipped" -le 0 ] || echo "; $skipped finished run(s) luna did not judge are left out")"
    echo "price: expected $(calc "$left_n * $CALL_EXP") credits ($CALL_EXP a run), high $(calc "$left_n * $CALL_HIGH") ($CALL_HIGH a run), low $(calc "$left_n * $CALL_LOW") ($CALL_LOW a run); every run is reserved at $RESERVE and settled to its real credits; ERGO_CAP ${ERGO_CAP:-not set}"
    [ -z "$ERGO_CAP" ] || echo "the cap covers about $(node -p "Math.floor($ERGO_CAP / $CALL_EXP)") runs at the expected price and $(node -p "Math.floor($ERGO_CAP / $CALL_HIGH)") at the high price, of $left_n to judge (at most $(node -p "Math.floor($ERGO_CAP / $RESERVE)") if every run cost its reserve)"
    [ -n "$ERGO_CAP" ] || echo "no Ergo cap approved: set ERGO_CAP (credits)"
    why=$(kbin_why); [ -z "$why" ] || echo "$why"
    why=$(frozen_why); [ -z "$why" ] || echo "$why"
    exit 0
  fi

  if [ "$MODE" = --report ]; then
    [ "$done_n" -gt 0 ] || stop "no merged copy under $OUT/judged; run --foreground first"
    runs=$(find "$OUT/judged" -name .ergo-judged -printf '%h\n' | sort | paste -sd, -)
    mkdir -p "$OUT/report"
    node "$BENCH_JS" report --run "$runs" --baseline vanilla --extra-tasks "$(extra_tasks)" --criteria-pack quality --complete-pairs --out "$OUT/report/kiro" > "$OUT/report/kiro.log" 2>&1 || stop "report failed (see $OUT/report/kiro.log)"
    say "report over $done_n merged copies (luna and ergo): $OUT/report/kiro"
    exit 0
  fi

  [ -n "$ERGO_CAP" ] || stop "no Ergo cap approved: set ERGO_CAP (credits); nothing started"
  why=$(kbin_why); [ -z "$why" ] || stop "$why; nothing started"
  why=$(frozen_why); [ -z "$why" ] || stop "$why; nothing started"
  mkdir -p "$OUT/judged" "$OUT/work"
  exec 9> "$OUT/lock"; flock -n 9 || stop "another Ergo rejudge of this study is running ($OUT/lock)"
  EXTRA=$(extra_tasks)
  for rel in $(study_runs); do
    dst=$OUT/judged/$rel
    [ -e "$dst/.ergo-judged" ] && continue
    sp=$(ergo_spent)
    node -e "process.exit($sp + $RESERVE <= $ERGO_CAP ? 0 : 1)" || stop "cap: $sp of $ERGO_CAP credits settled, and one more run is reserved at $RESERVE; nothing more started"
    work=$OUT/work/run
    [ ! -e "$work" ] || rm -r "$work"
    mkdir -p "$work"
    cp -r "$STUDY/$rel/." "$work/"
    node "$SEED_JS" seed "$STUDY/$rel" "$work" gpt-5.6-luna >> "$OUT/judge.log" 2>&1 || stop "seeding luna's replies into the copy of $rel failed (see $OUT/judge.log); nothing more started"
    echo "reserve $rel $RESERVE" >> "$SPEND"
    say "judge $rel: $sp of $ERGO_CAP credits settled"
    rc=0
    nice -n 10 node "$BENCH_JS" judge --run "$work" --judges "$PANEL" --judge-backend kiro --kiro-bin "$KBIN" --allow-small-panel --extra-tasks "$EXTRA" \
      --criteria-pack quality --concurrency 1 --budget-credits "$(calc "$ERGO_CAP - $sp")" >> "$OUT/judge.log" 2>&1 || rc=$?
    real=$(settle "$rel" "$work")
    [ "$rc" = 0 ] || stop "judge exit $rc on $rel, settled at $real credits (see $OUT/judge.log); rerun to resume"
    mkdir -p "$(dirname "$dst")"; mv "$work" "$dst"; : > "$dst/.ergo-judged"
    ! grep -h '"judge":"gpt-5.6-luna"' "$dst"/judge/*/credit-ledger.jsonl 2> /dev/null | grep -q '"cached":false' || stop "luna was called live on $rel (the seeded replies missed the cache), at credits no cap counts; nothing more started"
    node -e "process.exit($real > $RESERVE ? 1 : 0)" || stop "the call on $rel cost $real credits, more than its reserve $RESERVE; settled; nothing more started"
  done
  say "ergo rejudge done: $(study_runs | wc -l) runs, $(ergo_spent) credits settled"
  exit 0
}
[ "${1:-}" != ergo ] || { shift; ergo_main "$@"; }

ARM_FROM=${ARM_FROM:-}
ARM_SHA=
if [ -n "$ARM_FROM" ]; then
  ARM_SHA=$(git -C "$HERE" rev-parse --verify -q "$ARM_FROM^{commit}") || { echo "STOP: ARM_FROM $ARM_FROM is not a commit in this checkout (git fetch origin first)"; exit 1; }
fi
export FOLLOWUP_LIB=1 FOLLOWUP_DEFAULT_S=/var/tmp/konductor-bench${ARM_SHA:+-${ARM_SHA:0:12}}
. "$HERE/run-v4-followups.sh"
POOL_CLI=$HERE/../../judge/pool-cli.js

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
STD_HELPER=$R/bench/packs/konductor/scenarios/konductor/standard/helper.js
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
TEST_DIRS=${TEST_DIRS:-$(node -e 'const fs = require("fs"), d = process.argv[1]; for (const f of fs.readdirSync(d).filter((x) => x.endsWith(".manifest.json")).sort()) { const m = JSON.parse(fs.readFileSync(d + "/" + f, "utf8")); if (m.folder) console.log(m.folder); }' "$R/bench/packs/konductor/suites" 2> /dev/null)}
POLL_S=${POLL_S:-300}; QWAIT_MAX=${QWAIT_MAX:-0}
# The runner's retry of a transient kiro-cli service error (list-models, whoami), 3 tries.
RETRY_FIX=cb216048b
CAP=${CAP:-}
JUDGE_CAP=${JUDGE_CAP:-}
OLD_STUDIES="/var/tmp/konductor-standard-v2 /var/tmp/konductor-standard-v1 /var/tmp/konductor-prompt-fix-v4 /var/tmp/konductor-rerun-v5"
MODES_ALL="lite standard full judge"
GATE_FILE=
MODE_ARG=
STEP=
MODE=paid

# steps_of MODE: the run steps of a mode, in paid order. The step names are rerun-plan.js's (standard is its standard-a, rep 1).
# STD_REPS=2 adds rep 2 (standard-b) after a clean standard-a, the 2 runs a task of the last STANDARD study.
STD_REPS=${STD_REPS:-1}
case "$STD_REPS" in 1) STD_STEPS=standard-a ;; 2) STD_STEPS="standard-a standard-b" ;; *) echo "STOP: STD_REPS must be 1 or 2, not $STD_REPS"; exit 1 ;; esac
steps_of() { case "$1" in lite) echo lite ;; standard) echo "$STD_STEPS" ;; *) echo "lite $STD_STEPS" ;; esac; }
# judges_mode: true for the modes that judge (full, judge).
judges_mode() { [ "$MODE_ARG" = full ] || [ "$MODE_ARG" = judge ]; }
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
  [ "$GIT_CHECK" = 0 ] || [ "$(bench_head)" = "$(arm_get benchSha)" ] || { [ "$MODE_ARG" = judge ] && node "$RP" judge-head "$R" "$(arm_get benchSha)" ${REDO_TASKS:+redo}; } \
    || echo "$R is at $(bench_head | cut -c1-9), not the commit the study was frozen at ($(arm_get benchSha | cut -c1-9)); check it out again"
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

# arm_dir SLOT: the run folder name of a plan slot. The konductor slot is named by the arm that runs in it ($ARM, as ARM_NAME=sha),
# so a report shows konductor-7pr, not konductor-adaptive-v5q. A study that already has slot-named folders keeps them (a running study).
arm_dir() {
  local n=${ARM%%=*}
  [ "$1" = konductor-adaptive-v5q ] && [[ "$n" =~ ^[a-z0-9][a-z0-9._-]{0,40}$ ]] || { echo "$1"; return 0; }
  if compgen -G "$RR/*/*/*/$1" > /dev/null; then echo "$1"; else echo "$n"; fi
}

# run_cell STEP BATCH TASK ARM REP: one paid run after every check; a refusal stops the mode.
run_cell() {
  local step=$1 batch=$2 task=$3 arm=$4 rep=$5 U here unknown why lim left rc=0
  local -a A=() LOCK=()
  U=$RR/$step/$batch/$task/$(arm_dir "$arm")/r$rep
  [ -e "$U.done" ] && return 0
  [ ! -e "$RR/REFUSED" ] || stop "$RR/REFUSED exists: a refused read stopped this study; fix the install, then remove it by hand"
  wait_free quiet_why
  kiro_pinned "$KBIN" "$KBIN_PIN"
  why=$(arm_why); [ -z "$why" ] || stop "$why; nothing more started"
  read -r here unknown < <(spent_mode)
  [ "${unknown:-0}" = 0 ] || stop "a run of unknown cost is in the ledger; check $RR before going on"
  # shortcut: in full, the 60% rule sees only this step's runs left (rerun-plan.js plans one step); the start refuses a CAP under the
  # expected total and the hard-limit check holds the cap. Upgrade when full gets a mode-wide remaining() in rerun-plan.js.
  why=$(RERUN_V5_DIR=$(arm_dir konductor-adaptive-v5q) node "$RP" may-start "$step" "$GATE_FILE" "$RR/$step" "$here" "$arm" "$task" "$CAP") || stop "$why; nothing more started"
  lim=$(node "$RP" limit "$step" "$GATE_FILE" "$task" "$arm")
  left=$(calc "$CAP - $here")
  [ "$HOST_CHECK" = 0 ] || "$KBIN" whoami > /dev/null 2>&1 || stop "Kiro login expired: run '$KBIN login', then this script again (it resumes)"
  A=(--suite pack --tasks "$task" --arms "$(cell_arm "$arm")" --replicates 1 --replicate-offset $((rep - 1)) --parallel 1 --repo-root "$R" --hide "$R"
    --isolate unshare --seed "$SEED" --model claude-sonnet-5.5 --effort high --agent-engine v3 --kiro-bin "$KBIN" --python "$PY312"
    --cache "$CACHE" --budget-credits "$left" --run-credit-limit "$lim" --run-credit-limit-mode hard --out "$U")
  [ -f "$U/run-config.json" ] && A+=(--resume --resume-errors)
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
# judge pending", see the ergo mode), one family each, none Claude (the agent's
# family), and none parked in judge-models.json unless its backend in calibrated-panel.json is kiro (the judge step routes each judge, see judge_one_panel).
panel_why() {
  local n j
  case ",$PANEL," in *claude*) echo "the judge panel $PANEL has a Claude judge (the agent's family)" ;; esac
  n=$(echo "$PANEL" | tr ',' '\n' | wc -l)
  { [ "$n" -le 3 ] && [ "$(echo "$PANEL" | tr ',' '\n' | sed 's/-.*//' | sort -u | wc -l)" = "$n" ]; } || echo "the judge panel $PANEL is not one to three families"
  for j in ${PANEL//,/ }; do
    [ "$(node "$PCLI" backends "$j" 2> /dev/null)" != kiro ] || continue   # a kiro-cli judge is not on opencode, so its parking there does not matter
    [ "$(node -p "Boolean((require('$R/bench/plugins/opencode/judge-models.json')['$j'] || {}).disabled)")" = false ] || echo "$j is parked on opencode (bench/plugins/opencode/judge-models.json) and has no other backend in calibrated-panel.json"
  done
}

# panel_cap_why: empty unless the PANEL has a kiro-cli judge and JUDGE_CAP_CREDITS (its credit cap, beside JUDGE_CAP in USD) is not set.
panel_cap_why() {
  [ -n "$PANEL" ] && [ "$(panel_backends)" != opencode ] && [ -z "${JUDGE_CAP_CREDITS:-}" ] && echo "no judge credit cap approved: the panel $PANEL has a kiro-cli judge; set JUDGE_CAP_CREDITS (credits) beside JUDGE_CAP (USD)"
  return 0
}

# panel_text: "panel A,B,C" or, while a seat is pending (PANEL_STOP), why there is none and which steps stop at need_panel (D-425).
panel_text() {
  if [ -z "$PANEL" ] && [ -n "$PANEL_STOP" ]; then echo "no three-judge panel yet: $PANEL_STOP; the steps judge lite, judge standard stop (need_panel), the runs do not"; else echo "panel $PANEL"; fi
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
  [ "$MODE_ARG" = judge ] || [ -n "$CAP" ] || echo "no cap approved: set CAP (credits; the proposed cap is above)"
  if [ "$MODE_ARG" != judge ] && [ -n "$CAP" ]; then exp=$(expected_total "$MODE_ARG"); node -e "process.exit($CAP >= $exp ? 0 : 1)" || echo "CAP $CAP is under the expected $exp credits: the mode would stop part way"; fi
  if judges_mode; then
    [ -n "$JUDGE_CAP" ] || echo "no judge cap approved: set JUDGE_CAP (USD)"
    why=$(panel_cap_why); [ -z "$why" ] || echo "$why"
    [ "$GIT_CHECK" = 0 ] || git -C "$R" merge-base --is-ancestor "$BLIND_FIX" HEAD 2> /dev/null || echo "$R does not hold the blind-bundle fix D-324 ($BLIND_FIX)"
    [ "$HOST_CHECK" = 0 ] || aws sts get-caller-identity --profile "$PROFILE" > /dev/null 2>&1 || echo "AWS profile $PROFILE (judges) is missing or expired (run mwinit)"
    why=$(panel_why); [ -z "$why" ] || echo "$why"
    [ -z "$PANEL_STOP" ] || echo "the judge steps would stop: no three-judge panel (the runs and reports do not)"
  fi
  if judges_mode && [ -n "$PANEL" ] && node "$PCLI" backends "$PANEL" > /dev/null 2>&1; then why=$(node "$PCLI" check "$PANEL" 2>&1) || echo "the judge panel $PANEL does not resolve: ${why#REFUSED: }"; fi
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
  [ "$MODE_ARG" = judge ] || for st in $(steps_of "$MODE_ARG"); do [ "$st" = lite ] && { gate_for lite; reduced_lite lite; }; done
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
  if judges_mode; then
    echo "judges (after both runs): $(panel_text), $runs runs, USD $(calc "$runs * 0.0204") mean to $(calc "$runs * 0.0297") at p90; proposed JUDGE_CAP USD $(node -p "Math.ceil($runs * 0.0297 * 1.3)"); JUDGE_CAP ${JUDGE_CAP:-not set}"
    [ -z "${REDO_TASKS:-}" ] || redo_line
    if [ -n "$PANEL" ] && [ "$(panel_backends)" != opencode ]; then
      echo "judge parallel: JUDGE_PARALLEL=${JUDGE_PARALLEL:-2} bundles at once, the judges of a bundle at once (a bundle takes about the slowest judge, not the sum); each pass gets a slice of the caps, a bundle with a valid score from every judge is skipped on restart (the .judged marker is not read), and a budget or cap error stops the pass with a STOP line"
      echo "judge routing (bench judge --judge-backend panel; USD cap JUDGE_CAP for the opencode judges, credit cap JUDGE_CAP_CREDITS ${JUDGE_CAP_CREDITS:-not set} for the kiro-cli ones, pinned kiro-cli):"
      node "$PCLI" route "$PANEL"
      pool_plan
    fi
    [ "$(echo "$PANEL" | tr ',' '\n' | wc -l)" -ge 2 ] || echo "second judge pending: the panel is $PANEL alone; Ergo judges the same stored runs later with run-rerun-v5.sh ergo under its own credit cap (owner approval pending)"
    if [ "$MODE_ARG" = judge ]; then echo "paid order: judge lite, judge standard (complete pairs only, no run), reports with --complete-pairs (each resumes where it stopped)"
    else echo "paid order: lite, standard, judge lite, judge standard, reports (each resumes where it stopped)"; fi
  fi
  print_refusals
}

# pool_plan: the free half of judge_pool for --plan. Counts the bundles the pool would take (complete, partly done, to do, by their
# scores, not their .judged markers) and says whether a child's slice covers a 3-judge bundle. Reads the study, writes only a temp manifest.
pool_plan() {
  local m root rel; redo_pack_args
  m=$(mktemp)
  for root in $(steps_of full); do
    mapfile -t RUNS < <(if [ "$MODE_ARG" = judge ]; then paired_runs "$root"; else finished_in "$root"; fi)
    for rel in "${RUNS[@]}"; do [ -z "$rel" ] || printf '%s\t%s\n' "$RR/$root/$rel" "$(extra_of "$(echo "$rel" | cut -d/ -f2)")" >> "$m"; done
  done
  node "$POOL_CLI" --plan 1 --manifest "$m" --parallel "${JUDGE_PARALLEL:-2}" --judges "$PANEL" --bench "$BENCH_JS" --profile "${PROFILE:-none}" \
    --cap-usd "${JUDGE_CAP:-0}" --cap-credits "${JUDGE_CAP_CREDITS:-0}" --since "" --spent-dir "$RR" "${RP_ARGS[@]}" || echo "judge pool plan: REFUSED (see above)"
  rm -f "$m"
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
  [ "$MODE_ARG" = judge ] || [ -n "$CAP" ] || stop "no cap approved: set CAP (see --plan for the proposed cap); nothing started"
  [ ! -e "$RR/REFUSED" ] || stop "$RR/REFUSED exists: a refused read stopped this study; fix the install, then remove it by hand"
  [ -z "${REDO_TASKS:-}" ] || { [ "$MODE_ARG" = judge ] && [ -s "$REDO_TASKS" ]; } || stop "REDO_TASKS needs the judge mode and a file of task ids ($REDO_TASKS); nothing started"
  why=$(runner_why); [ -z "$why" ] || stop "$why"
  why=$(fixes_why); [ -z "$why" ] || stop "$why"
  kiro_pinned "$KBIN" "$KBIN_PIN"
  find_py312
  main_arm
  if judges_mode; then
    [ -n "$JUDGE_CAP" ] || stop "no judge cap approved: set JUDGE_CAP (USD); nothing started"
    why=$(panel_cap_why); [ -z "$why" ] || stop "$why; nothing started"
    why=$(panel_why); [ -z "$why" ] || stop "$why"
  fi
  if [ "$MODE_ARG" != judge ]; then
    exp=$(expected_total "$MODE_ARG")
    node -e "process.exit($CAP >= $exp ? 0 : 1)" || stop "CAP $CAP is under the expected $exp credits: the mode would stop part way; nothing started"
    for st in $(steps_of "$MODE_ARG"); do run_step "$st"; done
  fi
  # A redo (REDO_TASKS) leaves the study's reports alone: they cover every run, and most of those stay on the older pack revision.
  if judges_mode; then judge_all; [ -n "${REDO_TASKS:-}" ] || for st in $(steps_of full); do report_for "$st"; done; fi
}

# ---- judging (full only)
# finished_in ROOT: the finished runs under $RR/ROOT as BATCH/TASK/ARM/rN, one a line.
finished_in() { find "$RR/$1" -name 'r*.done' 2> /dev/null | sed "s#^$RR/$1/##; s#\\.done\$##" | sort; }

# paired_runs ROOT: finished_in ROOT without the runs whose cell (BATCH/TASK/rN) some arm did not finish, so a judge-only pass pays for no unpaired run.
paired_runs() {
  local arms rel n
  arms=$(finished_in "$1" | cut -d/ -f3 | sort -u | wc -l)
  while read -r rel; do
    n=$(find "$RR/$1/$(dirname "$(dirname "$rel")")" -name "$(basename "$rel").done" | wc -l)
    [ "$n" = "$arms" ] || continue
    # REDO_TASKS (D-441): only the runs of the tasks listed in that file; every other run is left as it is.
    [ -z "${REDO_TASKS:-}" ] || grep -qxF -- "$(echo "$rel" | cut -d/ -f2)" "$REDO_TASKS" || continue
    echo "$rel"
  done < <(finished_in "$1")
  return 0
}

# redo_line: the plan line of a redo: how many runs of how many listed tasks are judged again, on which pack revision, and that no other run is touched.
redo_line() {
  local root n=0 total=0; redo_pack_args
  [ -s "$REDO_TASKS" ] || { echo "REDO_TASKS $REDO_TASKS is not a file with task ids: the redo would stop"; return 0; }
  for root in $(steps_of full); do n=$((n + $(paired_runs "$root" | wc -l))); total=$((total + $(finished_in "$root" | wc -l))); done
  echo "REDO (D-441): $n of $total finished runs, the $(grep -c . "$REDO_TASKS") tasks in $REDO_TASKS, judged again on pack ${RP_ARGS[1]:-} (a score on another revision does not count); the other $((total - n)) runs, their bundles and their scores are not touched; the study reports are not rebuilt"
}

# redo_pack_args: for a redo (REDO_TASKS set), the pool flag that makes only a score on the shipped pack revision count; else nothing.
redo_pack_args() {   # sets RP_ARGS to that flag and its value as two array words, or to none
  RP_ARGS=(); [ -z "${REDO_TASKS:-}" ] || RP_ARGS=(--pack-revision "$(node -p "require('$R/bench/judge/pack/load.js').loadPack('quality').revision")")
}

# judge_all: the blind quality pack on every finished lite run, then every standard run; each run once, both under JUDGE_CAP.
judge_all() {
  local root rel j others jcap total=0 manifest=
  STEP=judge
  git_checks "the blind-bundle fix D-324" "$BLIND_FIX"; host_checks
  # A panel with a kiro-cli judge goes through judge_pool: JUDGE_PARALLEL bundles at once, the judges of a bundle at once.
  [ "$(panel_backends)" = opencode ] || { manifest=$FU/judge-manifest${REDO_TASKS:+-redo}.tsv; mkdir -p "$FU"; : > "$manifest"; }
  for root in $(steps_of full); do
    mapfile -t RUNS < <(if [ "$MODE_ARG" = judge ]; then paired_runs "$root"; else finished_in "$root"; fi)
    [ "${#RUNS[@]}" -gt 0 ] || continue
    cue_check "$RR/$root"
    if [ -n "$manifest" ]; then
      for rel in "${RUNS[@]}"; do printf '%s\t%s\n' "$RR/$root/$rel" "$(extra_of "$(echo "$rel" | cut -d/ -f2)")" >> "$manifest"; total=$((total + 1)); done
      continue
    fi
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
  [ -z "$manifest" ] || judge_pool "$manifest"
}

# judge_pool MANIFEST: judge-pool CLI (judge/pool-cli.js) over the manifest, JUDGE_PARALLEL bundles at once (default 2), the caps JUDGE_CAP (USD)
# and JUDGE_CAP_CREDITS for the whole step: each pass gets a slice of them, so parallel passes cannot pass a cap. A bundle whose judges all have a valid score is skipped
# (the scores are read, not the .judged marker), so a restart resumes and re-judges only the missing judges; the spend counts from the step's first start, as in the one-at-a-time path.
judge_pool() {
  local rc=0 par=${JUDGE_PARALLEL:-2}; redo_pack_args
  [ -n "${JUDGE_CAP_CREDITS:-}" ] || stop "a panel with a kiro-cli judge needs JUDGE_CAP_CREDITS (credits); nothing more started"
  case "$par" in ''|*[!0-9]*|0) stop "JUDGE_PARALLEL is a whole number of 1 or more, not $par" ;; esac
  say "judge pool: $par bundle(s) at once, caps USD $JUDGE_CAP and $JUDGE_CAP_CREDITS credits ($(wc -l < "$1") bundles listed, judged ones are skipped)"
  run_child node "$POOL_CLI" --manifest "$1" --parallel "$par" --judges "$PANEL" --bench "$BENCH_JS" --profile "$PROFILE" \
    --cap-usd "$JUDGE_CAP" --cap-credits "$JUDGE_CAP_CREDITS" --since "$(since)" --spent-dir "$RR" --status-file "$FU/judge-pool${REDO_TASKS:+-redo}.status" --stop-file "$S/rerun.stop" "${RP_ARGS[@]}" >> "$LOG" 2>&1 || rc=$?
  [ "$rc" = 0 ] || stop "the judge pool stopped (see above); rerun to resume"
}

# report_for ROOT: the bench report of one run step against vanilla, with the quality pack. No model call; rebuilt on every pass.
report_for() {
  local root=$1 out=$RR/report-$1 runs
  runs=$(finished_in "$root" | sed "s#^#$RR/$root/#" | paste -sd, -)
  [ -n "$runs" ] || return 0
  mkdir -p "$out"
  [ "$(echo "$PANEL" | tr ',' '\n' | wc -l)" -ge 2 ] || echo "second judge pending: judged by $PANEL alone; Ergo rejudge later (run-rerun-v5.sh ergo)" > "$out/SECOND-JUDGE-PENDING.txt"
  node "$BENCH_JS" report --run "$runs" --baseline vanilla --extra-tasks "$(extra_of x)" --criteria-pack quality ${PAIRS_FLAG:+"$PAIRS_FLAG"} --out "$out/kiro" > "$out/kiro.log" 2>&1 || stop "report failed (see $out/kiro.log)"
  say "report: $out/kiro"
}

usage() { echo "usage: bash $0 $(echo "$MODES_ALL" | tr ' ' '|') [--plan | --prepare-only | --foreground]"; exit 64; }
[ $# -ge 1 ] || usage
MODE_ARG=$1; shift
case " $MODES_ALL " in *" $MODE_ARG "*) ;; *) usage ;; esac
PAIRS_FLAG=
[ "$MODE_ARG" != judge ] || PAIRS_FLAG=--complete-pairs
for a in "$@"; do
  case "$a" in --plan) MODE=plan ;; --prepare-only) MODE=prep ;; --foreground) MODE='fg' ;; *) usage ;; esac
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
    [ "$MODE_ARG" = judge ] || [ -n "$CAP" ] || { echo "STOP: no cap approved: set CAP (see --plan for the proposed cap); nothing started"; exit 1; }
    ! judges_mode || [ -n "$JUDGE_CAP" ] || { echo "STOP: no judge cap approved: set JUDGE_CAP (USD); nothing started"; exit 1; }
    ! judges_mode || [ -z "$(panel_cap_why)" ] || { echo "STOP: $(panel_cap_why); nothing started"; exit 1; }
    mkdir -p "$S"
    FU_CHILD=1 setsid nohup bash "$0" "$MODE_ARG" --foreground >> "$LOG" 2>&1 < /dev/null &
    echo "$MODE_ARG started (pid $!). Watch: tail -f $LOG" ;;
esac
