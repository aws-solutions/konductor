#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Stub test of run-ergo-rejudge.sh: a fake bench.js and a fake kiro-cli stand in, so no model call or spend happens.
# Cases: --plan prices the runs and refuses nothing it cannot see (no cap, wrong kiro-cli sha are listed); a paid start with no cap or a
# wrong sha starts nothing; the paid path judges each run once with amazon-ergo on the kiro backend into OUT and leaves the study's
# own runs and judge folders unchanged; a rerun makes no call; the cap stops before a call that could pass it (15 counted a call).
#   bash test-run-ergo-rejudge.sh
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
SUT=$HERE/run-ergo-rejudge.sh
T=$(mktemp -d "${KIROCREW_SCRATCH:-${TMPDIR:-/tmp}}/test-ergo-rj.XXXX")
trap 'rm -rf "$T"' EXIT
CALLS=$T/calls
pass=0
fail() { echo "FAIL: $*"; echo "--- out"; cat "$T/out" 2>/dev/null; echo "--- calls"; cat "$CALLS" 2>/dev/null; exit 1; }
ok() { pass=$((pass + 1)); }

cat > "$T/bench.js" <<'EOF'
const fs = require('fs'); const path = require('path');
const [cmd, ...rest] = process.argv.slice(2);
const opt = (k) => { const i = rest.indexOf('--' + k); return i < 0 ? null : rest[i + 1]; };
fs.appendFileSync(process.env.CALLS, `${cmd} judges=${opt('judges')} backend=${opt('judge-backend')} budget=${opt('budget-credits')} judgedir=${fs.existsSync(path.join(opt('run'), 'judge'))} small=${rest.includes('--allow-small-panel')}\n`);
const d = path.join(opt('run'), 'judge', 'quality-pack'); fs.mkdirSync(d, { recursive: true });
fs.appendFileSync(path.join(d, 'credit-ledger.jsonl'), JSON.stringify({ kind: 'judge', unit: 'credits', judge: 'amazon-ergo', credits: Number(process.env.FAKE_CREDITS || 2) }) + '\n');
EOF
printf '#!/bin/sh\nexit 0\n' > "$T/kiro"; chmod +x "$T/kiro"
KSHA=$(sha256sum "$T/kiro" | cut -d' ' -f1)
fresh() {
  rm -rf "$T/study" "$T/study-ergo"; : > "$CALLS"
  for rel in b1/t1/vanilla/r1 b1/t1/arm/r1 b2/t2/vanilla/r1; do
    mkdir -p "$T/study/$(dirname "$rel")/$(basename "$rel")"; : > "$T/study/$rel.done"; echo x > "$T/study/$rel/result.json"
  done
  mkdir -p "$T/study/b1/t1/arm/r1/judge"; echo luna > "$T/study/b1/t1/arm/r1/judge/keep.txt"
}
run() { STUDY=$T/study R=$T/R BENCH_JS=$T/bench.js KBIN=${KBIN_T:-$T/kiro} KBIN_PIN=$KSHA ERGO_CAP=${CAP_T:-} CALLS=$CALLS FAKE_CREDITS=${FAKE_T:-2} bash "$SUT" "$@" > "$T/out" 2>&1; }
mkdir -p "$T/R/bench/suites"; echo '{"extraTasks":["tasks-a"]}' > "$T/R/bench/suites/pack.json"

# 1. --plan: 3 runs, price 3 to 15 credits (0.94 to 5.11), counted 45; no cap and no wrong sha; writes nothing
fresh; run --plan || fail "plan exit"
grep -q '3 finished runs, 0 judged, 3 to judge' "$T/out" && grep -q 'price: 3 to 15 credits' "$T/out" && grep -q 'counted at 15 a call for the cap: 45' "$T/out" && grep -q 'no Ergo cap approved' "$T/out" || fail "plan text"
[ ! -e "$T/study-ergo" ] && [ ! -s "$CALLS" ] || fail "plan wrote or called"
ok
# 2. a paid start with no cap, or a kiro-cli of another sha, starts nothing
fresh; run --foreground; grep -q 'STOP: no Ergo cap' "$T/out" && [ ! -s "$CALLS" ] || fail "no cap started"
fresh; CAP_T=100 KBIN_T=/nonexistent run --foreground; grep -q 'not the pinned kiro-cli' "$T/out" && [ ! -s "$CALLS" ] || fail "wrong sha started"
ok
# 3. paid: one ergo call a run on the kiro backend, results under OUT, the study untouched; the study's own judge folder is not copied in
fresh; CAP_T=100 run --foreground || fail "paid exit: $(tail -3 "$T/out")"
[ "$(wc -l < "$CALLS")" = 3 ] && ! grep -q 'judgedir=true' "$CALLS" && ! grep -q 'small=false' "$CALLS" && ! grep -qv 'judges=amazon-ergo backend=kiro' "$CALLS" || fail "calls"
[ -s "$T/study-ergo/judged/b1/t1/arm/r1/judge/quality-pack/credit-ledger.jsonl" ] && [ -e "$T/study-ergo/judged/b2/t2/vanilla/r1/.ergo-judged" ] || fail "results not kept"
[ "$(cat "$T/study/b1/t1/arm/r1/judge/keep.txt")" = luna ] && [ ! -e "$T/study/b2/t2/vanilla/r1/judge" ] || fail "the study was written"
[ ! -e "$T/study-ergo/work/run" ] || fail "work copy left behind"
ok
# 4. a rerun makes no call; the plan shows 3 judged, 0 to judge
: > "$CALLS"; CAP_T=100 run --foreground || fail "rerun exit"
[ ! -s "$CALLS" ] || fail "rerun called"
run --plan; grep -q '3 judged, 0 to judge' "$T/out" || fail "plan after judging"
ok
# 5. cap: a run starts only while 15 credits of cap are left after the counted spend (2 a run here): cap 16 allows one run, not two
fresh; CAP_T=16 run --foreground
[ "$(wc -l < "$CALLS")" = 1 ] && grep -q 'STOP: cap: 2 of 16' "$T/out" || fail "cap did not hold: $(wc -l < "$CALLS") calls"
ok
echo "ALL PASS ($pass cases)"
