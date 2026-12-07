#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
#
# run-skill-review.sh -- skill keep-or-prune stage 1, step A (PAID, owner approves the cap first): a second model
# family checks each task batch of a set of skill baselines (1 call a batch, 2 a skill). A task that fails the check is
# dropped and recorded; nothing is fixed. Each call counts 15 credits. The ledger is read before every call, and a call
# that would pass the cap is refused (cap/paidcall.js). Sets:
#   pilot     the 5 signed pilot baselines, sources in bench/cap/skill-sources; deepseek-3.2; 10 calls, cap 150
#   michael9  the 9 skill-benchmark baselines whose 12 quotes all still match SKILL.md (re-freeze sources in
#             bench/cap/skill-sources/refreeze, made by cap skill-author --from-baseline); amazon-ergo, a calibrated
#             family that wrote none of them (claude-sonnet-5-5 and one hand batch did); 18 calls, cap 270 (owner 12-06)
#   michael21 the 4 of Michael's 21 #485 baselines (D-428) whose rule quotes all still match SKILL.md, so a free
#             `cap skill-author --from-baseline` made their sources; amazon-ergo; 8 calls, cap 120. The other 17 have
#             quotes gone from SKILL.md and need a paid rewrite before a source exists (not in this set yet)
#
#   bash bench/ops/workspace/run-skill-review.sh [--set S] --dry-run          # free: the calls and the worst case
#   bash bench/ops/workspace/run-skill-review.sh [--set S] --cap-credits N    # PAID: the cap is a required number
#   ... --skill NAME [--redo BATCH]   one skill of the set; --redo sets that batch's old reply aside (steps/superseded) and
#                                     reviews it again after its tasks were fixed in the source: 1 call, its own ledger
#                                     ledger-redo-NAME-BATCH.jsonl, so the cap counts only the new call
#
# It calls only the pinned kiro-cli (bench/ops/lib.sh, SHA-256 checked), holds the heavy lock while it spends, and writes
# the reviewed drafts to $KP_REVIEW_WORK/reviewed, never into bench/cap/baseline-drafts or bench/baselines, so the
# signed bytes stay as signed. A rerun resumes after the last finished call. --reviewer MODEL overrides the set's
# reviewer (the node side refuses a writer's family or an uncalibrated one). Env: KP_REVIEW_WORK (default
# /var/tmp/konductor-skill-review, plus -michael9 for that set), KP_HEAVY_LOCK (default /var/tmp/konductor-heavy.lock).
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=../lib.sh
. "$here/../lib.sh"
PILOT=(adversarial-design-review design-quality-check doc-accuracy-analyzer threat-modeling verification)
MICHAEL9=(adversarial-code-review-pass-integrity design-impact-review frontend-development kiro-requirements-generation
  pre-planning-analysis program-planning risk-management security-test-generation task-decomposition)
MICHAEL21=(adversarial-code-review-pass-schema agents-md-authoring architecture-advisor status-reporting)

main() {
  local dry=0 cap="" set=pilot reviewer="" only="" redo="" work lock repo skill src_dir default_cap rc=0 ledger
  local -a extra skills
  while [ $# -gt 0 ]; do
    case "$1" in
      --dry-run) dry=1 ;;
      --cap-credits) cap=${2:?--cap-credits needs a number}; shift ;;
      --set) set=${2:?--set needs pilot, michael9 or michael21}; shift ;;
      --skill) only=${2:?--skill needs a skill name}; shift ;;
      --redo) redo=${2:?--redo needs a batch name}; shift ;;
      --reviewer) reviewer=${2:?--reviewer needs a model id}; shift ;;
      -h|--help) sed -n '2,23p' "$0"; return 0 ;;
      *) echo "unknown argument: $1" >&2; return 64 ;;
    esac
    shift
  done
  repo=$(cd "$here/../../.." && pwd)
  case "$set" in
    pilot) skills=("${PILOT[@]}"); src_dir="$repo/bench/cap/skill-sources"; default_cap=150
      work=${KP_REVIEW_WORK:-/var/tmp/konductor-skill-review} ;;
    michael9) skills=("${MICHAEL9[@]}"); src_dir="$repo/bench/cap/skill-sources/refreeze"; default_cap=270
      reviewer=${reviewer:-amazon-ergo}; work=${KP_REVIEW_WORK:-/var/tmp/konductor-skill-review-michael9} ;;
    michael21) skills=("${MICHAEL21[@]}"); src_dir="$repo/bench/cap/skill-sources/refreeze"; default_cap=120
      reviewer=${reviewer:-amazon-ergo}; work=${KP_REVIEW_WORK:-/var/tmp/konductor-skill-review-michael21} ;;
    *) echo "unknown set: $set (pilot, michael9 or michael21)" >&2; return 64 ;;
  esac
  if [ -n "$only" ]; then
    [[ " ${skills[*]} " == *" $only "* ]] || { echo "--skill $only is not in set $set" >&2; return 64; }
    skills=("$only")
    default_cap=$([ -n "$redo" ] && echo 15 || echo 30)
  fi
  [ -z "$redo" ] || [ -n "$only" ] || { echo "--redo needs --skill" >&2; return 64; }
  [ "$dry" = 1 ] && [ -z "$cap" ] && cap=$default_cap
  [[ "$cap" =~ ^[1-9][0-9]*$ ]] || { echo "a paid run needs --cap-credits N, the credits the owner approved" >&2; return 64; }
  lock=${KP_HEAVY_LOCK:-/var/tmp/konductor-heavy.lock}
  kiro_pinned "$KIRO_PIN_BIN" "$KIRO_PIN_SHA"
  ledger=$work/ledger.jsonl
  [ -z "$redo" ] || { ledger=$work/ledger-redo-$only-$redo.jsonl; }
  extra=(--cap "$cap" --ledger "$ledger" --kiro-bin "$KIRO_PIN_BIN" --kiro-sha "$KIRO_PIN_SHA" --repo-root "$repo")
  [ -n "$reviewer" ] && extra+=(--reviewer "$reviewer")
  [ -z "$redo" ] || extra+=(--redo "$redo")
  if [ "$dry" = 1 ]; then extra+=(--dry-run); else
    mkdir -p -m 700 "$work"
    exec 9>"$lock"
    echo "waiting for the heavy lock $lock ..."
    flock -x 9
    echo "PAID: set $set, up to $((2 * ${#skills[@]})) calls (a saved reply is read back, not called) by ${reviewer:-deepseek-3.2}, cap $cap counted credits"
  fi
  for skill in "${skills[@]}"; do
    node "$repo/bench/runner/bench.js" cap skill-author --skill "$skill" --from-source "$src_dir/$skill.json" \
      --review-only --work "$work/$skill" --out "$work/reviewed" "${extra[@]}" < /dev/null || rc=$?
  done
  [ "$dry" = 1 ] && echo "dry run done; the paid command is: bash $here/run-skill-review.sh --set $set${only:+ --skill $only}${redo:+ --redo $redo} --cap-credits $cap"
  echo "ledger: $ledger; reviewed drafts: $work/reviewed"
  return "$rc"
}

main "$@"
