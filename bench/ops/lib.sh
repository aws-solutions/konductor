# SPDX-License-Identifier: Apache-2.0
# shellcheck shell=dash
# The message helpers the ops scripts had copied (BACKLOG B-005). Sourced, never run. POSIX sh, as some scripts run
# under sh. A script one folder down sources it as `. "$(dirname "$0")/../lib.sh"`, before it calls any helper and
# before any `cd`. A script that needs another form (a log file, stderr, its own prefix) defines its own after the
# source line, and that one wins.

# say MSG...: MSG with the UTC hour and minute in front, on stdout. With SAY_LOG set, a parent run (SAY_CHILD not 1) also
# appends it to that file, once its folder exists.
say() {
  if [ -n "${SAY_LOG:-}" ] && [ "${SAY_CHILD:-0}" != 1 ] && [ -d "$(dirname "$SAY_LOG")" ]; then echo "[$(date -u +%H:%M)] $*" | tee -a "$SAY_LOG"
  else echo "[$(date -u +%H:%M)] $*"; fi
}
# stop MSG...: say "STOP: MSG", then exit 1. With STOP_STDERR=1 (set before the source line), a bare "STOP: MSG" on stderr.
stop() { if [ "${STOP_STDERR:-0}" = 1 ]; then echo "STOP: $*" >&2; else say "STOP: $*"; fi; exit 1; }
# fail MSG...: "FAIL: MSG" on stdout, then exit 1 (the stub tests' failure line).
fail() { echo "FAIL: $*"; exit 1; }
# calc EXPR: the JavaScript arithmetic EXPR rounded to 4 decimals (the spend math of the paid scripts; D-337).
calc() { node -p "Math.round(($1) * 10000) / 10000"; }

# queue_done_line N: the owner queue's last summary line after all its N steps ended ok (run-owner-queue.sh writes it).
queue_done_line() { echo "queue: all $1 steps done"; }
# is_queue_done LINE: true when LINE is a queue_done_line of any step count, so a waiter never pins the queue's length
# (Fable's Q1, 2026-12-01: the queue went from 9 steps to 8). POSIX: a case pattern in place of bash's [[ =~ ]].
is_queue_done() {
  case "$1" in "queue: all "*" steps done") ;; *) return 1 ;; esac
  set -- "${1#queue: all }"; set -- "${1% steps done}"
  case "$1" in '' | *[!0-9]*) return 1 ;; esac
}

# measured_of FILE MODEL KIND SIZE: the measured worst case of one call (debt-paid/measured.txt lines: MODEL KIND SIZE WORST)
# of MODEL, KIND and SIZE (small or large); without a line for the model, the highest of that kind and size; without one,
# the highest of that kind; else 0. Used by debt-paid/run.sh and run-judge-panel-test.sh.
measured_of() {
  awk -v m="$2" -v k="$3" -v z="$4" '/^#/ || NF < 4 { next }
    $2 == k && $3 == z && $1 == m { own = $4 } $2 == k && $3 == z && $4 > size { size = $4 } $2 == k && $4 > kind { kind = $4 }
    END { printf "%g", own != "" ? own : size != "" ? size : kind + 0 }' "$1"
}

# copy_run_clean SRC DST: a copy of the run SRC at DST without its judge records (judgments*.json) and raw judge streams
# (judge/raw), so a judge pass on DST writes its own records; the judge cache and ledgers stay. A DST that exists is kept
# (a rerun resumes); the copy is made in DST.part and moved in place only when whole. Used by run-pack-rejudge.sh and
# run-judge-panel-test.sh.
copy_run_clean() {
  [ -d "$2" ] && return 0
  mkdir -p "$(dirname "$2")" "$2.part"
  tar -C "$1" -cf - --exclude=./judge/raw --exclude=./judgments.json --exclude=./judgments-quality.json . | tar -C "$2.part" -xf - || stop "copy of $1 failed"
  mv "$2.part" "$2"
}

# pack_extra_tasks R TASKS_C: the --extra-tasks list of a quality-pack judge pass on the v4 blind runs: the pack's extra task
# folders in the checkout R (bench/packs/konductor/suites/pack.json, or bench/suites/pack.json in a pin from before the corpus move) and the study's task folder TASKS_C, comma-separated.
pack_extra_tasks() {
  node -p "const n = '$1/bench/packs/konductor/', b = require('fs').existsSync(n + 'suites/pack.json') ? n : '$1/bench/'; require(b + 'suites/pack.json').extraTasks.map((d) => b + d).concat(['$2']).join(',')"
}

# quality_pack_rev R: the revision the quality criteria pack of the checkout R hashes to.
quality_pack_rev() { (cd "$1/bench" && node -p "require('./judge/pack/load.js').loadPack('quality').revision"); }

# A planned partial end (Fable, 2026-12-01): a step or study whose next run or call no longer fits its own cap ends with
# exit CAP_PARTIAL_EXIT and one "PARTIAL: ..." line (what ran, what did not, the spend). It is not a failure: the owner queue
# records the step as done (partial) and goes on; a real failure still exits 1. 4 is free: 2 is a refused test override
# (D-332), 3 a bench credit guard inside a run, 64 a usage error.
CAP_PARTIAL_EXIT=4
# partial_end MSG...: say "PARTIAL: MSG", then exit CAP_PARTIAL_EXIT.
partial_end() { say "PARTIAL: $*"; exit "$CAP_PARTIAL_EXIT"; }
# cap_stop MSG: a run that no longer fits its cap: said, and kept in CAP_STOP, so the step ends partial (step_partial) after
# it has read, judged or reported the runs that did finish. The caller returns CAP_PARTIAL_EXIT at once and its loop breaks.
CAP_STOP=
cap_stop() { CAP_STOP=$*; say "CAP STOP: $*"; }
# step_partial STEP DONE TOTAL LEFT SPENT CAP UNIT: after a cap stop, the step's PARTIAL line and exit; without one, nothing.
step_partial() { [ -z "$CAP_STOP" ] || partial_end "$1: $2 of $3 runs done, spent $5 of $6 $7; not run: ${4:-none} ($CAP_STOP)"; }
# done_count DIR: the run done marks (r*.done) under DIR.
done_count() { find "$1" -name 'r*.done' 2> /dev/null | wc -l; }
# cells_left ROOT: of the "task arm rep" lines on stdin, those with no ROOT/task/arm/rREP.done mark, as "task arm rREP" joined by ", ".
cells_left() { while read -r t a r; do [ -e "$1/$t/$a/r$r.done" ] || echo "$t $a r$r"; done | paste -sd, - | sed 's/,/, /g'; }

# PAID_CALL_PAT: the command lines (pgrep -f) of a paid call in flight: a bench run, a kiro-cli call, the Claude Code kit, an opencode run.
# A script's own name is not in it: the restart chain's scripts (queue, studies R and T, P1 to P4, CC, OC, CA, the ctx test) wait for
# hours holding no paid call, and a name match made D-334's recheck refuse on the waiting run-cc-plant.sh (2026-12-02 05:20).
export PAID_CALL_PAT='bench/runner/bench[.]js run|kiro-cli chat --no-interactive|claude-standard[.]sh|opencode run'

# The kiro-cli build paid engines default to (D-312): the 3.7.0 file outside toolbox, whose PATH copy moves on update.
# The two lines below stay plain assignments: cap/creditledger.js and workspace/kp-pilot-lib.sh read them as text (^KIRO_PIN_BIN=), and the
# scripts that source this file read the variables, which shellcheck cannot see from here.
# shellcheck disable=SC2034
KIRO_PIN_BIN=/var/tmp/k2x2/bin/kiro-cli-3.7.0/kiro-cli
# shellcheck disable=SC2034
KIRO_PIN_SHA=0ce273779a370e22d5ea1809a373d320c64c00dba0409a0ed9e9def2ab587874
# kiro_pinned BIN SHA: stops unless BIN is an executable file whose sha256 is SHA. Call it before every paid call.
# It also stops while study R (workspace/run-refs-split.sh) has recorded a refused reference read: the file REFS_REFUSED_FILE holds the message.
# No later paid study (S, F, T, K) may start until the install is fixed and the file is removed by hand.
kiro_pinned() {
  [ ! -e "${REFS_REFUSED_FILE:-/var/tmp/konductor-refs-split/REFUSED}" ] || stop "study R recorded a refused reference read (${REFS_REFUSED_FILE:-/var/tmp/konductor-refs-split/REFUSED}); fix the install and remove that file by hand first; no further paid call"
  [ -f "$1" ] && [ -x "$1" ] || stop "no kiro-cli file at $1 (paid engines take a path, not a name on PATH)"
  [ "$(sha256sum "$1" | cut -d' ' -f1)" = "$2" ] || stop "$1 is not the pinned kiro-cli (sha256 $(printf %.12s "$2")); nothing started"
}

# claude_pinned BIN SHA: stops unless BIN is an executable file whose sha256 is SHA (the pinned Claude Code of a paid Claude Code run).
claude_pinned() {
  [ -f "$1" ] && [ -x "$1" ] || stop "no claude binary at $1 (paid Claude Code runs take the pinned build, a path)"
  [ "$(sha256sum "$1" | cut -d' ' -f1)" = "$2" ] || stop "$1 is not the pinned Claude Code (sha256 $(printf %.12s "$2")); nothing started"
}

# ledger_reserve FILE ID MODEL WORST CAP (D-369): the reserve-before half of a bash chain's own ledger, a text file whose column 3
# is the counted credits of a row (the sum is the spend). Under a lock on FILE it refuses (returns 1, says why on stderr, writes
# nothing) when the spend so far, which includes every reserve not yet settled, plus WORST would pass CAP, else appends
# "ID MODEL WORST reserve TIME", so two callers that start together cannot both take the last room. WORST is 15 unless the caller
# measured its call. A call that never settles (killed) keeps its reserve counted.
ledger_reserve() {
  (
    flock -x 9
    lr_spent=$(awk -v k="${LEDGER_COL:-3}" '{ s += $k } END { printf "%g", s + 0 }' "$1")
    if awk -v s="$lr_spent" -v w="$4" -v c="$5" 'BEGIN { exit !(s + w > c) }'; then
      echo "spent $lr_spent + worst $4 would pass the cap $5" >&2
      exit 1
    fi
    if [ "${LEDGER_COL:-3}" = 2 ]; then printf '%s\t%s\t%s\treserve\n' "$(date -u +%FT%TZ)" "$4" "$2" >> "$1"
    else printf '%s %s %s reserve %s\n' "$2" "$3" "$4" "$(date -u +%FT%TZ)" >> "$1"; fi
  ) 9>> "$1"
}

# ledger_settle FILE ID MODEL COUNTED WORST [NOTE...]: the settle-after half: appends the row that replaces the reserve, counted at
# COUNTED minus WORST in column 3 (so the sum comes to COUNTED), NOTE from column 4 on (a reader that looks for "real=X" in
# column 4 still finds it), then counted=COUNTED and the word settle. Rows are only appended.
# Both functions read LEDGER_COL (default 3). With LEDGER_COL=2 the ledger is a tab file whose column 2 is the credits (the plant
# wave's), and its rows are "TIME<TAB>CREDITS<TAB>ID<TAB>reserve" and "TIME<TAB>DELTA<TAB>ID<TAB>NOTE counted=COUNTED settle".
ledger_settle() {
  ls_file=$1 ls_id=$2 ls_model=$3 ls_counted=$4 ls_worst=$5
  shift 5
  (
    flock -x 9
    ls_delta=$(awk -v c="$ls_counted" -v w="$ls_worst" 'BEGIN { printf "%g", c - w }')
    if [ "${LEDGER_COL:-3}" = 2 ]; then printf '%s\t%s\t%s\t%s counted=%s settle\n' "$(date -u +%FT%TZ)" "$ls_delta" "$ls_id" "$*" "$ls_counted" >> "$ls_file"
    else printf '%s %s %s %s counted=%s settle %s\n' "$ls_id" "$ls_model" "$ls_delta" "$*" "$ls_counted" "$(date -u +%FT%TZ)" >> "$ls_file"; fi
  ) 9>> "$ls_file"
}

# wait_free CHECK [ARG...]: a host that is busy for a moment (another bench run, the heavy lock, a load of 4 or more) makes a paid
# step wait, not stop (P3 stopped at once on 2026-12-02 21:50 on "the load is 4 or more", and P4 then refused). CHECK prints why the
# host is busy and nothing when it is free (its exit code is not read). The wait is bounded: every WAIT_STEP seconds (default 60)
# up to WAIT_MAX (default 3600), then it stops with the reason; a rerun resumes. The check runs again after each wait.
wait_free() {
  wf_waited=0
  while wf_why=$("$@"); [ -n "$wf_why" ]; do
    [ "$wf_waited" -lt "${WAIT_MAX:-3600}" ] || stop "$wf_why for ${wf_waited}s; nothing more started; rerun this command later (it resumes)"
    say "waiting: $wf_why (waited ${wf_waited}s)"; sleep "${WAIT_STEP:-60}"; wf_waited=$((wf_waited + ${WAIT_STEP:-60}))
  done
}

# docker_mount_users PATH: one "CONTAINER SOURCE" line for each container of `docker ps -a` (running or stopped) with a bind
# mount whose host source is PATH, inside it, or holds it. A worktree cleanup counts any line as "in use": a container is no
# host process, and removing its mounted checkout left /work/konductor empty in konductor-quiet (2026-12-03, P4 stopped).
# Without a docker command there are no containers and nothing is printed; when docker fails, one "? docker failed" line, so
# the caller keeps the path. DOCKER_CMD stands in for docker (tests).
docker_mount_users() {
  dk=${DOCKER_CMD:-docker}
  command -v "$dk" > /dev/null 2>&1 || return 0
  ids=$("$dk" ps -aq 2> /dev/null) || { echo "? docker failed"; return 0; }
  [ -n "$ids" ] || return 0
  # shellcheck disable=SC2086
  mounts=$("$dk" inspect -f '{{.Name}}{{range .Mounts}} {{.Source}}{{end}}' $ids 2> /dev/null) || { echo "? docker failed"; return 0; }
  printf '%s\n' "$mounts" | while read -r cn srcs; do
    for s in $srcs; do
      case "$s/" in "${1%/}"/*) echo "${cn#/} $s" ;; *) case "${1%/}/" in "$s"/*) echo "${cn#/} $s" ;; esac ;; esac
    done
  done
}

# script_path_users PATH WS DIR...: one "SCRIPT NAMED" line for each worktrees/... path that a *.sh script directly in a DIR
# names (relative to the workspace WS, for example $w/worktrees/konductor-plant/.worktrees/arm-test) when PATH is that path,
# inside it, or holds it. A worktree cleanup counts any line as "in use", like docker_mount_users: a queued batch reads its
# checkout only when its step starts, so no process holds it before (2026-12-03: P4's Strands step stopped on a removed
# arm-test checkout). A PATH outside WS or a DIR that does not exist names nothing.
script_path_users() {
  spu_rel=${1%/}; spu_ws=${2%/}; shift 2
  case "$spu_rel" in "$spu_ws"/*) spu_rel=${spu_rel#"$spu_ws"/} ;; *) return 0 ;; esac
  for spu_dir in "$@"; do
    for spu_f in "$spu_dir"/*.sh; do
      [ -f "$spu_f" ] || continue
      grep -oE 'worktrees/[A-Za-z0-9._/-]+' "$spu_f" | sed 's#/*$##' | sort -u | while read -r spu_n; do
        case "$spu_n" in "$spu_rel" | "$spu_rel"/*) echo "$spu_f $spu_n" ;; *) case "$spu_rel" in "$spu_n"/*) echo "$spu_f $spu_n" ;; esac ;; esac
      done
    done
  done
}

# The paid queue a late study runs after (run-ctx-test.sh and run-rerun-v5.sh). The caller sets QUEUE_LOCK, REST_LOCK, OWN_LOCK, QW_RR
# (study R's folder), QW_RT (study T's), DBROOT and CHAIN_BATCHES (the restart chain's batches), TEST_DIRS (the folders of the tests
# to run after), POLL_S and QWAIT_MAX (0: no limit). Each job holds FOLDER/wait.lock while it waits or runs.
# held_lock FILE: true when FILE exists and another process holds a lock on it.
held_lock() { [ -e "$1" ] && ! flock -n "$1" true 2> /dev/null; }
# queue_busy: what is still waiting or running (the owner queue, the study chain, another prompt-fix step, studies R and T, the batches,
# the tests), comma-joined; empty when all are free. The tests to run after come first, alone: while one of them waits or runs, the
# other locks are not checked, so a job behind an unfinished test never takes the prompt-fix lock, not even for held_lock's instant.
queue_busy() {
  why=
  for b in $TEST_DIRS; do held_lock "$b/wait.lock" && why="${why:+$why, }the test in $b"; done
  [ -z "$why" ] || { echo "$why"; return 0; }
  held_lock "$QUEUE_LOCK" && why="the owner queue"
  held_lock "$REST_LOCK" && why="${why:+$why, }the study chain"
  held_lock "$OWN_LOCK" && why="${why:+$why, }another prompt-fix step ($OWN_LOCK)"
  held_lock "$QW_RR/wait.lock" && why="${why:+$why, }study R"
  held_lock "$QW_RT/wait.lock" && why="${why:+$why, }study T"
  for b in $CHAIN_BATCHES; do held_lock "$DBROOT/$b/wait.lock" && why="${why:+$why, }batch $b"; done
  echo "$why"
}
# tests_unreported: true when a test to run after has no report yet (done or not, started or not).
tests_unreported() {
  for b in $TEST_DIRS; do [ -s "$b/report/report.md" ] || return 0; done
  return 1
}
# queue_chain_why: empty when every queue job that started (its wait lock file exists) is done: study R with its report, study T with
# its report or its gate's refusal, a batch with its done mark, a test with its report; else the first that stopped. Not busy is not
# free: at 15:18 on 2026-12-02 study R stopped on a service error, every waiter after it stopped, and the ctx test started ahead of them.
queue_chain_why() {
  [ ! -e "$QW_RR/wait.lock" ] || [ -s "$QW_RR/report/refs-report.json" ] || { echo "study R ended without its report ($QW_RR)"; return 0; }
  [ ! -e "$QW_RT/wait.lock" ] || [ -s "$QW_RT/report/tail-report.md" ] || [ -e "$QW_RT/GATE_REFUSED" ] || { echo "study T ended without its report or a gate refusal ($QW_RT)"; return 0; }
  for b in $CHAIN_BATCHES; do [ ! -e "$DBROOT/$b/wait.lock" ] || [ -e "$DBROOT/$b/done" ] || { echo "batch $b ended without its done mark ($DBROOT/$b)"; return 0; }; done
  for b in $TEST_DIRS; do [ ! -e "$b/wait.lock" ] || [ -s "$b/report/report.md" ] || { echo "the test in $b ended without its report"; return 0; }; done
  return 0
}
# queue_wait: waits, holding no lock, until queue_busy is empty, then stops when a queue job ended without being done. Jobs started at
# the same moment (the owner's 2026-12-04 21:28 restart) may find a test they run after not yet holding its lock, with a stale
# wait.lock and no report: so with a test unreported it looks once more, one poll later, before it goes on or stops.
queue_wait() {
  qn=0; looked=0
  while :; do
    qb=$(queue_busy)
    if [ -z "$qb" ]; then
      { [ "$looked" = 1 ] || ! tests_unreported; } && break
      looked=1; qb="the tests it runs after to start (looking once more)"
    else
      looked=0
    fi
    { [ "$qn" = 0 ] || [ $((qn % 12)) = 0 ]; } && say "waiting for $qb; checking every ${POLL_S}s"
    qn=$((qn + 1))
    [ "$QWAIT_MAX" = 0 ] || [ "$qn" -le "$QWAIT_MAX" ] || stop "still waiting after $QWAIT_MAX checks ($qb); nothing started"
    sleep "$POLL_S"
  done
  qb=$(queue_chain_why); [ -z "$qb" ] || stop "$qb: finish it first (restart the chain with run-restart-all.sh); nothing started"
}

# own_pin JOB DIR: for a job wrapper whose job reads tasks from its own checkout. Sets PIN_REPO to DIR (unless the
# caller set PIN_REPO itself, the test hook, which is never moved), and moves an existing DIR to the branch head while
# the job has spent nothing (no ledger) and DIR is clean, so a job not yet started reads the pushed task versions.
# debt-paid/run.sh adds DIR on the first run when it is missing.
own_pin() {
  local job=$1 dir=$2 move=${PIN_REPO:+0}
  export PIN_REPO=${PIN_REPO:-$dir}
  if [ "${move:-1}" = 1 ] && [ -e "$PIN_REPO/.git" ] && [ ! -s "${ROOT:-$KONDUCTOR_WS/reports/debt-paid/$job}/ledger" ] && [ -z "$(git -C "$PIN_REPO" status --porcelain)" ]; then
    git -C "$PIN_REPO" fetch -q origin feat/bench-pilot-nk && git -C "$PIN_REPO" checkout -q --detach FETCH_HEAD
  fi
}
