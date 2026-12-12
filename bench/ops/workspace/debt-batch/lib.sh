# SPDX-License-Identifier: Apache-2.0
# shellcheck shell=bash
# The shared part of the run-debt-pN.sh owner scripts (the paid debt batches the owner signed on 2026-12-01). Sourced by
# each script after it sets BATCH (P1 ... P7, then the plant checks CC and OC and the Claude Code arms resume CA; P8 was dropped) and NEEDS (any of "kiro aws"), and defines batch_plan and batch_run.
#
# What every batch does, in this order (the pattern of run-study-t.sh):
#   1. its cap is fixed in batches.json; there is no cap flag;
#   2. it waits, holding no lock, until the owner queue is over (all its steps done), study R has its report, study T has
#      its report or a gate refusal, and the batch before it (batches.json order) is done; anything that ended another way stops it;
#   3. it stops on a refused reference read (the shared REFUSED file), a kiro-cli that is not the pinned build, an expired
#      AWS profile or kiro login, or a checkout with local changes;
#   4. it holds the owner queue lock and the prompt-fix study lock from then to its end, so no queue or study starts beside it;
#   5. each step runs once (a done mark per step), the first failure stops the batch, and a rerun resumes.
# Test overrides (each needs a test OWN_LOCK, D-332): R, DBROOT, QDIR, QUEUE_LOCK, REST_LOCK, RR, RT, BENCH_JS, KBIN, KBIN_PIN,
# POLL_S, QWAIT_MAX, WAIT_MAX, WAIT_STEP, HEAVY_LOCK, REFS_REFUSED_FILE, BATCHES, ENGINE, PAID_ROOT, JOBS, PIN_REPO (P3), WAVE1_SH, STRANDS_SH, W1_DOCKER, W1_R (P4), T13_DIR (P5), ARM_DRAFT (P6), FW30_SH, FW30_WORK (P7), CLAUDE_BIN, CLAUDE_SHA, CC_MODEL (P2, CC), CC_CHECK_SH (CC), OC_CHECK_SH, OPENCODE_BIN, OPENCODE_SHA (OC), CC_DIR, CC_KIT, CC_R, CC_PYTHON (CA), RA_KP_TO, RA_KP_WORK, RA_QSTART_WAIT, RA_OLD, RA_OLD_T, RA_NEW_Q, RA_NEW_T, RA_NEW_HASH, RA_FU (run-restart-all.sh), LOADAVG (db_quiet), HOST_CHECK=0, GIT_CHECK=0.

DB_REAL_LOCK=/var/tmp/konductor-prompt-fix.lock
if [ -z "${OWN_LOCK:-}" ] || [ "$OWN_LOCK" = "$DB_REAL_LOCK" ]; then
  for v in R DBROOT QDIR QUEUE_LOCK REST_LOCK RR RT BENCH_JS KBIN KBIN_PIN POLL_S QWAIT_MAX WAIT_MAX WAIT_STEP HEAVY_LOCK REFS_REFUSED_FILE BATCHES ENGINE PAID_ROOT JOBS PIN_REPO WAVE1_SH STRANDS_SH W1_DOCKER W1_R T13_DIR ARM_DRAFT FW30_SH FW30_WORK CLAUDE_BIN CLAUDE_SHA CC_MODEL CC_CHECK_SH OC_CHECK_SH OPENCODE_BIN OPENCODE_SHA CC_DIR CC_KIT CC_R CC_PYTHON RA_KP_TO RA_KP_WORK RA_QSTART_WAIT RA_OLD RA_OLD_T RA_NEW_Q RA_NEW_T RA_NEW_HASH RA_FU LOADAVG RT2; do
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
# RT2: study T's re-test folder (run-study-t.sh --retest, references-tail.manifest.json retest.folder). While its wait.lock is held, a
# batch's start waits too: the re-test is paid and must not share the host with a batch (Fable, 2026-12-03). A re-test that is not
# running (not started, or ended either way) does not hold a batch back; the owner has approved no cap for it yet.
RT2=${RT2:-/var/tmp/konductor-refs-tail-2}
OWN_LOCK=${OWN_LOCK:-$DB_REAL_LOCK}
HEAVY_LOCK=${HEAVY_LOCK:-/var/tmp/konductor-heavy.lock}
BENCH_JS=${BENCH_JS:-$R/bench/runner/bench.js}
KBIN=${KBIN:-$KIRO_PIN_BIN}
KBIN_PIN=${KBIN_PIN:-$KIRO_PIN_SHA}
REFUSED=${REFS_REFUSED_FILE:-/var/tmp/konductor-refs-split/REFUSED}
PROFILE=${AWS_PROFILE_NAME:-default}
HOST_CHECK=${HOST_CHECK:-1}; GIT_CHECK=${GIT_CHECK:-1}
POLL_S=${POLL_S:-300}; QWAIT_MAX=${QWAIT_MAX:-0}
WAIT_MAX=${WAIT_MAX:-7200}; WAIT_STEP=${WAIT_STEP:-60}
export BATCHES=${BATCHES:-}
# PANEL is read by the batch scripts that source this file (run-debt-p1.sh and others). It is not exported: a child must not inherit a panel.
# shellcheck disable=SC2034
PANEL=gpt-5.6-luna,deepseek-3.2,qwen3-coder-next
MODE=paid

say() { if [ "${DB_CHILD:-0}" = 1 ] || [ ! -d "$DB" ]; then echo "[$(date -u +%H:%M)] $*"; else echo "[$(date -u +%H:%M)] $*" | tee -a "$LOG"; fi; }
bj() { node "$BJ" "$@"; }
held() { [ -e "$1" ] && ! flock -n "$1" true 2> /dev/null; }

# The states this batch waits on. queue: running, finished, stopped or notstarted; R and T: running, done, stopped or notstarted.
queue_state() {
  if held "$QUEUE_LOCK" || held "$REST_LOCK"; then echo running; return; fi
  [ -s "$QDIR/summary.txt" ] || { echo notstarted; return; }
  is_queue_done "$(tail -n 1 "$QDIR/summary.txt")" && { echo finished; return; }
  echo stopped
}
r_state() {
  if held "$RR/wait.lock"; then echo running; return; fi
  [ -s "$RR/report/refs-report.json" ] && { echo 'done'; return; }
  [ -d "$RR/runs" ] && { echo stopped; return; }
  echo notstarted
}
# Study T ends with its report, or with its gate's refusal when study R showed no read (both are a normal end).
t_state() {
  if held "$RT/wait.lock"; then echo running; return; fi
  { [ -s "$RT/report/tail-report.md" ] || [ -s "$RT/GATE_REFUSED" ]; } && { echo 'done'; return; }
  [ -d "$RT/runs" ] && { echo stopped; return; }
  echo notstarted
}
# The batch before this one: none, running, done, stopped or notstarted.
prev_state() {
  local p
  p=$(bj prev "$BATCH")
  [ "$p" = - ] && { echo none; return; }
  if held "$DBROOT/$p/wait.lock"; then echo running; return; fi
  [ -e "$DBROOT/$p/done" ] && { echo 'done'; return; }
  [ -e "$DBROOT/$p/started-at" ] && { echo stopped; return; }
  echo notstarted
}

# db_wait_ready: waits, holding no lock, until the queue, R, T and the batch before are over; stops when one ended another way.
db_wait_ready() {
  local n=0 q r t p tr
  while true; do
    [ ! -e "$REFUSED" ] || stop "a refused reference read is recorded ($REFUSED); fix the install and remove that file by hand first. Nothing started"
    q=$(queue_state); r=$(r_state); t=$(t_state); p=$(prev_state); tr=idle; held "$RT2/wait.lock" && tr=running
    [ "$q" != stopped ] || stop "the owner queue ended without finishing all its steps ($QDIR/summary.txt ends with '$(tail -n 1 "$QDIR/summary.txt")'); finish it first. Nothing started"
    [ "$r" != stopped ] || stop "study R ended without a report ($RR); finish or fix it first. Nothing started"
    [ "$t" != stopped ] || stop "study T ended without a report or a gate refusal ($RT); finish or fix it first. Nothing started"
    [ "$p" != stopped ] || stop "batch $(bj prev "$BATCH") stopped before it was done ($DBROOT/$(bj prev "$BATCH")); finish it first. Nothing started"
    if [ "$q" = finished ] && [ "$r" = 'done' ] && [ "$t" = 'done' ] && [ "$tr" = idle ] && { [ "$p" = 'done' ] || [ "$p" = none ]; }; then
      say "the owner queue, study R, study T and the batch before are over: starting"; return 0
    fi
    [ "$n" = 0 ] || [ $((n % 12)) = 0 ] && say "waiting (owner queue: $q; study R: $r; study T: $t; batch before: $p; T re-test: $tr); checking every ${POLL_S}s"
    n=$((n + 1))
    [ "$QWAIT_MAX" = 0 ] || [ "$n" -le "$QWAIT_MAX" ] || stop "still waiting after $QWAIT_MAX checks (owner queue: $q; study R: $r; study T: $t; batch before: $p; T re-test: $tr); nothing started"
    sleep "$POLL_S"
  done
}

aws_ok() { [ "$HOST_CHECK" = 0 ] || aws sts get-caller-identity --profile "$PROFILE" > /dev/null 2>&1; }
kiro_ok() { [ "$HOST_CHECK" = 0 ] || "$KBIN" whoami > /dev/null 2>&1; }
unshare_ok() { [ "$HOST_CHECK" = 0 ] || unshare --user --map-root-user true 2> /dev/null; }
needs() { case " $NEEDS " in *" $1 "*) return 0 ;; esac; return 1; }

# The pinned Claude Code build (toolbox claude-code 2.1.330.1791) of P2 and CC: one pin for both; a toolbox update stops them until it moves here.
CLAUDE_BIN=${CLAUDE_BIN:-$HOME/.toolbox/tools/claude-code/2.1.330.1791/claude}
CLAUDE_SHA=${CLAUDE_SHA:-f390eaa0814e6a1bff74cbb47acb74cb9c89d30ced809fe0af5af00c7bfe8ebb}
CC_MODEL=${CC_MODEL:-us.anthropic.claude-sonnet-5-5}
# bin_pinned FILE SHA: FILE is an executable file with that sha256.
bin_pinned() { [ -f "$1" ] && [ -x "$1" ] && [ "$(sha256sum "$1" | cut -d" " -f1)" = "$2" ]; }
claude_pinned() { bin_pinned "$CLAUDE_BIN" "$CLAUDE_SHA"; }
# bin_pin_line NAME FILE SHA: the --plan check line of a pinned binary.
bin_pin_line() {
  if bin_pinned "$2" "$3"; then echo "check: $1 pin $2: ok"; elif [ -x "$2" ]; then echo "check: $1 pin: NO ($2 is not sha256 ${3:0:12}; a paid start would stop)"; else echo "check: no $1 binary at $2 (a paid start would stop)"; fi
}
# db_refuse_env VAR...: exits 2 while any VAR is set in this shell, test lock or not. A batch that runs a check script
# names the variables that script reads; the batch passes the check its own values only (db_clean_run), so a stale one
# in the owner's shell (an OC_RELEASE_SHA, say) is refused rather than ignored in silence (Fable, 2026-12-01).
db_refuse_env() {
  local v
  for v in "$@"; do
    if [ -n "${!v:-}" ]; then echo "refusing: $v is set in this shell; the check takes only what batch $BATCH passes it (unset $v)" >&2; exit 2; fi
  done
}
# db_clean_run [NAME=VALUE...] CMD...: CMD with an empty environment but PATH, HOME, USER, LOGNAME and LANG from this
# shell and the NAME=VALUE words given, so no other shell variable reaches it.
db_clean_run() { env -i PATH="$PATH" HOME="$HOME" USER="${USER:-}" LOGNAME="${LOGNAME:-${USER:-}}" LANG="${LANG:-C.UTF-8}" "$@"; }
# bin_pin_ok NAME FILE SHA: stops unless FILE is the pinned build.
bin_pin_ok() {
  [ -x "$2" ] || stop "no $1 binary at '$2' (the pinned build)"
  bin_pinned "$2" "$3" || stop "$2 is not the pinned $1 (sha256 ${3:0:12}); nothing started"
}

# db_checks: the checks before every paid step.
db_checks() {
  [ ! -e "$REFUSED" ] || stop "$REFUSED exists: a refused read stopped the studies; fix the install, then remove it by hand"
  if needs kiro; then kiro_pinned "$KBIN" "$KBIN_PIN"; kiro_ok || stop "Kiro login expired: run '$KBIN login', then this script again (it resumes)"; fi
  if needs aws; then aws_ok || stop "AWS profile $PROFILE is missing or expired: run mwinit (and keep scripts/keep-creds-fresh.sh running), then this script again"; fi
  if [ "$GIT_CHECK" != 0 ]; then [ -z "$(git -C "$R" status --porcelain)" ] || stop "$R has local changes: use a clean checkout"; fi
}

# db_quiet [judge]: waits up to WAIT_MAX seconds for no other bench run, a free heavy lock and a 1-minute load under 4.
# With "judge" (a step that only makes judge calls, run-judge-panel-test.sh) another bench run does not make it wait: the
# owner's timing rule asks a judge pass beside a run only to pause at load 4. LOADAVG (a test override) replaces /proc/loadavg,
# and is read even with HOST_CHECK=0, so a stub test can drive the load wait.
db_quiet() { wait_free db_quiet_why "${1:-}"; }
# db_quiet_why [judge]: why the host is busy, or nothing.
db_quiet_why() {
  local la=${LOADAVG:-/proc/loadavg}
  held "$HEAVY_LOCK" && { echo "the heavy lock $HEAVY_LOCK is held"; return 0; }
  if [ "$HOST_CHECK" != 0 ] && [ "${1:-}" != judge ]; then
    pgrep -f 'bench/runner/bench[.]js run' > /dev/null && { echo "another bench.js run is running"; return 0; }
  fi
  if [ "$HOST_CHECK" != 0 ] || [ -n "${LOADAVG:-}" ]; then
    awk -v l="$(cut -d' ' -f1 "$la")" 'BEGIN { exit !(l >= 4) }' && echo "load $(cut -d' ' -f1 "$la") is 4 or more"
  fi
  return 0
}

# Spend of this batch since its first start: "credits usd" from every ledger under $DB.
since() { [ -s "$DB/started-at" ] || date -u +%Y-%m-%dT%H:%M:%S.000Z > "$DB/started-at"; cat "$DB/started-at"; }
# A batch whose steps spend through cap/paidcall.js names those ledgers in DB_PAIDCALL_LEDGERS (space-separated); their
# counted credits are added (P7, KP). A batch of debt-paid engine jobs (DB_JOBS set: P3, P5) spends through the jobs'
# ledgers (engine_spent). A batch that spends anywhere else defines its own after the source line (P4).
spent_of() {
  local f n
  if [ -n "${DB_JOBS:-}" ]; then engine_spent "$1"; return; fi
  if [ "$1" = usd ]; then bj spent "$DB" "$(since)" | cut -d' ' -f2; return; fi
  n=$([ -d "$DB" ] && bj spent "$DB" "$(since)" | cut -d' ' -f1 || echo 0)
  for f in ${DB_PAIDCALL_LEDGERS:-}; do n=$(calc "$n + $(paidcall_spent "$f")"); done
  echo "$n"
}
# left_of UNIT: the batch cap in UNIT less what it spent.
left_of() { calc "$(bj cap "$BATCH" "$1") - $(spent_of "$1")"; }
# need_left UNIT WORST WHAT: when the cap no longer leaves WORST for the next step, the batch ends partial, as planned
# (Fable, 2026-12-01): its done mark holds the PARTIAL line, so the batch after it goes on, and it exits 4. The cap is not raised.
need_left() {
  local left line
  left=$(left_of "$1")
  node -e "process.exit($left >= $2 ? 0 : 1)" && return 0
  line="batch $BATCH stopped at its cap: $left $1 left of $(bj cap "$BATCH" "$1"), under the $2 $3 may cost; steps done: $(ls "$DB/steps" 2> /dev/null | sed 's/\.done$//' | paste -sd, - | sed 's/,/, /g'); spent $(spent_of credits) counted credits and USD $(spent_of usd); nothing more started"
  mkdir -p "$DB"; echo "partial: $line" > "$DB/done"
  partial_end "$line"
}

# unit_author_reserve LEDGER: the worst case of one unit-author call (amazon-ergo writes, gpt-5.6-luna reviews since
# 2026-12-05; the older glm-5 and deepseek-3.2 rows still count; cap/paidcall.js
# counts each at least 15): the larger of their 'unit-author' lines in debt-paid/measured.txt and their highest real cost in
# LEDGER (the step's own paidcall ledger), rounded up, at least 15. A step passes paidcall the cap less (reserve - 15), so a
# call starts only while spent + reserve fits the cap (Fable's glm-5 reserve, 2026-12-01). Used by P7 and KP.
unit_author_reserve() {
  local m l=$1
  m=$(awk '($1 == "amazon-ergo" || $1 == "gpt-5.6-luna" || $1 == "glm-5" || $1 == "deepseek-3.2") && $2 == "unit-author" && $4 > m { m = $4 } END { print m + 0 }' "$DB_HERE/../debt-paid/measured.txt")
  [ -s "$l" ] || l=/dev/null
  node -e "let m = Number(process.argv[2]) || 15; for (const x of require('fs').readFileSync(process.argv[1], 'utf8').split('\n')) { try { const e = JSON.parse(x); if (['amazon-ergo', 'gpt-5.6-luna', 'glm-5', 'deepseek-3.2'].includes(e.model) && e.real > m) m = e.real; } catch {} } console.log(Math.ceil(Math.max(15, m)));" "$l" "$m"
}
# paidcall_spent LEDGER: the counted credits of a paidcall ledger (each reservation and settle line's counted), 0 when none.
paidcall_spent() {
  [ -s "$1" ] || { echo 0; return; }
  node -e "let s = 0; for (const l of require('fs').readFileSync(process.argv[1], 'utf8').split('\n')) { try { s += JSON.parse(l).counted || 0; } catch {} } console.log(s);" "$1"
}

# db_step NAME CMD...: runs CMD once (a done mark), logs to $DB/NAME.log, stops the batch on the first failure.
db_step() {
  local name=$1 rc=0
  shift
  [ -e "$DB/steps/$name.done" ] && { say "$name: done before, skipped"; return 0; }
  db_checks
  say "$name: start (spent $(spent_of credits) credits and USD $(spent_of usd) of $(bj cap "$BATCH" credits) and USD $(bj cap "$BATCH" usd))"
  "$@" >> "$DB/$name.log" 2>&1 || rc=$?
  mkdir -p "$DB/steps"
  # A step that stopped at its own cap with work left (exit 4, a PARTIAL line) ended as planned: done (partial), the batch goes on.
  if [ "$rc" = "$CAP_PARTIAL_EXIT" ]; then
    grep -o 'PARTIAL: .*' "$DB/$name.log" | tail -n 1 | sed 's/^PARTIAL: //' > "$DB/steps/$name.done"
    say "$name: done (partial: $(cat "$DB/steps/$name.done"))"; return 0
  fi
  [ "$rc" = 0 ] || stop "$name: exit $rc (see $DB/$name.log); fix it, then rerun this command (it resumes)"
  touch "$DB/steps/$name.done"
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
  # spent_of, not the run-folder ledgers alone: a batch that spends elsewhere (P4's wave ledger) defines its own (D-365).
  # Only once started: spent_of's since() writes the start mark, and a plan writes nothing.
  echo "progress: spent $(if [ -s "$DB/started-at" ]; then echo "$(spent_of credits) $(spent_of usd)"; else echo '0 0 (not started)'; fi) (credits usd); steps done: $(ls "$DB/steps" 2> /dev/null | sed 's/\.done$//' | paste -sd, - || true)"
}

# db_run: the paid part after the waits: the locks, then batch_run, then the done mark.
db_run() {
  mkdir -p "$DB"
  exec 7> "$DB/wait.lock"; flock -n 7 || stop "another run-debt for $BATCH is waiting or running ($DB/wait.lock)"
  # Exported here, in the process that runs the batch, never at source time: the detached start's child inherits the
  # environment, and a REFS_REFUSED_FILE it did not set itself would trip the D-332 guard (the 2026-12-01 start of P1 to P4).
  export REFS_REFUSED_FILE=$REFUSED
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

# The debt-paid engine (debt-paid/run.sh), for a batch made of its jobs (P3, P5): the batch sets DB_JOBS (the jobs in order) and
# DB_WORST (the per-call floor passed as --call-worst); spent_of then reads the jobs' ledgers (engine_spent). Every job needs a 'measured JOB' line in jobs.txt: the engine then takes each call's worst case from measured.txt
# (the highest measured cost by model, kind and bundle size) and refuses a call whose worst case does not fit the job cap.
DB_PAID=$(cd "$DB_HERE/../debt-paid" && pwd -P)
ENGINE=${ENGINE:-$DB_PAID/run.sh}
JOBS_FILE=${JOBS:-$DB_PAID/jobs.txt}
job_cap() { awk -v j="$1" '$1 == "cap" && $2 == j { print $3 }' "$JOBS_FILE"; }
job_calls() { awk -v j="$1" '$1 == j' "$JOBS_FILE"; }
job_measured() { awk -v j="$1" '$1 == "measured" && $2 == j { f = 1 } END { exit !f }' "$JOBS_FILE"; }
# unmeasured: the jobs with no 'measured JOB' line, space-separated (empty when all have one).
unmeasured() { local j; for j in $DB_JOBS; do job_measured "$j" || printf '%s ' "$j"; done; }
paid_root() { echo "${PAID_ROOT:-${KONDUCTOR_WS:-}/reports/debt-paid}"; }
# engine_spent UNIT: the counted credits of the jobs' ledgers ("NAME MODEL COUNTED ..."); the engine spends no USD.
engine_spent() {
  local j f n=0
  [ "$1" = usd ] && { echo 0; return; }
  for j in $DB_JOBS; do
    f=$(paid_root)/$j/ledger
    [ -s "$f" ] && n=$(calc "$n + $(awk '{ s += $3 } END { printf "%g", s + 0 }' "$f")")
  done
  echo "$n"
}
# engine_caps_line: the job caps and whether they add up to the batch cap (exit 1 when not).
engine_caps_line() {
  local j sum=0 parts=
  for j in $DB_JOBS; do sum=$((sum + $(job_cap "$j"))); parts="$parts${parts:+ + }$(job_cap "$j")"; done
  if [ "$sum" = "$(bj cap "$BATCH" credits)" ]; then echo "job caps $parts = $sum, the batch cap: ok"; else echo "job caps $parts = $sum, NOT the batch cap $(bj cap "$BATCH" credits)"; return 1; fi
}
# engine_job JOB: one job on its own checkout ($KONDUCTOR_WS/worktrees/<batch>-<job>); a subshell, so each job sets its own PIN_REPO.
engine_job() (
  own_pin "$1" "$KONDUCTOR_WS/worktrees/$(echo "$BATCH-$1" | tr 'A-Z' 'a-z')"
  bash "$ENGINE" "$1" --go --call-worst "$DB_WORST"
)
engine_plan_job() {
  echo "step job-$1: $(job_calls "$1" | wc -l) calls ($(job_calls "$1" | awk '$3 == "write"' | wc -l) write, $(job_calls "$1" | awk '$3 == "recheck"' | wc -l) recheck, $(job_calls "$1" | awk '$3 == "map"' | wc -l) map), job cap $(job_cap "$1"), on $(job_calls "$1" | awk '{ print $4 }' | sort -u | paste -sd, -): bash debt-paid/run.sh $1 --go --call-worst $DB_WORST"
}
engine_plan_checks() {
  engine_caps_line || true
  if [ -z "$(unmeasured)" ]; then echo "check: measured worst cases (debt-paid/measured.txt) for $DB_JOBS: ok"; else echo "check: no 'measured' line for $(unmeasured)(a paid start would stop)"; fi
  if for j in $DB_JOBS; do job_calls "$j"; done | awk '{ print $4 }' | grep -qiE 'claude|anthropic'; then echo "check: a Claude model in the jobs (the engine would stop)"; else echo "check: no Claude model: ok"; fi
  if [ -n "${KONDUCTOR_WS:-}" ]; then echo "check: KONDUCTOR_WS $KONDUCTOR_WS: ok"; else echo "check: KONDUCTOR_WS is not set (the launcher in <workspace>/scripts sets it; a paid start would stop)"; fi
  echo "the engine's own free plan of a job (it builds every bundle and prompt): KONDUCTOR_WS=<workspace> bash debt-paid/run.sh $(echo "$DB_JOBS" | cut -d' ' -f1) --plan"
}
# engine_start: what every engine batch checks before its first job.
engine_start() {
  : "${KONDUCTOR_WS:?set KONDUCTOR_WS to the owner workspace (the launcher in <workspace>/scripts sets it)}"
  export KONDUCTOR_WS JOBS=$JOBS_FILE
  engine_caps_line > /dev/null || stop "$(engine_caps_line)"
  [ -z "$(unmeasured)" ] || stop "no 'measured' line in $JOBS_FILE for $(unmeasured): each call's worst case must come from measured.txt; nothing started"
}
# engine_step JOB: the cap and host check, then the job as one step.
engine_step() {
  [ -e "$DB/steps/job-$1.done" ] || { need_left credits "$DB_WORST" "the $1 job's next call"; db_quiet; }
  db_step "job-$1" engine_job "$1"
}

# db_main ARGS: --plan (free), --foreground, or no argument (detaches with setsid nohup and logs to $LOG).
db_main() {
  case "$#:${1:-}" in
    0:) ;;
    1:--plan) MODE=plan ;;
    1:--foreground) MODE='fg' ;;
    *) echo "usage: bash $0 ${DB_CMD:+$DB_CMD }[--plan | --foreground]  (the cap is fixed in batches.json; there is no cap flag)"; exit 64 ;;
  esac
  case "$MODE" in
    plan) db_plan_head; batch_plan; db_plan_checks ;;
    fg) db_run ;;
    paid)
      mkdir -p "$DB"
      if (exec 7> "$DB/wait.lock" && flock -n 7); then :; else echo "another run-debt for $BATCH is waiting or running ($DB/wait.lock); nothing started"; exit 1; fi
      # DB_CMD: the command word of a batch that is one command of a larger script (KP: run-skill-keep-prune.sh stages).
      DB_CHILD=1 setsid nohup bash "$0" ${DB_CMD:-} --foreground >> "$LOG" 2>&1 < /dev/null &
      echo "batch $BATCH started (pid $!): it waits for the owner queue, studies R and T and batch $(bj prev "$BATCH"), then runs. Watch: tail -f $LOG" ;;
  esac
}
