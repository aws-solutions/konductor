#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Runs a keep-or-prune pilot (default: context:k-orchestrator-shared) at quick depth, keep arm (the file loaded) against
# drop arm (no file), judged by qwen3-coder-next, gpt-5.6-luna and grok-4.7 (three families, none the agent's). PAID:
# run it only with the owner's approved cap, after the baseline is written and signed off.
#
#   bash bench/cap/pilot/run-pilot.sh --kind sop --unit k-pre-cr-critique --cap 230   # another unit (default: context
#                                                           # k-orchestrator-shared); its baseline must be signed off by a person
#   bash bench/cap/pilot/run-pilot.sh --dry-run             # free: the calls, the worst case, the ledger, any blocker
#   bash bench/cap/pilot/run-pilot.sh --cap 8760            # paid: 552 calls, at most 8,280 counted at 15 per call
#                                                           # (about 305 real); stops at the cap, the same command resumes
#
# Every call is a one-turn kiro-cli call with no tools, held at a 15 credit reserve and settled at its real credits; the ledger
# is read before each one and a call whose reserve could pass the cap is refused. The run stops before its first call when the
# unit has no fresh baseline or the panel is short of three families. Answers, checklists and judgments are saved
# under the run folder, so rerunning after a stop (or with a larger cap) makes only the missing calls.
# Env: KP_PILOT_WORK (work dir, outside the home folder; default /var/tmp/konductor-kp-pilot, or
# /var/tmp/konductor-kp-<kind>-<unit> for another unit), KP_PILOT_RUN (run id, default kp-pilot-1, or kp-<kind>-<unit>-1), KP_PILOT_MODEL (the agent, default claude-sonnet-5.5), KP_BASELINES (the unit baselines dir,
# default bench/cap/unit-baselines; the baseline must be signed off), KP_PILOT_LEDGER (default <work>/run-ledger.jsonl),
# KP_CONTROLS_ONLY (any value: run the two controls only), KP_ROLE_LINE (any value: both arms of each unit task start
# with the role line, FW-36), KP_KIRO_BIN and KP_KIRO_SHA (the bench/ops/lib.sh pin; D-312), KP_AUTH_DB, KP_PILOT_LOCK,
# KP_UNIT_TREE (the checkout whose unit text the baseline was frozen on, passed as --repo-root; default this checkout),
# KP_BENCH_JS (tests: another bench.js).
#
# --trim (D-420): the stage 4 trim run. It lists the unit's pieces of 500 bytes or more (`cap units --sections --json` on
# KP_UNIT_TREE) and runs `cap unit-stage --drop-piece ID` for each, in order, under the same run id, ledger and --cap, so
# the controls and the drop arm are paid once and only each trim arm is new; it stops at the first piece that fails.
#   bash bench/cap/pilot/run-pilot.sh --kind context --unit k-orchestrator-shared --trim --cap 7200 [--dry-run]
set -euo pipefail

main() {
  local here repo dry cap work sha run model bin authdb lock baselines ledger only role kind unit stale="" trim=0 tree benchjs pieces p
  here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
  . "$here/pilot-unit.sh"
  baselines=${KP_BASELINES:-}
  ledger=${KP_PILOT_LEDGER:-}
  only=${KP_CONTROLS_ONLY:-}
  role=${KP_ROLE_LINE:-}
  repo=$(cd "$here/../../.." && pwd)
  dry=0
  cap=""
  kind=""
  unit=""
  model=${KP_PILOT_MODEL:-claude-sonnet-5.5}
  . "$repo/bench/ops/lib.sh"   # the kiro-cli pin (D-312)
  bin=${KP_KIRO_BIN:-$KIRO_PIN_BIN}
  sha=${KP_KIRO_SHA:-$KIRO_PIN_SHA}
  authdb=${KP_AUTH_DB:-}
  lock=${KP_PILOT_LOCK:-/var/tmp/konductor-kp-pilot.lock}
  while [ $# -gt 0 ]; do
    case "$1" in
      --dry-run) dry=1 ;;
      --cap) cap=${2:?--cap needs a number}; shift ;;
      --kind) kind=${2:?--kind needs agent, sop or context}; shift ;;
      --unit) unit=${2:?--unit needs a unit name}; shift ;;
      --trim) trim=1 ;;
      -h|--help) sed -n '2,24p' "$0"; return 0 ;;
      *) echo "unknown argument: $1" >&2; return 64 ;;
    esac
    shift
  done
  pilot_unit_pick || return 64
  work=${KP_PILOT_WORK:-$(pilot_unit_work "$kind" "$unit")}
  run=${KP_PILOT_RUN:-$(pilot_unit_run "$kind" "$unit")}
  tree=${KP_UNIT_TREE:-$repo}
  benchjs=${KP_BENCH_JS:-$repo/bench/runner/bench.js}
  local -a cmd=(node "$benchjs" cap unit-stage --kind "$kind" --unit "$unit"
    --provider kiro --run "$run" --depth quick --model "$model" --judges "qwen3-coder-next,gpt-5.6-luna,grok-4.7"
    --ledger "${ledger:-$work/run-ledger.jsonl}" --work "$work/scratch" --out "$work/runs" --kiro-bin "$bin" --kiro-sha "$sha" --repo-root "$tree")
  [ -n "$baselines" ] && cmd+=(--baselines "$baselines")
  [ -n "$only" ] && cmd+=(--controls-only)
  [ -n "$role" ] && cmd+=(--role-line)
  [ -n "$cap" ] && cmd+=(--cap "$cap")
  [ -n "$authdb" ] && cmd+=(--auth-db "$authdb")
  pieces=""
  if [ "$trim" = 1 ]; then
    pieces=$(node "$benchjs" cap units --kind "$kind" --sections --json --repo-root "$tree" | node -e '
      let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
        const u = JSON.parse(s).flatMap((k) => k.units).find((x) => x.name === process.argv[1]);
        console.log(((u && u.trim) || []).filter((p) => p.bytes >= 500).map((p) => p.id).join(" "));
      });' "$unit") || return 1
    [ -n "$pieces" ] || { echo "$kind:$unit has no trim piece of 500 bytes or more in $tree" >&2; return 1; }
    echo "trim pieces of $kind:$unit (500 bytes or more): ${pieces// /, }"
  fi
  if [ "$dry" = 1 ]; then
    if [ "$trim" = 1 ]; then for p in $pieces; do echo "--- trim arm without $p"; "${cmd[@]}" --drop-piece "$p" --dry-run || return; done; return 0; fi
    "${cmd[@]}" --dry-run
    return
  fi
  if [ -z "$cap" ]; then
    echo "a paid run needs --cap N: the credits the owner approved for the pilot run" >&2
    return 64
  fi
  kiro_pinned "$bin" "$sha"   # stops on another build or a bare name, before any call
  mkdir -p "$(dirname "$lock")"
  exec 9>"$lock"
  flock -x 9
  # Under the lock no call of ours is running, so any scratch HOME left here is from a killed run (SIGKILL skips the
  # cleanup) and still holds a copy of the sign-in database: remove it before the first call.
  while IFS= read -r stale; do
    chmod -R u+rwX "$stale" && find "$stale" -depth -delete && echo "removed a stale scratch HOME (sign-in copy) from a killed run: $stale"
  done < <(find "$work/scratch" -mindepth 1 -maxdepth 1 -type d -name 'home-*' 2>/dev/null)
  if [ "$trim" = 1 ]; then
    for p in $pieces; do
      echo "--- trim arm without $p (PAID)"
      "${cmd[@]}" --drop-piece "$p" || { echo "trim piece $p failed; later pieces do not start (the same command resumes)" >&2; return 1; }
    done
    return 0
  fi
  "${cmd[@]}"
}

main "$@"
