#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
#
# post-restart-plant-check.sh -- the owner's free check right after a host restart, before the study chain restarts (D-95).
# It starts no agent and spends nothing:
#   1. `bench plant-host-check` on the signed plant-counted-r2 release: prints whether this host counts as quiet and,
#      if not, each failed check with its fix.
#   2. Only on a quiet host: `plant-wave.sh 0 --prepare-only` (all checks, a free `bench run --prepare-only`), then the
#      wave 0 cost (--plan) and the exact paid command for the first counted wave (wave 1), with its cap from --plan.
# It stops with a non-zero exit and a message on the first failure. Everything is also written to the log.
#
#   bash scripts/post-restart-plant-check.sh
#
# Defaults (env overrides, for tests and other hosts): PCHK_R (/var/tmp/plant-counted-r2), PCHK_SHA (the r2 manifest
# SHA-256, 7c32fd66...), PCHK_CS (<KONDUCTOR_WS>/plant-counted-set: the folder whose release/ r2 was cut from, byte for
# byte but the manifest), PCHK_KBIN (the pinned 3.7.0 build), PCHK_VENV (PLANT_VENV, BENCH_ARM_PYTHON, the arm venv,
# python3.12), PCHK_CHECKOUT (the repo this script sits in), PCHK_LOG, PCHK_BENCH_CMD, PCHK_WAVE.
set -euo pipefail

STOP_STDERR=1; . "$(dirname "${BASH_SOURCE[0]}")/../lib.sh"   # stop: "STOP: MSG" on stderr, exit 1

main() {
  local here checkout ws r sha cs kbin venv bench wave hc rc prep plan0 plan1 cap
  here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
  checkout=${PCHK_CHECKOUT:-$(git -C "$here" rev-parse --show-toplevel)}
  ws=${KONDUCTOR_WS:-}
  r=${PCHK_R:-/var/tmp/plant-counted-r2}
  sha=${PCHK_SHA:-7c32fd66b8a3fe8dc7ef159594205d9a44177df1d8b1a6ccf3b46bdb6fb9a360}
  cs=${PCHK_CS:-${ws:+$ws/plant-counted-set}}
  kbin=${PCHK_KBIN:-/var/tmp/k2x2/bin/kiro-cli-3.7.0/kiro-cli}
  venv=${PCHK_VENV:-${PLANT_VENV:-${BENCH_ARM_PYTHON:-${ws:+$ws/worktrees/konductor-arm/.venv/bin/python}}}}
  [ -n "$venv" ] || venv=$(command -v python3.12 || true)
  bench=${PCHK_BENCH_CMD:-node $checkout/bench/runner/bench.js}
  wave=${PCHK_WAVE:-$checkout/bench/scripts/plant-wave.sh}

  [ -f "$checkout/bench/runner/bench.js" ] || stop "no bench checkout at $checkout (set PCHK_CHECKOUT)"
  [ -f "$r/release.sha256" ] && [ -f "$r/release/manifest.json" ] || stop "no signed release in $r (it needs release/ and release.sha256)"
  case "$(cat "$r/release.sha256")" in "$sha"*) ;; *) stop "$r/release.sha256 is not the signed r2 manifest $sha" ;; esac
  [ -n "$cs" ] && [ -d "$cs/release/tasks" ] || stop "the counted-set folder is missing (set KONDUCTOR_WS or PCHK_CS; it must hold release/tasks)${cs:+; $cs has none}"
  [ -x "$kbin" ] || stop "the pinned kiro-cli $kbin is missing (set PCHK_KBIN)"
  [ -n "$venv" ] && [ -x "$venv" ] || stop "no python 3.12 with cedarpy found (set PCHK_VENV)"

  export TMPDIR=/tmp   # the out-dir gate compares /var/tmp with scratch; plant-wave.sh sets the same
  echo "post-restart plant check, $(date '+%F %T'): release $r, counted set $cs, checkout $checkout"
  echo "== 1. quiet-host check (bench plant-host-check) =="
  rc=0
  # shellcheck disable=SC2086  # $bench is a command line on purpose
  hc=$($bench plant-host-check --release "$r/release" --release-sha256 "$sha" --kiro-bin "$kbin" --plant-python "$venv" 2>&1) || rc=$?
  printf '%s\n' "$hc"
  if [ "$rc" != 0 ]; then
    echo "THIS HOST IS NOT QUIET. Failed checks:"
    printf '%s\n' "$hc" | grep -E '^(FAIL|SKIP)|^ +fix:' || true
    stop "plant-host-check exited $rc: do not start the counted wave here (D-95). Fix the checks above, then run this script again."
  fi
  echo "THIS HOST IS QUIET (every check passed; the runner repeats them at run time)."

  echo "== 2. wave 0 --prepare-only (free: no agent started) =="
  prep=$(PLANT_CS=$cs PLANT_R=$r PLANT_VENV=$venv "$wave" 0 --prepare-only 2>&1) || rc=$?
  printf '%s\n' "$prep"
  [ "${rc:-0}" = 0 ] || stop "wave 0 --prepare-only FAILED (exit $rc); the lines above say which check"
  printf '%s\n' "$prep" | grep 'NOT ready' | sed 's/^/WARNING: /' || true

  echo "== 3. what the waves cost (free --plan) =="
  plan0=$(PLANT_CS=$cs PLANT_R=$r "$wave" 0 --plan 2>&1) || stop "wave 0 --plan failed: $plan0"
  plan1=$(PLANT_CS=$cs PLANT_R=$r "$wave" 1 --plan 2>&1) || stop "wave 1 --plan failed: $plan1"
  printf 'wave 0 (dev box, NOT COUNTED): %s\n' "$(printf '%s\n' "$plan0" | grep '^wave 0 total')"
  cap=$(printf '%s\n' "$plan1" | sed -n 's/^wave 1 total:.*ceiling \([0-9.]*\) credits.*/\1/p')
  [ -n "$cap" ] || stop "the wave 1 plan printed no ceiling (no ceiling line in: $plan1)"
  echo "first counted wave (wave 1, p1 on the quiet host, cap $cap credits):"
  echo "  PLANT_CS=$cs PLANT_R=$r PLANT_VENV=$venv bash $wave 1"
  echo "  (kiro login must be ok first; the lines marked WARNING above say if it is not)"
  echo "OK: free checks passed. Nothing was spent."
}

LOG=${PCHK_LOG:-/var/tmp/post-restart-plant-check.log}
set +e
main "$@" 2>&1 | tee -a "$LOG"
exit "${PIPESTATUS[0]}"
