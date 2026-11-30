#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
#
# run-skill-keep-prune.sh -- skill keep-or-prune stage 1, step B (PAID, the owner approves each cap first). One skill at
# a time; every paid call is counted at 15 credits and the ledger is read before each call, so a call that could pass
# the cap is refused (cap/paidcall.js). It calls only the pinned kiro-cli (sha256 checked), judged by three families
# never the agent's own, on the signed frozen baselines. Saved replies are reused, so a rerun resumes and the skill
# stage after the controls pays only the skill's own calls.
#
#   bash run-skill-keep-prune.sh controls [--cap-credits N] [--plan]        # stage 1: the two controls, 240 calls, default cap 3600
#   bash run-skill-keep-prune.sh skill NAME [--cap-credits N] [--plan]      # stage 2: one skill, controls already paid, default cap 3600
#   bash run-skill-keep-prune.sh first [--cap-credits N] [--plan]           # both for adversarial-design-review, default cap 7200
#
# --plan is free: it prints the calls, the worst case counted, the typical real spend, the cap and whether it fits, and
# makes no call. A paid run stops at once while another bench step holds the lock OWN_LOCK.
# Env: KP_WORK (default /var/tmp/konductor-skill-kp), KP_RUN (run id, default skill-pilot-1), OWN_LOCK (default
# /var/tmp/konductor-prompt-fix.lock), BENCH_JS, KBIN and KBIN_PIN (default: the pin in bench/ops/lib.sh).
set -euo pipefail

main() {
  local here repo stage name="" cap="" plan=0 work run lock bjs kbin ksha default_cap ledger out left
  local -a flags
  here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
  # shellcheck source=../lib.sh
  . "$here/../lib.sh"
  repo=$(cd "$here/../../.." && pwd)
  work=${KP_WORK:-/var/tmp/konductor-skill-kp}
  run=${KP_RUN:-skill-pilot-1}
  lock=${OWN_LOCK:-/var/tmp/konductor-prompt-fix.lock}
  bjs=${BENCH_JS:-$repo/bench/runner/bench.js}
  kbin=${KBIN:-$KIRO_PIN_BIN}
  ksha=${KBIN_PIN:-$KIRO_PIN_SHA}
  out=$work/runs
  stage=${1:-}
  [ -n "$stage" ] || { sed -n 2,16p "$0"; return 64; }
  shift
  case "$stage" in
    controls) default_cap=3600 ;;
    skill) name=${1:-}; [ -n "$name" ] || { echo "skill needs a NAME" >&2; return 64; }; shift; default_cap=3600 ;;
    first) name=adversarial-design-review; default_cap=7200 ;;
    -h|--help) sed -n 2,16p "$0"; return 0 ;;
    *) echo "unknown stage: $stage (controls, skill NAME, first)" >&2; return 64 ;;
  esac
  [[ "${name:-x}" =~ ^[a-z0-9-]+$ ]] || { echo "bad skill name" >&2; return 64; }
  cap=$default_cap
  while [ $# -gt 0 ]; do
    case "$1" in
      --plan) plan=1 ;;
      --cap-credits) cap=${2:?--cap-credits needs a number}; shift ;;
      *) echo "unknown argument: $1" >&2; return 64 ;;
    esac
    shift
  done
  [[ "$cap" =~ ^[1-9][0-9]*$ ]] || { echo "--cap-credits takes a whole number of credits" >&2; return 64; }
  # The controls need a signed baseline to run on; any pilot skill serves, the first one is used.
  [ "$stage" = controls ] && name=adversarial-design-review
  ledger=$work/ledger-$stage-$name.jsonl
  [ "$stage" = first ] && ledger=$work/ledger-first.jsonl
  flags=(--skill "$name" --provider kiro --run "$run" --out "$out" --cap "$cap" --ledger "$ledger" --work "$work/scratch"
    --kiro-bin "$kbin" --kiro-sha "$ksha" --repo-root "$repo")

  if [ "$plan" = 1 ]; then
    print_plan "$stage" "$cap" "$bjs" "${flags[@]}"
    return 0
  fi
  kiro_pinned "$kbin" "$ksha"
  if [ "$stage" = skill ]; then
    left=$(controls_left "$bjs" "${flags[@]}")
    [ "$left" = 0 ] || stop "the controls are not all paid ($left calls left in run $run): run the controls stage first; nothing started"
  fi
  mkdir -p -m 700 "$work"
  exec 9>"$lock"
  flock -n 9 || stop "another bench step holds $lock; nothing started"
  say "PAID: stage $stage, skill $name, cap $cap counted credits (15 per call), run $run"
  case "$stage" in
    controls) node "$bjs" cap keep-prune "${flags[@]}" --controls-only < /dev/null ;;
    skill) node "$bjs" cap keep-prune "${flags[@]}" < /dev/null ;;
    first)
      node "$bjs" cap keep-prune "${flags[@]}" --controls-only < /dev/null
      node "$bjs" cap keep-prune "${flags[@]}" < /dev/null ;;
  esac
  say "ledger: $ledger; records: $out/$run/records"
}

# controls_left BENCH_JS FLAGS...: how many control calls (convention and ladder) the run folder has not saved yet.
controls_left() {
  local bjs=$1 n left=0
  shift
  for n in $(node "$bjs" cap keep-prune "$@" --dry-run | grep -E 'convention control|dose ladder' | grep -oE '[0-9]+ new' | cut -d' ' -f1); do left=$((left + n)); done
  echo "$left"
}

# print_plan STAGE CAP BENCH_JS FLAGS...: the free dry run(s), then the totals: calls, worst case, typical, cap.
print_plan() {
  local stage=$1 cap=$2 bjs=$3 text="" part calls=0 n worst typical
  shift 3
  # The skill's own plan after the controls is the dry run with the controls cached, so for `skill` the run folder decides.
  case "$stage" in
    controls) text=$(node "$bjs" cap keep-prune "$@" --dry-run --controls-only) ;;
    skill) text=$(node "$bjs" cap keep-prune "$@" --dry-run) ;;
    first) text=$(node "$bjs" cap keep-prune "$@" --dry-run) ;;
  esac
  printf '%s\n' "$text"
  for n in $(printf '%s\n' "$text" | grep -oE '[0-9]+ new' | cut -d' ' -f1); do calls=$((calls + n)); done
  worst=$((calls * 15))
  typical=$(awk -v c="$calls" 'BEGIN { printf "%d", c * 0.94 + 0.5 }')
  part=$([ "$worst" -le "$cap" ] && echo "fits" || echo "DOES NOT FIT: the run stops at the cap and the same command resumes with a larger one")
  if [ "$stage" = skill ] && [ "$(controls_left "$bjs" "$@")" != 0 ]; then
    echo "NOTE: the controls are not all paid yet, so these numbers include them; a paid skill stage stops until the controls stage has run"
  fi
  echo "PLAN stage $stage: $calls calls; worst case $worst counted credits at 15 per call; typical real spend about $typical credits (0.94 a call, B-029); cap $cap: $part"
}

main "$@"
