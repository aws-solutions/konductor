#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Stub test of run-ergo-rejudge.sh: a fake bench.js and a fake kiro-cli stand in, so no model call or spend happens.
# Cases: --plan prices the runs and refuses nothing it cannot see (no cap, wrong kiro-cli sha are listed); a paid start with no cap or a
# wrong sha starts nothing; the paid path judges each run once with amazon-ergo on the kiro backend into OUT and leaves the study's
# own runs and judge folders unchanged; a rerun makes no call; the cap check reserves 11 credits a call (the highest measured Ergo call 5.11, twice, for one re-ask) and settles each call to its real
# credits in an append-only spend.log, so the job stops before a call whose reserve could pass the cap; a call dearer than its reserve, a
# failed call and a re-asked call (two ledger rows) are settled too.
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
fs.appendFileSync(process.env.CALLS, `${cmd} out=${opt('out')} judges=${opt('judges')} backend=${opt('judge-backend')} budget=${opt('budget-credits')} judgedir=${fs.existsSync(path.join(opt('run'), 'judge'))} small=${rest.includes('--allow-small-panel')}\n`);
if (cmd === 'report') process.exit(0);
const d = path.join(opt('run'), 'judge', 'quality-pack'); fs.mkdirSync(d, { recursive: true });
for (let i = 0; i < Number(process.env.FAKE_ROWS || 1); i++) fs.appendFileSync(path.join(d, 'credit-ledger.jsonl'), JSON.stringify({ kind: 'judge', unit: 'credits', judge: 'amazon-ergo', credits: Number(process.env.FAKE_CREDITS || 2) }) + '\n');
if (process.env.FAKE_LUNA_LIVE) fs.appendFileSync(path.join(d, 'credit-ledger.jsonl'), JSON.stringify({ kind: 'judge', unit: 'credits', judge: 'gpt-5.6-luna', credits: 1, cached: false }) + '\n');
if (process.env.FAKE_FAIL) process.exit(1);
EOF
printf '#!/bin/sh\nexit 0\n' > "$T/kiro"; chmod +x "$T/kiro"
echo "process.stdout.write('1 seeded, 0 there already\\n'); require('fs').appendFileSync(process.env.CALLS, 'seed ' + process.argv.slice(2).join(' ') + '\\n');" > "$T/seed.js"
KSHA=$(sha256sum "$T/kiro" | cut -d' ' -f1)
fresh() {
  rm -rf "$T/study" "$T/study-ergo"; : > "$CALLS"
  for rel in b1/t1/vanilla/r1 b1/t1/arm/r1 b2/t2/vanilla/r1; do
    mkdir -p "$T/study/$rel/judge"; : > "$T/study/$rel.done"; echo x > "$T/study/$rel/result.json"; echo luna > "$T/study/$rel/judge/keep.txt"
  done
}
run() { STUDY=$T/study R=$T/R BENCH_JS=$T/bench.js KBIN=${KBIN_T:-$T/kiro} KBIN_PIN=$KSHA SEED_JS=$T/seed.js ERGO_CAP=${CAP_T:-} CALLS=$CALLS FAKE_CREDITS=${FAKE_T:-2} FAKE_ROWS=${ROWS_T:-1} FAKE_FAIL=${FAIL_T:-} FAKE_LUNA_LIVE=${LUNA_LIVE_T:-} bash "$SUT" "$@" > "$T/out" 2>&1; }
mkdir -p "$T/R/bench/suites"; echo '{"extraTasks":["tasks-a"]}' > "$T/R/bench/suites/pack.json"

# 1. --plan: 3 runs, expected 9.6 credits (3.2 a run), high 17.7, low 2.82; no cap and no wrong sha; writes nothing
fresh; run --plan || fail "plan exit"
grep -q '3 finished runs, 0 judged, 3 to judge' "$T/out" && grep -q 'price: expected 9.6 credits' "$T/out" && grep -q 'high 17.7' "$T/out" && grep -q 'low 2.82' "$T/out" && grep -q 'reserved at 11' "$T/out" && grep -q 'no Ergo cap approved' "$T/out" || fail "plan text"
CAP_T=100 run --plan; grep -q 'covers about 31 runs at the expected price and 16 at the high price' "$T/out" || fail "plan coverage"
[ ! -e "$T/study-ergo" ] && [ ! -s "$CALLS" ] || fail "plan wrote or called"
ok
# 2. a paid start with no cap, or a kiro-cli of another sha, starts nothing
fresh; run --foreground; grep -q 'STOP: no Ergo cap' "$T/out" && [ ! -s "$CALLS" ] || fail "no cap started"
fresh; CAP_T=100 KBIN_T=/nonexistent run --foreground; grep -q 'not the pinned kiro-cli' "$T/out" && [ ! -s "$CALLS" ] || fail "wrong sha started"
ok
# 3. paid: one ergo call a run on the kiro backend, results under OUT, the study untouched; the study's own judge folder is not copied in
fresh; CAP_T=100 run --foreground || fail "paid exit: $(tail -3 "$T/out")"
[ "$(grep -c '^judge ' "$CALLS")" = 3 ] && [ "$(grep -c '^seed .* gpt-5.6-luna$' "$CALLS")" = 3 ] && ! grep '^judge ' "$CALLS" | grep -q 'small=false' && ! grep '^judge ' "$CALLS" | grep -qv 'judges=gpt-5.6-luna,amazon-ergo backend=kiro' && ! grep '^judge ' "$CALLS" | grep -q 'judgedir=false' || fail "calls"
[ -s "$T/study-ergo/judged/b1/t1/arm/r1/judge/quality-pack/credit-ledger.jsonl" ] && [ -e "$T/study-ergo/judged/b2/t2/vanilla/r1/.ergo-judged" ] || fail "results not kept"
[ "$(cat "$T/study/b1/t1/arm/r1/judge/keep.txt")" = luna ] && [ ! -e "$T/study/b2/t2/vanilla/r1/judge/quality-pack" ] && [ "$(cat "$T/study-ergo/judged/b2/t2/vanilla/r1/judge/keep.txt")" = luna ] || fail "the study was written, or luna's judge folder is not in the merged copy"
[ ! -e "$T/study-ergo/work/run" ] || fail "work copy left behind"
[ "$(grep -c '^reserve ' "$T/study-ergo/spend.log")" = 3 ] && [ "$(grep -c '^settle .* 2$' "$T/study-ergo/spend.log")" = 3 ] || fail "spend.log: $(cat "$T/study-ergo/spend.log")"
ok
# 3b. --report: stops before any copy exists; after judging it runs the bench report over the merged copies (no judge call)
fresh; run --report; grep -q 'no merged copy' "$T/out" || fail "report before judging"
CAP_T=100 run --foreground; : > "$CALLS"; run --report || fail "report exit: $(tail -2 "$T/out")"
[ "$(grep -c '^report ' "$CALLS")" = 1 ] && grep '^report ' "$CALLS" | grep -q 'study-ergo/report/kiro' && ! grep -q '^judge ' "$CALLS" || fail "report call"
ok
# 4. a rerun makes no call; the plan shows 3 judged, 0 to judge
: > "$CALLS"; CAP_T=100 run --foreground || fail "rerun exit"
[ ! -s "$CALLS" ] || fail "rerun called"
run --plan; grep -q '3 judged, 0 to judge' "$T/out" || fail "plan after judging"
ok
# 3c. luna must come from the cache: a live luna call (the seeding missed) stops the job after that run
fresh; CAP_T=100 LUNA_LIVE_T=1 run --foreground; grep -q 'luna was called live' "$T/out" && [ "$(grep -c '^judge ' "$CALLS")" = 1 ] || fail "live luna call not stopped"
ok
# 5. cap: before a call, settled spend plus the 11 reserve must fit the cap (2 credits a run here): cap 12 allows one run, cap 15 three
fresh; CAP_T=12 run --foreground
[ "$(grep -c "^judge " "$CALLS")" = 1 ] && grep -q 'STOP: cap: 2 of 12' "$T/out" || fail "cap did not hold: $(grep -c "^judge " "$CALLS") calls"
fresh; CAP_T=15 run --foreground; [ "$(grep -c "^judge " "$CALLS")" = 3 ] || fail "cap 15 stopped early"
ok
# 6. a call dearer than its reserve is settled at its real credits and stops the job; a re-asked call (two rows) settles as their sum;
#    a failed judge call is settled too; the log is only appended to
fresh; CAP_T=500 FAKE_T=12 run --foreground
[ "$(grep -c "^judge " "$CALLS")" = 1 ] && grep -q 'more than its reserve' "$T/out" && grep -q '^settle .* 12$' "$T/study-ergo/spend.log" || fail "dear call: $(cat "$T/study-ergo/spend.log")"
fresh; CAP_T=500 ROWS_T=2 run --foreground; grep -q '^settle .* 4$' "$T/study-ergo/spend.log" || fail "re-asked call not summed"
fresh; CAP_T=500 FAIL_T=1 run --foreground; grep -q 'judge exit 1' "$T/out" && grep -q '^settle .* 2$' "$T/study-ergo/spend.log" || fail "failed call not settled"
CAP_T=500 run --foreground; [ "$(grep -c '^reserve ' "$T/study-ergo/spend.log")" -ge 2 ] && grep -q '^reserve ' "$T/study-ergo/spend.log" || fail "log"
ok
echo "ALL PASS ($pass cases)"
