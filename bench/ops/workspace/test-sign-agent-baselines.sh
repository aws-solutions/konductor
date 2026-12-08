#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Stub test of sign-agent-baselines.sh: a fake bench.js stands in, so nothing is signed. Cases: two units run the sign,
# copy and pin steps in order with the right arguments; the first error stops the run; a missing baseline, a bad name and
# a missing --by are refused before any call.
#   bash test-sign-agent-baselines.sh
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
SUT=$HERE/sign-agent-baselines.sh
T=$(mktemp -d "${KIROCREW_SCRATCH:-${TMPDIR:-/tmp}}/test-sign-ab.XXXX")
trap 'rm -rf "$T"' EXIT
CALLS=$T/calls
fail() { echo "FAIL: $*"; echo "--- out"; cat "$T/out" 2>/dev/null; echo "--- calls"; cat "$CALLS" 2>/dev/null; exit 1; }

mkdir -p "$T/base/agent-k-a" "$T/base/agent-k-b" "$T/co/bench/cap/unit-baselines/agent-k-a" "$T/co/bench/cap/unit-baselines/agent-k-b"
echo '{"u":"a"}' > "$T/base/agent-k-a/baseline.json"
echo '{"u":"b"}' > "$T/base/agent-k-b/baseline.json"
cat > "$T/bench.js" <<'EOF'
const fs = require('fs');
const a = process.argv.slice(3);
const opt = (k) => { const i = a.indexOf('--' + k); return i < 0 ? null : a[i + 1]; };
fs.appendFileSync(process.env.CALLS, `${process.argv[2]} ${a[0]} unit=${opt('unit')} by=${opt('by') || opt('sign-off')}\n`);
if (process.env.FAIL_AT === `${a[0]}:${opt('unit')}`) { console.error('fake error'); process.exit(2); }
if (a[0] === 'unit-author') console.log(`signed off ${opt('out')}: 16 tasks, by ${opt('sign-off')}`);
else console.log(`sign-off recorded in x/baseline-signoffs.json: agent:${opt('unit')} abc by ${opt('by')} on 2026-12-07`);
EOF
run() { CALLS=$CALLS BENCH_JS=$T/bench.js SIGN_CHECKOUT=$T/co BASELINES=$T/base AUTHOR_WORK=$T/work bash "$SUT" "$@" > "$T/out" 2>&1; }

# 1. two units: sign, copy, pin, in order per unit
: > "$CALLS"; run --by Ana k-a k-b || fail "exit $?"
printf 'cap unit-author unit=k-a by=Ana\ncap unit-baselines unit=k-a by=Ana\ncap unit-author unit=k-b by=Ana\ncap unit-baselines unit=k-b by=Ana\n' > "$T/want"
cmp -s "$CALLS" "$T/want" || fail "call order"
grep -q 'signed off .*agent-k-b/baseline.json: 16 tasks, by Ana' "$T/out" && grep -q 'sign-off recorded in .*agent:k-b' "$T/out" || fail "output lines"
cmp -s "$T/base/agent-k-b/baseline.json" "$T/co/bench/cap/unit-baselines/agent-k-b/baseline.json" || fail "baseline not copied"

# 2. first error stops: k-a pin fails, k-b is never called
: > "$CALLS"; FAIL_AT=unit-baselines:k-a run --by Ana k-a k-b && fail "should exit nonzero"
grep -q 'unit=k-b' "$CALLS" && fail "k-b ran after the error"
grep -q 'STOP: pin of k-a failed' "$T/out" || fail "stop message"

# 3. refusals happen before any call
: > "$CALLS"; run --by Ana k-a k-missing && fail "missing baseline accepted"
run --by Ana 'k-a;x' && fail "bad name accepted"
run k-a && fail "no --by accepted"
[ ! -s "$CALLS" ] || fail "a call ran before a refusal"

# 4. --kind skill: per skill, sign then freeze, each on a staged folder holding only that skill and its manifest entries
mkdir -p "$T/drafts/s-a" "$T/drafts/s-b" "$T/co/bench/baselines"
echo '{}' > "$T/drafts/s-a/rules.json"; echo '{}' > "$T/drafts/s-b/rules.json"
echo '{"format_version":1,"files":{"s-a/rules.json":"h1","s-b/rules.json":"h2"},"sources":{"s-a":{"commit":"c"},"s-b":{"commit":"c"}}}' > "$T/drafts/MANIFEST.json"
cat > "$T/bench-skill.js" <<'EOF'
const fs = require('fs'), path = require('path');
const a = process.argv.slice(3);
const opt = (k) => { const i = a.indexOf('--' + k); return i < 0 ? null : a[i + 1]; };
const from = opt('from');
const keys = Object.keys(JSON.parse(fs.readFileSync(path.join(from, 'MANIFEST.json'))).files).join(',');
fs.appendFileSync(process.env.CALLS, `${a[0]} skill=${opt('skill')} by=${opt('by') || '-'} yes=${a.includes('--yes')} label=${opt('from-label') || '-'} files=${keys} has=${fs.existsSync(path.join(from, opt('skill'), 'rules.json'))}\n`);
if (process.env.FAIL_AT === `${a[0]}:${opt('skill')}`) { console.error('fake error'); process.exit(2); }
console.log(`${a[0]} ok ${opt('skill')}`);
EOF
runs() { CALLS=$CALLS BENCH_JS=$T/bench-skill.js SIGN_CHECKOUT=$T/co SKILL_DRAFTS=$T/drafts bash "$SUT" --kind skill "$@" > "$T/out" 2>&1; }
: > "$CALLS"; runs --by Ana s-a s-b || fail "skill run exit $?"
# The sign call carries a lasting --from-label (checkout commit and the frozen folder), not the deleted staging folder
printf 'baseline-sign skill=s-a by=Ana yes=true label=unknown:bench/baselines/s-a files=s-a/rules.json has=true\nbaseline-freeze skill=s-a by=- yes=false label=- files=s-a/rules.json has=true\nbaseline-sign skill=s-b by=Ana yes=true label=unknown:bench/baselines/s-b files=s-b/rules.json has=true\nbaseline-freeze skill=s-b by=- yes=false label=- files=s-b/rules.json has=true\n' > "$T/want"
cmp -s "$CALLS" "$T/want" || fail "skill call order, staged folder or from-label"

# 5. skill mode: a failed sign stops before the freeze and later skills; a missing draft and a bad kind are refused first
: > "$CALLS"; FAIL_AT=baseline-sign:s-a runs --by Ana s-a s-b && fail "skill sign error accepted"
grep -q 'baseline-freeze\|s-b' "$CALLS" && fail "ran past the sign error"
: > "$CALLS"; runs --by Ana s-a s-nope && fail "missing skill draft accepted"
CALLS=$CALLS BENCH_JS=$T/bench-skill.js SIGN_CHECKOUT=$T/co SKILL_DRAFTS=$T/drafts bash "$SUT" --kind other --by Ana s-a > "$T/out" 2>&1 && fail "bad kind accepted"
[ ! -s "$CALLS" ] || fail "a call ran before a refusal (skill)"

# 6. --kind skill with no SIGN_CHECKOUT writes into the tree the script runs from, not into $KONDUCTOR_WS/worktrees/kp-blocks
mkdir -p "$T/tree/bench/ops/workspace" "$T/tree/bench/runner" "$T/decoy/worktrees/kp-blocks/bench/runner"
cp "$SUT" "$T/tree/bench/ops/workspace/"
cat > "$T/tree/bench/runner/bench.js" <<'EOF'
const a = process.argv.slice(3);
require('fs').appendFileSync(process.env.CALLS, `${a[0]} root=${a[a.indexOf('--repo-root') + 1]}\n`);
EOF
: > "$CALLS"; CALLS=$CALLS KONDUCTOR_WS=$T/decoy SKILL_DRAFTS=$T/drafts bash "$T/tree/bench/ops/workspace/sign-agent-baselines.sh" --kind skill --by Ana s-a > "$T/out" 2>&1 || fail "default-checkout run exit $?"
printf 'baseline-sign root=%s\nbaseline-freeze root=%s\n' "$T/tree" "$T/tree" > "$T/want"
cmp -s "$CALLS" "$T/want" || fail "skill mode did not default to the script's own tree"
echo "ok: 6 cases"
