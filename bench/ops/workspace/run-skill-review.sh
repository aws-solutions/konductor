#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
#
# run-skill-review.sh -- skill keep-or-prune stage 1, step A (PAID, owner approves the cap first): a second model
# family checks each task batch of a set of skill baselines (1 call a batch, 2 a skill). A task that fails the check is
# dropped and recorded; nothing is fixed. Each call counts 15 credits. The ledger is read before every call, and a call
# that would pass the cap is refused (cap/paidcall.js). Sets:
#   pilot     the 5 signed pilot baselines, sources in bench/cap/skill-sources; deepseek-3.2; 10 calls, cap 150
#   michael9  the 9 skill-benchmark baselines whose 12 quotes all still match SKILL.md (re-freeze sources in bench/cap/skill-sources/refreeze,
#             made by cap skill-author --from-baseline); amazon-ergo, a calibrated family that wrote none of them (claude-sonnet-5-5 and one hand batch did); 18 calls, cap 270 (owner 12-06)
#   michael21 the 4 of Michael's 21 #485 baselines (D-428) whose rule quotes all still match SKILL.md, so a free `cap skill-author --from-baseline` made
#             their sources; amazon-ergo; 8 calls, cap 120. The other 17 have quotes gone from SKILL.md and need a paid rewrite before a source exists (not in this set yet)
#   group-g   the 2 signed skills main edited since (`adversarial-design-review`, `doc-accuracy-analyzer`), whose quotes still hold; refreeze sources; amazon-ergo; 4 calls, cap 60 (row 47)
# The next two have no source, so they run the full author path a skill (rules by glm-5, then 2 batches of write, review,
# fix, recheck by deepseek-3.2: 9 calls, 135 counted), writing drafts to $work/reviewed for a person to sign:
#   d-rewrite the 23 stale skills whose rule quotes are gone from SKILL.md (row 45); cap 3105
#   group-e   the 23 skills with no baseline (row 46); cap 3105
#   d475      the baselines whose tasks a Claude model wrote (row 71, D-475; bench/cap/d475.js lists them by part, 56 on 12-18),
#             d475-1 to d475-4 one part each; cap 2750 (250, 2100, 350, 50; one ledger, so the part caps add up: 250, 2350, 2700, 2750). --vote (author sets) adds the blind rule vote as row 46c: 58 calls a skill
#   --rewrite-gone (set d-rewrite only) the cheaper path for row 45: the skill's frozen baseline stays, and one glm-5 call rewrites only the rules
#             whose quote left SKILL.md, then amazon-ergo reviews each batch (cap/skillrewrite.js): 3 calls, 45 counted a skill, cap 1035; --reviewer may name luna instead
#
#   bash bench/ops/workspace/run-skill-review.sh [--set S] --dry-run          # free: the calls and the worst case
#   bash bench/ops/workspace/run-skill-review.sh [--set S] --cap-credits N    # PAID: the cap is a required number
#   ... --skill NAME [--redo BATCH]   one skill; --redo sets that batch's review reply aside (steps/superseded) and reviews it
#       again after its tasks were fixed in the source: 1 call, own ledger ledger-redo-NAME-BATCH.jsonl. --redo-batch SKILL:a|b
#       (author sets, repeatable): write a batch again that a finished run left under 5 tasks or the freeze check refuses
#   ... --against REF                 read the skill text from REF (a tag, branch or sha) instead of this checkout: the launcher makes a detached worktree at REF
#                                     under $TMPDIR, the review reads SKILL.md there, the drafts record REF's commit as their source, and the worktree is removed on exit. The task sources still come from this checkout. Default: this checkout
#
# It calls only the pinned kiro-cli (bench/ops/lib.sh, SHA-256 checked), holds the heavy lock while it spends, and writes
# the reviewed drafts to $KP_REVIEW_WORK/reviewed, never into bench/cap/baseline-drafts or bench/baselines, so the
# signed bytes stay as signed. A rerun resumes after the last finished call. --reviewer MODEL overrides the set's reviewer (the node side refuses a writer's family or an uncalibrated one). Env: KP_REVIEW_WORK (default
# /var/tmp/konductor-skill-review, plus -michael9 for that set), KP_HEAVY_LOCK (default /var/tmp/konductor-heavy.lock).
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=../lib.sh
. "$here/../lib.sh"
PILOT=(adversarial-design-review design-quality-check doc-accuracy-analyzer threat-modeling verification)
MICHAEL9=(adversarial-code-review-pass-integrity design-impact-review frontend-development kiro-requirements-generation
  pre-planning-analysis program-planning risk-management security-test-generation task-decomposition)
MICHAEL21=(adversarial-code-review-pass-schema agents-md-authoring architecture-advisor status-reporting)
GROUP_G=(adversarial-design-review doc-accuracy-analyzer)
D_REWRITE=(adversarial-code-review code-review design-doc-guidelines design-evaluation e2e-test-strategy frontend-review
  historical-issues-registry iam-policy-design infra-validation kiro-design-generation kiro-task-generation plan-review
  playwright-test-implementation policy-validation program-decision-docs requirements-extraction security-remediation
  sprint-planning test-coverage-analysis trade-off-evaluator user-story-writing design-quality-check verification)
GROUP_E=(app-discovery aws-service-validator claude-teams-behavior cmux-dispatch cost-estimation cypress-test-implementation
  decision-research delegation-protocol deliberation-panel docx-conversion dom-inspection external-research find-aws-skills
  k-aspect-review k-code-simplifier legacy-to-agentic-estimate mux-dispatch persistent-memory progress-tracking sdlc-navigator
  socratic-elicitation sop-state-management workspace-skills)

# against_worktree REPO REF: makes a detached worktree of REF under $TMPDIR and sets AGAINST_DIR to it. The EXIT trap
# removes it. A ref git cannot resolve fails with nothing left behind. (Not called in $(...): a trap set there would
# fire as soon as that subshell ended.)
AGAINST_DIR=""
against_worktree() {
  git -C "$1" rev-parse --verify --quiet "$2^{commit}" > /dev/null || { echo "--against $2: not a commit in $1" >&2; return 1; }
  AGAINST_DIR=$(mktemp -d "${TMPDIR:-/tmp}/skill-review-against.XXXXXX")
  trap 'git -C "$AGAINST_REPO" worktree remove --force "$AGAINST_DIR" > /dev/null 2>&1; rmdir "$AGAINST_DIR" 2> /dev/null || true' EXIT
  AGAINST_REPO=$1
  git -C "$1" worktree add --detach --quiet "$AGAINST_DIR" "$2" >&2 || { echo "--against $2: git worktree add failed" >&2; return 1; }
  # The run also reads bench/skill-evals (trigger queries), which a release tree does not have: link this checkout's.
  # shortcut: a ref that carries its own bench/ keeps it, so such a ref reads old queries; none of the release refs do.
  [ -e "$AGAINST_DIR/bench" ] || ln -s "$1/bench" "$AGAINST_DIR/bench"
}

main() {
  local dry=0 cap="" set=pilot reviewer="" only="" redo="" work lock repo skill src_dir default_cap rc=0 ledger
  local against="" root bjs calls_per=2 rewrite=0 rb redo_args="" vote=0 failed="" code
  local -a extra skills mode redo_batches=()
  while [ $# -gt 0 ]; do
    case "$1" in
      --dry-run) dry=1 ;;
      --cap-credits) cap=${2:?--cap-credits needs a number}; shift ;;
      --set) set=${2:?--set needs pilot, michael9 or michael21}; shift ;;
      --skill) only=${2:?--skill needs a skill name}; shift ;;
      --redo) redo=${2:?--redo needs a batch name}; shift ;;
      --redo-batch) redo_batches+=("${2:?--redo-batch needs SKILL:BATCH}"); redo_args+=" --redo-batch $2"; shift ;;
      --reviewer) reviewer=${2:?--reviewer needs a model id}; shift ;;
      --against) against=${2:?--against needs a git ref}; shift ;;
      --rewrite-gone) rewrite=1 ;;
      --vote) vote=1 ;;
      -h|--help) sed -n '3,/^set -euo/p' "$0" | sed '$d'; return 0 ;;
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
    group-g) skills=("${GROUP_G[@]}"); src_dir="$repo/bench/cap/skill-sources/refreeze"; default_cap=60
      reviewer=${reviewer:-amazon-ergo}; work=${KP_REVIEW_WORK:-/var/tmp/konductor-skill-review-group-g} ;;
    d-rewrite) skills=("${D_REWRITE[@]}"); src_dir=""; default_cap=3105; calls_per=9
      work=${KP_REVIEW_WORK:-/var/tmp/konductor-skill-author-d-rewrite} ;;
    group-e) skills=("${GROUP_E[@]}"); src_dir=""; default_cap=3105; calls_per=9
      work=${KP_REVIEW_WORK:-/var/tmp/konductor-skill-author-group-e} ;;
    d475|d475-[1-4]) mapfile -t skills < <(node "$repo/bench/cap/d475.js" "${set#d475}"); default_cap=${skills[0]}
      skills=("${skills[@]:1}"); src_dir=""; calls_per=9; work=${KP_REVIEW_WORK:-/var/tmp/konductor-skill-author-d475} ;;
    *) echo "unknown set: $set (pilot, michael9, michael21, group-g, d-rewrite, group-e, d475 or d475-1 to -4)" >&2; return 64 ;;
  esac
  if [ "$rewrite" = 1 ]; then
    [ "$set" = d-rewrite ] || { echo "--rewrite-gone applies to set d-rewrite only (the others have a source or no baseline)" >&2; return 64; }
    [ -z "$redo" ] || { echo "--rewrite-gone and --redo do not go together" >&2; return 64; }
    calls_per=3; default_cap=1035; reviewer=${reviewer:-amazon-ergo}; work=${KP_REVIEW_WORK:-/var/tmp/konductor-skill-rewrite-d-rewrite}
  elif [ -z "$src_dir" ] && [ -n "$redo$reviewer" ]; then
    echo "set $set runs the full author path: --redo and --reviewer do not apply" >&2; return 64
  fi
  [ "$vote" = 0 ] || { [ -z "$src_dir" ] && [ "$rewrite" = 0 ] && calls_per=58; } || { echo "--vote applies to the author sets (group-e, d-rewrite, d475) without --rewrite-gone" >&2; return 64; }
  if [ -n "$only" ]; then
    [[ " ${skills[*]} " == *" $only "* ]] || { echo "--skill $only is not in set $set" >&2; return 64; }
    skills=("$only")
    default_cap=$([ -n "$redo" ] && echo 15 || echo $((15 * calls_per)))
  fi
  [ -z "$redo" ] || [ -n "$only" ] || { echo "--redo needs --skill" >&2; return 64; }
  for rb in "${redo_batches[@]}"; do [[ -z "$src_dir" && "$rewrite" = 0 && "$rb" =~ ^([a-z0-9-]+):[ab]$ && " ${skills[*]} " == *" ${BASH_REMATCH[1]} "* ]] || { echo "--redo-batch $rb: give SKILL:a or SKILL:b for a skill of an author set (group-e, d-rewrite)" >&2; return 64; }; done
  [ "$dry" = 1 ] && [ -z "$cap" ] && cap=$default_cap
  [[ "$cap" =~ ^[1-9][0-9]*$ ]] || { echo "a paid run needs --cap-credits N, the credits the owner approved" >&2; return 64; }
  lock=${KP_HEAVY_LOCK:-/var/tmp/konductor-heavy.lock}
  kiro_pinned "$KIRO_PIN_BIN" "$KIRO_PIN_SHA"
  ledger=$work/ledger.jsonl; [ -z "$redo" ] || ledger=$work/ledger-redo-$only-$redo.jsonl
  bjs=${BENCH_JS:-$repo/bench/runner/bench.js}; root=$repo
  if [ -n "$against" ]; then
    against_worktree "$repo" "$against" || return 64
    root=$AGAINST_DIR
    echo "skills read from $against ($(git -C "$root" rev-parse HEAD)), in $root"
  fi
  extra=(--cap "$cap" --ledger "$ledger" --kiro-bin "$KIRO_PIN_BIN" --kiro-sha "$KIRO_PIN_SHA" --repo-root "$root")
  [ -z "$reviewer" ] || extra+=(--reviewer "$reviewer"); [ -z "$redo" ] || extra+=(--redo "$redo")
  if [ "$dry" = 1 ]; then extra+=(--dry-run); else
    (umask 077; mkdir -p "$work")
    exec 9>"$lock"
    echo "waiting for the heavy lock $lock ..."
    flock -x 9
    echo "PAID: set $set, up to $((calls_per * ${#skills[@]})) calls (a saved reply is read back, not called) by ${reviewer:-deepseek-3.2}, cap $cap counted credits"
  fi
  for skill in "${skills[@]}"; do
    mode=(--from-source "$src_dir/$skill.json" --review-only)
    [ -n "$src_dir" ] || mode=()
    [ "$rewrite" = 0 ] || mode=(--rewrite-gone "$repo/bench/baselines/$skill")
    for rb in "${redo_batches[@]}"; do [ "${rb%%:*}" != "$skill" ] || mode+=(--redo-batch "${rb##*:}"); done
    [ "$vote" = 0 ] || mode+=(--vote)
    node "$bjs" cap skill-author --skill "$skill" "${mode[@]}" \
      --work "$work/$skill" --out "$work/reviewed" "${extra[@]}" < /dev/null || { code=$?; rc=$code; failed+=" $skill (exit $code)"; }
  done
  [ "$dry" = 1 ] && echo "dry run done (up to $((calls_per * ${#skills[@]})) calls); the paid command is: bash $here/run-skill-review.sh --set $set$([ "$vote" = 0 ] || echo ' --vote')${only:+ --skill $only}${redo:+ --redo $redo}${redo_args}${against:+ --against $against}$([ "$rewrite" = 0 ] || echo ' --rewrite-gone') --cap-credits $cap"
  echo "ledger: $ledger; reviewed drafts: $work/reviewed"; [ -z "$failed" ] || echo "STOP (skill-author): failed:${failed}; exit 3 = a reply could not be read (a rerun asks it again), 2 = nothing written or a check failed, 9 = a seat outage"
  return "$rc"
}

main "$@"
