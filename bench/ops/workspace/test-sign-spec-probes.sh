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

# 7. `baselines` mode (the agent and skill baseline sign-off, DEBT D-172; it was sign-agent-baselines.sh): a fake bench.js
# stands in, so nothing is signed. Two units run the sign, copy and pin steps in order; the first error stops the run; a
# missing baseline, a bad name and a missing --by are refused before any call; --kind skill signs then freezes a staged folder
# of that skill only, and defaults its checkout to the tree the script runs from.
( T=$(mktemp -d "${KIROCREW_SCRATCH:-${TMPDIR:-/tmp}}/test-sign-ab.XXXX"); trap 'rm -rf "$T"' EXIT
  CALLS=$T/calls
  fail() { echo "FAIL (baselines): $*"; echo "--- out"; cat "$T/out" 2>/dev/null; echo "--- calls"; cat "$CALLS" 2>/dev/null; exit 1; }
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
  run() { CALLS=$CALLS BENCH_JS=$T/bench.js SIGN_CHECKOUT=$T/co BASELINES=$T/base AUTHOR_WORK=$T/work bash "$SUT" baselines "$@" > "$T/out" 2>&1; }

  : > "$CALLS"; run --by Ana k-a k-b || fail "exit $?"
  printf 'cap unit-author unit=k-a by=Ana\ncap unit-baselines unit=k-a by=Ana\ncap unit-author unit=k-b by=Ana\ncap unit-baselines unit=k-b by=Ana\n' > "$T/want"
  cmp -s "$CALLS" "$T/want" || fail "call order"
  grep -q 'signed off .*agent-k-b/baseline.json: 16 tasks, by Ana' "$T/out" && grep -q 'sign-off recorded in .*agent:k-b' "$T/out" || fail "output lines"
  cmp -s "$T/base/agent-k-b/baseline.json" "$T/co/bench/cap/unit-baselines/agent-k-b/baseline.json" || fail "baseline not copied"

  : > "$CALLS"; FAIL_AT=unit-baselines:k-a run --by Ana k-a k-b && fail "should exit nonzero"
  grep -q 'unit=k-b' "$CALLS" && fail "k-b ran after the error"
  grep -q 'STOP: pin of k-a failed' "$T/out" || fail "stop message"

  : > "$CALLS"; run --by Ana k-a k-missing && fail "missing baseline accepted"
  run --by Ana 'k-a;x' && fail "bad name accepted"
  run k-a && fail "no --by accepted"
  [ ! -s "$CALLS" ] || fail "a call ran before a refusal"

  mkdir -p "$T/drafts/s-a" "$T/drafts/s-b" "$T/co/bench/baselines"
  echo '{}' > "$T/drafts/s-a/rules.json"; echo '{}' > "$T/drafts/s-b/rules.json"
  echo '{"format_version":1,"files":{"s-a/rules.json":"h1","s-b/rules.json":"h2"},"sources":{"s-a":{"commit":"c"},"s-b":{"commit":"c"}}}' > "$T/drafts/MANIFEST.json"
  cat > "$T/bench-skill.js" <<'EOF'
const fs = require('fs'), path = require('path');
const a = process.argv.slice(3);
const opt = (k) => { const i = a.indexOf('--' + k); return i < 0 ? null : a[i + 1]; };
const from = opt('from');
const keys = Object.keys(JSON.parse(fs.readFileSync(path.join(from, 'MANIFEST.json'))).files).join(',');
fs.appendFileSync(process.env.CALLS, `${a[0]} skill=${opt('skill')} by=${opt('by') || '-'} yes=${a.includes('--yes')} label=${opt('from-label') || '-'} files=${keys} has=${fs.existsSync(path.join(from, opt('skill'), 'rules.json'))}${opt('vote-file') ? ` vote=${path.basename(path.dirname(opt('vote-file')))}` : ''}\n`);
if (process.env.FAIL_AT === `${a[0]}:${opt('skill')}`) { console.error('fake error'); process.exit(2); }
console.log(`${a[0]} ok ${opt('skill')}`);
EOF
  runs() { CALLS=$CALLS BENCH_JS=$T/bench-skill.js SIGN_CHECKOUT=$T/co SKILL_DRAFTS=$T/drafts bash "$SUT" baselines --kind skill "$@" > "$T/out" 2>&1; }
  : > "$CALLS"; runs --by Ana s-a s-b || fail "skill run exit $?"
  printf 'baseline-sign skill=s-a by=Ana yes=true label=unknown:bench/baselines/s-a files=s-a/rules.json has=true\nbaseline-freeze skill=s-a by=- yes=false label=- files=s-a/rules.json has=true\nbaseline-sign skill=s-b by=Ana yes=true label=unknown:bench/baselines/s-b files=s-b/rules.json has=true\nbaseline-freeze skill=s-b by=- yes=false label=- files=s-b/rules.json has=true\n' > "$T/want"
  cmp -s "$CALLS" "$T/want" || fail "skill call order, staged folder or from-label"

  : > "$CALLS"; FAIL_AT=baseline-sign:s-a runs --by Ana s-a s-b && fail "skill sign error accepted"
  grep -q 'baseline-freeze\|s-b' "$CALLS" && fail "ran past the sign error"
  : > "$CALLS"; runs --by Ana s-a s-nope && fail "missing skill draft accepted"
  # --dry-run signs and freezes nothing; --set d475 takes d475.js's skills and records each vote.json (12-21, D-475).
  : > "$CALLS"; runs --dry-run --by Ana s-a s-b && [ "$(grep -c 'yes=false' "$CALLS")" = 2 ] && ! grep -q freeze "$CALLS" && grep -q 'dry run: 2 skill(s) staged and read; nothing signed or frozen' "$T/out" || fail "dry run"
  mkdir -p "$T/co/bench/cap" "$T/s-a"; printf 'console.log("2750\\ns-a\\ns-b");\n' > "$T/co/bench/cap/d475.js"; echo '{"skill":"s-a"}' > "$T/s-a/vote.json"
  : > "$CALLS"; runs --set d475 --by Ana && [ "$(grep -c '^baseline-sign .*yes=true' "$CALLS")" = 2 ] && grep -q '^baseline-freeze skill=s-a .* vote=s-a$' "$CALLS" && grep -q '^baseline-freeze skill=s-b .*has=true$' "$CALLS" || fail "d475 set: skill list or vote file"
  : > "$CALLS"; CALLS=$CALLS BENCH_JS=$T/bench-skill.js SIGN_CHECKOUT=$T/co SKILL_DRAFTS=$T/drafts bash "$SUT" baselines --kind other --by Ana s-a > "$T/out" 2>&1 && fail "bad kind accepted"
  [ ! -s "$CALLS" ] || fail "a call ran before a refusal (skill)"

  mkdir -p "$T/tree/bench/ops/workspace" "$T/tree/bench/runner" "$T/decoy/worktrees/kp-blocks/bench/runner"
  cp "$SUT" "$T/tree/bench/ops/workspace/"
  cat > "$T/tree/bench/runner/bench.js" <<'EOF'
const a = process.argv.slice(3);
require('fs').appendFileSync(process.env.CALLS, `${a[0]} root=${a[a.indexOf('--repo-root') + 1]}\n`);
EOF
  : > "$CALLS"; CALLS=$CALLS KONDUCTOR_WS=$T/decoy SKILL_DRAFTS=$T/drafts bash "$T/tree/bench/ops/workspace/sign-spec-probes.sh" baselines --kind skill --by Ana s-a > "$T/out" 2>&1 || fail "default-checkout run exit $?"
  printf 'baseline-sign root=%s\nbaseline-freeze root=%s\n' "$T/tree" "$T/tree" > "$T/want"
  cmp -s "$CALLS" "$T/want" || fail "skill mode did not default to the script's own tree"
) || exit 1
ok
echo "ALL PASS ($pass cases)"
