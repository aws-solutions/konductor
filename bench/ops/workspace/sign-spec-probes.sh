#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# The owner's sign-off of the spec probe sets (bench/spec-probes, DEBT D-325). Free: no model call, no network.
#   bash bench/ops/workspace/sign-spec-probes.sh [--by NAME]
# It runs the fairness gate once (bench.js spec-probe-check --json), then for each set prints the task, the number of
# probes, each probe's rule in one line, the answer sets it passed and failed on, the reference gaps and warnings, and asks
# "sign this set? [y/N]". Only y (or yes) signs, by running bench.js spec-probe-sign --task ID --by NAME (NAME from --by,
# else $USER); anything else, and end of input, is no. A set whose gate fails is shown and never offered. At the end it
# runs node bench/scenarios/content-lock.js --write once (when at least one set was signed) and lists which sets are signed.
# A person signs: run it in your own terminal and read each set before you answer.
# Test overrides: BENCH_JS, CONTENT_LOCK_JS.
set -u -o pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
R=$(cd "$HERE/../../.." && pwd -P)
BENCH_JS=${BENCH_JS:-$R/bench/runner/bench.js}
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
[ "${#SIGNED_NOW[@]}" -gt 0 ] && echo "Next: commit bench/spec-probes/*/meta.json and bench/scenarios/content-lock.json."
exit 0
