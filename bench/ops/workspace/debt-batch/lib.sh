# SPDX-License-Identifier: Apache-2.0
# shellcheck shell=bash
# The shared part of the run-debt-pN.sh owner scripts (the paid debt batches the owner signed on 2026-12-01). Sourced by
# each script after it sets BATCH (P1 ... P8) and NEEDS (any of "kiro aws"), and defines batch_plan and batch_run.
#
# What every batch does, in this order (the pattern of run-study-t.sh):
#   1. its cap is fixed in batches.json; there is no cap flag;
#   2. it waits, holding no lock, until the owner queue is over (all 9 steps done), study R has its report, study T has
#      its report or a gate refusal, and the batch before it (batches.json order) is done; anything that ended another way stops it;
#   3. it stops on a refused reference read (the shared REFUSED file), a kiro-cli that is not the pinned build, an expired
#      AWS profile or kiro login, or a checkout with local changes;
#   4. it holds the owner queue lock and the prompt-fix study lock from then to its end, so no queue or study starts beside it;
#   5. each step runs once (a done mark per step), the first failure stops the batch, and a rerun resumes.
# Test overrides (each needs a test OWN_LOCK, D-332): R, DBROOT, QDIR, QUEUE_LOCK, REST_LOCK, RR, RT, BENCH_JS, KBIN, KBIN_PIN,
# POLL_S, QWAIT_MAX, WAIT_MAX, WAIT_STEP, HEAVY_LOCK, REFS_REFUSED_FILE, BATCHES, ENGINE, PAID_ROOT, JOBS, PIN_REPO (P3), WAVE1_SH, STRANDS_SH, W1_DOCKER, W1_R (P4), HOST_CHECK=0, GIT_CHECK=0.

DB_REAL_LOCK=/var/tmp/konductor-prompt-fix.lock
if [ -z "${OWN_LOCK:-}" ] || [ "$OWN_LOCK" = "$DB_REAL_LOCK" ]; then
  for v in R DBROOT QDIR QUEUE_LOCK REST_LOCK RR RT BENCH_JS KBIN KBIN_PIN POLL_S QWAIT_MAX WAIT_MAX WAIT_STEP HEAVY_LOCK REFS_REFUSED_FILE BATCHES ENGINE PAID_ROOT JOBS PIN_REPO WAVE1_SH STRANDS_SH W1_DOCKER W1_R; do
    if [ -n "${!v:-}" ]; then echo "refusing: $v is set (a test override) but OWN_LOCK is not a test lock (D-332)" >&2; exit 2; fi
  done
  if [ "${HOST_CHECK:-1}" = 0 ] || [ "${GIT_CHECK:-1}" = 0 ]; then echo "refusing: HOST_CHECK=0 or GIT_CHECK=0 (a test override) without a test OWN_LOCK (D-332)" >&2; exit 2; fi
fi

DB_HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
. "$DB_HERE/../../lib.sh"
R=${R:-$(cd "$DB_HERE/../../../.." && pwd -P)}
BJ=$R/bench/ops/workspace/debt-batch/batch.js
DBROOT=${DBROOT:-/var/tmp/konductor-debt}
DB=$DBROOT/$BATCH
LOG=$DB/run.log
QDIR=${QDIR:-/var/tmp/konductor-owner-queue}
QUEUE_LOCK=${QUEUE_LOCK:-/var/tmp/konductor-owner-queue.lock}
REST_LOCK=${REST_LOCK:-/var/tmp/konductor-prompt-fix-v4/rest.lock}
RR=${RR:-/var/tmp/konductor-refs-split}
RT=${RT:-/var/tmp/konductor-refs-tail}
OWN_LOCK=${OWN_LOCK:-$DB_REAL_LOCK}
HEAVY_LOCK=${HEAVY_LOCK:-/var/tmp/konductor-heavy.lock}
BENCH_JS=${BENCH_JS:-$R/bench/runner/bench.js}
KBIN=${KBIN:-$KIRO_PIN_BIN}
KBIN_PIN=${KBIN_PIN:-$KIRO_PIN_SHA}
REFUSED=${REFS_REFUSED_FILE:-/var/tmp/konductor-refs-split/REFUSED}
export REFS_REFUSED_FILE=$REFUSED
PROFILE=${AWS_PROFILE_NAME:-default}
HOST_CHECK=${HOST_CHECK:-1}; GIT_CHECK=${GIT_CHECK:-1}
POLL_S=${POLL_S:-300}; QWAIT_MAX=${QWAIT_MAX:-0}
WAIT_MAX=${WAIT_MAX:-7200}; WAIT_STEP=${WAIT_STEP:-60}
export BATCHES=${BATCHES:-}
PANEL=gpt-5.6-luna,deepseek-3.2,qwen3-coder-next
MODE=paid

say() { if [ "${DB_CHILD:-0}" = 1 ] || [ ! -d "$DB" ]; then echo "[$(date -u +%H:%M)] $*"; else echo "[$(date -u +%H:%M)] $*" | tee -a "$LOG"; fi; }
calc() { node -p "Math.round(($1) * 10000) / 10000"; }
bj() { node "$BJ" "$@"; }
held() { [ -e "$1" ] && ! flock -n "$1" true 2> /dev/null; }

# The states this batch waits on. queue: running, finished, stopped or notstarted; R and T: running, done, stopped or notstarted.
queue_state() {
  if held "$QUEUE_LOCK" || held "$REST_LOCK"; then echo running; return; fi
  [ -s "$QDIR/summary.txt" ] || { echo notstarted; return; }
  [ "$(tail -n 1 "$QDIR/summary.txt")" = "queue: all 9 steps done" ] && { echo finished; return; }
  echo stopped
}
r_state() {
  if held "$RR/wait.lock"; then echo running; return; fi
  [ -s "$RR/report/refs-report.json" ] && { echo done; return; }
  [ -d "$RR/runs" ] && { echo stopped; return; }
  echo notstarted
}
# Study T ends with its report, or with its gate's refusal when study R showed no read (both are a normal end).
t_state() {
  if held "$RT/wait.lock"; then echo running; return; fi
  { [ -s "$RT/report/tail-report.md" ] || [ -s "$RT/GATE_REFUSED" ]; } && { echo done; return; }
  [ -d "$RT/runs" ] && { echo stopped; return; }
  echo notstarted
}
# The batch before this one: none, running, done, stopped or notstarted.
prev_state() {
  local p
  p=$(bj prev "$BATCH")
  [ "$p" = - ] && { echo none; return; }
  if held "$DBROOT/$p/wait.lock"; then echo running; return; fi
  [ -e "$DBROOT/$p/done" ] && { echo done; return; }
  [ -e "$DBROOT/$p/started-at" ] && { echo stopped; return; }
  echo notstarted
}

# db_wait_ready: waits, holding no lock, until the queue, R, T and the batch before are over; stops when one ended another way.
db_wait_ready() {
  local n=0 q r t p
  while true; do
    [ ! -e "$REFUSED" ] || stop "a refused reference read is recorded ($REFUSED); fix the install and remove that file by hand first. Nothing started"
    q=$(queue_state); r=$(r_state); t=$(t_state); p=$(prev_state)
    [ "$q" != stopped ] || stop "the owner queue ended without finishing all 9 steps ($QDIR/summary.txt ends with '$(tail -n 1 "$QDIR/summary.txt")'); finish it first. Nothing started"
    [ "$r" != stopped ] || stop "study R ended without a report ($RR); finish or fix it first. Nothing started"
    [ "$t" != stopped ] || stop "study T ended without a report or a gate refusal ($RT); finish or fix it first. Nothing started"
    [ "$p" != stopped ] || stop "batch $(bj prev "$BATCH") stopped before it was done ($DBROOT/$(bj prev "$BATCH")); finish it first. Nothing started"
    if [ "$q" = finished ] && [ "$r" = done ] && [ "$t" = done ] && { [ "$p" = done ] || [ "$p" = none ]; }; then
      say "the owner queue, study R, study T and the batch before are over: starting"; return 0
    fi
    [ "$n" = 0 ] || [ $((n % 12)) = 0 ] && say "waiting (owner queue: $q; study R: $r; study T: $t; batch before: $p); checking every ${POLL_S}s"
    n=$((n + 1))
    [ "$QWAIT_MAX" = 0 ] || [ "$n" -le "$QWAIT_MAX" ] || stop "still waiting after $QWAIT_MAX checks (owner queue: $q; study R: $r; study T: $t; batch before: $p); nothing started"
    sleep "$POLL_S"
  done
}

aws_ok() { [ "$HOST_CHECK" = 0 ] || aws sts get-caller-identity --profile "$PROFILE" > /dev/null 2>&1; }
kiro_ok() { [ "$HOST_CHECK" = 0 ] || "$KBIN" whoami > /dev/null 2>&1; }
unshare_ok() { [ "$HOST_CHECK" = 0 ] || unshare --user --map-root-user true 2> /dev/null; }
needs() { case " $NEEDS " in *" $1 "*) return 0 ;; esac; return 1; }

# db_checks: the checks before every paid step.
db_checks() {
  [ ! -e "$REFUSED" ] || stop "$REFUSED exists: a refused read stopped the studies; fix the install, then remove it by hand"
  if needs kiro; then kiro_pinned "$KBIN" "$KBIN_PIN"; kiro_ok || stop "Kiro login expired: run '$KBIN login', then this script again (it resumes)"; fi
  if needs aws; then aws_ok || stop "AWS profile $PROFILE is missing or expired: run mwinit (and keep scripts/keep-creds-fresh.sh running), then this script again"; fi
  if [ "$GIT_CHECK" != 0 ]; then [ -z "$(git -C "$R" status --porcelain)" ] || stop "$R has local changes: use a clean checkout"; fi
}

# db_quiet: waits up to WAIT_MAX seconds for no other bench run, a free heavy lock and a load under 4.
db_quiet() {
  local waited=0 why
  while true; do
    why=
    held "$HEAVY_LOCK" && why="the heavy lock $HEAVY_LOCK is held"
    if [ -z "$why" ] && [ "$HOST_CHECK" != 0 ]; then
      pgrep -f 'bench/runner/bench[.]js run' > /dev/null && why="another bench.js run is running"
      [ -z "$why" ] && awk -v l="$(cut -d' ' -f1 /proc/loadavg)" 'BEGIN { exit !(l >= 4) }' && why="load $(cut -d' ' -f1 /proc/loadavg) is 4 or more"
    fi
    [ -z "$why" ] && return 0
    [ "$waited" -lt "$WAIT_MAX" ] || stop "$why for ${waited}s; nothing more started; rerun this command later (it resumes)"
    say "waiting: $why (waited ${waited}s)"; sleep "$WAIT_STEP"; waited=$((waited + WAIT_STEP))
  done
}

# Spend of this batch since its first start: "credits usd" from every ledger under $DB.
since() { [ -s "$DB/started-at" ] || date -u +%Y-%m-%dT%H:%M:%S.000Z > "$DB/started-at"; cat "$DB/started-at"; }
spent_of() { if [ "$1" = usd ]; then bj spent "$DB" "$(since)" | cut -d' ' -f2; else bj spent "$DB" "$(since)" | cut -d' ' -f1; fi; }
# left_of UNIT: the batch cap in UNIT less what it spent.
left_of() { calc "$(bj cap "$BATCH" "$1") - $(spent_of "$1")"; }
# need_left UNIT WORST WHAT: stops unless the cap leaves WORST for the next step.
need_left() {
  local left
  left=$(left_of "$1")
  node -e "process.exit($left >= $2 ? 0 : 1)" || stop "cap: $left $1 left of $(bj cap "$BATCH" "$1"), under the $2 $3 may cost; nothing more started"
}

# db_step NAME CMD...: runs CMD once (a done mark), logs to $DB/NAME.log, stops the batch on the first failure.
db_step() {
  local name=$1 rc=0
  shift
  [ -e "$DB/steps/$name.done" ] && { say "$name: done before, skipped"; return 0; }
  db_checks
  say "$name: start (spent $(spent_of credits) credits and USD $(spent_of usd) of $(bj cap "$BATCH" credits) and USD $(bj cap "$BATCH" usd))"
  "$@" >> "$DB/$name.log" 2>&1 || rc=$?
  [ "$rc" = 0 ] || stop "$name: exit $rc (see $DB/$name.log); fix it, then rerun this command (it resumes)"
  mkdir -p "$DB/steps"; touch "$DB/steps/$name.done"
  say "$name: ok"
}

# db_plan_head: the lines every --plan prints first.
db_plan_head() {
  echo "batch $BATCH: $(bj get "$BATCH" title) (free plan: nothing written, nothing run)"
  echo "rows: $(bj rows "$BATCH")"
  echo "cap (fixed in batches.json, signed 2026-12-01; no cap flag): $(bj cap "$BATCH" credits) counted credits, USD $(bj cap "$BATCH" usd)"
  echo "time: about $(bj get "$BATCH" hours) h; host: $(bj get "$BATCH" host)"
  echo "waits for (holding no lock, every ${POLL_S}s): the owner queue over (now $(queue_state)), study R's report (now $(r_state)), study T's report or gate refusal (now $(t_state)), batch $(bj prev "$BATCH") done (now $(prev_state))"
}

# db_plan_checks: the lines every --plan prints last.
db_plan_checks() {
  if [ -e "$REFUSED" ]; then echo "check: $REFUSED: PRESENT (a start would stop)"; else echo "check: no refused read recorded: ok"; fi
  if needs kiro; then
    if [ -f "$KBIN" ] && [ "$(sha256sum "$KBIN" | cut -d' ' -f1)" = "$KBIN_PIN" ]; then echo "check: kiro-cli pin: ok"; else echo "check: kiro-cli pin: NO (a paid start would stop)"; fi
    if kiro_ok; then echo "check: kiro-cli login: ok"; else echo "check: kiro-cli login: NO (run '$KBIN login')"; fi
  fi
  if needs aws; then if aws_ok; then echo "check: AWS profile $PROFILE: ok"; else echo "check: AWS profile $PROFILE: NO (run mwinit)"; fi; fi
  if [ "$GIT_CHECK" = 0 ] || [ -z "$(git -C "$R" status --porcelain)" ]; then echo "check: clean checkout: ok"; else echo "check: $R has local changes (a paid start would stop)"; fi
  if held "$OWN_LOCK"; then echo "check: $OWN_LOCK: HELD now (a start waits for the queue first)"; else echo "check: $OWN_LOCK: free"; fi
  echo "progress: spent $(if [ -s "$DB/started-at" ]; then echo "$(bj spent "$DB" "$(cat "$DB/started-at")")"; else echo '0 0 (not started)'; fi) (credits usd); steps done: $(ls "$DB/steps" 2> /dev/null | sed 's/\.done$//' | paste -sd, - || true)"
}

# db_run: the paid part after the waits: the locks, then batch_run, then the done mark.
db_run() {
  mkdir -p "$DB"
  exec 7> "$DB/wait.lock"; flock -n 7 || stop "another run-debt for $BATCH is waiting or running ($DB/wait.lock)"
  db_checks
  db_wait_ready
  exec 6> "$QUEUE_LOCK"; flock -n 6 || stop "the owner queue started again ($QUEUE_LOCK); nothing started"
  exec 9> "$OWN_LOCK"; flock -n 9 || stop "another prompt-fix step holds $OWN_LOCK; nothing started"
  since > /dev/null
  say "batch $BATCH: start (R $(git -C "$R" rev-parse --short HEAD 2> /dev/null))"
  batch_run
  touch "$DB/done"
  say "batch $BATCH: done; spent $(spent_of credits) counted credits and USD $(spent_of usd)"
}

# db_main ARGS: --plan (free), --foreground, or no argument (detaches with setsid nohup and logs to $LOG).
db_main() {
  case "$#:${1:-}" in
    0:) ;;
    1:--plan) MODE=plan ;;
    1:--foreground) MODE=fg ;;
    *) echo "usage: bash $0 [--plan | --foreground]  (the cap is fixed in batches.json; there is no cap flag)"; exit 64 ;;
  esac
  case "$MODE" in
    plan) db_plan_head; batch_plan; db_plan_checks ;;
    fg) db_run ;;
    paid)
      mkdir -p "$DB"
      if (exec 7> "$DB/wait.lock" && flock -n 7); then :; else echo "another run-debt for $BATCH is waiting or running ($DB/wait.lock); nothing started"; exit 1; fi
      DB_CHILD=1 setsid nohup bash "$0" --foreground >> "$LOG" 2>&1 < /dev/null &
      echo "batch $BATCH started (pid $!): it waits for the owner queue, studies R and T and batch $(bj prev "$BATCH"), then runs. Watch: tail -f $LOG" ;;
  esac
}
