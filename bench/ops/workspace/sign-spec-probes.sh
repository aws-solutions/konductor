#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# The owner's sign-off of the spec probe sets (bench/packs/konductor/spec-probes, DEBT D-325). Free: no model call, no network.
#   bash bench/ops/workspace/sign-spec-probes.sh [--by NAME]
# It runs the fairness gate once (bench.js spec-probe-check --json), then for each set prints the task, the number of
# probes, each probe's rule in one line, the answer sets it passed and failed on, the reference gaps and warnings, and asks
# "sign this set? [y/N]". Only y (or yes) signs, by running bench.js spec-probe-sign --task ID --by NAME (NAME from --by,
# else $USER); anything else, and end of input, is no. A set whose gate fails is shown and never offered. At the end it
# runs node bench/scenarios/content-lock.js --write once (when at least one set was signed) and lists which sets are signed.
# A person signs: run it in your own terminal and read each set before you answer. Test overrides: BENCH_JS, CONTENT_LOCK_JS.
# Mode `baselines` (see the block below and sign_baselines) is the owner's sign-off of agent and skill baselines (D-172).
set -u -o pipefail

# BASELINES-MODE-DOC-START
# The owner's sign-off of agent baselines (keep-or-prune stage 2, DEBT D-172). Free: no model call, no network.
#   bash sign-spec-probes.sh baselines --by NAME UNIT [UNIT...]
# UNIT is an agent name, for example k-architect. Read each unit's baseline.json first: a person signs. Per unit, in
# order, it runs three steps and stops on the first error (a unit already signed is refused by step 1):
#   1. bench.js cap unit-author --kind agent --unit U --sign-off NAME --out <BASELINES>/agent-U/baseline.json ...
#   2. cp that file into <CHECKOUT>/bench/cap/unit-baselines/agent-U/baseline.json
#   3. bench.js cap unit-baselines --sign --kind agent --unit U --by NAME --yes (records it in baseline-signoffs.json)
# Overrides (env): SIGN_CHECKOUT (agent default $KONDUCTOR_WS/worktrees/kp-blocks; skill default the tree this script is
# in), BASELINES (default /var/tmp/konductor-debt/KP/baselines-v2), AUTHOR_WORK (/var/tmp/konductor-debt/KP/author/work).
# --kind skill: UNIT is a skill with a reviewed draft in SKILL_DRAFTS (default /var/tmp/konductor-skill-review-michael9/
# reviewed). Per skill, in order: bench.js cap baseline-sign --from <staged folder> --skill U --by NAME --yes --from-label
# <commit>:bench/baselines/U (pins the draft's bytes), then bench.js cap baseline-freeze --from <staged folder> --skill U.
# The staged folder holds only that skill and its MANIFEST.json entries, so another skill's stale draft cannot fail
# the verifier. The skill text must match <CHECKOUT>/skills (the verifier checks it). --set d475 (rows 71, 71b): the
# drafts in /var/tmp/konductor-skill-author-d475/reviewed, every skill bench/cap/d475.js lists when no UNIT is given,
# and each freeze records its vote.json. --dry-run: read each, sign none. Then commit bench/baselines and bench/cap.
# BASELINES-MODE-DOC-END

# baselines_stage_skill SKILL DEST: copy skill SKILL and its manifest entries into the staged folder DEST (prints nothing;
# non-zero on failure). Reads SKILL_DRAFTS.
baselines_stage_skill() {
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

# sign_baselines ARGS: the `baselines` mode, described in the block above. Exits the script on any error.
sign_baselines() {
  local by="" kind=agent units=() default_checkout u stage commit set="" dry=0 vote_dir="" vote
  usage() { echo "usage: bash $0 baselines [--kind agent|skill [--set d475] [--dry-run]] --by NAME [UNIT...]" >&2; exit 64; }
  while [ $# -gt 0 ]; do
    case "$1" in
      --by) [ $# -ge 2 ] || usage; by=$2; shift 2 ;;
      --kind) [ $# -ge 2 ] || usage; kind=$2; shift 2 ;;
      --set) [ $# -ge 2 ] && [ "$2" = d475 ] || usage; set=$2; kind=skill; shift 2 ;; --dry-run) dry=1; shift ;;
      -h|--help) sed -n '/^# BASELINES-MODE-DOC-START/,/^# BASELINES-MODE-DOC-END/p' "$0" | sed '1d;$d' | sed 's/^# \{0,1\}//'; exit 0 ;;
      -*) usage ;;
      *) units+=("$1"); shift ;;
    esac
  done
  [ -n "$by" ] && { [ "${#units[@]}" -gt 0 ] || [ -n "$set" ]; } || usage; [ "$dry" = 0 ] || [ "$kind" = skill ] || usage
  case "$kind" in agent|skill) ;; *) usage ;; esac

  : "${KONDUCTOR_WS:=}"
  if [ "$kind" = skill ]; then
    # A skill sign-off writes bench/baselines and the sign-off file, so it defaults to the tree this script runs from
    # (never to a worktree that may sit on an old commit, which lost a sign run on 2026-12-07).
    default_checkout=$(cd "$(dirname "$0")/../../.." && pwd)
  else
    default_checkout=$KONDUCTOR_WS/worktrees/kp-blocks
  fi
  CHECKOUT=${SIGN_CHECKOUT:-$default_checkout}
  BASELINES=${BASELINES:-/var/tmp/konductor-debt/KP/baselines-v2}
  local author_work=${AUTHOR_WORK:-/var/tmp/konductor-debt/KP/author/work}
  [ "$set" != d475 ] || { SKILL_DRAFTS=${SKILL_DRAFTS:-/var/tmp/konductor-skill-author-d475/reviewed}; vote_dir=$(dirname "$SKILL_DRAFTS"); }
  SKILL_DRAFTS=${SKILL_DRAFTS:-/var/tmp/konductor-skill-review-michael9/reviewed}
  local bench_js=${BENCH_JS:-$CHECKOUT/bench/runner/bench.js}
  [ -f "$bench_js" ] || { echo "STOP: no bench.js at $bench_js (set SIGN_CHECKOUT or KONDUCTOR_WS)"; exit 1; }
  [ "${#units[@]}" -gt 0 ] || mapfile -t units < <(node "$CHECKOUT/bench/cap/d475.js" | tail -n +2)

  if [ "$kind" = skill ]; then
    for u in "${units[@]}"; do
      case "$u" in *[!a-z0-9-]*|-*|'') echo "STOP: not a skill name: $u"; exit 64 ;; esac
      [ -f "$SKILL_DRAFTS/$u/rules.json" ] || { echo "STOP: no reviewed draft $SKILL_DRAFTS/$u/rules.json"; exit 1; }
    done
    stage=$(mktemp -d "${KIROCREW_SCRATCH:-${TMPDIR:-/tmp}}/sign-skill.XXXX") || exit 1
    trap 'rm -rf "$stage"' EXIT
    # The sign-off's `from` records this commit and the frozen folder: the staging folder above is deleted at exit.
    commit=$(git -C "$CHECKOUT" rev-parse --short=12 HEAD 2>/dev/null) || commit=unknown
    for u in "${units[@]}"; do
      echo "== $u"
      baselines_stage_skill "$u" "$stage/$u" || { echo "STOP: staging $u failed"; exit 1; }
      [ "$dry" = 0 ] || { node "$bench_js" cap baseline-sign --from "$stage/$u" --skill "$u" --by "$by" --from-label "$commit:bench/baselines/$u" --repo-root "$CHECKOUT" || { echo "STOP: reading $u failed"; exit 1; }; continue; }
      node "$bench_js" cap baseline-sign --from "$stage/$u" --skill "$u" --by "$by" --yes --from-label "$commit:bench/baselines/$u" --repo-root "$CHECKOUT" || { echo "STOP: sign-off of $u failed; later skills not signed"; exit 1; }
      vote=(); [ -z "$vote_dir" ] || [ ! -f "$vote_dir/$u/vote.json" ] || vote=(--vote-file "$vote_dir/$u/vote.json")
      node "$bench_js" cap baseline-freeze --from "$stage/$u" --skill "$u" "${vote[@]}" --repo-root "$CHECKOUT" || { echo "STOP: freeze of $u failed; it is signed but not frozen"; exit 1; }
    done
    [ "$dry" = 0 ] || { echo "dry run: ${#units[@]} skill(s) staged and read; nothing signed or frozen"; exit 0; }
    echo "done: ${units[*]}"
    echo "Next: commit bench/baselines/<skill>/, bench/baselines/MANIFEST.json and bench/cap/baseline-signoffs.json from a branch checkout."
    exit 0
  fi

  for u in "${units[@]}"; do
    case "$u" in *[!a-z0-9-]*|-*|'') echo "STOP: not an agent name: $u"; exit 64 ;; esac
    [ -f "$BASELINES/agent-$u/baseline.json" ] || { echo "STOP: $BASELINES/agent-$u/baseline.json does not exist"; exit 1; }
    [ -d "$CHECKOUT/bench/cap/unit-baselines/agent-$u" ] || { echo "STOP: $CHECKOUT/bench/cap/unit-baselines/agent-$u does not exist"; exit 1; }
  done
  for u in "${units[@]}"; do
    echo "== $u"
    node "$bench_js" cap unit-author --kind agent --unit "$u" --sign-off "$by" --out "$BASELINES/agent-$u/baseline.json" --work "$author_work/$u" --repo-root "$CHECKOUT" || { echo "STOP: sign-off of $u failed; later units not signed"; exit 1; }
    cp "$BASELINES/agent-$u/baseline.json" "$CHECKOUT/bench/cap/unit-baselines/agent-$u/baseline.json" || { echo "STOP: copy of $u failed"; exit 1; }
    node "$bench_js" cap unit-baselines --sign --kind agent --unit "$u" --by "$by" --yes --repo-root "$CHECKOUT" || { echo "STOP: pin of $u failed; its baseline.json is signed but not pinned"; exit 1; }
  done
  echo "done: ${units[*]}"
  echo "Next: commit bench/cap/unit-baselines/agent-*/baseline.json and bench/cap/baseline-signoffs.json from a branch checkout."
  exit 0
}
if [ "${1:-}" = baselines ]; then shift; sign_baselines "$@"; fi

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
R=$(cd "$HERE/../../.." && pwd -P)
BENCH_JS=${BENCH_JS:-$R/bench/bench.js}
CONTENT_LOCK_JS=${CONTENT_LOCK_JS:-$R/bench/scenarios/content-lock.js}

BY=${USER:-}
while [ $# -gt 0 ]; do
  case "$1" in
    --by) [ $# -ge 2 ] || { echo "usage: bash $0 [--by NAME]"; exit 64; }; BY=$2; shift 2 ;;
    -h|--help) sed -n '3,11p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "usage: bash $0 [--by NAME]"; exit 64 ;;
  esac
done
[ -n "$BY" ] || { echo "sign-spec-probes needs the signer's name: --by NAME (or a USER in the environment)"; exit 64; }

echo "Running the fairness gate on every spec probe set (free, takes a few minutes)..."
GATE=$(mktemp "${TMPDIR:-/tmp}/sign-spec-probes.XXXX")
trap 'rm -f "$GATE"' EXIT
# The gate exits 1 when any set fails it; the JSON still holds every set, so only a missing or broken JSON stops here.
node "$BENCH_JS" spec-probe-check --json > "$GATE" 2> "$GATE.err"
node -e "JSON.parse(require('fs').readFileSync('$GATE', 'utf8'))" 2> /dev/null || { echo "STOP: the gate gave no result: $(tail -3 "$GATE.err")"; rm -f "$GATE.err"; exit 1; }
rm -f "$GATE.err"

# One summary block per set, then a line "SET <id> <ok|fail> <signed|unsigned>" the loop reads.
summary() {
  node -e '
const sets = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
for (const s of sets) {
  const lines = [];
  lines.push("", "=".repeat(78), `task ${s.id}: ${(s.probes || []).length} probes, ${s.signed ? "already signed" : "not signed"}, sha256 ${s.sha256.slice(0, 12)}`);
  for (const p of s.probes || []) lines.push(`  ${p.id.padEnd(9)} ${p.rule}`);
  lines.push("  answer sets:");
  for (const r of s.rows) lines.push(`    ${r.set.padEnd(9)} must ${r.want.padEnd(4)}: ${r.passed}/${r.total}${r.failed.length ? ` failed ${r.failed.join(",")}` : ""}${r.excused && r.excused.length ? ` (reference gaps: ${r.excused.join(",")})` : ""}`);
  for (const g of s.referenceGaps || []) lines.push(`  reference gap ${g.id}: ${g.spec} / ${g.reference}`);
  for (const w of s.warnings || []) lines.push(`  warning: ${w}`);
  for (const p of s.problems || []) lines.push(`  gate problem: ${p}`);
  lines.push(`SET ${s.id} ${s.problems && s.problems.length ? "fail" : "ok"} ${s.signed ? "signed" : "unsigned"}`);
  console.log(lines.join("\n"));
}' "$GATE"
}

SIGNED_NOW=()
NOT_SIGNED=()
while IFS= read -r line <&3; do
  case "$line" in
    SET\ *) ;;
    *) echo "$line"; continue ;;
  esac
  read -r _ id gate state <<< "$line"
  if [ "$gate" = fail ]; then
    echo "  $id: the gate FAILS, so it cannot be signed; fix the set first"
    NOT_SIGNED+=("$id"); continue
  fi
  answer=
  printf '  sign this set? [y/N] '
  read -r answer || answer=
  echo
  case "$answer" in
    y|Y|yes|YES|Yes)
      if node "$BENCH_JS" spec-probe-sign --task "$id" --by "$BY"; then SIGNED_NOW+=("$id")
      else echo "  signing $id FAILED (see above); it stays unsigned"; NOT_SIGNED+=("$id"); fi ;;
    *) echo "  not signed: $id${state:+ ($state before)}"; NOT_SIGNED+=("$id") ;;
  esac
done 3< <(summary)

echo
if [ "${#SIGNED_NOW[@]}" -gt 0 ]; then
  node "$CONTENT_LOCK_JS" --write || { echo "STOP: content-lock --write failed; the signatures are in meta.json but not in content-lock.json yet"; exit 1; }
fi
echo "signed now: ${SIGNED_NOW[*]:-none}"
echo "not signed: ${NOT_SIGNED[*]:-none}"
[ "${#SIGNED_NOW[@]}" -gt 0 ] && echo "Next: commit bench/packs/konductor/spec-probes/*/meta.json and bench/packs/konductor/scenarios/content-lock.json."
exit 0
