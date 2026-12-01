#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-debt-p4.sh: paid debt batch P4, the plant counted run (DEBT D-11, D-128, owner row D-195), signed by the owner on
# 2026-12-01 with cap 45 counted credits and USD 1 (reports/debt-signoff-pack-2026-12-01.md). Owner terminal only, on the
# quiet host (D-95: the konductor-quiet container is up and its check ends YES); it starts after batch P3 is done.
#
#   bash run-debt-p4.sh --plan         free, writes nothing: the steps, the container state, the waits and every check
#   bash run-debt-p4.sh                PAID: detaches (setsid nohup) and logs to /var/tmp/konductor-debt/P4/run.log
#   bash run-debt-p4.sh --foreground   the same in this terminal
#
# Steps, each once (a rerun resumes at the first not done):
#   wave1    run-plant-wave1.sh: counted plant wave 1 (35 tasks x 2 arms, 70 trials) inside the container, cap 45 credits. It
#            makes all its own checks (the container, its quiet-host check YES, the kiro-cli pin on host and container, the
#            plan is 70 trials and cap 45, a fresh out dir). This batch already holds the prompt-fix lock, so the wave takes a
#            lock of its own here ($DB/wave1.lock), and its spend ledger is this batch's ($DB/wave1-spend.tsv).
#   strands  strands-counted-trial.sh --cap-usd <the USD left, 1 at first>: one counted Strands trial (D-195). It stops unless
#            its three gates pass (user namespaces, load under 4, a quiet host). Its "cost USD" line is this batch's USD spend.
#   read     free: $DB/read.txt, the pointers a worker reads after: D-11 (the trial's costUsd against the bill) and D-128 (p7's
#            per-variant spread in the wave 1 report).
set -u -o pipefail

BATCH=P4
NEEDS="kiro aws"
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
. "$HERE/debt-batch/lib.sh"
WAVE1_SH=${WAVE1_SH:-$HERE/run-plant-wave1.sh}
STRANDS_SH=${STRANDS_SH:-$HERE/strands-counted-trial.sh}
W1_DOCKER=${W1_DOCKER:-docker}
W1_R=${W1_R:-/var/tmp/plant-counted-r2}
WAVE_WORST=15

# This batch spends through the wave's ledger (credits, column 2) and the Strands trial's cost lines (USD).
spent_of() {
  local f
  if [ "$1" = usd ]; then f=$DB/strands-usd; else f=$DB/wave1-spend.tsv; fi
  [ -s "$f" ] || { echo 0; return; }
  if [ "$1" = usd ]; then awk '{ s += $1 } END { printf "%g", s + 0 }' "$f"; else awk -F'\t' '{ s += $2 } END { printf "%g", s + 0 }' "$f"; fi
}

container_up() { "$W1_DOCKER" container inspect -f '{{.State.Running}}' konductor-quiet 2> /dev/null | grep -qx true; }

wave1() { W1_LOCK=$DB/wave1.lock W1_LEDGER=$DB/wave1-spend.tsv W1_DOCKER=$W1_DOCKER W1_R=$W1_R bash "$WAVE1_SH"; }

# strands: the trial; a run that reached its PAID line records its cost (the cap left when it printed none).
strands() {
  local out rc=0 cap cost
  cap=$(left_of usd)
  out=$(bash "$STRANDS_SH" --cap-usd "$cap" 2>&1) || rc=$?
  printf '%s\n' "$out"
  cost=$(printf '%s\n' "$out" | sed -n 's/.*cost USD \([0-9.]*\).*/\1/p' | tail -n 1)
  if printf '%s\n' "$out" | grep -q '^PAID:'; then echo "${cost:-$cap}" >> "$DB/strands-usd"; fi
  return "$rc"
}

read_step() {
  {
    echo "P4 results to read (free), $(date -u +%FT%TZ)"
    echo "D-11: compare the Strands trial's costUsd (USD $(spent_of usd), from $DB/strands.log) with the Bedrock bill for that hour"
    echo "D-128: p7's per-variant pass and fail spread in $W1_R/out-wave1-report/plant-report.md; keep 35 or retire near-duplicates (the row's rule)"
    grep -E 'p7' "$W1_R/out-wave1-report/plant-report.md" 2> /dev/null | head -40 || true
  } > "$DB/read.txt"
}

batch_plan() {
  echo "step wave1: counted plant wave 1 (70 trials) in the quiet-host container, cap 45 credits (run-plant-wave1.sh; worst $WAVE_WORST counted before it starts)"
  echo "step strands: one counted Strands trial, --cap-usd 1 (strands-counted-trial.sh; it stops unless user namespaces, load under 4 and a quiet host pass)"
  echo "step read (free): $DB/read.txt for D-11 (cost against the bill) and D-128 (p7 spread)"
  echo "forecast: about 30 credits and USD 0.003; worst case 45 credits and USD 1"
  if container_up; then
    echo "check: the quiet-host container konductor-quiet: running"
    echo "the wave's own free plan: bash $WAVE1_SH --plan"
  else
    echo "check: the quiet-host container konductor-quiet: NOT running (bash bench/ops/quiet-host/quiet-host.sh start, login, check; a paid start would stop)"
  fi
  echo "the Strands gates (free): KONDUCTOR_WS=<workspace> bash $STRANDS_SH --dry-run"
}

batch_run() {
  : "${KONDUCTOR_WS:?set KONDUCTOR_WS to the owner workspace (the launcher in <workspace>/scripts sets it)}"
  export KONDUCTOR_WS
  [ -e "$DB/steps/wave1.done" ] || { need_left credits "$WAVE_WORST" "the wave 1 call"; db_quiet; }
  db_step wave1 wave1
  [ -e "$DB/steps/strands.done" ] || need_left usd 0.01 "the Strands trial"
  db_step strands strands
  db_step read read_step
}

db_main "$@"
