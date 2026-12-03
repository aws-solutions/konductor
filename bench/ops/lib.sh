# SPDX-License-Identifier: Apache-2.0
# The message helpers the ops scripts had copied (BACKLOG B-005). Sourced, never run. POSIX sh, as some scripts run
# under sh. A script one folder down sources it as `. "$(dirname "$0")/../lib.sh"`, before it calls any helper and
# before any `cd`. A script that needs another form (a log file, stderr, its own prefix) defines its own after the
# source line, and that one wins.

# say MSG...: MSG with the UTC hour and minute in front, on stdout.
say() { echo "[$(date -u +%H:%M)] $*"; }
# stop MSG...: say "STOP: MSG", then exit 1.
stop() { say "STOP: $*"; exit 1; }
# fail MSG...: "FAIL: MSG" on stdout, then exit 1 (the stub tests' failure line).
fail() { echo "FAIL: $*"; exit 1; }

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
PAID_CALL_PAT='bench/runner/bench[.]js run|kiro-cli chat --no-interactive|claude-standard[.]sh|opencode run'

# The kiro-cli build paid engines default to (D-312): the 3.7.0 file outside toolbox, whose PATH copy moves on update.
KIRO_PIN_BIN=/var/tmp/k2x2/bin/kiro-cli-3.7.0/kiro-cli
KIRO_PIN_SHA=0ce273779a370e22d5ea1809a373d320c64c00dba0409a0ed9e9def2ab587874
# kiro_pinned BIN SHA: stops unless BIN is an executable file whose sha256 is SHA. Call it before every paid call.
# It also stops while study R (workspace/run-refs-split.sh) has recorded a refused reference read: the file REFS_REFUSED_FILE holds the message.
# No later paid study (S, F, T, K) may start until the install is fixed and the file is removed by hand.
kiro_pinned() {
  [ ! -e "${REFS_REFUSED_FILE:-/var/tmp/konductor-refs-split/REFUSED}" ] || stop "study R recorded a refused reference read (${REFS_REFUSED_FILE:-/var/tmp/konductor-refs-split/REFUSED}); fix the install and remove that file by hand first; no further paid call"
  [ -f "$1" ] && [ -x "$1" ] || stop "no kiro-cli file at $1 (paid engines take a path, not a name on PATH)"
  [ "$(sha256sum "$1" | cut -d' ' -f1)" = "$2" ] || stop "$1 is not the pinned kiro-cli (sha256 $(printf %.12s "$2")); nothing started"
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
