#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Stub test of run-rejudge-v4.sh: a fake bench.js stands in for the judge and the report, so no model call or spend
# happens. Its judges act per id (FAKE_MODES): read (reads every file, scores), noread (no tool call, the qwen
# failure), dsml (tool-call markup as text, the deepseek failure). Cases: --plan calls and writes nothing; the probe
# picks the two families that read and the re-judge runs gpt plus those two on every run, then the report; a rerun
# resumes with no call; fewer than two reading families stop before step 3; the probe and the re-judge caps hold;
# a chain mid-judge and a held lock refuse. After every case the old runs and the old report are byte for byte the same.
#   bash test-run-rejudge-v4.sh
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
SUT=$HERE/run-rejudge-v4.sh
T=$(mktemp -d "${KIROCREW_SCRATCH:-${TMPDIR:-/tmp}}/test-rejudge-v4.XXXX")
trap 'rm -rf "$T"' EXIT
pass=0
CALLS=$T/calls
fail() { echo "FAIL: $*"; echo "--- out"; cat "$T/out" 2>/dev/null; echo "--- calls"; cat "$CALLS" 2>/dev/null; exit 1; }
ok() { pass=$((pass + 1)); }

# Fake bench.js. judge: one record and one ledger line per judge in --judges, each FAKE_USD (default 0.5); before each
# call it stops with exit 3 once this command's spend reached --budget-usd (the bench's hard guard). report: a report.md
# with a families row.
cat > "$T/bench.js" <<'EOF'
const fs = require('fs'); const path = require('path');
const [cmd, ...rest] = process.argv.slice(2);
const opt = (k) => { const i = rest.indexOf('--' + k); return i < 0 ? null : rest[i + 1]; };
fs.appendFileSync(process.env.CALLS, `${cmd} ${opt('run')} ${opt('judges') || ''} ${opt('budget-usd') || ''} ${opt('out') || ''}\n`);
if (cmd === 'report') {
  fs.mkdirSync(opt('out'), { recursive: true });
  fs.writeFileSync(path.join(opt('out'), 'report.md'), '| Judge families and Claude exclusion (key) | PASS | 3 family(ies): glm, gpt, minimax | >= 3 families |\n');
  process.exit(0);
}
const run = opt('run'); const budget = Number(opt('budget-usd')); const usd = Number(process.env.FAKE_USD || 0.5);
const modes = Object.fromEntries((process.env.FAKE_MODES || '').split(',').filter(Boolean).map((p) => p.split('=')));
const rubric = []; let spent = 0;
for (const judge of opt('judges').split(',')) {
  if (spent >= budget) { console.error('usd guard: HARD STOP'); fs.writeFileSync(path.join(run, 'judgments.json'), JSON.stringify({ rubric })); process.exit(3); }
  const mode = modes[judge] || 'read';
  spent += usd;
  fs.appendFileSync(path.join(run, 'credit-ledger.jsonl'), JSON.stringify({ at: new Date().toISOString(), kind: 'judge', unit: 'usd', judge, mode: 'rubric', credits: 0, usd, cached: false, ok: mode === 'read' }) + '\n');
  const err = { read: null, noread: 'read view: the judge made no tool call; it answered without reading the copy (3 files)', dsml: 'read view: the judge wrote tool-call markup (DSML) as reply text instead of calling a tool; not every line was read: b.js (never read)' }[mode];
  rubric.push({ kind: 'rubric', judge, score: err ? null : 0.8, judgeError: err, calls: [{ usd, viewRecord: { view: 'read', toolCalls: { read: 3, noread: 0, dsml: 1 }[mode] } }] });
}
fs.writeFileSync(path.join(run, 'judgments.json'), JSON.stringify({ rubric }));
EOF

RUNS='A/t1-bug-date-range/vanilla/r1 A/t1-bug-date-range/vanilla/r2 smoke8/t12-split-shared-file/vanilla/r1 C/cx-carddemo-batchday/konductor-adaptive/r1 B/t12-parallel-backlog/konductor-coordinator/r2 B/t12-parallel-backlog/vanilla/r1'
PROBE='A/t1-bug-date-range/vanilla/r1 smoke8/t12-split-shared-file/vanilla/r1 C/cx-carddemo-batchday/konductor-adaptive/r1 B/t12-parallel-backlog/konductor-coordinator/r2'

# fresh: a new S with the six old runs (judged, with raw transcripts and a cache) and the old report.
fresh() {
  S=$T/s$1; rm -rf "$S"; : > "$CALLS"
  for rel in $RUNS; do
    U=$S/runs/$rel; mkdir -p "$U/judge/raw" "$U/judge/cache"
    echo '{"rubric":[{"judge":"qwen3-coder-next","score":null}]}' > "$U/judgments.json"
    echo '{"at":"2026-11-30T04:10:00.000Z","kind":"judge","unit":"usd","judge":"gpt-5.6-luna","usd":0.9}' > "$U/credit-ledger.jsonl"
    echo raw > "$U/judge/raw/x.jsonl"; echo '{}' > "$U/judge/cache/gpt.json"
    touch "$U.done" "$U.judged-rubric"; echo log > "$U.judge-rubric.log"
  done
  mkdir -p "$S/report"; echo old > "$S/report/report.md"
  (cd "$S" && find runs report -type f -print0 | sort -z | xargs -0 sha256sum) > "$T/old.sha"
}
same_old() { (cd "$S" && find runs report -type f -print0 | sort -z | xargs -0 sha256sum) | cmp -s - "$T/old.sha" || fail "$1: an old output changed"; }
sut() { env S="$S" BENCH_JS="$T/bench.js" CALLS="$CALLS" HOST_CHECK=0 GIT_CHECK=0 REST_LOG="$S/rest.log" OWN_LOCK="$S/own.lock" \
  PROBE_RUNS="$PROBE" "$@" bash "$SUT" --foreground > "$T/out" 2>&1; }
judge_calls() { grep -c "^judge .* $1 " "$CALLS"; }

# 1. --plan: nothing called, nothing written.
fresh 1
env S="$S" BENCH_JS="$T/bench.js" CALLS="$CALLS" HOST_CHECK=0 GIT_CHECK=0 REST_LOG="$S/rest.log" PROBE_RUNS="$PROBE" bash "$SUT" --plan > "$T/out" 2>&1 || fail "plan: exit $?"
[ ! -s "$CALLS" ] || fail "plan: bench was called"
[ ! -e "$S/rejudge" ] && [ ! -e "$S/rejudge.log" ] || fail "plan: wrote under S"
grep -q 'cap USD 10' "$T/out" && grep -q 'cap USD 20' "$T/out" && grep -q 'on 6 runs' "$T/out" || fail "plan: caps or run count missing"
same_old plan; ok

# 2. The probe picks glm and minimax (qwen reads nothing, deepseek writes DSML); the re-judge runs gpt + those two on
#    all six runs into the new tree, then the report; the old runs stay as they were.
fresh 2
sut FAKE_MODES=qwen3-coder-next=noread,deepseek-3.2=dsml || fail "pick: exit $?"
[ "$(judge_calls qwen3-coder-next,deepseek-3.2,glm-5,minimax-m2.5)" = 4 ] || fail "pick: not 4 probe calls"
grep -q '^PICK glm-5,minimax-m2.5$' "$T/out" || fail "pick: wrong pick"
grep -qE '^qwen3-coder-next +qwen +0 of 4 +0 +0 of 4' "$T/out" && grep -qE '^deepseek-3.2 +deepseek +0 of 4 +4 +0 of 4' "$T/out" \
  && grep -qE '^glm-5 +glm +4 of 4 +12 +4 of 4 .* qualifies' "$T/out" || fail "pick: summary rows wrong"
[ "$(judge_calls gpt-5.6-luna,glm-5,minimax-m2.5)" = 6 ] || fail "pick: not 6 re-judge calls"
! grep -q "^judge $S/runs/" "$CALLS" || fail "pick: judged an old run dir"
[ -e "$S/rejudge/runs/B/t12-parallel-backlog/vanilla/r1/judgments.json" ] || fail "pick: no new judgments"
[ ! -e "$S/rejudge/runs/B/t12-parallel-backlog/vanilla/r1/judge/raw" ] && [ -e "$S/rejudge/runs/B/t12-parallel-backlog/vanilla/r1/judge/cache/gpt.json" ] \
  || fail "pick: copy kept raw or lost the cache"
grep -q "^report .* $S/report-rejudge" "$CALLS" || fail "pick: no report to report-rejudge"
grep -q 'families row: | Judge families' "$S/rejudge.log" || fail "pick: no families row in the log"
grep -q 'probe spent USD 8 of 10' "$S/rejudge.log" || fail "pick: probe spend not counted from the new lines only (16 x 0.5, the old 0.9 lines left out)"
same_old pick; ok
# A rerun resumes: no judge call.
: > "$CALLS"; sut FAKE_MODES=qwen3-coder-next=noread,deepseek-3.2=dsml || fail "resume: exit $?"
! grep -q '^judge ' "$CALLS" || fail "resume: judged again"
same_old resume; ok

# 3. Only glm reads: STOP, no re-judge call, no report.
fresh 3
if sut FAKE_MODES=qwen3-coder-next=noread,deepseek-3.2=dsml,minimax-m2.5=noread; then fail "one reader: exit 0"; fi
grep -q 'STOP: 1 of the probe families read' "$T/out" && grep -q 'the re-judge does not start' "$T/out" || fail "one reader: no stop line"
! grep -q 'gpt-5.6-luna' "$CALLS" && ! grep -q '^report' "$CALLS" || fail "one reader: step 3 ran"
same_old one-reader; ok

# 4. The probe cap: USD 1 a call, cap 6, reserve 1. Run 1 spends 4; run 2 gets a budget of 1, the bench guard stops it
#    after one call (5); spend never passes 6.
fresh 4
if sut FAKE_USD=1 PROBE_CAP=6 PROBE_RESERVE=1; then fail "probe cap: exit 0"; fi
spent=$(node "$HERE/../prompt-fixes/rejudge.js" spent "$S/rejudge/probe/runs" "$(cat "$S/rejudge/started-at")")
[ "$spent" = 5 ] || fail "probe cap: spent $spent, want 5"
grep -q 'judge exit 3' "$T/out" && ! grep -q 'gpt-5.6-luna' "$CALLS" || fail "probe cap: no stop or step 3 ran"
same_old probe-cap; ok

# 5. The re-judge cap: USD 1 a call, cap 7, reserve max(1, 1.5 x 1) = 1.5. Runs 1 and 2 spend 3 each; run 3 may not
#    start (6 + 1.5 > 7).
fresh 5
if sut FAKE_USD=1 PROBE_RESERVE=1 PROBE_CAP=20 REJUDGE_CAP=7; then fail "re-judge cap: exit 0"; fi
grep -q 'STOP: cap: USD 6 spent of 7' "$T/out" || fail "re-judge cap: no cap stop"
[ "$(judge_calls gpt-5.6-luna,qwen3-coder-next,deepseek-3.2)" = 2 ] || fail "re-judge cap: not 2 re-judge calls"
spent=$(node "$HERE/../prompt-fixes/rejudge.js" spent "$S/rejudge/runs" "$(cat "$S/rejudge/started-at")")
[ "$spent" = 6 ] || fail "re-judge cap: spent $spent"
! grep -q '^report' "$CALLS" || fail "re-judge cap: report ran"
same_old rejudge-cap; ok

# 6. The chain mid-judge and a held lock refuse before any call.
fresh 6
printf '[02:37] judge: start\n' > "$S/rest.log"
if sut; then fail "mid-judge: exit 0"; fi
grep -q 'STOP: the run-study-rest chain is mid-judge' "$T/out" && [ ! -s "$CALLS" ] || fail "mid-judge: did not refuse"
printf '[02:37] judge: start\n[06:39] judge: ok\n[06:41] cc paid: start\n' > "$S/rest.log"
exec 7> "$S/own.lock"; flock 7
if sut; then fail "lock: exit 0"; fi
grep -q 'STOP: another prompt-fix step holds' "$T/out" && [ ! -s "$CALLS" ] || fail "lock: did not refuse"
exec 7>&-
same_old refusals; ok

echo "ALL PASS ($pass cases)"
