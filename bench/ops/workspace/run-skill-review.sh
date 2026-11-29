#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
#
# run-skill-review.sh -- skill keep-or-prune stage 1, step A (PAID, owner approves the cap first): deepseek-3.2, the
# second model family, checks each task batch of the 5 signed pilot baselines (2 calls a skill, 10 in all). A task that
# fails the check is dropped and recorded; nothing is fixed. Each call counts 15 credits, so the cap is 150. The ledger is
# read before every call, and a call that would pass the cap is refused (cap/paidcall.js).
#
#   bash bench/ops/workspace/run-skill-review.sh --dry-run            # free: the calls and the worst case, no model
#   bash bench/ops/workspace/run-skill-review.sh --cap-credits 150    # PAID: the cap is a required, explicit number
#
# It calls only the pinned kiro-cli (bench/ops/lib.sh, SHA-256 checked), holds the heavy lock while it spends, and writes
# the reviewed drafts to $KP_REVIEW_WORK/reviewed, never into bench/cap/baseline-drafts or bench/cap/baselines, so the
# signed bytes stay as signed. A rerun resumes after the last finished call. Env: KP_REVIEW_WORK (default
# /var/tmp/konductor-skill-review), KP_HEAVY_LOCK (default /var/tmp/konductor-heavy.lock).
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=../lib.sh
. "$here/../lib.sh"
SKILLS=(adversarial-design-review design-quality-check doc-accuracy-analyzer threat-modeling verification)

main() {
  local dry=0 cap="" work lock repo skill rc=0
  local -a extra
  while [ $# -gt 0 ]; do
    case "$1" in
      --dry-run) dry=1 ;;
      --cap-credits) cap=${2:?--cap-credits needs a number}; shift ;;
      -h|--help) sed -n '2,14p' "$0"; return 0 ;;
      *) echo "unknown argument: $1" >&2; return 64 ;;
    esac
    shift
  done
  [ "$dry" = 1 ] && [ -z "$cap" ] && cap=150
  [[ "$cap" =~ ^[1-9][0-9]*$ ]] || { echo "a paid run needs --cap-credits N, the credits the owner approved" >&2; return 64; }
  repo=$(cd "$here/../../.." && pwd)
  work=${KP_REVIEW_WORK:-/var/tmp/konductor-skill-review}
  lock=${KP_HEAVY_LOCK:-/var/tmp/konductor-heavy.lock}
  kiro_pinned "$KIRO_PIN_BIN" "$KIRO_PIN_SHA"
  extra=(--cap "$cap" --ledger "$work/ledger.jsonl" --kiro-bin "$KIRO_PIN_BIN" --kiro-sha "$KIRO_PIN_SHA" --repo-root "$repo")
  if [ "$dry" = 1 ]; then extra+=(--dry-run); else
    mkdir -p -m 700 "$work"
    exec 9>"$lock"
    echo "waiting for the heavy lock $lock ..."
    flock -x 9
    echo "PAID: 10 deepseek-3.2 calls, cap $cap counted credits"
  fi
  for skill in "${SKILLS[@]}"; do
    node "$repo/bench/runner/bench.js" cap skill-author --skill "$skill" --from-source "$repo/bench/cap/skill-sources/$skill.json" \
      --review-only --work "$work/$skill" --out "$work/reviewed" "${extra[@]}" < /dev/null || rc=$?
  done
  [ "$dry" = 1 ] && echo "dry run done; the paid command is: bash $here/run-skill-review.sh --cap-credits $cap"
  echo "ledger: $work/ledger.jsonl; reviewed drafts: $work/reviewed"
  return "$rc"
}

main "$@"
