#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Writes the frozen baseline of the first keep-or-prune pilot unit, context:k-orchestrator-shared. PAID: run it only
# with the owner's approved cap.
#
#   bash bench/cap/pilot/author-baseline.sh --dry-run          # free: the steps, the worst case, the ledger
#   bash bench/cap/pilot/author-baseline.sh --cap 120          # paid: at most 8 calls, 120 credits at 15 per call
#   bash bench/cap/pilot/author-baseline.sh --kind sop --unit k-pre-cr-critique --cap 120   # another unit (default:
#                                                    # context k-orchestrator-shared; its briefs.json must exist)
#   bash bench/cap/pilot/author-baseline.sh --add-task t18 --from BASELINE --briefs BRIEFS --tree CHECKOUT --cap 15
#                                                    # paid: ONE call (the writer writes brief t18 into a copy of BASELINE, no
#                                                    # reviewer; KP_BASELINE_OUT sets the copy, default baseline-v4.json in the unit
#                                                    # folder); --tree is the checkout whose unit text BASELINE was frozen on
#   bash bench/cap/pilot/author-baseline.sh --kind sop --unit k-pre-cr-critique --sign-off "NAME"   # free: a person
#                                                    # who did not write the baseline signs it; run-pilot.sh needs it
#
# amazon-ergo writes the 16 tasks from the briefs (bench/cap/unit-baselines/context-k-orchestrator-shared/briefs.json),
# gpt-5.6-luna reviews them, a failed task gets one fix by amazon-ergo and one recheck, and a task that still fails is
# dropped and recorded, never fixed by hand. The ledger is read before every call, each held at a 15 credit reserve
# and settled at its real credits, and a call is refused when its reserve could pass the cap. A rerun resumes after the last finished
# step. On success it writes bench/cap/unit-baselines/context-k-orchestrator-shared/baseline.json for the owner to sign
# off; with drops it writes baseline.draft.json and exits 2.
# Env: KP_PILOT_WORK (work dir, outside the home folder; default /var/tmp/konductor-kp-pilot), KP_KIRO_BIN and
# KP_KIRO_SHA (default the bench/ops/lib.sh pin; a paid run stops on another sha256 or a bare name, D-312), KP_AUTH_DB
# (the sign-in database to copy), KP_BASELINE_OUT (where baseline.json goes), KP_PILOT_LOCK (one run at a time).
set -euo pipefail

main() {
  local here repo dry cap work sha bin authdb out lock kind unit signer stale="" add_task="" from="" briefs="" tree=""
  here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
  repo=$(cd "$here/../../.." && pwd)
  . "$here/pilot-unit.sh"
  dry=0
  cap=""
  signer=""
  kind=""
  unit=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --dry-run) dry=1 ;;
      --cap) cap=${2:?--cap needs a number}; shift ;;
      --kind) kind=${2:?--kind needs agent, sop or context}; shift ;;
      --unit) unit=${2:?--unit needs a unit name}; shift ;;
      --add-task) add_task=${2:?--add-task needs a brief id}; shift ;;
      --from) from=${2:?--from needs a baseline file}; shift ;;
      --briefs) briefs=${2:?--briefs needs a briefs file}; shift ;;
      --tree) tree=${2:?--tree needs a checkout directory}; shift ;;
      --sign-off) signer=${2:-}; [ -n "$signer" ] || { echo "--sign-off needs the name of the person signing" >&2; return 64; }; shift ;;
      -h|--help) sed -n '2,29p' "$0"; return 0 ;;
      *) echo "unknown argument: $1" >&2; return 64 ;;
    esac
    shift
  done
  pilot_unit_pick || return 64
  work=${KP_PILOT_WORK:-$(pilot_unit_work "$kind" "$unit")}
  . "$repo/bench/ops/lib.sh"   # the kiro-cli pin (D-312)
  bin=${KP_KIRO_BIN:-$KIRO_PIN_BIN}
  sha=${KP_KIRO_SHA:-$KIRO_PIN_SHA}
  authdb=${KP_AUTH_DB:-}
  out=${KP_BASELINE_OUT:-$repo/bench/cap/unit-baselines/$kind-$unit/baseline${add_task:+-v4}.json}
  lock=${KP_PILOT_LOCK:-/var/tmp/konductor-kp-pilot.lock}
  if [ -n "$signer" ]; then   # free: no call, no cap; a person who did not write the baseline signs it
    node "$repo/bench/runner/bench.js" cap unit-author --kind "$kind" --unit "$unit" --out "$out" --sign-off "$signer" --repo-root "$repo"
    return
  fi
  local -a cmd=(node "$repo/bench/runner/bench.js" cap unit-author --kind "$kind" --unit "$unit"
    --work "$work/author" --ledger "$work/author-ledger.jsonl" --out "$out" --kiro-bin "$bin" --kiro-sha "$sha" --repo-root "${tree:-$repo}")
  if [ -n "$add_task" ]; then   # D-422: one new task for an existing baseline, one call (the writer family, counted 15)
    [ -n "$from" ] && [ -n "$briefs" ] || { echo "--add-task needs --from BASELINE and --briefs FILE" >&2; return 64; }
    cmd+=(--add-task "$add_task" --from "$from" --briefs "$briefs")
  fi
  [ -n "$cap" ] && cmd+=(--cap "$cap")
  [ -n "$authdb" ] && cmd+=(--auth-db "$authdb")
  if [ "$dry" = 1 ]; then
    "${cmd[@]}" --dry-run
    return
  fi
  if [ -z "$cap" ]; then
    echo "a paid run needs --cap N: the credits the owner approved for writing the baseline" >&2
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
  done < <(find "$work/author" -mindepth 1 -maxdepth 1 -type d -name 'home-*' 2>/dev/null)
  "${cmd[@]}"
}

main "$@"
