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
# Overrides (env): SIGN_CHECKOUT (agent default $KONDUCTOR_WS/worktrees/kp-blocks; skill default the tree this script
# is in), BASELINES (default
# /var/tmp/konductor-debt/KP/baselines-v2), AUTHOR_WORK (default /var/tmp/konductor-debt/KP/author/work), BENCH_JS (test).
#
# --kind skill (default agent): UNIT is a skill name with a reviewed draft folder in SKILL_DRAFTS (default
# /var/tmp/konductor-skill-review-michael9/reviewed: skill folders plus MANIFEST.json). Per skill, in order:
#   1. bench.js cap baseline-sign --from <staged folder> --skill U --by NAME --yes --from-label <commit>:bench/baselines/U
#      (pins the draft's bytes; the label, not the deleted staging path, goes into baseline-signoffs.json `from`)
#   2. bench.js cap baseline-freeze --from <staged folder> --skill U                 (copies it into bench/baselines/)
# The staged folder holds only that skill and its MANIFEST.json entries, so another skill's stale draft cannot fail
# the verifier. The skill text must match <CHECKOUT>/skills (the verifier checks it). Afterwards commit
# bench/baselines/<skill>/, bench/baselines/MANIFEST.json and bench/cap/baseline-signoffs.json from a branch checkout.
set -u -o pipefail

usage() { echo "usage: bash $0 [--kind agent|skill] --by NAME UNIT [UNIT...]" >&2; exit 64; }

BY=
KIND=agent
UNITS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --by) [ $# -ge 2 ] || usage; BY=$2; shift 2 ;;
    --kind) [ $# -ge 2 ] || usage; KIND=$2; shift 2 ;;
    -h|--help) sed -n '3,24p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) usage ;;
    *) UNITS+=("$1"); shift ;;
  esac
done
[ -n "$BY" ] && [ "${#UNITS[@]}" -gt 0 ] || usage
case "$KIND" in agent|skill) ;; *) usage ;; esac

: "${KONDUCTOR_WS:=}"
if [ "$KIND" = skill ]; then
  # A skill sign-off writes bench/baselines and the sign-off file, so it defaults to the tree this script runs from
  # (never to a worktree that may sit on an old commit, which lost a sign run on 2026-12-07).
  DEFAULT_CHECKOUT=$(cd "$(dirname "$0")/../../.." && pwd)
else
  DEFAULT_CHECKOUT=$KONDUCTOR_WS/worktrees/kp-blocks
fi
CHECKOUT=${SIGN_CHECKOUT:-$DEFAULT_CHECKOUT}
BASELINES=${BASELINES:-/var/tmp/konductor-debt/KP/baselines-v2}
AUTHOR_WORK=${AUTHOR_WORK:-/var/tmp/konductor-debt/KP/author/work}
SKILL_DRAFTS=${SKILL_DRAFTS:-/var/tmp/konductor-skill-review-michael9/reviewed}
BENCH_JS=${BENCH_JS:-$CHECKOUT/bench/runner/bench.js}
[ -f "$BENCH_JS" ] || { echo "STOP: no bench.js at $BENCH_JS (set SIGN_CHECKOUT or KONDUCTOR_WS)"; exit 1; }

# Skill mode: copy skill $1 and its manifest entries into the staged folder $2 (prints nothing; non-zero on failure).
stage_skill() {
  rm -rf "$2" && mkdir -p "$2" && cp -r "$SKILL_DRAFTS/$1" "$2/$1" || return 1
  node -e '
    const fs = require("fs"), path = require("path");
    const [src, dst, skill] = process.argv.slice(1);
    const m = JSON.parse(fs.readFileSync(path.join(src, "MANIFEST.json")));
    const mine = (k) => k.split("/")[0] === skill;
    const out = { ...m, files: Object.fromEntries(Object.entries(m.files).filter(([k]) => mine(k))) };
    if (m.sources) out.sources = Object.fromEntries(Object.entries(m.sources).filter(([k]) => k === skill));
    fs.writeFileSync(path.join(dst, "MANIFEST.json"), JSON.stringify(out, null, 2) + "\n");
  ' "$SKILL_DRAFTS" "$2" "$1"
}

if [ "$KIND" = skill ]; then
  for u in "${UNITS[@]}"; do
    case "$u" in *[!a-z0-9-]*|-*|'') echo "STOP: not a skill name: $u"; exit 64 ;; esac
    [ -f "$SKILL_DRAFTS/$u/rules.json" ] || { echo "STOP: no reviewed draft $SKILL_DRAFTS/$u/rules.json"; exit 1; }
  done
  STAGE=$(mktemp -d "${KIROCREW_SCRATCH:-${TMPDIR:-/tmp}}/sign-skill.XXXX") || exit 1
  trap 'rm -rf "$STAGE"' EXIT
  # The sign-off's `from` records this commit and the frozen folder: the staging folder above is deleted at exit.
  COMMIT=$(git -C "$CHECKOUT" rev-parse --short=12 HEAD 2>/dev/null) || COMMIT=unknown
  for u in "${UNITS[@]}"; do
    echo "== $u"
    stage_skill "$u" "$STAGE/$u" || { echo "STOP: staging $u failed"; exit 1; }
    node "$BENCH_JS" cap baseline-sign --from "$STAGE/$u" --skill "$u" --by "$BY" --yes --from-label "$COMMIT:bench/baselines/$u" --repo-root "$CHECKOUT" || { echo "STOP: sign-off of $u failed; later skills not signed"; exit 1; }
    node "$BENCH_JS" cap baseline-freeze --from "$STAGE/$u" --skill "$u" --repo-root "$CHECKOUT" || { echo "STOP: freeze of $u failed; it is signed but not frozen"; exit 1; }
  done
  echo "done: ${UNITS[*]}"
  echo "Next: commit bench/baselines/<skill>/, bench/baselines/MANIFEST.json and bench/cap/baseline-signoffs.json from a branch checkout."
  exit 0
fi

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
