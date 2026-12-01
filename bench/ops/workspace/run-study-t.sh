#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-study-t.sh: study T, do the split skills still give the model every fact, the ones in the core and the ones only in a reference file
# (bench/docs/studies/references-tail.md). Owner terminal only; the owner approved cap 300 credits, to run after the owner queue and after study R
# (run-refs-split.sh), and only if study R shows that models read references.
#
#   bash run-study-t.sh --plan           free, writes nothing: the 40 runs and their cost, the cap and the hard run limit, what it waits for, the gate and every check
#   bash run-study-t.sh                  PAID: detaches (setsid nohup) and logs to $LOG; waits, then runs. --foreground: this terminal
#
# The 40 runs: 10 tail-fact tasks (for each of the five split skills one fact that lives in the core SKILL.md and one that lives only in a
# references file; e2e-test-strategy and test-coverage-analysis included), 3 runs of each on the split arm and 1 on the baseline (the frozen arm
# unchanged). Entry agent k-architect, forced-load prefix of the task's skill. No cap flag exists: the cap is 300 credits and every run has a hard
# limit of 7 credits, so 40 runs cost at most 280. A run starts only while its limit is left under the cap, after the pinned kiro-cli 3.7.0 (sha256)
# and the login are checked, and after the arm trees are checked against the hashes study R recorded.
#
# Gate. It starts only when study R's report says models read references: $RR/report/refs-report.json must say WORKS, and a route must have read in
# at least half of the loaded runs of its arm. The get arm (both routes open) is used when its get_skill route read, else the fs arm; the choice is
# frozen in $RT at the first start. If study R reports anything else (or no read), this script refuses and says why. It never builds arms: the split arm is
# the tree study R built and checks, the baseline the frozen v5q arm. The frozen arm hash, and the skills and server commits, are those in study R's
# manifest ($RMANIFEST), which the arm owner keeps current; none is pinned here.
#
# Waits, holding no lock (checking every POLL_S seconds): the owner queue and the study chain must be over, the queue summary ending with
# "queue: all 9 steps done" and v5q marked done, and study R must have finished with its report. A queue that ended any other way, or a study R that
# ended without a report, stops this script; a refused read recorded by either study stops it. Only then it takes the queue lock, study R's wait lock
# (so neither can start again meanwhile) and the study lock $OWN_LOCK, and holds them to the end; it then waits for no other bench run, a free heavy lock
# and a load under 4. It never edits the owner queue's files, the frozen v5q tree or study R's folder.
#
# Stop and fix. When any run shows a refused reference read, this script writes the shared REFUSED file ($REFUSED, the same one study R writes) with the
# verbatim message and stops; kiro_pinned (bench/ops/lib.sh) then stops every later paid call until that file is removed by hand. After the last run it
# writes $RT/report/tail-report.md (free) with the pass bar.
# Test overrides (each needs a test OWN_LOCK): R, RT, RR, S4, QDIR, QUEUE_LOCK, REST_LOCK, BENCH_JS, KBIN, KBIN_PIN, POLL_S, QWAIT_MAX, WAIT_MAX, WAIT_STEP,
# HEAVY_LOCK, CACHE, MANIFEST, RMANIFEST, REFS_REFUSED_FILE, HOST_CHECK=0, GIT_CHECK=0.
set -u -o pipefail

REAL_LOCK=/var/tmp/konductor-prompt-fix.lock
if [ -z "${OWN_LOCK:-}" ] || [ "$OWN_LOCK" = "$REAL_LOCK" ]; then
  for v in R RT RR S4 QDIR QUEUE_LOCK REST_LOCK BENCH_JS KBIN KBIN_PIN POLL_S QWAIT_MAX WAIT_MAX WAIT_STEP HEAVY_LOCK CACHE MANIFEST RMANIFEST REFS_REFUSED_FILE; do
    # The default path of the shared REFUSED file is no override (an earlier start of this script exported it; see the fix note at REFS_REFUSED_FILE below).
    [ "$v" = REFS_REFUSED_FILE ] && [ "${!v:-}" = /var/tmp/konductor-refs-split/REFUSED ] && continue
    if [ -n "${!v:-}" ]; then echo "refusing: $v is set (a test override) but OWN_LOCK is not a test lock; unset $v (for example: env -u $v bash $0) and start again" >&2; exit 2; fi
  done
  if [ "${HOST_CHECK:-1}" = 0 ] || [ "${GIT_CHECK:-1}" = 0 ]; then echo "refusing: HOST_CHECK=0 or GIT_CHECK=0 (a test override) without a test OWN_LOCK" >&2; exit 2; fi
fi

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
. "$HERE/../lib.sh"
R=${R:-$(cd "$HERE/../../.." && pwd -P)}
RT=${RT:-/var/tmp/konductor-refs-tail}
RR=${RR:-/var/tmp/konductor-refs-split}
S4=${S4:-/var/tmp/konductor-prompt-fix-v4}
V5Q=$S4/followup/v5q
QDIR=${QDIR:-/var/tmp/konductor-owner-queue}
QUEUE_LOCK=${QUEUE_LOCK:-/var/tmp/konductor-owner-queue.lock}
REST_LOCK=${REST_LOCK:-$S4/rest.lock}
OWN_LOCK=${OWN_LOCK:-$REAL_LOCK}
HEAVY_LOCK=${HEAVY_LOCK:-/var/tmp/konductor-heavy.lock}
BENCH_JS=${BENCH_JS:-$R/bench/runner/bench.js}
KBIN=${KBIN:-$KIRO_PIN_BIN}
KBIN_PIN=${KBIN_PIN:-$KIRO_PIN_SHA}
CACHE=${CACHE:-/tmp/b-cache}
REFUSED=${REFS_REFUSED_FILE:-/var/tmp/konductor-refs-split/REFUSED}
HOST_CHECK=${HOST_CHECK:-1}; GIT_CHECK=${GIT_CHECK:-1}
POLL_S=${POLL_S:-300}; QWAIT_MAX=${QWAIT_MAX:-0}
WAIT_MAX=${WAIT_MAX:-3600}; WAIT_STEP=${WAIT_STEP:-60}
SEED=${SEED:-20261202}
D314_FIX=0edff505f
D315_FIX=52602f523
LOG=$RT/refs-tail.log
H=$R/bench/ops/prompt-fixes/refstail.js
HS=$R/bench/ops/prompt-fixes/refssplit.js
STUDY=$R/bench/ops/prompt-fixes/study.js
V5QP=$R/bench/ops/prompt-fixes/v5q-plan.js
MANIFEST=${MANIFEST:-$R/bench/suites/references-tail.manifest.json}
RMANIFEST=${RMANIFEST:-$R/bench/suites/references-read-split.manifest.json}
# REFS_REFUSED_FILE is a plain shell variable here, never exported: lib.sh's kiro_pinned reads it in this shell, and a detached start (setsid bash \"$0\") would
# otherwise hand it to its child, whose test-override guard refuses it (the 23:41 start of study T died of exactly that). Only the two manifest paths go to node.
REFS_REFUSED_FILE=$REFUSED
export REFS_TAIL_MANIFEST=$MANIFEST REFS_SPLIT_MANIFEST=$RMANIFEST
RUNS=$RT/runs
RREPORT=$RR/report/refs-report.json
MODE=paid

say() { if [ "${RT_CHILD:-0}" = 1 ] || [ ! -d "$RT" ]; then echo "[$(date -u +%H:%M)] $*"; else echo "[$(date -u +%H:%M)] $*" | tee -a "$LOG"; fi; }
calc() { node -p "Math.round(($1) * 10000) / 10000"; }
cap_of() { node "$H" limits | cut -d' ' -f1; }
lim_of() { node "$H" limits | cut -d' ' -f2; }

# queue_running: the owner queue (or study R, which holds the same lock) or the study chain holds its lock now.
queue_running() {
  { [ -e "$QUEUE_LOCK" ] && ! flock -n "$QUEUE_LOCK" true 2> /dev/null; } && return 0
  { [ -e "$REST_LOCK" ] && ! flock -n "$REST_LOCK" true 2> /dev/null; } && return 0
  return 1
}
# queue_state: running, finished (the summary ends with all 9 steps done and v5q is marked done), stopped or notstarted.
queue_state() {
  if queue_running; then echo running; return; fi
  [ -s "$QDIR/summary.txt" ] || { echo notstarted; return; }
  [ -e "$QDIR/v5q.done" ] && [ "$(tail -n 1 "$QDIR/summary.txt")" = "queue: all 9 steps done" ] && { echo finished; return; }
  echo stopped
}
# r_state: refused (the shared file exists), running (study R holds its wait lock), done (its report is written), stopped (runs but no report) or notstarted.
r_state() {
  [ -e "$REFUSED" ] && { echo refused; return; }
  if [ -e "$RR/wait.lock" ] && ! flock -n "$RR/wait.lock" true 2> /dev/null; then echo running; return; fi
  [ -s "$RREPORT" ] && { echo done; return; }
  [ -d "$RR/runs" ] && { echo stopped; return; }
  echo notstarted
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

# base_why: empty when the owner queue froze the v5q arm with the hash study R's manifest names and its tree is intact, else why not.
base_why() {
  local why
  [ -s "$V5Q/plan.json" ] || { echo "no frozen v5q arm at $V5Q/plan.json (the owner queue freezes it)"; return; }
  why=$(node "$HS" check-base "$V5Q") || { echo "$why"; return; }
  node "$V5QP" check "$V5Q" || true
}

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

# wait_ready: waits, holding no lock, until the owner queue is over (all 9 steps done) and study R has finished with its report.
wait_ready() {
  local n=0 q r
  while true; do
    q=$(queue_state); r=$(r_state)
    [ "$r" != refused ] || stop "a refused reference read is recorded ($REFUSED); fix the install and remove that file by hand first. Nothing started"
    [ "$q" != stopped ] || stop "the owner queue ended without finishing all 9 steps ($QDIR/summary.txt ends with '$(tail -n 1 "$QDIR/summary.txt")'); finish it first. Nothing started"
    if [ "$q" = finished ]; then
      case "$r" in
        done) say "the owner queue is over and study R has its report: checking the gate"; return 0 ;;
        stopped) stop "study R ended without a report ($RR has runs but no $RREPORT); finish or fix study R first. Nothing started" ;;
      esac
    fi
    [ "$n" = 0 ] || [ $((n % 12)) = 0 ] && say "waiting (owner queue: $q; study R: $r); checking every ${POLL_S}s"
    n=$((n + 1))
    [ "$QWAIT_MAX" = 0 ] || [ "$n" -le "$QWAIT_MAX" ] || stop "still waiting after $QWAIT_MAX checks (owner queue: $q; study R: $r); nothing started"
    sleep "$POLL_S"
  done
}

# decide_gate: the frozen choice of the split arm, made once from study R's report and kept in $RT/gate.txt ("get refs-split-get"); stops with the
# reason when study R shows no read (and leaves $RT/GATE_REFUSED for the plan to show).
decide_gate() {
  local out
  mkdir -p "$RT"
  # The gate has two parts, both in this script: no REFUSED file, and study R's report says models read a reference.
  [ ! -e "$REFUSED" ] || { echo "study T refused by its gate: a refused reference read is recorded ($REFUSED)" > "$RT/GATE_REFUSED"; stop "the gate is closed: a refused reference read is recorded ($REFUSED); fix the install and remove that file by hand first"; }
  [ -s "$RT/gate.txt" ] && return 0
  out=$(node "$H" gate "$RREPORT") || { echo "study T refused by its gate: $out" > "$RT/GATE_REFUSED"; stop "the gate is closed: $out"; }
  echo "$out" > "$RT/gate.txt"
}

refused_stop() {
  local lines
  lines=$(node "$H" refused "$RUNS") && return 0
  { echo "study T: a reference read was REFUSED. Stop and fix the install; no further paid call until this file is removed by hand. $(date -u +%FT%TZ)"; echo "$lines"; } > "$REFUSED"
  say "REFUSED read found; wrote $REFUSED:"
  while IFS= read -r l; do say "  $l"; done <<< "$lines"
  stop "a reference read was refused: no further run; fix the install first, then remove $REFUSED by hand"
}

# study_partial REPORT: after a cap stop, puts the PARTIAL line on top of REPORT and ends the study with it (exit 4).
study_partial() {
  local line
  [ -n "$CAP_STOP" ] || return 0
  line="study T stopped at its cap: $(done_count "$RUNS") of $(node "$H" cells | wc -l) runs done, spent $(node "$STUDY" spent "$RUNS" | cut -d' ' -f1) of $(cap_of) credits; not run: $(node "$H" cells | cells_left "$RUNS")"
  { echo "> PARTIAL: $line"; echo; cat "$1"; } > "$1.part" && mv "$1.part" "$1"
  partial_end "$line"
}

# refs_run TASK ARM REP: one paid run into $RUNS/TASK/ARM/rREP after every check; it starts only when its hard limit is left under the cap.
refs_run() {
  local task=$1 arm=$2 rep=$3 U here unknown left need cap lim spec agent pre rc=0 why
  local -a A=()
  U=$RUNS/$task/$arm/r$rep
  [ -e "$U.done" ] && return 0
  [ ! -e "$REFUSED" ] || stop "$REFUSED exists: a refused read stopped the studies; fix the install, then remove it by hand"
  kiro_pinned "$KBIN" "$KBIN_PIN"
  [ "$HOST_CHECK" = 0 ] || "$KBIN" whoami > /dev/null 2>&1 || stop "Kiro login expired: run '$KBIN login', then this script again (it resumes)"
  why=$(node "$HS" check-arms "$RR") || stop "$why"
  why=$(base_why); [ -z "$why" ] || stop "$why"
  cap=$(cap_of); lim=$(lim_of)
  read -r here unknown < <(node "$STUDY" spent "$RUNS")
  [ "${unknown:-0}" = 0 ] || stop "a run of unknown cost is in the ledger; check $RUNS before going on"
  left=$(calc "$cap - $here")
  # A run can be charged past its limit (engine v3 meters at turn ends), so the next one needs the larger of the limit and the
  # largest charge seen in this study; the cap then holds (D-347, Fable 2026-12-01).
  need=$(node -p "Math.max($lim, $(node "$STUDY" largest "$RUNS"))")
  node -e "process.exit($left >= $need ? 0 : 1)" || { cap_stop "cap: $here credits spent of $cap; $left left is under the $need a run may cost (the larger of its limit $lim and the largest charge seen, $(node "$STUDY" largest "$RUNS")), so $task $arm r$rep does not start"; return "$CAP_PARTIAL_EXIT"; }
  wait_quiet
  spec=$(grep "^$arm=" "$RT/specs.txt") || stop "no arm spec for $arm in $RT/specs.txt"
  agent=$(node "$H" entry)
  pre=$(node "$H" prefix-of "$RT" "$task")
  A=(run --suite references-tail --tasks "$task" --arms "$spec" --arm-agent "$arm=$agent" --arm-prefix "$arm=$pre"
    --replicates 1 --replicate-offset $((rep - 1)) --parallel 1 --repo-root "$R" --hide "$R" --isolate unshare --seed "$SEED"
    --model claude-sonnet-5.5 --effort high --agent-engine v3 --kiro-bin "$KBIN" --cache "$CACHE"
    --budget-credits "$left" --run-credit-limit "$lim" --run-credit-limit-mode hard --out "$U")
  [ -f "$U/run-config.json" ] && A+=(--resume)
  mkdir -p "$(dirname "$U")"
  say "$task $arm r$rep: start (spent $here of $cap credits, hard run limit $lim)"
  nice -n 10 node "$BENCH_JS" "${A[@]}" >> "$U.log" 2>&1 || rc=$?
  say "$task $arm r$rep: exit $rc, spent $(node "$STUDY" spent "$RUNS" | cut -d' ' -f1)"
  case "$rc" in
    0) touch "$U.done" ;;
    3) stop "bench credit guard stopped $task $arm r$rep (exit 3)" ;;
    6) stop "login failures (exit 6): run '$KBIN login', then this script again" ;;
    *) stop "bench exit $rc on $task $arm r$rep (see $U.log); rerun to resume" ;;
  esac
  refused_stop
}

# run_study: the paid part, after the waits and the gate.
run_study() {
  local why choice rarm task arm rep
  mkdir -p "$RT"
  exec 7> "$RT/wait.lock"; flock -n 7 || stop "another run-study-t.sh is waiting or running ($RT/wait.lock)"
  [ ! -e "$REFUSED" ] || stop "$REFUSED exists: a refused read stopped the studies; fix the install, then remove it by hand"
  kiro_pinned "$KBIN" "$KBIN_PIN"
  why=$(runner_why); [ -z "$why" ] || stop "$why"
  wait_ready
  decide_gate
  choice=$(cat "$RT/gate.txt"); rarm=${choice#* }
  say "gate ok: study R shows models read references; split arm = study R's $rarm ($choice)"
  # Hold the queue's lock and study R's wait lock for the whole study: a queue or a study R started again would collide with the runs here.
  exec 6> "$QUEUE_LOCK"; flock -n 6 || stop "the owner queue (or study R) started again ($QUEUE_LOCK); nothing started"
  exec 5> "$RR/wait.lock"; flock -n 5 || stop "study R started again ($RR/wait.lock); nothing started"
  exec 9> "$OWN_LOCK"; flock -n 9 || stop "another prompt-fix step holds $OWN_LOCK; nothing started. Wait for it to end, then rerun"
  why=$(node "$HS" check-arms "$RR") || stop "$why"
  why=$(base_why); [ -z "$why" ] || stop "$why"
  [ -s "$RT/specs.txt" ] || node "$H" specs "$RR" "$rarm" > "$RT/specs.txt" || stop "no arm specs: $(cat "$RT/specs.txt")"
  node "$H" prefixes "$RT" > /dev/null || stop "writing the forced-load prefixes failed"
  say "study T: start (R $(git -C "$R" rev-parse --short HEAD 2> /dev/null), cap $(cap_of) credits, hard run limit $(lim_of) a run)"
  while read -r task arm rep; do refs_run "$task" "$arm" "$rep" || break; done < <(node "$H" cells)
  say "study T: runs done, $(node "$STUDY" spent "$RUNS" | cut -d' ' -f1) credits of $(cap_of)"
  mkdir -p "$RT/report"
  node "$H" evaluate "$RUNS" > "$RT/report/tail-report.md" || stop "the evaluation failed"
  say "report: $RT/report/tail-report.md ($(sed -n 3p "$RT/report/tail-report.md"))"
  # A cap stop ends the study partial (as planned): the report covers the runs that finished and says so on its first line.
  study_partial "$RT/report/tail-report.md"
}

plan() {
  local why q r out
  echo "study T: do the split skills give the model every tail fact, in the core and only in a reference (free plan: nothing written, nothing run)"
  echo "runs: $(node "$H" cells | wc -l), one bench call each, one at a time, entry agent $(node "$H" entry): 10 tail-fact tasks (a core fact and a reference fact for each of the five split skills, e2e-test-strategy and test-coverage-analysis included), 3 runs of each on the split arm and 1 on the baseline; pinned kiro-cli $KBIN (sha256 ${KBIN_PIN:0:12}); model claude-sonnet-5.5, effort high"
  echo "forecast: $(node "$H" forecast)"
  echo "cap: $(cap_of) credits, hard run limit $(lim_of) each; a run starts only with its limit left under the cap; there is no cap flag"
  echo "arms: the split skills on the frozen v5q arm (variant hash $(node "$H" base-hash | cut -c1-12), from study R's manifest, not pinned here): study R's get arm if its get_skill route read, else its fs arm; the baseline is the frozen arm unchanged"
  q=$(queue_state); r=$(r_state)
  echo "waits for (holding no lock, every ${POLL_S}s): the owner queue over with all 9 steps done (now $q) and study R's report $RREPORT (now $r)"
  if [ -s "$RT/gate.txt" ]; then
    echo "gate: frozen at the first start: $(cat "$RT/gate.txt")"
  elif [ -s "$RREPORT" ]; then
    out=$(node "$H" gate "$RREPORT") && echo "gate: OPEN, $out" || echo "gate: CLOSED, $out"
  else
    echo "gate: not decided: study R has no report yet. It opens only when that report says WORKS and a route read in at least half of the loaded runs of its arm; otherwise this script refuses and says why"
  fi
  echo "stops: a refused reference read (writes $REFUSED; kiro_pinned then blocks every paid call), the first failed run, a wrong kiro-cli sha, a changed arm tree, a frozen arm with another hash, a cap that would pass"
  echo "report: $RT/report/tail-report.md (refstail.js evaluate: the pass bar per task, free)"
  if [ -e "$REFUSED" ]; then echo "check: $REFUSED: PRESENT (a start would stop)"; else echo "check: no refused read recorded: ok"; fi
  if [ -f "$KBIN" ] && [ "$(sha256sum "$KBIN" | cut -d' ' -f1)" = "$KBIN_PIN" ]; then echo "check: kiro-cli pin: ok"; else echo "check: kiro-cli pin: NO (a paid start would stop)"; fi
  why=$(runner_why); if [ -z "$why" ]; then echo "check: runner fixes D-314 and D-315, clean checkout, --no-telemetry: ok"; else echo "check: $why (a paid start would stop)"; fi
  why=$(base_why); if [ -z "$why" ]; then echo "check: frozen v5q arm, hash of study R's manifest, tree intact: ok"; else echo "check: $why (a paid start would stop)"; fi
  if [ -s "$RR/arms.json" ]; then why=$(node "$HS" check-arms "$RR") && echo "check: study R's arm trees under $RR: ok" || echo "check: $why"; else echo "check: study R has not built its arms yet ($RR/arms.json)"; fi
  if [ -e "$OWN_LOCK" ] && ! (exec 8> "$OWN_LOCK" && flock -n 8); then echo "check: $OWN_LOCK: HELD by another prompt-fix step (a start waits for the queue first)"; else echo "check: $OWN_LOCK: free"; fi
  [ "$HOST_CHECK" = 0 ] && return 0
  if "$KBIN" whoami > /dev/null 2>&1; then echo "check: kiro-cli login: ok"; else echo "check: kiro-cli login: NO (run '$KBIN login')"; fi
}

usage() { echo "usage: bash $0 [--plan | --foreground]  (the cap is fixed; there is no cap flag)"; exit 64; }
case "$#:${1:-}" in
  0:) ;;
  1:--plan) MODE=plan ;;
  1:--foreground) MODE=fg ;;
  *) usage ;;
esac
case "$MODE" in
  plan) plan ;;
  fg) mkdir -p "$RT"; run_study ;;
  paid)
    mkdir -p "$RT"
    if (exec 7> "$RT/wait.lock" && flock -n 7); then :; else echo "another run-study-t.sh is waiting or running ($RT/wait.lock); nothing started"; exit 1; fi
    RT_CHILD=1 setsid nohup bash "$0" --foreground >> "$LOG" 2>&1 < /dev/null &
    echo "study T started (pid $!): it waits for the owner queue and study R, checks the gate, then runs. Watch: tail -f $LOG" ;;
esac
