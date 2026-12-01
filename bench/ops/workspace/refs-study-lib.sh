# SPDX-License-Identifier: Apache-2.0
# refs-study-lib.sh -- helpers study R (run-refs-split.sh) and study T (run-study-t.sh) share. Sourced, not run (DEBT D-336).
# Source it after bench/ops/lib.sh (it uses `stop`). Each function reads the caller's variables when it runs, so the caller binds
# them first: QUEUE_LOCK, REST_LOCK, QDIR, V5Q, R, GIT_CHECK, D314_FIX, D315_FIX, BASE_JS (the script that answers `check-base`),
# V5QP, HEAVY_LOCK, HOST_CHECK, WAIT_MAX, WAIT_STEP, and a `say` function.

calc() { node -p "Math.round(($1) * 10000) / 10000"; }

# queue_running: the owner queue (or study R, which holds the same lock) or the study chain holds its lock now.
queue_running() {
  { [ -e "$QUEUE_LOCK" ] && ! flock -n "$QUEUE_LOCK" true 2> /dev/null; } && return 0
  { [ -e "$REST_LOCK" ] && ! flock -n "$REST_LOCK" true 2> /dev/null; } && return 0
  return 1
}

# queue_state: running, finished (the summary ends with "queue: all N steps done", any N, and v5q is marked done), stopped (a summary that says anything else) or notstarted.
queue_state() {
  if queue_running; then echo running; return; fi
  [ -s "$QDIR/summary.txt" ] || { echo notstarted; return; }
  [ -e "$QDIR/v5q.done" ] && is_queue_done "$(tail -n 1 "$QDIR/summary.txt")" && { echo finished; return; }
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

# base_why: empty when the owner queue froze the v5q arm with the hash study R's manifest names and its tree is intact, else why not.
base_why() {
  local why
  [ -s "$V5Q/plan.json" ] || { echo "no frozen v5q arm at $V5Q/plan.json (the owner queue freezes it)"; return; }
  why=$(node "$BASE_JS" check-base "$V5Q") || { echo "$why"; return; }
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

# wait_quiet: waits, holding no lock, until quiet_why is empty; stops after WAIT_MAX seconds.
wait_quiet() {
  local waited=0 why
  while why=$(quiet_why); [ -n "$why" ]; do
    [ "$waited" -lt "$WAIT_MAX" ] || stop "$why for ${waited}s; nothing more started; rerun this command later (it resumes)"
    say "waiting: $why (waited ${waited}s)"; sleep "$WAIT_STEP"; waited=$((waited + WAIT_STEP))
  done
}

# study_partial NAME REPORT: after a cap stop (CAP_STOP, set by cap_stop in ../lib.sh), puts the PARTIAL line on top of the
# study's REPORT (runs done of all, spend of the cap, runs not run) and ends the study with it (exit 4, a planned partial
# end). Without a cap stop it does nothing. Reads the caller's RUNS, H, STUDY and cap_of.
study_partial() {
  local line
  [ -n "$CAP_STOP" ] || return 0
  line="study $1 stopped at its cap: $(done_count "$RUNS") of $(node "$H" cells | wc -l) runs done, spent $(node "$STUDY" spent "$RUNS" | cut -d' ' -f1) of $(cap_of) credits; not run: $(node "$H" cells | cells_left "$RUNS")"
  { echo "> PARTIAL: $line"; echo; cat "$2"; } > "$2.part" && mv "$2.part" "$2"
  partial_end "$line"
}
