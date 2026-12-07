#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# The owner's sign-off of agent baselines (keep-or-prune stage 2, DEBT D-172). Free: no model call, no network.
#   bash sign-agent-baselines.sh --by NAME UNIT [UNIT...]
# UNIT is an agent name, for example k-architect. Read each unit's baseline.json first: a person signs.
# Per unit, in order, it runs the three steps and stops on the first error (a unit already signed is refused by step 1):
#   1. bench.js cap unit-author --kind agent --unit U --sign-off NAME --out <BASELINES>/agent-U/baseline.json ...
#      (prints "signed off ...: N tasks, by NAME")
#   2. cp that file into <CHECKOUT>/bench/cap/unit-baselines/agent-U/baseline.json
#   3. bench.js cap unit-baselines --sign --kind agent --unit U --by NAME --yes
#      (prints "sign-off recorded in ...baseline-signoffs.json: agent:U ...")
# Afterwards commit the copied baseline.json files and bench/cap/baseline-signoffs.json from a branch checkout.
# Overrides (env): SIGN_CHECKOUT (default $KONDUCTOR_WS/worktrees/kp-blocks), BASELINES (default
# /var/tmp/konductor-debt/KP/baselines-v2), AUTHOR_WORK (default /var/tmp/konductor-debt/KP/author/work), BENCH_JS (test).
set -u -o pipefail

usage() { echo "usage: bash $0 --by NAME UNIT [UNIT...]" >&2; exit 64; }

BY=
UNITS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --by) [ $# -ge 2 ] || usage; BY=$2; shift 2 ;;
    -h|--help) sed -n '3,15p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) usage ;;
    *) UNITS+=("$1"); shift ;;
  esac
done
[ -n "$BY" ] && [ "${#UNITS[@]}" -gt 0 ] || usage

: "${KONDUCTOR_WS:=}"
CHECKOUT=${SIGN_CHECKOUT:-$KONDUCTOR_WS/worktrees/kp-blocks}
BASELINES=${BASELINES:-/var/tmp/konductor-debt/KP/baselines-v2}
AUTHOR_WORK=${AUTHOR_WORK:-/var/tmp/konductor-debt/KP/author/work}
BENCH_JS=${BENCH_JS:-$CHECKOUT/bench/runner/bench.js}
[ -f "$BENCH_JS" ] || { echo "STOP: no bench.js at $BENCH_JS (set SIGN_CHECKOUT or KONDUCTOR_WS)"; exit 1; }

for u in "${UNITS[@]}"; do
  case "$u" in *[!a-z0-9-]*|-*|'') echo "STOP: not an agent name: $u"; exit 64 ;; esac
  [ -f "$BASELINES/agent-$u/baseline.json" ] || { echo "STOP: $BASELINES/agent-$u/baseline.json does not exist"; exit 1; }
  [ -d "$CHECKOUT/bench/cap/unit-baselines/agent-$u" ] || { echo "STOP: $CHECKOUT/bench/cap/unit-baselines/agent-$u does not exist"; exit 1; }
done

for u in "${UNITS[@]}"; do
  echo "== $u"
  node "$BENCH_JS" cap unit-author --kind agent --unit "$u" --sign-off "$BY" --out "$BASELINES/agent-$u/baseline.json" --work "$AUTHOR_WORK/$u" --repo-root "$CHECKOUT" || { echo "STOP: sign-off of $u failed; later units not signed"; exit 1; }
  cp "$BASELINES/agent-$u/baseline.json" "$CHECKOUT/bench/cap/unit-baselines/agent-$u/baseline.json" || { echo "STOP: copy of $u failed"; exit 1; }
  node "$BENCH_JS" cap unit-baselines --sign --kind agent --unit "$u" --by "$BY" --yes --repo-root "$CHECKOUT" || { echo "STOP: pin of $u failed; its baseline.json is signed but not pinned"; exit 1; }
done
echo "done: ${UNITS[*]}"
echo "Next: commit bench/cap/unit-baselines/agent-*/baseline.json and bench/cap/baseline-signoffs.json from a branch checkout."
