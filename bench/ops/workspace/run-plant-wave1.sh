#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
#
# run-plant-wave1.sh -- the owner's one command for counted plant wave 1 (35 tasks x 2 arms = 70 trials, cap 45
# credits) on plant-counted-r2, inside the quiet-host container konductor-quiet (D-95). Run it from the owner's own
# terminal; an agent never runs the paid step.
#
#   bash run-plant-wave1.sh --plan   # free: the trials, the cap and the forecast from the wave's own plan; spends nothing
#   bash run-plant-wave1.sh          # paid: the checks below, then plant-wave.sh 1 inside the container
#
# Before any paid call it stops (STOP: reason, nothing started) unless all of these hold:
#   - no other bench step holds the lock W1_LOCK (default /var/tmp/konductor-prompt-fix.lock); the paid run holds it
#   - the container runs and its own quiet-host check ends "counted plant run here: YES"
#   - the kiro-cli on the host and the one mounted in the container both have the pinned 3.7.0 sha256 (never PATH)
#   - the plan is wave 1 with 70 trials and the cap 45, and the out dir does not exist yet
#   - spend so far (ledger W1_LEDGER) plus 15 credits, the worst case counted for one paid call, stays within 45
# The runner then holds the cap itself (--budget-credits 45, --run-credit-limit 2). The credits it reports are added to
# the ledger; with no total, a wave that stopped before its first agent call (its out dir holds only bench's start files)
# counts 0 and its out dir is moved aside on the next start, any other counts the full cap. Results go to W1_R/out-wave1 and its .log (default /var/tmp/plant-counted-r2): outside the repo.
#
# Env (tests and other hosts): W1_DOCKER, W1_LOCK, W1_LEDGER, W1_R, W1_QH (the quiet-host.sh to call), W1_KIRO_BIN,
# W1_KIRO_SHA, W1_CAP, W1_TRIALS, W1_CALL_WORST (credits counted per paid call, default 15).
set -euo pipefail

. "$(dirname "${BASH_SOURCE[0]}")/../lib.sh"

main() {
  # Every variable is bound here, at the top, so the paid path never meets an unbound one under set -u.
  local here docker lock ledger r qh kbin ksha cap trials worst name plan_only plan out log so_far rc credits want_sha have_sha hc note aside
  here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
  docker=${W1_DOCKER:-docker}
  lock=${W1_LOCK:-/var/tmp/konductor-prompt-fix.lock}
  ledger=${W1_LEDGER:-/var/tmp/plant-wave1-spend.tsv}
  r=${W1_R:-/var/tmp/plant-counted-r2}
  qh=${W1_QH:-$here/../quiet-host/quiet-host.sh}
  kbin=${W1_KIRO_BIN:-$KIRO_PIN_BIN}
  ksha=${W1_KIRO_SHA:-$KIRO_PIN_SHA}
  cap=${W1_CAP:-45}
  trials=${W1_TRIALS:-70}
  worst=${W1_CALL_WORST:-15}
  name=konductor-quiet
  plan_only=0; plan=""; out=""; log=""; so_far=0; rc=0; credits=""; want_sha=""; have_sha=""; hc=""; note=""; aside=""

  case "${1:-}" in
    --plan) plan_only=1 ;;
    "") ;;
    *) echo "usage: $0 [--plan]" >&2; exit 64 ;;
  esac

  "$docker" container inspect -f '{{.State.Running}}' "$name" 2>/dev/null | grep -qx true \
    || stop "the container $name is not running: bash quiet-host.sh start (see bench/ops/quiet-host/README.md); nothing started"

  # A removed host checkout leaves the bind mount empty inside (2026-12-03 15:24): say so, and how to renew the container.
  "$docker" exec "$name" test -f /work/konductor/bench/scripts/plant-wave.sh \
    || stop "the container's /work/konductor has no bench/scripts/plant-wave.sh: its host checkout was removed or moved; recreate it, then bash quiet-host.sh renew; nothing started"
  "$docker" exec "$name" cat /work/konductor/bench/scripts/plant-wave.sh | cmp -s - "$here/../../scripts/plant-wave.sh" \
    || stop "the container's /work/konductor/bench/scripts/plant-wave.sh differs from the batch pin's ($here/../../scripts/plant-wave.sh): mount a checkout with the same file, then bash quiet-host.sh renew; nothing started"
  plan=$("$docker" exec "$name" bash /work/konductor/bench/scripts/plant-wave.sh 1 --plan 2>&1) \
    || stop "wave 1 --plan failed inside $name: $plan"
  printf '%s\n' "$plan" | grep -E '^(part|wave 1 total)'
  printf '%s\n' "$plan" | grep -q "^wave 1 total: $trials trials, ceiling $cap credits" \
    || stop "the wave 1 plan is not $trials trials with cap $cap credits (see the lines above); nothing started"
  so_far=$(spent_so_far "$ledger")
  say "spend so far $so_far of $cap credits (ledger $ledger); a paid call counts $worst"
  if [ "$plan_only" = 1 ]; then
    say "--plan: nothing was spent. The paid command: bash $here/$(basename "${BASH_SOURCE[0]}")"
    return 0
  fi

  # --- every free check, before any credit ---
  exec 9>>"$lock"
  flock -n 9 || stop "another bench step holds $lock: wait for it to end, then run this again; nothing started"
  kiro_pinned "$kbin" "$ksha"
  have_sha=$("$docker" exec "$name" sha256sum /opt/kiro-cli/kiro-cli | cut -d' ' -f1)
  [ "$have_sha" = "$ksha" ] || stop "the kiro-cli mounted in $name has sha256 $have_sha, not the pin $ksha; nothing started"
  want_sha=$(cat "$r/release.sha256")
  say "release $r: manifest sha256 $want_sha"
  hc=$(QH_DOCKER=$docker bash "$qh" check 2>&1) || true
  printf '%s\n' "$hc" | tail -n 5
  printf '%s\n' "$hc" | grep -q 'counted plant run here: YES' || stop "the quiet-host check in $name did not end YES; nothing started"
  out="$r/out-wave1"; log="$out.log"
  # An out dir from a wave that stopped before any agent call holds no result: keep it, moved aside, and run.
  if [ -e "$out" ] && no_agent_call "$out"; then
    aside="$out.no-call-$(date -u +%Y%m%dT%H%M%SZ)"
    mv "$out" "$aside"; [ ! -e "$log" ] || mv "$log" "$aside.log"
    say "$out held no agent call (only bench's start files): moved aside to $aside"
  fi
  [ ! -e "$out" ] || stop "$out exists: move it aside (mv $out $out.old), then run again; nothing started"
  awk -v s="$so_far" -v w="$worst" -v c="$cap" 'BEGIN{exit !(s + w <= c)}' \
    || stop "spend so far $so_far plus $worst for this call passes the cap $cap; nothing started"

  # D-369: the call's worst case is held in the ledger before it starts; the settle row after it replaces the hold, and a run
  # that is killed in between keeps its hold counted.
  held=$(LEDGER_COL=2 ledger_reserve "$ledger" wave1 wave1 "$worst" "$cap" 2>&1) || stop "$held; nothing started"

  # --- the paid call ---
  say "paid run starts now: wave 1, $trials trials, cap $cap credits, in $name. Log: $log"
  set +e
  "$docker" exec "$name" bash /work/konductor/bench/scripts/plant-wave.sh 1 2>&1 | tee "$log"
  rc=${PIPESTATUS[0]}
  set -e
  credits=$(node -e 'try{process.stdout.write(String(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).totalCredits))}catch(e){}' "$out/summary.json")
  note=""
  if [ -z "$credits" ] && [ "$rc" != 0 ] && no_agent_call "$out"; then
    credits=0; note=", no agent call"
    say "wave 1 stopped before its first agent call ($out holds only bench's start files: no run folder, stream or credit ledger): the ledger counts 0"
  elif [ -z "$credits" ]; then credits=$cap; say "no credit total in $out/summary.json: the ledger counts the full cap $cap"; fi
  LEDGER_COL=2 ledger_settle "$ledger" wave1 wave1 "$credits" "$worst" "exit $rc$note"
  awk -v c="$credits" -v cap="$cap" 'BEGIN{exit !(c > cap)}' && say "WARNING: spend $credits is over the cap $cap"
  say "wave 1 exit $rc; credits $credits of $cap; results $out; log $log"
  say "paste back: $out-report/plant-report.md, the credits line, the last 40 lines of $log, $out/run-config.json"
  return "$rc"
}

# no_agent_call OUT: true when the bench out dir OUT exists and holds nothing but the two files bench writes at its start
# (.bench-owner.json, runner.log), so no trial was launched: a launched run makes its arm folder, its stream and the
# credit ledger. Anything else in OUT, or no OUT, is false, and the full cap is counted.
no_agent_call() {
  [ -d "$1" ] && [ -f "$1/runner.log" ] || return 1
  [ -z "$(find "$1" -mindepth 1 ! -name .bench-owner.json ! -name runner.log -print -quit)" ] || return 1
  [ -z "$(find "$1" -mindepth 1 -type d -print -quit)" ]
}

# spent_so_far LEDGER: the sum of column 2 (credits) of the ledger; 0 when it does not exist.
spent_so_far() {
  [ -f "$1" ] || { echo 0; return 0; }
  awk -F'\t' '{s += $2} END {printf "%.2f", s}' "$1"
}

main "$@"
