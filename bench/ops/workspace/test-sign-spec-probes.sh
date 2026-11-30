#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Stub test of sign-spec-probes.sh: a fake bench.js and a fake content-lock.js stand in, so nothing is signed, no lock file
# is written and no probe runs. Cases: the summary names each set's probes, answer sets and reference gaps; y signs, n and
# an empty answer do not; --by NAME wins over $USER; content-lock --write runs once at the end, and only when a set was
# signed; a set whose gate fails is never offered; end of input means no; the final list says which sets are signed.
#   bash test-sign-spec-probes.sh
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
SUT=$HERE/sign-spec-probes.sh
T=$(mktemp -d "${KIROCREW_SCRATCH:-${TMPDIR:-/tmp}}/test-sign.XXXX")
trap 'rm -rf "$T"' EXIT
CALLS=$T/calls
pass=0
fail() { echo "FAIL: $*"; echo "--- out"; cat "$T/out" 2>/dev/null; echo "--- calls"; cat "$CALLS" 2>/dev/null; exit 1; }
ok() { pass=$((pass + 1)); }

cat > "$T/bench.js" <<'EOF'
const fs = require('fs');
const [cmd, ...rest] = process.argv.slice(2);
const opt = (k) => { const i = rest.indexOf('--' + k); return i < 0 ? null : rest[i + 1]; };
fs.appendFileSync(process.env.CALLS, `${cmd} task=${opt('task')} by=${opt('by')} json=${rest.includes('--json')}\n`);
if (cmd === 'spec-probe-check') {
  const set = (id, extra = {}) => ({ id, sha256: 'a'.repeat(64), signed: false, problems: [], warnings: [],
    probes: [{ id: 'P1', rule: `${id} rule one` }, { id: 'P2', rule: `${id} rule two` }],
    rows: [{ set: 'solution', want: 'pass', passed: 2, total: 2, failed: [], excused: [] }, { set: 'lazy', want: 'fail', passed: 1, total: 2, failed: ['P2'], excused: [] }],
    referenceGaps: [], ...extra });
  console.log(JSON.stringify([
    set('t-alpha'),
    set('t-beta', { referenceGaps: [{ id: 'P1', spec: 'the spec line', reference: 'what the reference does' }], warnings: ['no lazy or shallow answer'] }),
    set('t-gamma', { problems: ['alt: must pass every probe'] }),
  ]));
  process.exit(process.env.FAKE_GATE_EXIT ? Number(process.env.FAKE_GATE_EXIT) : 1);
}
if (cmd === 'spec-probe-sign') { console.log(`signed ${opt('task')} by ${opt('by')}`); process.exit(0); }
process.exit(9);
EOF
cat > "$T/content-lock.js" <<'EOF'
require('fs').appendFileSync(process.env.CALLS, `content-lock ${process.argv.slice(2).join(' ')}\n`);
EOF
run() { CALLS=$CALLS BENCH_JS=$T/bench.js CONTENT_LOCK_JS=$T/content-lock.js USER=${USER_T:-owner-u} bash "$SUT" "$@" > "$T/out" 2>&1; }

# 1. y for alpha, n for beta: alpha is signed by $USER, beta is not, gamma (gate fails) is never asked; one lock write
: > "$CALLS"; printf 'y\nn\n' | run || fail "exit $?"
grep -q 'task t-alpha: 2 probes' "$T/out" && grep -q 'P1 *t-alpha rule one' "$T/out" && grep -q 'solution .*must pass: 2/2' "$T/out" && grep -q 'lazy .*must fail: 1/2 failed P2' "$T/out" || fail "alpha summary"
grep -q 'reference gap P1: the spec line / what the reference does' "$T/out" && grep -q 'warning: no lazy or shallow answer' "$T/out" || fail "beta gaps and warning"
grep -q 't-gamma: the gate FAILS' "$T/out" || fail "gamma gate failure not named"
[ "$(grep -c '^spec-probe-sign ' "$CALLS")" = 1 ] && grep -q '^spec-probe-sign task=t-alpha by=owner-u ' "$CALLS" || fail "sign calls"
[ "$(grep -c '^content-lock --write' "$CALLS")" = 1 ] || fail "content-lock --write once"
grep -q 'signed now: t-alpha' "$T/out" && grep -q 'not signed: t-beta t-gamma' "$T/out" || fail "final list"
ok
# 2. --by NAME wins over $USER
: > "$CALLS"; printf 'y\nn\n' | run --by Ana || fail "exit"
grep -q '^spec-probe-sign task=t-alpha by=Ana ' "$CALLS" || fail "--by not used"
ok
# 3. nothing signed (n, then an empty answer): no sign call and no lock write
: > "$CALLS"; printf 'n\n\n' | run || fail "exit"
[ "$(grep -c '^spec-probe-sign \|^content-lock' "$CALLS")" = 0 ] || fail "signed or wrote the lock without a yes"
grep -q 'signed now: none' "$T/out" || fail "final list without signs"
ok
# 4. end of input counts as no for every set
: > "$CALLS"; run < /dev/null || fail "exit"
[ "$(grep -c '^spec-probe-sign ' "$CALLS")" = 0 ] || fail "signed at end of input"
ok
# 5. a sign that fails is reported and the set stays unsigned; the lock is still written for the other set
cat > "$T/bench2.js" <<'EOF'
const fs = require('fs'); const [cmd, ...rest] = process.argv.slice(2);
if (cmd === 'spec-probe-sign' && rest.includes('t-alpha')) { console.error('the gate fails'); process.exit(1); }
require(process.env.REAL_FAKE);
EOF
: > "$CALLS"; printf 'y\ny\n' | CALLS=$CALLS REAL_FAKE=$T/bench.js BENCH_JS=$T/bench2.js CONTENT_LOCK_JS=$T/content-lock.js USER=owner-u bash "$SUT" > "$T/out" 2>&1 || fail "exit"
grep -q 'signing t-alpha FAILED' "$T/out" && grep -q 'signed now: t-beta' "$T/out" && grep -q 'not signed: t-alpha t-gamma' "$T/out" || fail "failed sign handling"
[ "$(grep -c '^content-lock --write' "$CALLS")" = 1 ] || fail "lock write after a partial sign"
ok
# 6. no name at all refuses before asking anything
: > "$CALLS"; printf 'y\n' | CALLS=$CALLS BENCH_JS=$T/bench.js CONTENT_LOCK_JS=$T/content-lock.js env -u USER bash "$SUT" > "$T/out" 2>&1 && fail "ran without a signer name"
grep -q 'needs the signer' "$T/out" && [ "$(grep -c . "$CALLS")" = 0 ] || fail "no-name refusal"
ok
echo "ALL PASS ($pass cases)"
