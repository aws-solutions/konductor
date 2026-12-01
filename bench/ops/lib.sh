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
# folders in the checkout R (bench/suites/pack.json) and the study's task folder TASKS_C, comma-separated.
pack_extra_tasks() {
  node -p "require('$1/bench/suites/pack.json').extraTasks.map((d) => '$1/bench/' + d).concat(['$2']).join(',')"
}

# quality_pack_rev R: the revision the quality criteria pack of the checkout R hashes to.
quality_pack_rev() { (cd "$1/bench" && node -p "require('./judge/pack/load.js').loadPack('quality').revision"); }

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
