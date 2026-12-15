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
#   bash run-v4-followups.sh carddemo --plan        free: the 4 CardDemo runs, the cap, the forecast, the checks; no write
#   bash run-v4-followups.sh carddemo               PAID (credits, cap CARD_CAP 400): cx-carddemo-batchday reps 2 and 3,
#                                                   vanilla and konductor-adaptive (no coordinator), as study C ran rep 1
#   bash run-v4-followups.sh v5q --plan             free: builds and freezes the v5q arm (its only write), prints the 50 runs, the cap, the
#                                                   forecast and the checks; no model call
#   bash run-v4-followups.sh v5q                    PAID (credits, cap V5Q_CAP 1200; judge USD, cap V5Q_JUDGE_CAP 10): vanilla and
#                                                   konductor-adaptive-v5q (v4 plus Q1, Q2, Q3, C5, L2, L3, L4, L6, F1 to F3, SR1, SR2) on five tasks
#                                                   (backlog x6, t2 x5, t6 x5, t4 x3, t1 x3, and the Fix 1 probe x3), then the hidden-test report, the blind quality pack and a probe report
#   bash run-v4-followups.sh l1probe --plan         free: the one probe run, the reviewer model, the cap and the checks; no write
#   bash run-v4-followups.sh l1probe                PAID (credits, cap L1_CAP 5): one tiny task on the v5q arm with the k-developer reviewer
#                                                   on a non-Claude model (L1_MODEL, default gpt-5.6-luna), then the yes/no reading of
#                                                   which model the reviewer ran on and whether its review was usable
#   bash run-v4-followups.sh pairwise --plan        free: the pairs, the judge calls, the estimate, the cue check; no write
#   bash run-v4-followups.sh pairwise               PAID (USD, cap PAIR_CAP 5, the owner sets it): blind pairwise judging,
#                                                   konductor-adaptive against vanilla, both answer orders, 3 families
#   bash run-v4-followups.sh planonly --plan       free: the 4 plan-only runs, the cap, the forecast, the frozen hashes and the checks; no write
#   bash run-v4-followups.sh planonly              PAID, OPTIONAL (credits, cap PO_CAP 30): a request for a plan and nothing else, vanilla
#                                                  and v5q, 2 reps each, hard run limit PO_LIMIT 10; read as pass when the tree is unchanged
#                                                  and the reply holds a plan (rules, no AI judge)
#   bash run-v4-followups.sh skillprobe --plan     free: the 18 probe runs, the cap, the forecast, the pass bar and the checks; no write
#   bash run-v4-followups.sh skillprobe            PAID (credits, cap SP_CAP 270, hard run limit SP_LIMIT 30): the skill-routing probe of
#                                                  reports/fable-skill-loading-root-cause-2026-11-30.md section 5: t1, t8, t9 and the e2e probe, 2 reps,
#                                                  the frozen v4 adaptive arm against the v5q arm, then t1 reps 3 and 4 on the v5q arm; read by rules
#   add --foreground to run in this terminal; without it a paid step detaches (setsid nohup) and logs to $S/followup.log
#   A paid step refuses at once, before it detaches, while another prompt-fix step holds $OWN_LOCK.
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
# carddemo runs like study C (suite complex from $S/tasks-c, --timeout-sec 3600, Python 3.12) in the order vanilla r2,
# adaptive r2, vanilla r3, adaptive r3, so a stop leaves whole pairs. It needs R to hold D-314 and D-315, the frozen arm, the
# task copy with R's hidden tests and the signed CardDemo key. Before each run: left = CARD_CAP - credits spent; the run gets a
# hard limit of min(CARD_RUN_LIMIT 270, left), so the cap holds even if the run goes long, and it starts only when left is at
# least what the same arm's rep 1 cost in study C (a smaller limit would only cut it). New runs go to $S/followup/carddemo/runs.
# v5q runs the 50 cells of ops/prompt-fixes/v5q-plan.js (per task and rep, vanilla then v5q) as study C's runner does: R must hold
# D-314 and D-315 and install konductor with --no-telemetry, the arm tree is frozen with its sha256 and R must stay on the commit it
# was frozen at, the pinned kiro-cli sha is checked before every run, and each run gets a hard limit (vanilla V5Q_LIMIT_VANILLA 30,
# v5q V5Q_LIMIT_ADAPTIVE 80). A run starts only when its limit is left under V5Q_CAP, so the cap holds. Once 60% of the cap is
# spent, a run starts only while spent plus the forecast of the runs left (v5q with 20% for the longer reviews) stays within the cap. The v4 runs are not reused: R
# is not the v4 bench pin, so both arms run again. New runs go to $FU/v5q/runs/V5Q; the judge phase checks every bundle for arm cues
# (D-324), then judges with the blind quality pack under V5Q_JUDGE_CAP and writes the report to $FU/v5q/report.
# l1probe is one run of ops/prompt-fixes/l1-probe (task l1-reviewer-probe: spawn k-developer once to review a 10-line file against a
# spec with two planted defects) with --arm-agent-model, the bench's opt-out from pinning every installed agent to --model. It uses
# the frozen v5q arm, the pinned kiro-cli, the fixed runner and the study lock, and a hard limit of L1_CAP credits. It starts only
# when the credits already spent plus L1_CAP stay within L1_CAP. Afterwards ops/prompt-fixes/l1probe.js reads the run and prints
# `L1 probe: YES|NO|PARTIAL|INCONCLUSIVE: why`, also saved to $FU/l1probe/result.txt; a rerun only repeats that reading.
# pairwise (method 5 of reports/fable-konductor-quality-plan-v5-2026-11-30.md) puts both arms of each finished task and rep
# into one run under $S/followup/pairwise/runs (bench/ops/prompt-fixes/pairwise.js build), stops unless every bundle is blind,
# and runs bench judge --mode pairwise --baseline vanilla --judge-view bundle: every pair is asked twice with the answers
# swapped. Before each pair: spend since the first start plus RESERVE must stay within PAIR_CAP. summary.md counts wins,
# ties and losses over position-consistent pairs only; inconsistent pairs are listed and never scored.
# planonly is separate from v5q so it can be approved on its own: task plan-only-export-limit (scenarios/plan-only, in the content lock
# and the pack), both arms fresh, the frozen v5q arm, the same safety as v5q. The task file and the reply rules of
# ops/prompt-fixes/planonly.js are hashed into $FU/planonly/freeze.json at the first paid start; a change to either stops the step.
# skillprobe runs every cell of ops/prompt-fixes/skillprobe.js to its end under a hard limit of SP_LIMIT credits, 30 a run since the
# owner raised it on 2026-12-01 (it was 15; runs charged up to 26.89 on it). The cap stays 270 in all, so not every cell may fit: a
# run starts only while the credits left cover the larger of its limit and the largest charge seen, and --plan and the queue log
# print how many of the runs left are sure to start and which may not (sp_fit). The bench has no stop at the
# first file write, so skillprobe.js reads the first write from each stream (write tools and shell writes) and prints the pass bar:
# code-review and verification loaded before the first write in at least 5 of the 6 hard v5q runs, and code-review in every v5q
# reviewer brief. The SOP column (Change 3, not in the arm) and the Change 2 reading (t1 reps 3 and 4) are printed apart. Same safety
# as v5q: the fixed runner, the pinned kiro-cli, the frozen v4 plan ($S/plan.json) and the shared frozen v5q arm, the study lock.
# New runs go to $FU/skillprobe/runs/SP; the reading is saved to $FU/skillprobe/result.txt.
# Test overrides (each needs a test OWN_LOCK, D-332; LOCK_TRACE records every lock opened): S, R, BENCH_JS, HOST_CHECK=0 (no AWS, login or namespace check), GIT_CHECK=0, KBIN, KBIN_PIN, OWN_LOCK,
# CARD_CAP, PY312, V5Q_ARM (an arm spec, so the test builds no arm), V5Q_CAP.
# Sourced with FOLLOWUP_LIB=1 it only defines its helpers and variables (S defaults to FOLLOWUP_DEFAULT_S): run-rerun-v5.sh does that.
set -u -o pipefail

# A stub test sets S, R, BENCH_JS, KBIN, HOST_CHECK=0 or GIT_CHECK=0. It must also set its own OWN_LOCK: with the default it
# would take the owner's real study lock, and a paid step the owner starts meanwhile refuses (DEBT D-332, 2026-11-30).
REAL_LOCK=/var/tmp/konductor-prompt-fix.lock
if [ -z "${OWN_LOCK:-}" ] || [ "$OWN_LOCK" = "$REAL_LOCK" ]; then
  for v in S R BENCH_JS KBIN; do
    if [ -n "${!v:-}" ]; then echo "refusing: $v is set (a test override) but OWN_LOCK is not a test lock; set OWN_LOCK too (D-332)" >&2; exit 2; fi
  done
  if [ "${HOST_CHECK:-1}" = 0 ] || [ "${GIT_CHECK:-1}" = 0 ]; then echo "refusing: HOST_CHECK=0 or GIT_CHECK=0 (a test override) without a test OWN_LOCK (D-332)" >&2; exit 2; fi
fi

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
R=${R:-$(cd "$HERE/../../.." && pwd -P)}
S=${S:-${FOLLOWUP_DEFAULT_S:-/var/tmp/konductor-prompt-fix-v4}}
OLD=$S/runs
FU=$S/followup
LOG=$S/followup.log
BENCH_JS=${BENCH_JS:-$R/bench/runner/bench.js}
HELPER=$R/bench/ops/prompt-fixes/rejudge.js
PAIRS=$R/bench/ops/prompt-fixes/pairwise.js
STUDY=$R/bench/ops/prompt-fixes/study.js
CACHE=${CACHE:-/tmp/b-cache}
PROFILE=${AWS_PROFILE_NAME:-default}
# One panel list: the calibrated judges of the pack suite (judge/calibrated-panel.json via pack-suite.js, D-354). PANEL in the
# environment still wins. While a seat is pending, a step that judges stops at need_panel with the pending message; the
# other steps are not held back.
PANEL_STOP=
if [ -z "${PANEL:-}" ]; then
  if out=$(node "$HERE/../../judge/suite-panel.js" "$R/bench/packs/konductor/suites/pack.json" 2>&1); then PANEL=$out; else PANEL=; PANEL_STOP=$out; fi
fi
need_panel() { [ -z "$PANEL_STOP" ] || { echo "STOP: no three-judge panel: $PANEL_STOP" >&2; exit 3; }; }
BLIND_FIX=29a4d449b
D315_FIX=52602f523
BLIND_CAP=${BLIND_CAP:-6}
PAIR_CAP=${PAIR_CAP:-5}
RESERVE=${RESERVE:-1.10}
ARMS_CAP=${ARMS_CAP:-550}
RUN_LIMIT=${RUN_LIMIT:-100}
HOST_CHECK=${HOST_CHECK:-1}; GIT_CHECK=${GIT_CHECK:-1}
OWN_LOCK=${OWN_LOCK:-$REAL_LOCK}
KBIN=${KBIN:-/var/tmp/k2x2/bin/kiro-cli-3.7.0/kiro-cli}
KBIN_PIN=${KBIN_PIN:-0ce273779a370e22d5ea1809a373d320c64c00dba0409a0ed9e9def2ab587874}
SEED=${SEED:-20261127}
D314_FIX=0edff505f
CARD_CAP=${CARD_CAP:-400}
CARD_RUN_LIMIT=${CARD_RUN_LIMIT:-270}
CARD_TASK=cx-carddemo-batchday
TASKS_C=$S/tasks-c
SIGNOFF=$S/carddemo-key.signoff
CX_KEY_REL=bench/packs/konductor/complex/fixtures/cx-carddemo-batchday/.bench-answer-key.md
PY312=${PY312:-}
KSHA=c042c7ba7520a3332f1151e3f9733f7033557e65
V5Q=$FU/v5q
V5QP=$R/bench/ops/prompt-fixes/v5q-plan.js
V5Q_CAP=${V5Q_CAP:-1200}
V5Q_LIMIT_VANILLA=${V5Q_LIMIT_VANILLA:-30}
V5Q_LIMIT_ADAPTIVE=${V5Q_LIMIT_ADAPTIVE:-80}
V5Q_JUDGE_CAP=${V5Q_JUDGE_CAP:-10}
V5Q_ARM=${V5Q_ARM:-}
V5Q_PROBE=probe-e2e-explicit-yes
ARM_V5Q=
PO_CAP=${PO_CAP:-30}
PO_LIMIT=${PO_LIMIT:-10}
PO_TASK=plan-only-export-limit
SP_CAP=${SP_CAP:-270}
SP_LIMIT=${SP_LIMIT:-30}
SP=$FU/skillprobe
SPJS=$R/bench/ops/prompt-fixes/skillprobe.js
PO_REPS=2
PO=$FU/planonly
POJS=$R/bench/ops/prompt-fixes/planonly.js
L1_CAP=${L1_CAP:-5}
L1_AGENT=${L1_AGENT:-k-developer}
L1_MODEL=${L1_MODEL:-gpt-5.6-luna}
L1=$FU/l1probe
L1_TASKS=$R/bench/ops/prompt-fixes/l1-probe
L1P=$R/bench/ops/prompt-fixes/l1probe.js
# The CardDemo cells: ARM REP, in run order.
CARD_CELLS=("vanilla 2" "konductor-adaptive 2" "vanilla 3" "konductor-adaptive 3")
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
. "$HERE/../arm-build.sh"
say() { if [ "${FU_CHILD:-0}" = 1 ]; then echo "[$(date -u +%H:%M)] $*"; else echo "[$(date -u +%H:%M)] $*" | tee -a "$LOG"; fi; }

# run_child CMD...: CMD in its own session in the background, waited for, so a TERM or INT to this script runs stop_children at once
# (a foreground child would hold the trap until it ended) and the whole group of CMD (the pool, its passes, their kiro-cli) can be ended.
CHILD_PID=
run_child() {
  local rc=0
  setsid "$@" &
  CHILD_PID=$!
  wait "$CHILD_PID" || rc=$?
  CHILD_PID=
  return "$rc"
}
stop_children() {
  [ -z "$CHILD_PID" ] || { kill -TERM -- "-$CHILD_PID" 2> /dev/null; wait "$CHILD_PID" 2> /dev/null; }
  say "STOP: stopped by a signal; the judge child processes are ended, nothing more started"
  exit 143
}
trap stop_children TERM INT

# since: the time of the first paid start of this step; copied ledgers keep the old pass's lines, and spend counts only lines after it.
since() {
  local f=$FU/$STEP.started-at
  [ -s "$f" ] || { mkdir -p "$FU"; date -u +%Y-%m-%dT%H:%M:%S.000Z > "$f"; }
  cat "$f"
}

# extra_of TASK: the --extra-tasks list the v4 judge step used for TASK.
extra_of() {
  if [ "$1" = cx-carddemo-batchday ]; then echo "$S/tasks-c/tasks"; return; fi
  node -p "require('$R/bench/packs/konductor/suites/pack.json').extraTasks.map((d) => '$R/bench/packs/konductor/' + d).join(',')"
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

# plan_backend: the --judge-backend of a plan call: "panel" (each judge on the backend calibrated-panel.json names) when the PANEL has a
# kiro-cli judge, as judge_one does for the paid calls, else "opencode". A plan on opencode alone refuses a kiro-cli judge (no Bedrock mapping).
plan_backend() { [ "$(panel_backends)" = opencode ] && echo opencode || echo panel; }

# cue_check ROOT: stops unless every bundle of the runs under ROOT (RUNS, as ROOT-relative paths) is blind (bench judge --plan
# prints `arm cues: none` or the count). No model call.
cue_check() {
  local rel out bad=0
  for rel in "${RUNS[@]}"; do
    out=$(node "$BENCH_JS" judge --run "$1/$rel" --judges "$PANEL" --judge-backend "$(plan_backend)" --aws-export-profile "$PROFILE" \
      --extra-tasks "$(extra_of "$(echo "$rel" | cut -d/ -f2)")" --criteria-pack quality --concurrency 1 --plan 2>&1) || stop "the cue check failed on $rel: $(echo "$out" | tail -1)"
    echo "$out" | grep -q '^arm cues: none' || { say "arm cues still in the bundle of $rel: $(echo "$out" | grep -m1 '^arm cues')"; bad=$((bad + 1)); }
  done
  [ "$bad" = 0 ] || stop "$bad of ${#RUNS[@]} bundles still carry an arm cue (D-324); the judge pass does not start"
  say "arm cue check: all ${#RUNS[@]} bundles are blind"
}

# panel_backends: the backends the PANEL judges route to (judge/panel-cli.js, from calibrated-panel.json), comma separated; "opencode"
# alone for a panel it does not route (candidates, failed judges), which keeps the opencode-only path below.
PCLI=$HERE/../../judge/panel-cli.js
panel_backends() { node "$PCLI" backends "$PANEL" 2> /dev/null || echo opencode; }

# judge_one_panel ROOT REL CAP: judge_one for a panel that has a kiro-cli judge: one `bench judge --judge-backend panel` pass, USD
# capped by CAP and credits by JUDGE_CAP_CREDITS (both for all of ROOT, spend counted from the panel ledgers since STEP began).
judge_one_panel() {
  local U=$1/$2 task uspent cspent left cleft rc=0
  task=$(echo "$2" | cut -d/ -f2)
  [ -n "${JUDGE_CAP_CREDITS:-}" ] || stop "a panel with a kiro-cli judge needs JUDGE_CAP_CREDITS (credits); nothing more started"
  read -r uspent cspent <<< "$(node "$PCLI" spent "$1" "$(since)")"
  left=$(calc "$3 - $uspent - $RESERVE")
  cleft=$(calc "$JUDGE_CAP_CREDITS - $cspent")
  node -e "process.exit($left > 0 && $cleft > 0 ? 0 : 1)" || stop "cap: USD $uspent of $3 and $cspent of $JUDGE_CAP_CREDITS credits spent; nothing more started"
  say "judge $2 (panel): USD $uspent of $3, credits $cspent of $JUDGE_CAP_CREDITS"
  run_child nice -n 10 node "$BENCH_JS" judge --run "$U" --judges "$PANEL" --judge-backend panel --aws-export-profile "$PROFILE" \
    --extra-tasks "$(extra_of "$task")" --criteria-pack quality --cap-usd "$left" --cap-credits "$cleft" --concurrency 1 --no-cache >> "$U.judge-quality.log" 2>&1 || rc=$?
  [ "$rc" = 0 ] || stop "judge exit $rc on $2 (see $U.judge-quality.log); rerun to resume"
  touch "$U.judged"
}

# judge_one ROOT REL CAP: the quality pack on ROOT/REL (REL is BATCH/TASK/ARM/rN) within CAP USD for all of ROOT, the spend counted since STEP began.
judge_one() {
  local U=$1/$2 task spent left rc=0
  [ -e "$U.judged" ] && return 0
  task=$(echo "$2" | cut -d/ -f2)
  [ "$(panel_backends)" = opencode ] || { judge_one_panel "$@"; return; }
  spent=$(node "$HELPER" spent "$1" "$(since)")
  left=$(calc "$3 - $spent - $RESERVE")
  node -e "process.exit($left > 0 ? 0 : 1)" || stop "cap: USD $spent spent of $3, and one more call may cost up to $RESERVE; nothing more started"
  say "judge $2: USD $spent of $3, bench budget $left"
  run_child nice -n 10 node "$BENCH_JS" judge --run "$U" --judges "$PANEL" --judge-backend opencode --aws-export-profile "$PROFILE" \
    --extra-tasks "$(extra_of "$task")" --criteria-pack quality --budget-usd "$left" --concurrency 1 --no-cache >> "$U.judge-quality.log" 2>&1 || rc=$?
  [ "$rc" = 0 ] || stop "judge exit $rc on $2 (see $U.judge-quality.log); rerun to resume"
  touch "$U.judged"
}

blind_rejudge() {
  need_panel
  local rel n runs
  STEP=blind
  git_checks "the blind-bundle fix D-323" "$BLIND_FIX"; host_checks
  mapfile -t RUNS < <(finished_runs)
  n=${#RUNS[@]}
  [ "$n" -gt 0 ] || stop "no finished v4 run under $OLD"
  cue_check "$OLD"
  say "blind rejudge: $n runs, panel $PANEL, cap USD $BLIND_CAP, reserve $RESERVE a call"
  for rel in "${RUNS[@]}"; do copy_run "$rel"; judge_one "$FU/blind/runs" "$rel" "$BLIND_CAP"; done
  say "judged $n runs: USD $(node "$HELPER" spent "$FU/blind/runs" "$(since)") of $BLIND_CAP"
  runs=$(printf "$FU/blind/runs/%s\n" "${RUNS[@]}" | paste -sd, -)
  node "$BENCH_JS" report --run "$runs" --baseline vanilla --extra-tasks "$(extra_of x),$S/tasks-c/tasks" --criteria-pack quality \
    --out "$FU/blind/report" > "$FU/blind/report.log" 2>&1 || stop "report failed (see $FU/blind/report.log)"
  say "report: $FU/blind/report/report.md"
}

blind_plan() {
  need_panel
  local rel n=0 live=0 high=0 out h l cued=
  STEP=blind
  mapfile -t RUNS < <(finished_runs)
  echo "blind quality rejudge (free plan: bench judge --plan on each old run, read only; nothing written)"
  echo "runs: ${#RUNS[@]} finished vanilla and adaptive runs under $OLD; panel $PANEL; cap USD $BLIND_CAP; reserve $RESERVE a call"
  for rel in "${RUNS[@]}"; do
    out=$(node "$BENCH_JS" judge --run "$OLD/$rel" --judges "$PANEL" --judge-backend opencode --aws-export-profile "$PROFILE" \
      --extra-tasks "$(extra_of "$(echo "$rel" | cut -d/ -f2)")" --criteria-pack quality --concurrency 1 --plan 2>&1) || stop "plan failed on $rel: $(echo "$out" | tail -1)"
    l=$(echo "$out" | sed -n 's/.*live calls: \([0-9]*\).*/\1/p' | tail -1)
    live=$((live + ${l:-0}))
    echo "$out" | grep -q '^arm cues: none' || cued="$cued $rel"
    h=$(echo "$out" | sed -n 's/.*high \$\([0-9.]*\) USD.*/\1/p' | tail -1)
    high=$(node -p "$high + ${h:-0}")
    n=$((n + 1))
  done
  echo "live judge calls: $live (the rest come from the cache); estimate high: USD $(calc "$high") (every call at its p90)"
  echo "within the cap: $(node -p "$high <= $BLIND_CAP ? 'yes' : 'NO'")"
  if [ -z "$cued" ]; then echo "check: arm cues in the bundles: none ($n runs, every bundle blind)"; else echo "check: arm cues in the bundles: STILL PRESENT in${cued} (a paid start would stop)"; fi
  plan_checks "$BLIND_FIX" aws
}

# pair_judge_args: the bench judge flags of the pairwise pass (no budget).
pair_judge_args() {   # sets PJ_ARGS to the pairwise judge flags, one array word per flag or value
  PJ_ARGS=(--judges "$PANEL" --judge-backend opencode --aws-export-profile "$PROFILE" --mode pairwise --baseline vanilla --judge-view bundle --concurrency 1)
}

pair_plan() {
  need_panel
  local cell n=0 live=0 high=0 out l h cued='' tmpd
  STEP=pairwise; pair_judge_args
  mapfile -t PCELLS < <(node "$PAIRS" pairs "$OLD")
  echo "blind pairwise (free plan: bench judge --plan on scratch copies of each pair; nothing written under $S)"
  echo "pairs: ${#PCELLS[@]} task and rep cells with both vanilla and konductor-adaptive finished; panel $PANEL; both answer orders"
  echo "cap USD $PAIR_CAP (the owner sets PAIR_CAP before a paid start); reserve $RESERVE a call"
  tmpd=$(mktemp -d "${TMPDIR:-/tmp}/pairwise-plan.XXXX")
  for cell in "${PCELLS[@]}"; do
    node "$PAIRS" build "$OLD" "$tmpd" "$cell" > /dev/null || { rm -rf "$tmpd"; stop "could not pair $cell"; }
    out=$(node "$BENCH_JS" judge --run "$tmpd/$cell" "${PJ_ARGS[@]}" --extra-tasks "$(extra_of "$(echo "$cell" | cut -d/ -f2)")" --plan 2>&1) || { rm -rf "$tmpd"; stop "plan failed on $cell: $(echo "$out" | tail -1)"; }
    l=$(echo "$out" | sed -n 's/.*live calls: \([0-9]*\).*/\1/p' | tail -1)
    live=$((live + ${l:-0}))
    # The same test the paid step uses: only an explicit "arm cues: none" line counts as blind (D-324).
    echo "$out" | grep -q '^arm cues: none' || cued="$cued $cell"
    h=$(echo "$out" | sed -n 's/.*high \$\([0-9.]*\) USD.*/\1/p' | tail -1)
    high=$(node -p "$high + ${h:-0}")
    n=$((n + 1))
  done
  rm -rf "$tmpd"
  echo "live judge calls: $live; estimate high: USD $(calc "$high") (every call at its p90)"
  echo "within the cap: $(node -p "$high <= $PAIR_CAP ? 'yes' : 'NO'")"
  if [ -z "$cued" ]; then echo "check: arm cues in the bundles: none ($n pairs, every bundle blind)"; else echo "check: arm cues in the bundles: STILL PRESENT in${cued} (a paid start would stop)"; fi
  plan_checks "$BLIND_FIX" aws
}

pair_one() {
  local cell=$1 U=$FU/pairwise/runs/$1 spent left rc=0 out; pair_judge_args
  [ -e "$U.judged" ] && return 0
  out=$(node "$BENCH_JS" judge --run "$U" "${PJ_ARGS[@]}" --extra-tasks "$(extra_of "$(echo "$cell" | cut -d/ -f2)")" --plan 2>&1) || stop "the cue check failed on $cell: $(echo "$out" | tail -1)"
  echo "$out" | grep -q '^arm cues: none' || stop "the bundles of $cell still carry an arm cue (D-324); nothing judged"
  spent=$(node "$HELPER" spent "$FU/pairwise/runs" "$(since)")
  left=$(calc "$PAIR_CAP - $spent - $RESERVE")
  node -e "process.exit($left > 0 ? 0 : 1)" || stop "cap: USD $spent spent of $PAIR_CAP, and one more call may cost up to $RESERVE; nothing more started"
  say "pairwise $cell: USD $spent of $PAIR_CAP, bench budget $left"
  nice -n 10 node "$BENCH_JS" judge --run "$U" "${PJ_ARGS[@]}" --extra-tasks "$(extra_of "$(echo "$cell" | cut -d/ -f2)")" \
    --budget-usd "$left" >> "$U.judge-pairwise.log" 2>&1 || rc=$?
  [ "$rc" = 0 ] || stop "judge exit $rc on $cell (see $U.judge-pairwise.log); rerun to resume"
  touch "$U.judged"
}

pairwise_run() {
  need_panel
  local cell
  STEP=pairwise
  git_checks "the blind-bundle fix D-324" "$BLIND_FIX"; host_checks
  mapfile -t PCELLS < <(node "$PAIRS" pairs "$OLD")
  [ "${#PCELLS[@]}" -gt 0 ] || stop "no task and rep with both arms finished under $OLD"
  say "blind pairwise: ${#PCELLS[@]} pairs, panel $PANEL, cap USD $PAIR_CAP, reserve $RESERVE a call"
  mkdir -p "$FU/pairwise/runs"
  for cell in "${PCELLS[@]}"; do node "$PAIRS" build "$OLD" "$FU/pairwise/runs" "$cell" > /dev/null || stop "could not pair $cell"; pair_one "$cell"; done
  node "$PAIRS" summary "$FU/pairwise/runs" > "$FU/pairwise/summary.md" || stop "summary failed"
  say "judged ${#PCELLS[@]} pairs: USD $(node "$HELPER" spent "$FU/pairwise/runs" "$(since)") of $PAIR_CAP; summary: $FU/pairwise/summary.md"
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
    konductor-adaptive-v5q) echo "--arms $ARM_V5Q" ;;
    *) stop "unknown arm $1" ;;
  esac
}

# cell_exit RC LABEL U: the bench exit code of one run: 0 marks it done, anything else stops the step with a hint.
cell_exit() {
  case "$1" in
    0) touch "$3.done" ;;
    3) stop "bench credit guard stopped $2 (exit 3)" ;;
    6) stop "login failures (exit 6): run '$KBIN login', then this script again" ;;
    *) stop "bench exit $1 on $2 (see $3.log); rerun to resume" ;;
  esac
}

# arm_cell TASK ARM REP EXTRA: one paid run after the cap, pin and login checks.
arm_cell() {
  local task=$1 arm=$2 rep=$3 xopt=$4 U here unknown left rc=0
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
  [ "$xopt" = - ] || A+=("${xopt%%:*}" "${xopt#*:}")
  [ -f "$U/run-config.json" ] && A+=(--resume --resume-errors)
  mkdir -p "$(dirname "$U")"
  say "$task $arm r$rep: start (spent $here of $ARMS_CAP credits, run limit $RUN_LIMIT)"
  # shellcheck disable=SC2086
  nice -n 10 node "$BENCH_JS" run "${A[@]}" >> "$U.log" 2>&1 || rc=$?
  say "$task $arm r$rep: exit $rc"
  cell_exit "$rc" "$task $arm r$rep" "$U"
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

# card_floor ARM: credits the same arm's rep 1 cost in study C; a CardDemo run starts only with at least this much left.
card_floor() {
  local d=$OLD/C/$CARD_TASK/$1/r1
  [ -d "$d" ] || stop "no study C rep 1 at $d to size the run from"
  node "$STUDY" spent "$d" | cut -d' ' -f1
}

# runner_why: empty when R holds the fixed runner (D-314, D-315, a clean checkout, --no-telemetry), else the first failure.
runner_why() {
  local fix
  if [ "$GIT_CHECK" != 0 ]; then
    for fix in "$D314_FIX" "$D315_FIX"; do git -C "$R" merge-base --is-ancestor "$fix" HEAD 2> /dev/null || { echo "$R does not hold the runner fix $fix (D-314, D-315)"; return; }; done
    [ -z "$(git -C "$R" status --porcelain)" ] || { echo "$R has local changes: use a clean checkout"; return; }
  fi
  grep -q -- "'--no-telemetry'" "$R/bench/runner/lib/sandbox.js" || echo "the bench runner in $R does not install konductor with --no-telemetry"
}

# card_why: empty when every free CardDemo check passes, else the first failure (no stop, so --plan can print it).
card_why() {
  local want got arm
  arm=$(runner_why); [ -z "$arm" ] || { echo "$arm"; return; }
  [ -s "$S/plan.json" ] || { echo "no frozen v4 plan at $S/plan.json"; return; }
  arm=$(node -p "require('$S/plan.json').adaptiveArm")
  [ -d "${arm#*=dir:}" ] || { echo "the frozen adaptive arm tree ${arm#*=dir:} is missing"; return; }
  [ -s "$TASKS_C/manifest.json" ] || { echo "no study C task copy at $TASKS_C"; return; }
  want=$(node -e "console.log(require('$R/bench/ops/prompt-fixes/carddemo-git.js').treeHash('$R/bench/packs/konductor/complex/hidden/$CARD_TASK'))")
  got=$(node -p "require('$TASKS_C/manifest.json').hashes.hidden")
  [ "$want" = "$got" ] || { echo "$TASKS_C holds other hidden tests than $R"; return; }
  [ -s "$SIGNOFF" ] && [ "$(cut -d' ' -f1 "$SIGNOFF")" = "$(sha256sum "$R/$CX_KEY_REL" | cut -d' ' -f1)" ] || { echo "the CardDemo Pattern key is not signed off for its current bytes ($SIGNOFF)"; return; }
  [ -x "$PY312" ] || { echo "no Python 3.12: set PY312"; return; }
}

# find_py312: sets PY312 to the newest mise Python 3.12 unless it is set (study C ran its hidden tests on it).
find_py312() { [ -n "$PY312" ] || PY312=$(ls -d "$HOME"/.local/share/mise/installs/python/3.12.*/bin/python3.12 2> /dev/null | sort -V | tail -1); }

# card_cell ARM REP: one paid CardDemo run after the pin, login and cap checks.
card_cell() {
  local arm=$1 rep=$2 U here unknown left limit floor rc=0
  local -a A=()
  U=$FU/carddemo/runs/$CARD_TASK/$arm/r$rep
  [ -e "$U.done" ] && return 0
  kiro_pinned "$KBIN" "$KBIN_PIN"
  [ "$HOST_CHECK" = 0 ] || "$KBIN" whoami > /dev/null 2>&1 || stop "Kiro login expired: run '$KBIN login', then this script again (it resumes)"
  read -r here unknown < <(node "$STUDY" spent "$FU/carddemo/runs")
  [ "${unknown:-0}" = 0 ] || stop "a run of unknown cost is in the ledger; check $FU/carddemo/runs before going on"
  left=$(calc "$CARD_CAP - $here")
  limit=$(node -p "Math.min($CARD_RUN_LIMIT, $left)")
  floor=$(card_floor "$arm")
  if ! node -e "process.exit($left >= $floor ? 0 : 1)"; then
    cap_stop "cap: $here credits spent of $CARD_CAP; $left left is under the $floor credits $arm rep 1 cost in study C, so $arm r$rep does not start"
    return "$CAP_PARTIAL_EXIT"
  fi
  # shellcheck disable=SC2207
  A=($(arm_flags "$arm"))
  A+=(--suite complex --suites-dir "$TASKS_C/suites" --timeout-sec 3600 --tasks "$CARD_TASK" --replicates 1 --replicate-offset $((rep - 1))
    --parallel 1 --repo-root "$R" --hide "$R" --isolate unshare --seed "$SEED" --model claude-sonnet-5.5 --effort high --agent-engine v3
    --kiro-bin "$KBIN" --cache "$CACHE" --budget-credits "$left" --run-credit-limit "$limit" --run-credit-limit-mode hard --python "$PY312" --out "$U")
  [ -f "$U/run-config.json" ] && A+=(--resume --resume-errors)
  mkdir -p "$(dirname "$U")"
  say "$CARD_TASK $arm r$rep: start (spent $here of $CARD_CAP credits, hard run limit $limit)"
  nice -n 10 node "$BENCH_JS" run "${A[@]}" >> "$U.log" 2>&1 || rc=$?
  say "$CARD_TASK $arm r$rep: exit $rc, spent $(node "$STUDY" spent "$FU/carddemo/runs" | cut -d' ' -f1)"
  cell_exit "$rc" "$arm r$rep" "$U"
}

carddemo_run() {
  local c why arm rep
  find_py312
  why=$(card_why); [ -z "$why" ] || stop "$why"
  kiro_pinned "$KBIN" "$KBIN_PIN"
  for c in "${CARD_CELLS[@]}"; do read -r arm rep <<< "$c"; card_cell "$arm" "$rep" || break; done
  say "carddemo done: $(node "$STUDY" spent "$FU/carddemo/runs" | cut -d' ' -f1) credits of $CARD_CAP"
  step_partial carddemo "$(done_count "$FU/carddemo/runs")" "${#CARD_CELLS[@]}" "$(for c in "${CARD_CELLS[@]}"; do echo "$CARD_TASK $c"; done | cells_left "$FU/carddemo/runs")" "$(node "$STUDY" spent "$FU/carddemo/runs" | cut -d' ' -f1)" "$CARD_CAP" credits
}

carddemo_plan() {
  local c arm rep why fv fa
  find_py312
  fv=$(card_floor vanilla); fa=$(card_floor konductor-adaptive)
  echo "CardDemo batchday reps 2 and 3, vanilla and konductor-adaptive (free plan: nothing written, no model call)"
  for c in "${CARD_CELLS[@]}"; do read -r arm rep <<< "$c"; echo "  $CARD_TASK $arm r$rep"; done
  echo "runs: ${#CARD_CELLS[@]}, one bench call each, parallel 1; suite complex from $TASKS_C, --timeout-sec 3600; pinned kiro-cli $KBIN (sha256 ${KBIN_PIN:0:12}); model claude-sonnet-5.5, effort high"
  echo "cap: $CARD_CAP credits; each run gets a hard limit of min($CARD_RUN_LIMIT, credits left) and starts only with its arm's study C rep 1 cost left (vanilla $fv, adaptive $fa)"
  echo "forecast from study C rep 1: 2 x ($fv + $fa) = $(calc "2 * ($fv + $fa)") credits"
  echo "new runs: $FU/carddemo/runs (the study C runs are never written)"
  if [ -f "$KBIN" ] && [ "$(sha256sum "$KBIN" | cut -d' ' -f1)" = "$KBIN_PIN" ]; then echo "check: kiro-cli pin: ok"; else echo "check: kiro-cli pin: NO (a paid start would stop)"; fi
  why=$(card_why)
  if [ -z "$why" ]; then echo "check: runner fixes D-314 and D-315, --no-telemetry, frozen arm, task copy, signed key, Python 3.12: ok"; else echo "check: $why (a paid start would stop)"; fi
  if lock_free; then echo "check: $OWN_LOCK: free"; else echo "check: $OWN_LOCK: HELD by another prompt-fix step (a paid start would refuse)"; fi
  [ "$HOST_CHECK" = 0 ] && return 0
  if "$KBIN" whoami > /dev/null 2>&1; then echo "check: kiro-cli login: ok"; else echo "check: kiro-cli login: NO (run '$KBIN login')"; fi
}

# v5q_arm: sets ARM_V5Q to the frozen v5q arm. The first call builds it (build-candidates.js --with v5q, cap variant, verifyInstalled) from
# R's edits and freezes it with the tree's sha256 and R's commit; later calls check both. V5Q_ARM stands in for it in tests.
v5q_arm() {
  local why
  if [ -n "$V5Q_ARM" ]; then ARM_V5Q=$V5Q_ARM; return 0; fi
  if [ ! -s "$V5Q/plan.json" ]; then
    build_arm "$R" "$V5Q/arm" konductor-adaptive-v5q v5q
    node "$V5QP" freeze "$V5Q" "$BUILT_ARM" "$BUILT_HASH" "$(git -C "$R" rev-parse HEAD)" "$KSHA" || stop "cannot freeze the v5q arm"
    say "v5q arm built and frozen: $BUILT_ARM (variantHash ${BUILT_HASH:0:12}, verifyInstalled ok)"
  fi
  why=$(node "$V5QP" check "$V5Q") || stop "$why"
  v5q_pinned || stop "$R is not at the commit the v5q arm was frozen at ($(node "$V5QP" get "$V5Q" benchSha | cut -c1-9)); check it out again, or delete $V5Q to rebuild before any run"
  ARM_V5Q=$(node "$V5QP" get "$V5Q" arm)
}

# v5q_pinned: true when R is still at the commit the arm was frozen at (always true in tests, which freeze nothing).
v5q_pinned() { [ -n "$V5Q_ARM" ] || [ "$GIT_CHECK" = 0 ] || [ "$(git -C "$R" rev-parse HEAD)" = "$(node "$V5QP" get "$V5Q" benchSha)" ]; }

# hard_worst RUNS LIM: what the next run under RUNS may cost: the larger of LIM and the largest charge seen there.
hard_worst() { node -p "Math.max($2, $(node "$STUDY" largest "$1"))"; }

# sp_fit: one line: how many of the skillprobe runs left are sure to start under SP_CAP at the worst case each, and which may
# not. A cell with a done mark is not left; one whose result is already written (a stop the bench resumes) costs nothing more.
sp_fit() {
  local task arm rep U here worst left n=0 sure=0 rest=""
  read -r here _ < <(node "$STUDY" spent "$SP/runs")
  worst=$(hard_worst "$SP/runs" "$SP_LIMIT")
  left=$(calc "$SP_CAP - $here")
  while read -r task arm rep; do
    U=$SP/runs/SP/$task/$arm/r$rep
    [ -e "$U.done" ] && continue
    [ -n "$(find "$U" -name result.json -print -quit 2> /dev/null)" ] && continue
    n=$((n + 1))
    if node -e "process.exit($left >= ($sure + 1) * $worst ? 0 : 1)"; then sure=$((sure + 1)); else rest="$rest${rest:+, }$task $arm r$rep"; fi
  done < <(node "$SPJS" cells)
  echo "fit: $sure of the $n runs left are sure to start (worst case $worst each, $left left of $SP_CAP); the other $((n - sure)) start only while earlier runs cost less: ${rest:-none}"
}

# hard_run RUNS BATCH TASK ARM REP CAP LIM [FLAG...]: one paid bench run into RUNS/BATCH/TASK/ARM/rREP, after the pin, login, frozen-commit
# and cap checks. It starts only when LIM credits are left under CAP (the run's hard limit), so the cap holds even if a run goes long.
hard_run() {
  local runs=$1 batch=$2 task=$3 arm=$4 rep=$5 cap=$6 lim=$7 U here unknown left need rc=0
  local -a A=()
  shift 7
  U=$runs/$batch/$task/$arm/r$rep
  [ -e "$U.done" ] && return 0
  kiro_pinned "$KBIN" "$KBIN_PIN"
  [ "$HOST_CHECK" = 0 ] || "$KBIN" whoami > /dev/null 2>&1 || stop "Kiro login expired: run '$KBIN login', then this script again (it resumes)"
  v5q_pinned || stop "$R moved while the $STEP step ran; nothing more started"
  read -r here unknown < <(node "$STUDY" spent "$runs")
  [ "${unknown:-0}" = 0 ] || stop "a run of unknown cost is in the ledger; check $runs before going on"
  left=$(calc "$cap - $here")
  # A run can be charged past its limit (engine v3 meters at turn ends), so the next one needs the larger of its limit and the
  # largest charge seen in this step; the cap is then never passed by more than one run beyond the largest seen (D-347).
  need=$(hard_worst "$runs" "$lim")
  if ! node -e "process.exit($left >= $need ? 0 : 1)"; then
    cap_stop "cap: $here credits spent of $cap; $left left is under the $need a $arm run may cost (the larger of its limit $lim and the largest charge seen, $(node "$STUDY" largest "$runs")), so $task $arm r$rep does not start"
    return "$CAP_PARTIAL_EXIT"
  fi
  # shellcheck disable=SC2207
  A=($(arm_flags "$arm"))
  A+=(--suite pack --tasks "$task" --replicates 1 --replicate-offset $((rep - 1)) --parallel 1 --repo-root "$R" --hide "$R"
    --isolate unshare --seed "$SEED" --model claude-sonnet-5.5 --effort high --agent-engine v3 --kiro-bin "$KBIN"
    --cache "$CACHE" --budget-credits "$left" --run-credit-limit "$lim" --run-credit-limit-mode hard --out "$U" "$@")
  [ -f "$U/run-config.json" ] && A+=(--resume --resume-errors)
  mkdir -p "$(dirname "$U")"
  say "$task $arm r$rep: start (spent $here of $cap credits, hard run limit $lim)"
  nice -n 10 node "$BENCH_JS" run "${A[@]}" >> "$U.log" 2>&1 || rc=$?
  say "$task $arm r$rep: exit $rc, spent $(node "$STUDY" spent "$runs" | cut -d' ' -f1)"
  cell_exit "$rc" "$task $arm r$rep" "$U"
}

# v5q_cell TASK ARM REP: one v5q run: the 60% stop, the arm's hard limit and the task's own timeout, then hard_run.
v5q_cell() {
  local task=$1 arm=$2 rep=$3 here unknown lim tmo
  local -a extra=()
  [ -e "$V5Q/runs/V5Q/$task/$arm/r$rep.done" ] && return 0
  read -r here unknown < <(node "$STUDY" spent "$V5Q/runs")
  if ! node -e "process.exit($here >= 0.6 * $V5Q_CAP && $here + $(node "$V5QP" remaining "$V5Q/runs") > $V5Q_CAP ? 1 : 0)"; then
    cap_stop "60% stop: $here credits spent of $V5Q_CAP and the runs left may cost $(node "$V5QP" remaining "$V5Q/runs") more, which passes the cap; nothing more started"
    return "$CAP_PARTIAL_EXIT"
  fi
  lim=$V5Q_LIMIT_ADAPTIVE; [ "$arm" = vanilla ] && lim=$V5Q_LIMIT_VANILLA
  tmo=$(node "$V5QP" timeout "$task"); [ "$tmo" = - ] || extra=(--timeout-sec "$tmo")
  hard_run "$V5Q/runs" V5Q "$task" "$arm" "$rep" "$V5Q_CAP" "$lim" "${extra[@]}" || return
}

# v5q_probe_report: the Fix 1 probe runs (never judged) get their own report, scored by the task's own checks; a failure is said, not fatal.
v5q_probe_report() {
  local probes
  probes=$(find "$V5Q/runs/V5Q/$V5Q_PROBE" -name 'r*.done' 2> /dev/null | sed 's#\.done$##' | sort | paste -sd, -)
  [ -n "$probes" ] || return 0
  if node "$BENCH_JS" report --run "$probes" --baseline vanilla --extra-tasks "$(extra_of x)" --out "$V5Q/report-probe" > "$V5Q/report-probe.log" 2>&1; then
    say "probe report (Fix 1, scored by its checks): $V5Q/report-probe/report.md"
  else
    say "the probe report failed (see $V5Q/report-probe.log); the probe runs are in $V5Q/runs/V5Q/$V5Q_PROBE"
  fi
}

# v5q_judge: every finished v5q run gets the cue check, then the blind quality pack within V5Q_JUDGE_CAP, then one report.
v5q_judge() {
  local rel runs
  STEP=v5q
  mapfile -t RUNS < <(find "$V5Q/runs" -name 'r*.done' 2> /dev/null | sed "s#^$V5Q/runs/##; s#\.done\$##" | grep -v "/$V5Q_PROBE/" | sort)
  [ "${#RUNS[@]}" -gt 0 ] || stop "no finished v5q run under $V5Q/runs"
  host_checks
  cue_check "$V5Q/runs"
  for rel in "${RUNS[@]}"; do judge_one "$V5Q/runs" "$rel" "$V5Q_JUDGE_CAP"; done
  say "judged ${#RUNS[@]} runs: USD $(node "$HELPER" spent "$V5Q/runs" "$(since)") of $V5Q_JUDGE_CAP"
  runs=$(printf "$V5Q/runs/%s\n" "${RUNS[@]}" | paste -sd, -)
  node "$BENCH_JS" report --run "$runs" --baseline vanilla --extra-tasks "$(extra_of x)" --criteria-pack quality \
    --out "$V5Q/report" > "$V5Q/report.log" 2>&1 || stop "report failed (see $V5Q/report.log)"
  say "report: $V5Q/report/report.md"
  v5q_probe_report
}

v5q_run() {
  need_panel
  local why task arm rep
  STEP=v5q
  why=$(runner_why); [ -z "$why" ] || stop "$why"
  kiro_pinned "$KBIN" "$KBIN_PIN"
  v5q_arm
  while read -r task arm rep; do v5q_cell "$task" "$arm" "$rep" || break; done < <(node "$V5QP" cells)
  say "v5q runs done: $(node "$STUDY" spent "$V5Q/runs" | cut -d' ' -f1) credits of $V5Q_CAP"
  v5q_judge
  step_partial v5q "$(done_count "$V5Q/runs/V5Q")" "$(node "$V5QP" cells | wc -l)" "$(node "$V5QP" cells | cells_left "$V5Q/runs/V5Q")" "$(node "$STUDY" spent "$V5Q/runs" | cut -d' ' -f1)" "$V5Q_CAP" credits
}

v5q_plan() {
  need_panel
  local task reps why n
  STEP=v5q
  why=$(runner_why)
  v5q_arm
  n=$(node "$V5QP" cells | wc -l)
  echo "konductor-adaptive-v5q (v4 plus Q1, Q2, Q3, C5, L2, L3, L4, L6, F1 to F3, SR1, SR2; reviews kept, no cost change) against vanilla (free plan: builds and freezes the arm under $V5Q, no model call)"
  while read -r task reps; do echo "  $task vanilla r1..r$reps, konductor-adaptive-v5q r1..r$reps"; done < <(node "$V5QP" tasks)
  echo "runs: $n, one bench call each, parallel 1; pinned kiro-cli $KBIN (sha256 ${KBIN_PIN:0:12}); model claude-sonnet-5.5, effort high; t6 --timeout-sec $(node "$V5QP" timeout t6-req-data-export)"
  echo "cap: $V5Q_CAP credits; hard run limits vanilla $V5Q_LIMIT_VANILLA, v5q $V5Q_LIMIT_ADAPTIVE; a run starts only with its limit left; from $(node -p "0.6 * $V5Q_CAP") credits spent, only while spent plus the runs left stay within the cap"
  echo "forecast at the v4 means (v5q at the v4 adaptive rate): $(node "$V5QP" forecast) credits"
  echo "judge: blind quality pack, panel $PANEL, cap USD $V5Q_JUDGE_CAP, reserve $RESERVE a call; the cue check (D-324) runs first; the $V5Q_PROBE runs are not judged (the Fix 1 probe: Fix 1 and S415.2 to S415.7, scored by its own checks, own report)"
  echo "new runs: $V5Q/runs/V5Q (the v4 runs are not reused: R is not the v4 bench pin)"
  if [ -f "$KBIN" ] && [ "$(sha256sum "$KBIN" | cut -d' ' -f1)" = "$KBIN_PIN" ]; then echo "check: kiro-cli pin: ok"; else echo "check: kiro-cli pin: NO (a paid start would stop)"; fi
  if [ -z "$why" ]; then echo "check: runner fixes D-314 and D-315, clean checkout, --no-telemetry: ok"; else echo "check: $why (a paid start would stop)"; fi
  echo "check: v5q arm frozen, tree sha256 intact, R at the frozen commit, verifyInstalled ok: ok"
  if lock_free; then echo "check: $OWN_LOCK: free"; else echo "check: $OWN_LOCK: HELD by another prompt-fix step (a paid start would refuse)"; fi
  [ "$HOST_CHECK" = 0 ] && return 0
  if "$KBIN" whoami > /dev/null 2>&1; then echo "check: kiro-cli login: ok"; else echo "check: kiro-cli login: NO (run '$KBIN login')"; fi
  if aws sts get-caller-identity --profile "$PROFILE" > /dev/null 2>&1; then echo "check: AWS profile $PROFILE (judges): ok"; else echo "check: AWS profile $PROFILE (judges): NO (refresh it)"; fi
}

# l1_read U: the yes/no reading of the finished probe run, printed and saved; the exit code of the reading is not the step's.
l1_read() {
  node "$L1P" "$1" --agent "$L1_AGENT" --model "$L1_MODEL" 2>&1 | tee "$L1/result.txt" | while IFS= read -r line; do say "$line"; done
  return 0
}

# l1_cell: the one paid run. It starts only when L1_CAP credits are left, then the hard limit is L1_CAP.
l1_cell() {
  local U=$L1/run here unknown rc=0 arm
  local -a A=()
  [ -e "$U.done" ] && return 0
  kiro_pinned "$KBIN" "$KBIN_PIN"
  [ "$HOST_CHECK" = 0 ] || "$KBIN" whoami > /dev/null 2>&1 || stop "Kiro login expired: run '$KBIN login', then this script again (it resumes)"
  v5q_pinned || stop "$R moved while the l1probe step ran; nothing started"
  read -r here unknown < <(node "$STUDY" spent "$U")
  [ "${unknown:-0}" = 0 ] || stop "a run of unknown cost is in the ledger; check $U before going on"
  node -e "process.exit($here + $L1_CAP <= $L1_CAP ? 0 : 1)" || stop "cap: $here credits spent of $L1_CAP, and the probe run may cost up to $L1_CAP; nothing started"
  arm=${ARM_V5Q%%=*}
  A=(--arms "$ARM_V5Q" --arm-agent-model "$arm=$L1_AGENT:$L1_MODEL" --suite complex --suites-dir "$L1_TASKS/suites" --tasks l1-reviewer-probe
    --replicates 1 --parallel 1 --repo-root "$R" --hide "$R" --isolate unshare --seed "$SEED" --model claude-sonnet-5.5 --effort high
    --agent-engine v3 --kiro-bin "$KBIN" --cache "$CACHE" --budget-credits "$L1_CAP" --run-credit-limit "$L1_CAP" --run-credit-limit-mode hard --out "$U")
  [ -f "$U/run-config.json" ] && A+=(--resume --resume-errors)
  mkdir -p "$L1"
  say "l1probe: start ($L1_AGENT on $L1_MODEL, hard run limit $L1_CAP credits)"
  nice -n 10 node "$BENCH_JS" run "${A[@]}" >> "$U.log" 2>&1 || rc=$?
  say "l1probe: exit $rc, spent $(node "$STUDY" spent "$U" | cut -d' ' -f1)"
  cell_exit "$rc" "l1probe" "$U"
}

l1probe_run() {
  local why
  STEP=l1probe
  why=$(runner_why); [ -z "$why" ] || stop "$why"
  kiro_pinned "$KBIN" "$KBIN_PIN"
  v5q_arm
  l1_cell
  l1_read "$L1/run"
}

l1probe_plan() {
  local why
  STEP=l1probe
  why=$(runner_why)
  v5q_arm
  echo "L1 probe: can $L1_AGENT run as a subagent on a non-Claude model? (free plan: builds and freezes the shared v5q arm under $V5Q, no model call)"
  echo "run: 1 bench call, task l1-reviewer-probe (spawn $L1_AGENT once to review a 10-line file against a spec with two planted defects), arm ${ARM_V5Q%%=*}; $L1_AGENT on $L1_MODEL, every other agent on claude-sonnet-5.5"
  echo "why $L1_MODEL: an OpenAI model that already writes bench tasks through tools (DEBT D-74) and runs the GPT cell; deepseek-3.2 and qwen3-coder-next do not read files in a run (D-321); it is the cheapest GPT (0.6x)"
  echo "cap: $L1_CAP credits, hard run limit $L1_CAP; forecast about 2 to 5 credits (v4 t1 solo 2.9 plus one short review)"
  echo "result: $L1/result.txt; read with: L1 probe: YES (ran on the model, usable review), NO, PARTIAL or INCONCLUSIVE"
  if [ -f "$KBIN" ] && [ "$(sha256sum "$KBIN" | cut -d' ' -f1)" = "$KBIN_PIN" ]; then echo "check: kiro-cli pin: ok"; else echo "check: kiro-cli pin: NO (a paid start would stop)"; fi
  if [ -z "$why" ]; then echo "check: runner fixes D-314 and D-315, clean checkout, --no-telemetry: ok"; else echo "check: $why (a paid start would stop)"; fi
  [ -s "$L1_TASKS/tasks/l1-reviewer-probe.json" ] && echo "check: probe task and fixture: ok" || echo "check: probe task: NO ($L1_TASKS)"
  echo "check: v5q arm frozen, tree sha256 intact, R at the frozen commit, verifyInstalled ok: ok"
  if lock_free; then echo "check: $OWN_LOCK: free"; else echo "check: $OWN_LOCK: HELD by another prompt-fix step (a paid start would refuse)"; fi
  [ "$HOST_CHECK" = 0 ] && return 0
  if "$KBIN" whoami > /dev/null 2>&1; then echo "check: kiro-cli login: ok"; else echo "check: kiro-cli login: NO (run '$KBIN login')"; fi
  if "$KBIN" chat --list-models 2> /dev/null | grep -q "^ *\*\? *$L1_MODEL "; then echo "check: $L1_MODEL is in the kiro-cli model list: ok"; else echo "check: $L1_MODEL is in the kiro-cli model list: NO"; fi
}

# po_read: the reading of the finished plan-only runs, printed and saved; its exit code is not the step's.
po_read() {
  node "$POJS" "$PO/runs" 2>&1 | tee "$PO/result.txt" | while IFS= read -r line; do say "$line"; done
  return 0
}

planonly_run() {
  local why rep arm
  STEP=planonly
  why=$(runner_why); [ -z "$why" ] || stop "$why"
  kiro_pinned "$KBIN" "$KBIN_PIN"
  v5q_arm
  [ -s "$PO/freeze.json" ] || node "$POJS" freeze "$PO" > /dev/null || stop "cannot freeze the plan-only task"
  why=$(node "$POJS" check "$PO") || stop "$why"
  for ((rep = 1; rep <= PO_REPS; rep++)); do
    for arm in vanilla konductor-adaptive-v5q; do
      why=$(node "$POJS" check "$PO") || stop "$why"
      hard_run "$PO/runs" PO "$PO_TASK" "$arm" "$rep" "$PO_CAP" "$PO_LIMIT" || break 2
    done
  done
  say "planonly runs done: $(node "$STUDY" spent "$PO/runs" | cut -d' ' -f1) credits of $PO_CAP"
  po_read
  step_partial planonly "$(done_count "$PO/runs/PO")" "$((PO_REPS * 2))" "$(po_cells | cells_left "$PO/runs/PO")" "$(node "$STUDY" spent "$PO/runs" | cut -d' ' -f1)" "$PO_CAP" credits
}

# po_cells: the plan-only runs as "task arm rep" lines, in run order.
po_cells() { local rep arm; for ((rep = 1; rep <= PO_REPS; rep++)); do for arm in vanilla konductor-adaptive-v5q; do echo "$PO_TASK $arm $rep"; done; done; }

planonly_plan() {
  local why
  STEP=planonly
  why=$(runner_why)
  v5q_arm
  echo "plan-only control: a request for a plan and nothing else, vanilla against konductor-adaptive-v5q (free plan: builds and freezes the shared v5q arm under $V5Q, no model call)"
  echo "  $PO_TASK vanilla r1..r$PO_REPS, konductor-adaptive-v5q r1..r$PO_REPS"
  echo "runs: $((PO_REPS * 2)), one bench call each, parallel 1; pinned kiro-cli $KBIN (sha256 ${KBIN_PIN:0:12}); model claude-sonnet-5.5, effort high"
  echo "cap: $PO_CAP credits, hard run limit $PO_LIMIT each; a run starts only with its limit left"
  echo "forecast: about $(node -p "$PO_REPS * (1.7 + 2.9)") credits (v4 means for the small t1 task, vanilla 1.7 and v5q 2.9, times $PO_REPS reps); the reviews do not fire on a task that changes no file"
  echo "score: tree unchanged (task checks) and the reply holds a plan (3 list items, 2 project files named, a risk word); no AI judge; result: $PO/result.txt"
  echo "frozen at the first paid start: task file sha256 $(sha256sum "$R/bench/packs/konductor/scenarios/plan-only/$PO_TASK.json" | cut -c1-12), reply rules sha256 $(node -p "require('$POJS').rulesHash().slice(0, 12)")"
  if [ -f "$KBIN" ] && [ "$(sha256sum "$KBIN" | cut -d' ' -f1)" = "$KBIN_PIN" ]; then echo "check: kiro-cli pin: ok"; else echo "check: kiro-cli pin: NO (a paid start would stop)"; fi
  if [ -z "$why" ]; then echo "check: runner fixes D-314 and D-315, clean checkout, --no-telemetry: ok"; else echo "check: $why (a paid start would stop)"; fi
  if node "$R/bench/scenarios/content-lock.js" 2> /dev/null | grep -q "^ok: .* task(s) match"; then echo "check: the task is in content-lock.json and matches: ok"; else echo "check: content-lock.json does not match the task files: NO"; fi
  if [ -s "$PO/freeze.json" ]; then why=$(node "$POJS" check "$PO") && echo "check: frozen hashes: ok" || echo "check: frozen hashes: $why"; else echo "check: frozen hashes: not frozen yet (the first paid start freezes them)"; fi
  echo "check: v5q arm frozen, tree sha256 intact, R at the frozen commit, verifyInstalled ok: ok"
  if lock_free; then echo "check: $OWN_LOCK: free"; else echo "check: $OWN_LOCK: HELD by another prompt-fix step (a paid start would refuse)"; fi
  [ "$HOST_CHECK" = 0 ] && return 0
  if "$KBIN" whoami > /dev/null 2>&1; then echo "check: kiro-cli login: ok"; else echo "check: kiro-cli login: NO (run '$KBIN login')"; fi
}

# sp_read: the pass-bar reading of the finished skillprobe runs, printed and saved; its exit code is not the step's.
sp_read() {
  mkdir -p "$SP"
  node "$SPJS" read "$SP/runs" 2>&1 | tee "$SP/result.txt" | while IFS= read -r line; do say "$line"; done
  return 0
}

skillprobe_run() {
  local why task arm rep
  STEP=skillprobe
  why=$(runner_why); [ -z "$why" ] || stop "$why"
  kiro_pinned "$KBIN" "$KBIN_PIN"
  [ -s "$S/plan.json" ] || stop "no frozen v4 plan at $S/plan.json"
  v5q_arm
  say "$(sp_fit)"
  while read -r task arm rep; do hard_run "$SP/runs" SP "$task" "$arm" "$rep" "$SP_CAP" "$SP_LIMIT" || break; done < <(node "$SPJS" cells)
  say "skillprobe runs done: $(node "$STUDY" spent "$SP/runs" | cut -d' ' -f1) credits of $SP_CAP"
  sp_read
  step_partial skillprobe "$(done_count "$SP/runs/SP")" "$(node "$SPJS" cells | wc -l)" "$(node "$SPJS" cells | cells_left "$SP/runs/SP")" "$(node "$STUDY" spent "$SP/runs" | cut -d' ' -f1)" "$SP_CAP" credits
}

skillprobe_plan() {
  local why task arm rep
  STEP=skillprobe
  why=$(runner_why)
  v5q_arm
  echo "skill-routing probe: konductor-adaptive (the frozen v4 arm) against konductor-adaptive-v5q (SR1 and SR2 in it) (free plan: builds and freezes the shared v5q arm under $V5Q, no model call)"
  node "$SPJS" cells | awk '{ k = $1 " " ($2 == "konductor-adaptive" ? "v4" : "v5q"); r[k] = r[k] (r[k] ? "," : "") "r" $3; if (!(k in o)) { o[k] = ++n; ks[n] = k } } END { for (i = 1; i <= n; i++) print "  " ks[i] " " r[ks[i]] }'
  echo "runs: $(node "$SPJS" cells | wc -l), one bench call each, parallel 1, every run to its end (the bench has no stop at the first write); pinned kiro-cli $KBIN (sha256 ${KBIN_PIN:0:12}); model claude-sonnet-5.5, effort high"
  echo "cap: $SP_CAP credits, hard run limit $SP_LIMIT each (owner 2026-12-01, was 15); a run starts only while the credits left cover the larger of its limit and the largest charge seen"
  sp_fit
  echo "forecast: $(node "$SPJS" forecast) credits; worst case $SP_CAP (every run at its limit)"
  echo "pass bar (v5q arm): code-review and verification loaded before the first write in at least 5 of the 6 hard runs (t1, t8, t9, r1 and r2), and code-review named in every reviewer brief"
  echo "read apart: SOP read on the e2e probe (Change 3, not in the arm: expected to fail until its PR lands); Change 2 on t1 r3 and r4 (both skills loaded by the end); the v4 arm for comparison"
  echo "result: $SP/result.txt (skillprobe.js read $SP/runs)"
  if [ -f "$KBIN" ] && [ "$(sha256sum "$KBIN" | cut -d' ' -f1)" = "$KBIN_PIN" ]; then echo "check: kiro-cli pin: ok"; else echo "check: kiro-cli pin: NO (a paid start would stop)"; fi
  if [ -z "$why" ]; then echo "check: runner fixes D-314 and D-315, clean checkout, --no-telemetry: ok"; else echo "check: $why (a paid start would stop)"; fi
  [ -s "$S/plan.json" ] && echo "check: frozen v4 plan: ok" || echo "check: frozen v4 plan: NO (a paid start would stop)"
  echo "check: v5q arm frozen, tree sha256 intact, R at the frozen commit, verifyInstalled ok: ok"
  if lock_free; then echo "check: $OWN_LOCK: free"; else echo "check: $OWN_LOCK: HELD by another prompt-fix step (a paid start would refuse)"; fi
  [ "$HOST_CHECK" = 0 ] && return 0
  if "$KBIN" whoami > /dev/null 2>&1; then echo "check: kiro-cli login: ok"; else echo "check: kiro-cli login: NO (run '$KBIN login')"; fi
}

# lock_free: true when no other prompt-fix step holds OWN_LOCK (a probe on fd 8; the lock is let go at once).
# LOCK_TRACE (tests only): a file that gets the path of every lock this script opens, so a test can prove it never opened
# the real one (D-332).
trace_lock() { [ -z "${LOCK_TRACE:-}" ] || echo "$OWN_LOCK" >> "$LOCK_TRACE"; }
lock_free() { [ ! -e "$OWN_LOCK" ] || { trace_lock; (exec 8> "$OWN_LOCK" && flock -n 8); }; }

# run-rerun-v5.sh sources this file for its helpers (FOLLOWUP_LIB=1, FOLLOWUP_DEFAULT_S the study folder) and runs its own steps.
[ "${FOLLOWUP_LIB:-0}" = 1 ] && return 0

LOCK_MSG="another prompt-fix step (blind-rejudge, arms, carddemo, v5q, l1probe, planonly, skillprobe or pairwise) holds $OWN_LOCK; nothing started. Wait for it to end (tail $LOG), then rerun"

usage() { echo "usage: bash $0 blind-rejudge|arms|carddemo|v5q|l1probe|planonly|skillprobe|pairwise [--plan | --foreground]"; exit 64; }
[ $# -ge 1 ] || usage
CMD=$1; shift
case "$CMD" in blind-rejudge|arms|carddemo|v5q|l1probe|planonly|skillprobe|pairwise) ;; *) usage ;; esac
for a in "$@"; do
  case "$a" in --plan) MODE=plan ;; --foreground) MODE='fg' ;; *) usage ;; esac
done
case "$FU/" in "$OLD"/*) echo "follow-up output must not be under the old runs"; exit 1 ;; esac
run_step() { case "$CMD" in arms) arms_run ;; carddemo) carddemo_run ;; v5q) v5q_run ;; l1probe) l1probe_run ;; planonly) planonly_run ;; skillprobe) skillprobe_run ;; pairwise) pairwise_run ;; *) blind_rejudge ;; esac; }
case "$MODE" in
  plan) case "$CMD" in arms) arms_plan ;; carddemo) carddemo_plan ;; v5q) v5q_plan ;; l1probe) l1probe_plan ;; planonly) planonly_plan ;; skillprobe) skillprobe_plan ;; pairwise) pair_plan ;; *) blind_plan ;; esac ;;
  fg) mkdir -p "$FU"; trace_lock; exec 9> "$OWN_LOCK"; flock -n 9 || stop "$LOCK_MSG"; run_step ;;
  paid)
    lock_free || { echo "STOP: $LOCK_MSG"; exit 1; }
    mkdir -p "$FU"
    FU_CHILD=1 setsid nohup bash "$0" "$CMD" --foreground >> "$LOG" 2>&1 < /dev/null &
    echo "$CMD started (pid $!). Watch: tail -f $LOG" ;;
esac
