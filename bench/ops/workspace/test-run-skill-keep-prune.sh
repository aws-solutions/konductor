#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Stub test of run-skill-keep-prune.sh: a fake bench.js and a fake kiro-cli stand in, so no model call or spend happens.
# Cases: --plan makes only dry runs and prints calls, worst case, typical and cap; a cap too small is flagged;
# controls runs one controls-only call with the default cap 3600, the pinned sha and its own ledger; skill runs the
# full call; first runs controls then skill under one ledger with cap 7200; --cap-credits replaces the default; a wrong
# sha, a bad cap, a bad name and a held lock each stop before any call.
#   bash test-run-skill-keep-prune.sh
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
SUT=$HERE/run-skill-keep-prune.sh
T=$(mktemp -d "${KIROCREW_SCRATCH:-${TMPDIR:-/tmp}}/test-skill-kp.XXXX")
trap 'rm -rf "$T"' EXIT
CALLS=$T/calls
fail() { echo "FAIL: $*"; echo "--- out"; cat "$T/out" 2>/dev/null; echo "--- calls"; cat "$CALLS" 2>/dev/null; exit 1; }

cat > "$T/bench.js" <<'EOF'
const fs = require('fs');
const a = process.argv.slice(2);
const opt = (k) => { const i = a.indexOf('--' + k); return i < 0 ? null : a[i + 1]; };
fs.appendFileSync(process.env.CALLS, `${a[0]} ${a[1]} skill=${opt('skill')} cap=${opt('cap')} ledger=${opt('ledger')} sha=${opt('kiro-sha')} controls=${a.includes('--controls-only')} dry=${a.includes('--dry-run')}\n`);
if (a.includes('--dry-run')) {
  const c = a.includes('--controls-only');
  const n = process.env.FAKE_CONTROLS_PAID ? 0 : 120;
  console.log(`dry run, no call made\n  convention control: ${n} calls, 0 cached (free), ${n} new\n  dose ladder: ${n} calls, 0 cached (free), ${n} new\n  the skill: ${c ? 0 : 240} calls, 0 cached (free), ${c ? 0 : 240} new`);
}
EOF
printf '#!/bin/sh\nexit 0\n' > "$T/kiro"; chmod +x "$T/kiro"
KSHA=$(sha256sum "$T/kiro" | cut -d' ' -f1)

run() {
  KP_WORK=$T/work OWN_LOCK=$T/lock BENCH_JS=$T/bench.js KBIN=$T/kiro KBIN_PIN=${PIN:-$KSHA} CALLS=$CALLS bash "$SUT" "$@" > "$T/out" 2>&1
}
: > "$CALLS"

run controls --plan || fail "controls --plan"
grep -q 'PLAN stage controls: 240 calls; worst case 3600 .*typical real spend about 226 .*cap 3600: fits' "$T/out" || fail "controls plan line"
grep -q 'dry=false' "$CALLS" && fail "a plan made a paid call"
run first --plan || fail "first --plan"
grep -q 'PLAN stage first: 480 calls; worst case 7200 .*cap 7200: fits' "$T/out" || fail "first plan line"
run skill verification --plan --cap-credits 1000 || fail "skill --plan small cap"
grep -q 'NOTE: the controls are not all paid' "$T/out" || fail "plan note before the controls"
FAKE_CONTROLS_PAID=1 run skill verification --plan --cap-credits 1000 || fail "skill --plan after controls"
grep -q 'NOTE' "$T/out" && fail "note after the controls"
grep -q 'PLAN stage skill: 240 calls; worst case 3600 .*cap 1000: DOES NOT FIT' "$T/out" || fail "skill plan numbers"
grep -q 'DOES NOT FIT' "$T/out" || fail "a small cap is not flagged"
grep -c 'dry=false' "$CALLS" | grep -qx 0 || fail "plans spent"

: > "$CALLS"
run controls || fail "controls paid"
[ "$(wc -l < "$CALLS")" = 1 ] && grep -q 'cap=3600 .*ledger=.*ledger-controls-adversarial-design-review.jsonl sha='"$KSHA"' controls=true dry=false' "$CALLS" || fail "controls call"
: > "$CALLS"
run skill threat-modeling --cap-credits 2925 && fail "the skill stage ran before the controls were paid"
grep -q 'controls are not all paid' "$T/out" || fail "controls-first message"
[ ! -s "$CALLS" ] || ! grep -q 'dry=false' "$CALLS" || fail "a refused skill stage made a paid call"
export FAKE_CONTROLS_PAID=1
run skill threat-modeling --cap-credits 2925 || fail "skill paid"
[ "$(grep -c 'dry=false' "$CALLS")" = 1 ] && grep -q 'skill=threat-modeling cap=2925 .*controls=false dry=false' "$CALLS" || fail "skill call"
: > "$CALLS"
run first || fail "first paid"
grep 'dry=false' "$CALLS" > "$T/paid"
[ "$(wc -l < "$T/paid")" = 2 ] || fail "first makes two calls"
[ "$(sed -n 1p "$T/paid" | grep -c 'controls=true')" = 1 ] && [ "$(sed -n 2p "$T/paid" | grep -c 'controls=false')" = 1 ] || fail "first order"
[ "$(sed 's/ controls.*//' "$T/paid" | sort -u | wc -l)" = 1 ] && grep -q 'cap=7200 ledger=.*ledger-first.jsonl' "$CALLS" || fail "first shares cap and ledger"

: > "$CALLS"
PIN=0000 run controls && fail "a wrong sha started"
grep -q 'not the pinned kiro-cli' "$T/out" || fail "wrong sha message"
run controls --cap-credits 0 && fail "cap 0 started"
run controls --cap-credits 12x && fail "bad cap started"
run skill 'Bad Name' && fail "bad name started"
run skill && fail "missing name started"
exec 8> "$T/lock"; flock -n 8
run controls && fail "a held lock did not stop the run"
grep -q 'another bench step holds' "$T/out" || fail "lock message"
run controls --plan || fail "a plan needs no lock"
exec 8>&-
grep -q 'dry=false' "$CALLS" && fail "a refused run made a paid call"
echo "ALL PASS"
