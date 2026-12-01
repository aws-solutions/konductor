#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-refs-split.sh: study R, can a Kiro agent read a reference file of a split skill, by which route (bench/docs/studies/references-read-split.md).
# Owner terminal only; the owner approved cap 140 credits, to run after the owner queue (v5q and the steps after it) has finished.
#
#   bash run-refs-split.sh --plan           free, writes nothing: the 19 runs, the arms, the cap and the hard run limit, what it waits for, every check
#   bash run-refs-split.sh --prepare-only   free, writes under $RR: builds the arms from the frozen v5q arm and trial-installs them, no agent runs.
#                                           Run it only when no paid job runs (it compiles the skills server)
#   bash run-refs-split.sh                  PAID: detaches (setsid nohup) and logs to $LOG; waits for the owner queue, then runs. --foreground: this terminal
#
# The 19 runs (3 reps of each reference arm on two tasks, 3 of the readable control, 2 of the baseline) use the entry agent k-architect on
# the forced-load prefix of the task's skill. No cap flag exists: the cap is 140 credits and every run has a hard limit of 7 credits, so
# 19 runs cost at most 133. A run starts only while its limit is left under the cap, after the pinned kiro-cli 3.7.0 (sha256) and the
# login are checked, and after the arm trees are checked against the hashes they were built with.
#
# Locks, the same rule as the owner queue. It waits (checking every POLL_S seconds, holding no lock) while the queue holds
# $QUEUE_LOCK or the study chain holds $REST_LOCK. It starts only when the queue has marked v5q done ($QDIR/v5q.done). A queue that stopped
# before v5q (its summary says so) stops this script too. Only then it takes the study lock $OWN_LOCK and holds it to the end, waits for no other
# bench run, a free heavy lock and a load under 4, and runs. It never touches the owner queue's files, and the owner queue never sees a lock
# of this script while it waits, so a queue step is never refused because of it.
#
# The arm is the frozen v5q arm (/var/tmp/konductor-prompt-fix-v4/followup/v5q, variant hash e978eb0f999a) plus the five split skills; the frozen
# tree is read, never written, so its hash does not change. The tree and the plan of the v5q arm are never rebuilt here.
#
# Stop and fix. When any run shows a refused reference read, this script writes $RR/REFUSED with the verbatim message and stops. It starts no
# further run and refuses to start again while that file exists. Do not run studies S, F or T until the cause is fixed and the file is removed
# by hand. After the last run it writes the report with `bench.js refs-report` (free).
# Test overrides (each needs a test OWN_LOCK): R, RR, S4, QDIR, QUEUE_LOCK, REST_LOCK, BENCH_JS, KBIN, KBIN_PIN, POLL_S, QWAIT_MAX, WAIT_MAX, WAIT_STEP,
# HEAVY_LOCK, CACHE, MANIFEST, HOST_CHECK=0, GIT_CHECK=0.
set -u -o pipefail

REAL_LOCK=/var/tmp/konductor-prompt-fix.lock
if [ -z "${OWN_LOCK:-}" ] || [ "$OWN_LOCK" = "$REAL_LOCK" ]; then
  for v in R RR S4 QDIR QUEUE_LOCK REST_LOCK BENCH_JS KBIN KBIN_PIN POLL_S QWAIT_MAX WAIT_MAX WAIT_STEP HEAVY_LOCK CACHE MANIFEST; do
    if [ -n "${!v:-}" ]; then echo "refusing: $v is set (a test override) but OWN_LOCK is not a test lock" >&2; exit 2; fi
  done
  if [ "${HOST_CHECK:-1}" = 0 ] || [ "${GIT_CHECK:-1}" = 0 ]; then echo "refusing: HOST_CHECK=0 or GIT_CHECK=0 (a test override) without a test OWN_LOCK" >&2; exit 2; fi
fi

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
. "$HERE/../lib.sh"
R=${R:-$(cd "$HERE/../../.." && pwd -P)}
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
HOST_CHECK=${HOST_CHECK:-1}; GIT_CHECK=${GIT_CHECK:-1}
POLL_S=${POLL_S:-300}; QWAIT_MAX=${QWAIT_MAX:-0}
WAIT_MAX=${WAIT_MAX:-3600}; WAIT_STEP=${WAIT_STEP:-60}
SEED=${SEED:-20261201}
D314_FIX=0edff505f
D315_FIX=52602f523
LOG=$RR/refs-split.log
H=$R/bench/ops/prompt-fixes/refssplit.js
STUDY=$R/bench/ops/prompt-fixes/study.js
V5QP=$R/bench/ops/prompt-fixes/v5q-plan.js
MANIFEST=${MANIFEST:-$R/bench/suites/references-read-split.manifest.json}
export REFS_SPLIT_MANIFEST=$MANIFEST
RUNS=$RR/runs
MODE=paid

say() { if [ "${RS_CHILD:-0}" = 1 ] || [ ! -d "$RR" ]; then echo "[$(date -u +%H:%M)] $*"; else echo "[$(date -u +%H:%M)] $*" | tee -a "$LOG"; fi; }
calc() { node -p "Math.round(($1) * 10000) / 10000"; }
limits() { node "$H" limits; }
cap_of() { limits | cut -d' ' -f1; }
lim_of() { limits | cut -d' ' -f2; }

# queue_running: the owner queue or the study chain holds its lock now.
queue_running() {
  { [ -e "$QUEUE_LOCK" ] && ! flock -n "$QUEUE_LOCK" true 2> /dev/null; } && return 0
  { [ -e "$REST_LOCK" ] && ! flock -n "$REST_LOCK" true 2> /dev/null; } && return 0
  return 1
}
# queue_state: running, finished (the summary says all 9 steps done and v5q is marked done), stopped (a summary that says anything else) or notstarted.
queue_state() {
  if queue_running; then echo running; return; fi
  [ -s "$QDIR/summary.txt" ] || { echo notstarted; return; }
  [ -e "$QDIR/v5q.done" ] && [ "$(tail -n 1 "$QDIR/summary.txt")" = "queue: all 9 steps done" ] && { echo finished; return; }
  echo stopped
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

# base_why: empty when the owner queue froze the v5q arm with the approved hash and its tree is intact, else why not.
base_why() {
  local why
  [ -s "$V5Q/plan.json" ] || { echo "no frozen v5q arm at $V5Q/plan.json (the owner queue freezes it)"; return; }
  why=$(node "$H" check-base "$V5Q") || { echo "$why"; return; }
  node "$V5QP" check "$V5Q" || true
}

# commits_why: empty when R's object store holds the three konductor commits of the manifest (the free prepare step fetches them).
commits_why() {
  local sha
  for sha in $(node -p "const s = require('$MANIFEST').source; [s.mainSha, s.skillsSha, s.serverSha].join(' ')"); do
    git -C "$R" cat-file -e "$sha^{commit}" 2> /dev/null || { echo "commit ${sha:0:9} is not in $R (the prepare step or a paid start fetches it)"; return; }
  done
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

# wait_queue: waits, holding no lock, until the owner queue is over with all 9 steps done. Stops when the queue ended any other way.
wait_queue() {
  local n=0 state
  while true; do
    state=$(queue_state)
    case "$state" in
      finished) say "the owner queue is over, all 9 steps done: starting"; return 0 ;;
      stopped) stop "the owner queue ended without finishing all 9 steps ($QDIR/summary.txt ends with '$(tail -n 1 "$QDIR/summary.txt")'); fix the failed step and run the queue again until it ends with 'queue: all 9 steps done', then this script. Nothing started" ;;
    esac
    [ "$n" = 0 ] || [ $((n % 12)) = 0 ] && say "waiting for the owner queue ($state; $QUEUE_LOCK, $REST_LOCK); checking every ${POLL_S}s"
    n=$((n + 1))
    [ "$QWAIT_MAX" = 0 ] || [ "$n" -le "$QWAIT_MAX" ] || stop "the owner queue is $state after $QWAIT_MAX checks; nothing started"
    sleep "$POLL_S"
  done
}

# prefix_for TASK: the forced-load prefix file of the task's skill under $RR.
refused_stop() {
  local lines
  lines=$(node "$H" refused "$RUNS") && return 0
  { echo "study R: a reference read was REFUSED. Stop and fix the install; do not run studies S, F or T. $(date -u +%FT%TZ)"; echo "$lines"; } > "$RR/REFUSED"
  say "REFUSED read found; wrote $RR/REFUSED:"
  while IFS= read -r l; do say "  $l"; done <<< "$lines"
  stop "a reference read was refused (study R rule): no further run; fix the install first, then remove $RR/REFUSED by hand"
}

# study_partial REPORT: after a cap stop, puts the PARTIAL line on top of REPORT and ends the study with it (exit 4).
study_partial() {
  local line
  [ -n "$CAP_STOP" ] || return 0
  line="study R stopped at its cap: $(done_count "$RUNS") of $(node "$H" cells | wc -l) runs done, spent $(node "$STUDY" spent "$RUNS" | cut -d' ' -f1) of $(cap_of) credits; not run: $(node "$H" cells | cells_left "$RUNS")"
  { echo "> PARTIAL: $line"; echo; cat "$1"; } > "$1.part" && mv "$1.part" "$1"
  partial_end "$line"
}

# refs_run TASK ARM REP: one paid run into $RUNS/TASK/ARM/rREP after every check; it starts only when its hard limit is left under the cap.
refs_run() {
  local task=$1 arm=$2 rep=$3 U here unknown left need cap lim spec agent pre rc=0
  local -a A=()
  U=$RUNS/$task/$arm/r$rep
  [ -e "$U.done" ] && return 0
  [ ! -e "$RR/REFUSED" ] || stop "$RR/REFUSED exists: a refused read stopped study R; fix the install, then remove it by hand"
  kiro_pinned "$KBIN" "$KBIN_PIN"
  [ "$HOST_CHECK" = 0 ] || "$KBIN" whoami > /dev/null 2>&1 || stop "Kiro login expired: run '$KBIN login', then this script again (it resumes)"
  why=$(node "$H" check-arms "$RR") || stop "$why"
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
  spec=$(node "$H" spec "$RR" "$arm") || stop "no arm spec for $arm"
  agent=$(node "$H" entry)
  pre=$(node "$H" prefix-of "$RR" "$task")
  A=(run --suite references-read-split --tasks "$task" --arms "$spec" --arm-agent "$arm=$agent" --arm-prefix "$arm=$pre"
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

# build_arms: the arms and the prefix files, once; a later start only checks them.
build_arms() {
  local sha why
  mkdir -p "$RR"
  for sha in $(node -p "const s = require('$MANIFEST').source; [s.mainSha, s.skillsSha, s.serverSha].join(' ')"); do
    git -C "$R" cat-file -e "$sha^{commit}" 2> /dev/null || git -C "$R" fetch -q origin "$sha" 2> /dev/null || stop "cannot fetch konductor commit $sha into $R"
  done
  why=$(base_why); [ -z "$why" ] || stop "$why"
  if [ ! -s "$RR/arms.json" ]; then
    node "$H" build-arms --repo "$R" --frozen "$(node "$H" frozen-arm "$V5Q")" --out "$RR" > "$RR/arms.hashes" || stop "building the arms failed"
    say "arms built under $RR/arms (tree hashes in $RR/arms.hashes)"
  fi
  node "$H" prefixes "$RR" > /dev/null || stop "writing the forced-load prefixes failed"
  why=$(node "$H" check-arms "$RR") || stop "$why"
}

# prepare_only: one bench call that builds and trial-installs the arms; no agent runs.
prepare_only() {
  local -a A=()
  local agent spec arms="" agents="" arm
  build_arms
  agent=$(node "$H" entry)
  for arm in refs-split-fs refs-split-get refs-split-base; do
    spec=$(node "$H" spec "$RR" "$arm"); arms="${arms:+$arms,}$spec"; agents="${agents:+$agents,}$arm=$agent"
  done
  A=(run --suite references-read-split --tasks refs-split-edge-tls --arms "$arms" --arm-agent "$agents" --prepare-only --replicates 1 --parallel 1
    --repo-root "$R" --hide "$R" --isolate unshare --seed "$SEED" --model claude-sonnet-5.5 --effort high --agent-engine v3 --kiro-bin "$KBIN" --cache "$CACHE"
    --budget-credits 1 --run-credit-limit 1 --run-credit-limit-mode hard --out "$RR/prepare")
  say "prepare only: building and trial-installing the three arm trees (no agent runs, nothing spent)"
  nice -n 10 node "$BENCH_JS" "${A[@]}" >> "$RR/prepare.log" 2>&1 || stop "the prepare call failed (see $RR/prepare.log)"
  say "prepare ok: every arm built and installed"
}

# run_study: the paid part, after the queue is over.
run_study() {
  local why task arm rep
  mkdir -p "$RR"
  exec 7> "$RR/wait.lock"; flock -n 7 || stop "another run-refs-split.sh is waiting or running ($RR/wait.lock)"
  [ ! -e "$RR/REFUSED" ] || stop "$RR/REFUSED exists: a refused read stopped study R; fix the install, then remove it by hand"
  kiro_pinned "$KBIN" "$KBIN_PIN"
  why=$(runner_why); [ -z "$why" ] || stop "$why"
  wait_queue
  # Hold the queue's lock for the whole study: a queue started again meanwhile (its steps would collide with the runs here) stops at once on its own flock.
  exec 6> "$QUEUE_LOCK"; flock -n 6 || stop "the owner queue started again ($QUEUE_LOCK); nothing started"
  exec 9> "$OWN_LOCK"; flock -n 9 || stop "another prompt-fix step holds $OWN_LOCK; nothing started. Wait for it to end, then rerun"
  say "study R: start (R $(git -C "$R" rev-parse --short HEAD 2> /dev/null), cap $(cap_of) credits, hard run limit $(lim_of) a run)"
  build_arms
  while read -r task arm rep; do refs_run "$task" "$arm" "$rep" || break; done < <(node "$H" cells)
  say "study R: runs done, $(node "$STUDY" spent "$RUNS" | cut -d' ' -f1) credits of $(cap_of)"
  nice -n 10 node "$BENCH_JS" refs-report --run "$RUNS" --out "$RR/report" --manifest "$MANIFEST" >> "$RR/report.log" 2>&1 || stop "refs-report failed (see $RR/report.log)"
  say "report: $RR/report/refs-report.md ($(grep -m1 -A2 '^## DECISION' "$RR/report/refs-report.md" | tail -1))"
  # A cap stop ends the study partial (as planned): the report covers the runs that finished and says so on its first line.
  study_partial "$RR/report/refs-report.md"
}

plan() {
  local why
  echo "study R: can a Kiro agent read a reference file of a split skill, by which route (free plan: nothing written, nothing run)"
  echo "runs: $(node "$H" cells | wc -l), one bench call each, one at a time, entry agent $(node "$H" entry); pinned kiro-cli $KBIN (sha256 ${KBIN_PIN:0:12}); model claude-sonnet-5.5, effort high"
  echo "forecast: $(node "$H" forecast)"
  echo "arms: the frozen v5q arm (variant hash $(node -p "require('$MANIFEST').source.baseArmHash.slice(0, 12)")) plus the five split skills; refs-split-fs keeps the arm's own server (file-read route only), refs-split-get adds the bottom PR's server (get_skill reads references too); refs-split-readable shares the fs tree; refs-split-base is the frozen arm unchanged"
  echo "cap: $(cap_of) credits, hard run limit $(lim_of) each; a run starts only with its limit left under the cap; there is no cap flag"
  echo "waits for: the owner queue ($QUEUE_LOCK, $REST_LOCK; now $(queue_state)), checking every ${POLL_S}s, holding no lock; starts only when $QDIR/summary.txt ends with \"queue: all 9 steps done\" (and v5q is marked done)"
  echo "stops: a refused reference read (writes $RR/REFUSED; no S, F or T before it is fixed), the first failed run, a wrong kiro-cli sha, a changed arm tree, a frozen arm with another hash, a cap that would pass"
  echo "report: $RR/report/refs-report.md (bench.js refs-report --manifest, free)"
  if [ -e "$RR/REFUSED" ]; then echo "check: $RR/REFUSED: PRESENT (a start would stop)"; else echo "check: no refused read recorded: ok"; fi
  if [ -f "$KBIN" ] && [ "$(sha256sum "$KBIN" | cut -d' ' -f1)" = "$KBIN_PIN" ]; then echo "check: kiro-cli pin: ok"; else echo "check: kiro-cli pin: NO (a paid start would stop)"; fi
  why=$(runner_why); if [ -z "$why" ]; then echo "check: runner fixes D-314 and D-315, clean checkout, --no-telemetry: ok"; else echo "check: $why (a paid start would stop)"; fi
  why=$(base_why); if [ -z "$why" ]; then echo "check: frozen v5q arm, approved hash, tree intact: ok"; else echo "check: $why (a paid start would stop)"; fi
  why=$(commits_why); if [ -z "$why" ]; then echo "check: konductor commits in R: ok"; else echo "check: $why"; fi
  if [ -s "$RR/arms.json" ]; then why=$(node "$H" check-arms "$RR") && echo "check: arm trees under $RR: ok" || echo "check: $why"; else echo "check: arms not built yet (the prepare step or the first paid start builds them)"; fi
  if [ -e "$OWN_LOCK" ] && ! (exec 8> "$OWN_LOCK" && flock -n 8); then echo "check: $OWN_LOCK: HELD by another prompt-fix step (a start waits for the queue first)"; else echo "check: $OWN_LOCK: free"; fi
  [ "$HOST_CHECK" = 0 ] && return 0
  if "$KBIN" whoami > /dev/null 2>&1; then echo "check: kiro-cli login: ok"; else echo "check: kiro-cli login: NO (run '$KBIN login')"; fi
}

usage() { echo "usage: bash $0 [--plan | --prepare-only | --foreground]  (the cap is fixed; there is no cap flag)"; exit 64; }
case "$#:${1:-}" in
  0:) ;;
  1:--plan) MODE=plan ;;
  1:--prepare-only) MODE=prepare ;;
  1:--foreground) MODE=fg ;;
  *) usage ;;
esac
case "$MODE" in
  plan) plan ;;
  prepare) mkdir -p "$RR"; prepare_only ;;
  fg) mkdir -p "$RR"; run_study ;;
  paid)
    mkdir -p "$RR"
    if (exec 7> "$RR/wait.lock" && flock -n 7); then :; else echo "another run-refs-split.sh is waiting or running ($RR/wait.lock); nothing started"; exit 1; fi
    RS_CHILD=1 setsid nohup bash "$0" --foreground >> "$LOG" 2>&1 < /dev/null &
    echo "study R started (pid $!): it waits for the owner queue, then runs. Watch: tail -f $LOG" ;;
esac
