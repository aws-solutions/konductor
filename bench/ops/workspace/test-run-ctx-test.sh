#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Stub test of run-ctx-test.sh (the context-fix test): a fake bench.js, a fake kiro-cli, a small test manifest, stand-in frozen arms and a stand-in
# v5q folder (the pass 9 arm and its runs) replace the real ones, so no model call or spend happens. Cases: overrides need a test lock; --plan
# lists the cells, the cap, the worst case and the arm hashes and writes no run; a manifest cap above 1,600 is refused; the paid path waits holding
# no lock, then runs every cell in order with its arm, the hard limit, the seed and t6's timeout, holding the queue and prompt-fix locks, writes the
# report (hidden tests, the t6 scope tests, overhead) and resumes with no call; the stop rule ends a cell; A/A drift stops the test; a cap stop ends
# it partial with a PARTIAL report; a wrong kiro-cli sha, a changed arm tree and a pass 9 arm of another hash stop it; a bad argument exits 64;
# selection cells get their written tasks folder, --stop-on first-load and --max-tool-calls 4, and a missing selection task stops the test.
#   bash test-run-ctx-test.sh
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
SUT=$HERE/run-ctx-test.sh
BENCH_REAL=$(cd "$HERE/../.." && pwd -P)
T=$(mktemp -d "${KIROCREW_SCRATCH:-${TMPDIR:-/tmp}}/test-ctx.XXXX")
trap 'rm -rf "$T"' EXIT
CALLS=$T/calls
pass=0
fail() { echo "FAIL: $*"; echo "--- out"; cat "$T/out" 2>/dev/null; echo "--- calls"; head -5 "$CALLS" 2>/dev/null; exit 1; }
ok() { pass=$((pass + 1)); }

REPO=$T/repo; mkdir -p "$REPO"; ln -s "$BENCH_REAL" "$REPO/bench"
HASH=$(printf 'b%.0s' $(seq 64))
# The test manifest: two arms, an A/A cell, small cap, limit and stop numbers.
cat > "$T/manifest.json" <<EOF
{ "study": "stub", "cap": ${CAP_T:-200}, "runLimit": 10, "runFloor": 5, "forecastFactor": 1, "stopAfter": 2, "stopPoints": 10, "driftPoints": 10,
  "base": { "arm": "konductor-adaptive-v5q", "vanilla": "vanilla", "variantHash": "$HASH", "benchSha": "040d3a11421bec977b8df348076ec448505cbb16" },
  "arms": [ { "name": "ctx-a", "with": "v5q", "draft": "aaaa" }, { "name": "ctx-b", "with": "v5q", "draft": "bbbb" } ],
  "cells": [ { "arm": "ctx-a", "task": "t6-req-data-export", "runs": 3, "mean": 5 },
             { "arm": "konductor-adaptive-v5q", "task": "t6-req-data-export", "runs": 2, "mean": 5, "aa": true },
             { "arm": "ctx-b", "task": "t2-dr-rate-limits", "runs": 2, "mean": 5 } ],
  "timeouts": { "t6-req-data-export": 1200 },
  "scopeTests": { "t6-req-data-export": { "file": "bench/packs/konductor/scenarios/t6/hidden/t6-req-data-export/hidden/grounded.test.js", "helpers": ["bench/scenarios/lib/hidden/doc-key.js"],
    "tests": ["defines the customer record families in the archive", "keeps secrets and other tenants out of the archive"] } } }
EOF
cat > "$T/bench.js" <<'EOF'
const fs = require('fs'); const path = require('path');
const [cmd, ...rest] = process.argv.slice(2);
const opt = (k) => { const i = rest.indexOf('--' + k); return i < 0 ? null : rest[i + 1]; };
const held = (f) => !!f && require('child_process').spawnSync('flock', ['-n', f, 'true']).status !== 0;
fs.appendFileSync(process.env.CALLS, `${cmd} qheld=${held(process.env.QLOCK) ? 'yes' : 'no'} oheld=${held(process.env.OLOCK) ? 'yes' : 'no'} suite=${opt('suite')} tasks=${opt('tasks')} arms=${opt('arms')} off=${opt('replicate-offset')} seed=${opt('seed')} timeout=${opt('timeout-sec')} limit=${opt('run-credit-limit')} mode=${opt('run-credit-limit-mode')} kiro=${opt('kiro-bin')} extra=${opt('extra-tasks')} stopon=${opt('stop-on')} mtc=${opt('max-tool-calls')} floor=${opt('censored-floor')} gw=${/^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.BENCH_GATEWAY_URL || '') && /^[0-9a-f]{48}$/.test(process.env.BENCH_GATEWAY_TOKEN || '') ? 'yes' : 'no'} leak=${Object.entries(process.env).filter(([k, v]) => /^AWS_(ACCESS|SECRET|SESSION|PROFILE|CONFIG|SHARED|BEARER)/.test(k) || /ASIA|hosttok|ent-secret|ent-token|^sk$|^tok$/.test(v)).length} gwlive=${process.env.BENCH_GATEWAY_URL ? require('child_process').spawnSync('curl', ['-s', '-o', '/dev/null', '-w', '%{http_code}', '-X', 'POST', process.env.BENCH_GATEWAY_URL + '/x']).stdout : 'none'} skill=${opt('skill')} resume=${rest.includes('--resume') ? 'yes' : 'no'} rerr=${rest.includes('--resume-errors') ? 'yes' : 'no'} claude=${opt('claude-bin')} busd=${opt('budget-usd')} rbusd=${opt('run-budget-usd')} keys=${process.env.AWS_ACCESS_KEY_ID ? 'yes' : 'no'}\n`);
if (cmd === 'cap' && rest[0] === 'select') {
  // cap select --write-tasks DIR: one task file per id in FAKE_SEL_TASKS
  const dir = opt('write-tasks'); fs.mkdirSync(dir, { recursive: true });
  for (const id of String(process.env.FAKE_SEL_TASKS || '').split(',').filter(Boolean)) fs.writeFileSync(path.join(dir, id + '.json'), '{}');
}
if (cmd === 'cap' && rest[0] === 'variant') {
  // cap variant --scratch DIR --base REF [--overlay skill:NAME=DIR ...]: logs its arguments and the SKILL.md of each overlay, builds a one-file tree
  const dir = path.join(opt('scratch'), 'tree'); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'x'), rest.join(' '));
  const ov = rest.map((a, i) => (rest[i - 1] === '--overlay' ? a : null)).filter(Boolean);
  fs.appendFileSync(process.env.CALLS + '.variant', `base=${opt('base')} overlays=${ov.map((o) => o.split('=')[0] + ':' + fs.readFileSync(path.join(o.split('=')[1], 'SKILL.md'), 'utf8').trim() + ':' + fs.existsSync(path.join(o.split('=')[1], 'references', 'r.md'))).join(',')} asis=${rest.includes('--as-is')}\n`);
  console.log(JSON.stringify({ dir, meta: { variantHash: 'vh' + ov.length }, verify: { ok: true } }));
}
if (cmd === 'run' && rest.includes('--prepare-only')) { console.log('prepare-only: ' + String(opt('arms')).split(',').length + ' arm(s) built and trial-installed, 0 failed; no agent was started'); process.exit(Number(process.env.FAKE_PREP_EXIT || 0)); }
if (cmd === 'run') {
  if (process.env.BENCH_GATEWAY_URL) fs.appendFileSync(process.env.CALLS + '.gw', `${process.env.BENCH_GATEWAY_URL}\n`);
  if (opt('claude-bin')) fs.appendFileSync(process.env.CALLS + '.tmp', `${process.env.TMPDIR || ''}\n`); // the TMPDIR a Claude Code run gets
  const out = opt('out'); fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'run-config.json'), '{}');
  const credits = Number(process.env.FAKE_CREDITS || 3);
  const usd = !!opt('claude-bin'); // a Claude Code run is charged in USD: ledger unit usd, result costUsd and no credits
  fs.appendFileSync(path.join(out, 'credit-ledger.jsonl'), JSON.stringify({ at: new Date().toISOString(), kind: 'run', unit: usd ? 'usd' : 'credits', ...(usd ? { usd: credits } : { credits, charged: credits }), cached: false, ok: true }) + '\n');
  const arm = String(opt('arms')).split('=')[0]; const task = opt('tasks');
  const d = path.join(out, arm, task, '1'); fs.mkdirSync(path.join(d, 'workspace', 'docs'), { recursive: true });
  const passed = (JSON.parse(process.env.FAKE_HIDDEN || '{}'))[arm] ?? 7;
  // a selection task (trg-...): stopped at its first skill load, the skills FAKE_LOAD names for the arm
  const sel = task.startsWith('trg-') ? { status: 'error', flags: ['earlyStopped'], capInvocation: {}, hiddenTests: null,
    skillsLoaded: ((JSON.parse(process.env.FAKE_LOAD || '{}'))[arm] ?? []).map((name) => ({ name })), triggerQuery: { queryId: task.replace(/^trg-skill-s-/, ''), expect: task.includes('-load-') ? 'load' : 'none', rep: 1 } } : {};
  fs.writeFileSync(path.join(d, 'result.json'), JSON.stringify({ armId: arm, taskId: task, credits: usd ? null : credits, costUsd: usd ? credits : undefined, hiddenTests: { passed, total: 10 }, skillBytesLoaded: 2048, ...sel }));
  fs.writeFileSync(path.join(d, 'workspace', 'docs', 'requirements.md'), '# r\n');
  process.exit(Number(process.env.FAKE_EXIT || 0));
}
EOF
printf '#!/bin/sh\nexit 0\n' > "$T/kiro"; chmod +x "$T/kiro"
KSHA=$(sha256sum "$T/kiro" | cut -d' ' -f1)
S4=$T/v4; V5Q=$S4/followup/v5q; CT=$T/ct; QDIR=$T/qdir; RR=$T/rr; RT=$T/rt
H="$BENCH_REAL/ops/prompt-fixes/ctxtest.js"
baseline_run() { # TASK ARM REP PASSED: one v5q run with its result.json
  local d=$V5Q/runs/V5Q/$1/$2/r$3/$2/$1/1; mkdir -p "$d"
  echo "{\"armId\":\"$2\",\"credits\":5,\"hiddenTests\":{\"passed\":$4,\"total\":10}}" > "$d/result.json"
}
fresh() {
  rm -rf "$S4" "$CT" "$QDIR" "$RR" "$RT" "$T/db" "$T/lock" "$T/qlock" "$T/heavy" "$T/refused"; mkdir -p "$QDIR" "$T/trees/p9" "$T/trees/a" "$T/trees/b"; : > "$CALLS"
  echo p9 > "$T/trees/p9/x"; echo a > "$T/trees/a/x"; echo b > "$T/trees/b/x"
  node "$BENCH_REAL/ops/prompt-fixes/v5q-plan.js" freeze "$V5Q" "konductor-adaptive-v5q=dir:$T/trees/p9" "${1:-$HASH}" abc def
  CTX_MANIFEST=$T/manifest.json node "$H" freeze "$CT/arms" ctx-a "ctx-a=dir:$T/trees/a" h1 b1 k aaaa > /dev/null
  CTX_MANIFEST=$T/manifest.json node "$H" freeze "$CT/arms" ctx-b "ctx-b=dir:$T/trees/b" h2 b1 k bbbb > /dev/null
  for r in 1 2 3; do baseline_run t6-req-data-export konductor-adaptive-v5q $r 7; baseline_run t6-req-data-export vanilla $r 8; baseline_run t2-dr-rate-limits konductor-adaptive-v5q $r 6; done
}
run() {
  R=${R_T:-$REPO} CT=${CT_T:-$CT} S4=$S4 QDIR=$QDIR QUEUE_LOCK=$T/qlock REST_LOCK=$T/rest.lock RR=$RR RT=$RT DBROOT=$T/db OWN_LOCK=$T/lock HEAVY_LOCK=$T/heavy BENCH_JS=$T/bench.js KBIN=$T/kiro \
    KBIN_PIN=${KBIN_PIN_T:-$KSHA} CACHE=$T/cache CTX_MANIFEST=${MAN_T:-$T/manifest.json} REFS_REFUSED_FILE=$T/refused HOST_CHECK=0 GIT_CHECK=0 POLL_S=${POLL_T:-0} QWAIT_MAX=${QWAIT_T:-2} \
    WAIT_MAX=0 WAIT_STEP=0 CALLS=$CALLS QLOCK=$T/qlock OLOCK=$T/lock FAKE_CREDITS=${FAKE_CREDITS:-3} FAKE_HIDDEN=${FAKE_HIDDEN:-} FAKE_EXIT=${FAKE_EXIT:-0} \
    FAKE_SEL_TASKS=${FAKE_SEL_TASKS:-} FAKE_LOAD=${FAKE_LOAD:-} DEBT_PAID_STATE=$T/debtpaid bash "$SUT" "$@" > "${OUT_T:-$T/out}" 2>&1
}
nruns() { grep '^run ' "$CALLS" | grep -vc ' off=null'; } # a --prepare-only call has no replicate offset
touch "$T/rest.lock"

# 1. the overrides need a test lock
(cd "$T" && R=$REPO bash "$SUT" --plan > "$T/out" 2>&1); [ $? = 2 ] && grep -q 'refusing: R is set' "$T/out" || fail "overrides without a test lock were not refused"
(cd "$T" && CTX_MANIFEST=$T/manifest.json bash "$SUT" --plan > "$T/out" 2>&1); [ $? = 2 ] || fail "CTX_MANIFEST without a test lock was not refused"
ok

# 2. --plan: the cells, the cap, the worst case, the arm hashes; no run, no bench call, the frozen arms are not rebuilt
fresh; run --plan || fail "--plan exit: $(tail -3 "$T/out")"
for s in '  t6-req-data-export ctx-a x3' '  t6-req-data-export konductor-adaptive-v5q x2' '  t2-dr-rate-limits ctx-b x2' 'runs: 7, one bench call each' 'cap: 200 credits (approved 1600; no cap flag); hard run limit 10 a run, floor 5' \
  'worst case: 70 credits if every run hit its limit' 'last run: a cap of at least 40 credits lets all 7 runs start (the 6 before the last at their price, plus the floor 10); cap 200: ok' 'arm ctx-a: variant hash h1, tree hash ' 'draft aaaa' 'the frozen pass 9 arm, variant hash bbbbbbbbbbbb' 'check: arms frozen with intact trees' 'now: all free'; do
  grep -qF -- "$s" "$T/out" || fail "--plan lacks '$s'"
done
[ ! -e "$CT/runs" ] && [ ! -s "$CALLS" ] || fail "--plan ran or wrote runs"
ok

# 3. a manifest cap above the approved 1,600 is never used: the plan says so and a start stops
fresh; sed -i 's/"cap": 200/"cap": 1700/' "$T/manifest.json"
run --plan; grep -q 'above the approved 1600 credits' "$T/out" || fail "plan did not refuse the raised cap"
run --foreground; [ $? = 1 ] && grep -q 'a cap is never raised here' "$T/out" && [ "$(nruns)" = 0 ] || fail "a raised cap started"
sed -i 's/"cap": 1700/"cap": 200/' "$T/manifest.json"
ok

# 4. the paid path: 7 runs in order with their arms, the hard limit, the seed and t6's timeout, both locks held; the report; resume calls nothing
fresh; run --foreground || fail "foreground exit: $(tail -3 "$T/out")"
[ "$(nruns)" = 7 ] || fail "expected 7 runs, got $(nruns)"
[ "$(grep -c 'qheld=yes oheld=yes suite=pack' "$CALLS")" = 7 ] && [ "$(grep -c 'seed=20261127 ' "$CALLS")" = 7 ] && [ "$(grep -c 'limit=10 mode=hard' "$CALLS")" = 7 ] && grep -q "kiro=$T/kiro" "$CALLS" || fail "run flags: $(head -2 "$CALLS")"
sed -n 1p "$CALLS" | grep -q "tasks=t6-req-data-export arms=ctx-a=dir:$T/trees/a off=0 .*timeout=1200 " || fail "first run: $(sed -n 1p "$CALLS")"
sed -n 4p "$CALLS" | grep -q "tasks=t6-req-data-export arms=konductor-adaptive-v5q=dir:$T/trees/p9 off=0 " || fail "the A/A cell does not run the frozen pass 9 arm: $(sed -n 4p "$CALLS")"
sed -n 7p "$CALLS" | grep -q "tasks=t2-dr-rate-limits arms=ctx-b=dir:$T/trees/b off=1 seed=20261127 timeout=null " || fail "last run: $(sed -n 7p "$CALLS")"
grep -q '| t6-req-data-export | pass 9 (v5q) | 3 | 70 |' "$CT/report/report.md" && grep -q '| t6-req-data-export | ctx-a | 3 | 70 |' "$CT/report/report.md" && grep -q '| t6-req-data-export | pass 9 A/A | 2 |' "$CT/report/report.md" || fail "report table: $(cat "$CT/report/report.md")"
grep -q '## t6-req-data-export: the scope tests' "$CT/report/report.md" && grep -q '| ctx-a | 3 | 0 of 3 | 0 of 3 |' "$CT/report/report.md" || fail "report scope tests: $(cat "$CT/report/report.md")"
flock -n "$T/qlock" true && flock -n "$T/lock" true || fail "a lock was not released at the end"
: > "$CALLS"; run --foreground || fail "resume exit"; [ "$(nruns)" = 0 ] || fail "resume called the bench"
ok

# 5. the stop rule: ctx-a at 20% after 2 runs, more than 10 points under pass 9's 70% and outside its range: the cell stops, the rest runs
fresh; FAKE_HIDDEN='{"ctx-a":2}' run --foreground || fail "stop rule exit: $(tail -3 "$T/out")"
[ "$(grep -c 'arms=ctx-a=' "$CALLS")" = 2 ] && [ "$(nruns)" = 6 ] || fail "the cell did not stop after 2 runs: $(nruns) runs"
grep -q 'cell stopped by the rule: t6-req-data-export ctx-a: hidden tests 20% after 2 runs' "$T/out" && grep -q '## Cells the stop rule ended' "$CT/report/report.md" || fail "stop rule message or report section"
ok

# 6. drift: the A/A cell at 20% against pass 9's 70%: the baseline is stale, the test stops after the A/A runs and tells
fresh; FAKE_HIDDEN='{"konductor-adaptive-v5q":2}' run --foreground; [ $? = 1 ] || fail "drift should stop"
grep -q 'the baseline is stale; rerun vanilla' "$T/out" && [ "$(nruns)" = 5 ] && [ -s "$CT/report/report.md" ] || fail "drift: $(nruns) runs; $(tail -2 "$T/out")"
ok

# 7. cap: 60 credits a run and cap 200: three runs start (180 spent, 20 left under the 60 seen), then a partial end with a PARTIAL report
fresh; FAKE_CREDITS=60 run --foreground; [ $? = 4 ] || fail "cap should end partial (exit 4): $(tail -2 "$T/out")"
[ "$(nruns)" = 3 ] && grep -q 'cap: 180 credits spent of 200; 20 left is under the 60 a run may cost' "$T/out" || fail "cap stop: $(nruns) runs"
head -n 1 "$CT/report/report.md" | grep -q '^> PARTIAL: the context-fix test stopped at its cap: 3 of 7 runs done, spent 180 of 200 credits; not run: ' || fail "report head: $(head -n 1 "$CT/report/report.md")"
ok

# 8. waits, holding no lock: the owner queue and study R hold their locks; each stops after its checks and calls nothing
fresh; ( flock -x 9; sleep 5 ) 9> "$T/qlock" & P1=$!; sleep 0.5
run --foreground; [ $? = 1 ] && grep -q 'waiting for the owner queue' "$T/out" && grep -q 'still waiting after 2 checks' "$T/out" && [ "$(nruns)" = 0 ] || fail "queue wait: $(tail -2 "$T/out")"
flock -n "$T/lock" true || fail "a waiting start held the prompt-fix lock"
wait "$P1"
fresh; mkdir -p "$RR/report"; echo '{}' > "$RR/report/refs-report.json"; ( flock -x 9; sleep 3 ) 9> "$RR/wait.lock" & P2=$!; sleep 0.3
POLL_T=1 QWAIT_T=30 run --foreground || fail "wait then run: $(tail -2 "$T/out")"
grep -q 'waiting for study R' "$T/out" && [ "$(nruns)" = 7 ] || fail "study R wait"
wait "$P2"
# the restart chain's batches and plant jobs (P1 to P4, CC, OC, CA) come before this test: a held batch lock is waited for too
fresh; mkdir -p "$T/db/CC"; ( flock -x 9; sleep 5 ) 9> "$T/db/CC/wait.lock" & P3=$!; sleep 0.3
run --foreground; [ $? = 1 ] && grep -q 'waiting for batch CC' "$T/out" && [ "$(nruns)" = 0 ] || fail "batch CC wait: $(tail -2 "$T/out")"
wait "$P3"
# a chain job that started and stopped without being done is not free (2026-12-02 15:18: study R stopped on a service error, every
# waiter after it stopped, and the ctx test started): the test stops and names it; a done job lets it start
fresh; mkdir -p "$RR/runs"; : > "$RR/wait.lock"
run --foreground; [ $? = 1 ] && grep -q 'study R ended without its report' "$T/out" && [ "$(nruns)" = 0 ] || fail "stopped R: $(tail -2 "$T/out")"
fresh; mkdir -p "$T/db/CC"; : > "$T/db/CC/wait.lock"
run --foreground; [ $? = 1 ] && grep -q 'batch CC ended without its done mark' "$T/out" && [ "$(nruns)" = 0 ] || fail "stopped CC: $(tail -2 "$T/out")"
fresh; mkdir -p "$T/db/CC" "$RT"; : > "$T/db/CC/wait.lock"; touch "$T/db/CC/done"; : > "$RT/wait.lock"; touch "$RT/GATE_REFUSED"
run --foreground || fail "done chain jobs: $(tail -2 "$T/out")"; [ "$(nruns)" = 7 ] || fail "done chain: $(nruns) runs"
ok

# 9. a wrong kiro-cli sha, a changed arm tree, a pass 9 arm of another hash: nothing starts
fresh; KBIN_PIN_T=deadbeef run --foreground; [ $? = 1 ] && grep -q 'is not the pinned kiro-cli' "$T/out" && [ "$(nruns)" = 0 ] || fail "wrong sha"
fresh; echo edit >> "$T/trees/b/x"; run --foreground; [ $? = 1 ] && grep -q 'arm ctx-b tree .* changed after it was frozen' "$T/out" && [ "$(nruns)" = 0 ] || fail "changed tree: $(tail -2 "$T/out")"
fresh "$(printf 'c%.0s' $(seq 64))"; run --foreground; [ $? = 1 ] && grep -q 'has variant hash cccccccccccc, not bbbbbbbbbbbb' "$T/out" && [ "$(nruns)" = 0 ] || fail "wrong pass 9 hash: $(tail -2 "$T/out")"
ok

# 10. a failed run stops the test; a bad argument exits 64
fresh; FAKE_EXIT=7 run --foreground; [ $? = 1 ] && grep -q 'bench exit 7' "$T/out" && [ "$(nruns)" = 1 ] || fail "exit 7"
sed -n 1p "$CALLS" | grep -q ' resume=no rerr=no' || fail "a first start passed a resume flag: $(sed -n 1p "$CALLS")"
# the rerun redoes the errored run (D-400: pr427-more r5): --resume alone keeps an errored cell, so the run would be marked done
: > "$CALLS"; run --foreground || fail "rerun after a failed run: $(tail -2 "$T/out")"
sed -n 1p "$CALLS" | grep -q ' resume=yes rerr=yes' || fail "the rerun does not redo the errored run: $(sed -n 1p "$CALLS")"
run --budget 5; [ $? = 64 ] || fail "usage exit"
ok

# 11. a second plan file (the #427 test's shape): its own cells on a task with no v5q run, where its own pass 9 cell is the A side for the
#     stop rule, and an `after` test: it waits while that test holds its lock, stops when that test ended without its report, runs after it
cat > "$T/manifest2.json" <<EOF
{ "study": "stub2", "cap": 200, "runLimit": 10, "runFloor": 5, "forecastFactor": 1, "stopAfter": 2, "stopPoints": 10, "driftPoints": 10, "after": ["$T/other"],
  "base": { "arm": "konductor-adaptive-v5q", "vanilla": "vanilla", "variantHash": "$HASH", "benchSha": "040d3a11421bec977b8df348076ec448505cbb16" },
  "arms": [ { "name": "ctx-a", "with": "v5q", "draft": "aaaa" } ],
  "cells": [ { "arm": "konductor-adaptive-v5q", "task": "t8-bug-retry-storm", "runs": 2, "mean": 5 }, { "arm": "ctx-a", "task": "t8-bug-retry-storm", "runs": 3, "mean": 5 } ],
  "timeouts": {}, "scopeTests": {}, "report": { "testFirst": true } }
EOF
fresh; rm -rf "$T/other"; mkdir -p "$T/other"; ( flock -x 9; sleep 4 ) 9> "$T/other/wait.lock" & P4=$!; sleep 0.3
MAN_T=$T/manifest2.json run --foreground; [ $? = 1 ] && grep -q "waiting for the test in $T/other" "$T/out" && [ "$(nruns)" = 0 ] || fail "after wait: $(tail -2 "$T/out")"
wait "$P4"
MAN_T=$T/manifest2.json run --foreground; [ $? = 1 ] && grep -q "the test in $T/other ended without its report" "$T/out" && [ "$(nruns)" = 0 ] || fail "after stopped: $(tail -2 "$T/out")"
mkdir -p "$T/other/report"; echo 'done' > "$T/other/report/report.md"
MAN_T=$T/manifest2.json FAKE_HIDDEN='{"ctx-a":2}' run --foreground || fail "second plan exit: $(tail -3 "$T/out")"
[ "$(grep -c 'arms=konductor-adaptive-v5q=' "$CALLS")" = 2 ] && [ "$(grep -c 'arms=ctx-a=' "$CALLS")" = 2 ] || fail "second plan cells: $(nruns) runs"
grep -q 'cell stopped by the rule: t8-bug-retry-storm ctx-a: hidden tests 20% after 2 runs, more than 10 points under pass 9.s 70%' "$T/out" || fail "own A side stop: $(grep 'stop' "$T/out" | tail -2)"
grep -q '## A test written before the code' "$CT/report/report.md" || fail "no test-first section"
MAN_T=$T/manifest2.json run --plan; grep -q "after: $T/other (each must be done" "$T/out" || fail "plan lacks after"
# an interleaved plan runs rep 1 of every cell, then rep 2 and so on, so a partial end leaves both sides even
sed 's/"report": { "testFirst": true } }/"report": { "testFirst": true }, "order": "interleave" }/' "$T/manifest2.json" > "$T/manifest3.json"
fresh; rm -rf "$T/other"
MAN_T=$T/manifest3.json run --foreground || fail "interleave exit: $(tail -3 "$T/out")"
[ "$(sed -n 's/.* tasks=\([^ ]*\) arms=\([^=]*\)=.* off=\([0-9]*\) .*/\2:\3/p' "$CALLS" | paste -sd' ' -)" = "konductor-adaptive-v5q:0 ctx-a:0 konductor-adaptive-v5q:1 ctx-a:1 ctx-a:2" ] || fail "interleave order: $(sed -n 's/.* arms=\([^=]*\)=.* off=\([0-9]*\) .*/\1:\2/p' "$CALLS" | paste -sd' ' -)"
MAN_T=$T/manifest3.json run --plan; grep -q 'order: interleaved by run' "$T/out" && grep -q 'stop rule: after 2 runs a cell stops if more than 10 points' "$T/out" || fail "plan lacks the order or the stop rule"
# a test is named by its plan file: an unknown or malformed name is a usage error
run --test no-such-test --plan; [ $? = 64 ] && grep -q 'no plan file' "$T/out" || fail "unknown test"
run --test 'Bad/Name' --plan; [ $? = 64 ] || fail "bad test name"
ok

# 12. selection cells (the #433 pilot's shape): the plan writes the skill's frozen selection requests as tasks once (cap select --write-tasks
#     into the test folder); each run gets that folder, --stop-on first-load and --max-tool-calls 4; the report scores the first loads;
#     a cell whose task the folder lacks stops before any run
SEL1=trg-skill-s-s-sel-load-0; SEL2=trg-skill-s-s-sel-none-1
cat > "$T/manifest4.json" <<EOF
{ "study": "stub4", "cap": 200, "runLimit": 10, "runFloor": 11, "earlyStopFloor": 2.3, "forecastFactor": 1, "stopAfter": 2, "stopPoints": 10, "driftPoints": 10,
  "base": { "arm": "konductor-adaptive-v5q", "vanilla": "vanilla", "variantHash": "$HASH", "benchSha": "040d3a11421bec977b8df348076ec448505cbb16" },
  "arms": [ { "name": "ctx-a", "with": "v5q", "draft": "aaaa" } ],
  "cells": [ { "arm": "konductor-adaptive-v5q", "task": "$SEL1", "runs": 1, "mean": 2, "selection": "s" }, { "arm": "ctx-a", "task": "$SEL1", "runs": 1, "mean": 2, "selection": "s" },
             { "arm": "konductor-adaptive-v5q", "task": "$SEL2", "runs": 1, "mean": 2, "selection": "s" }, { "arm": "ctx-a", "task": "$SEL2", "runs": 1, "mean": 2, "selection": "s" } ],
  "timeouts": {}, "scopeTests": {} }
EOF
fresh; MAN_T=$T/manifest4.json FAKE_SEL_TASKS=$SEL1,$SEL2 run --plan || fail "selection plan exit: $(tail -3 "$T/out")"
grep -q "selection tasks: s in $CT/selection-tasks/s" "$T/out" && [ -s "$CT/selection-tasks/s/$SEL1.json" ] && [ "$(nruns)" = 0 ] || fail "selection plan: $(grep selection "$T/out")"
grep -q '^cap qheld=no .* skill=s resume=no rerr=no claude=null busd=null rbusd=null keys=no$' "$CALLS" || fail "cap select call: $(cat "$CALLS")"
: > "$CALLS"; MAN_T=$T/manifest4.json FAKE_LOAD='{"ctx-a":["s"]}' FAKE_CREDITS=1.5 run --foreground || fail "selection run exit: $(tail -3 "$T/out")"
[ "$(nruns)" = 4 ] && [ "$(grep -c "^run .* extra=$CT/selection-tasks/s stopon=first-load mtc=4 floor=2.3 " "$CALLS")" = 4 ] && ! grep -q '^cap ' "$CALLS" || fail "selection runs: $(cat "$CALLS")"
grep -q '| s | s-sel-load-0 | load | ctx-a | yes | - | 1.5 |' "$CT/report/report.md" && grep -q '| konductor-adaptive-v5q | 0 of 1 | 1 of 1 | 1.5 |' "$CT/report/report.md" || fail "selection report: $(cat "$CT/report/report.md")"
fresh; MAN_T=$T/manifest4.json FAKE_SEL_TASKS=$SEL1 run --foreground; [ $? = 1 ] && grep -q "no selection task $SEL2" "$T/out" && [ "$(nruns)" = 0 ] || fail "missing selection task: $(tail -2 "$T/out")"
ok

# 13. the fit gate (the full skill PR tests, owner 2026-12-04, total 679): with no pilot report, or a pilot price that does
#     not fit, the test exits 'refused: does not fit' with the numbers and makes no run; with a price that fits it runs; the plan
#     prints the gate's line
node -e 'const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); m.fitGate = { pilot: "skillpr-433-pilot", pilotFolder: process.argv[2], factor: 1.2, total: 679, priced: "skillpr-433-full", capped: ["skillpr-435", "skillpr-436"] }; require("fs").writeFileSync(process.argv[3], JSON.stringify(m))' "$T/manifest4.json" "$T/pilot" "$T/manifest5.json"
pilot_run() { local d=$T/pilot/runs/t/a/r1/a/t/1; mkdir -p "$d"; echo "{\"credits\":$1}" > "$d/result.json"; }
fresh; rm -rf "$T/pilot"; pilot_run 1.5
MAN_T=$T/manifest5.json FAKE_SEL_TASKS=$SEL1,$SEL2 run --foreground; [ $? = 1 ] && grep -q 'refused: does not fit: the pilot skillpr-433-pilot has no report yet' "$T/out" && [ "$(nruns)" = 0 ] || fail "gate without a pilot report: $(tail -2 "$T/out")"
mkdir -p "$T/pilot/report"; echo r > "$T/pilot/report/report.md"; pilot_run 2.0
MAN_T=$T/manifest5.json FAKE_SEL_TASKS=$SEL1,$SEL2 run --foreground; [ $? = 1 ] && grep -q 'refused: does not fit: 80 #433 runs at 2.4 .* = 721 over 679; nothing spent' "$T/out" && [ "$(nruns)" = 0 ] || fail "gate over 679: $(tail -2 "$T/out")"
pilot_run 1.5; : > "$CALLS"
MAN_T=$T/manifest5.json FAKE_SEL_TASKS=$SEL1,$SEL2 run --plan; grep -q '^fit gate: fits: 80 #433 runs at 1.8 .* = 673 of 679 (checked again at the start' "$T/out" || fail "plan lacks the gate line: $(grep -i fit "$T/out")"
MAN_T=$T/manifest5.json FAKE_SEL_TASKS=$SEL1,$SEL2 FAKE_CREDITS=1.5 run --foreground || fail "gate that fits: $(tail -3 "$T/out")"
[ "$(nruns)" = 4 ] && grep -q 'fit gate: fits: 80 #433 runs at 1.8' "$T/out" || fail "fitting gate runs: $(nruns); $(grep -i fit "$T/out")"
ok

# 14. the gate reads what a real pilot run writes (Fable 2026-12-04): a pilot-shaped plan run with no CT override writes its plan
#     folder's runs/ and report/report.md, and a gate pointed at that folder prices it; no hand-made pilot files
PF=$T/pf; rm -rf "$PF"
node -e 'const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); m.folder = process.argv[2]; require("fs").writeFileSync(process.argv[3], JSON.stringify(m))' "$T/manifest4.json" "$PF" "$T/manifest6.json"
node -e 'const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); m.fitGate.pilotFolder = process.argv[2]; require("fs").writeFileSync(process.argv[3], JSON.stringify(m))' "$T/manifest5.json" "$PF" "$T/manifest7.json"
fresh; CTX_MANIFEST=$T/manifest6.json node "$H" freeze "$PF/arms" ctx-a "ctx-a=dir:$T/trees/a" h1 b1 k aaaa > /dev/null
CT_KEEP=$CT; CT=
MAN_T=$T/manifest6.json FAKE_SEL_TASKS=$SEL1,$SEL2 run --plan || fail "pilot-shaped plan: $(tail -3 "$T/out")"
MAN_T=$T/manifest6.json FAKE_SEL_TASKS=$SEL1,$SEL2 FAKE_CREDITS=1.5 run --foreground || fail "pilot-shaped run: $(tail -3 "$T/out")"
CT=$CT_KEEP
[ -s "$PF/report/report.md" ] && [ "$(find "$PF/runs" -name result.json | wc -l)" = 4 ] || fail "the pilot run did not write $PF/report/report.md and 4 runs"
fresh; MAN_T=$T/manifest7.json FAKE_SEL_TASKS=$SEL1,$SEL2 run --plan; grep -q '^fit gate: fits: 80 #433 runs at 1.8 (largest pilot run 1.5 x 1.2)' "$T/out" || fail "gate on a real pilot folder: $(grep -i fit "$T/out")"
ok

# 15. the #435 and #436 limit (Fable 2026-12-04): each run gets the hard limit 50; a run charged 51 is kept as a result, and the next one
#     needs 55 (1.1 x 50) left, so a 100-credit cap stops after it, partial, with nothing more started
node -e 'const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); Object.assign(m, { cap: 100, runLimit: 50, runFloor: 55 }); require("fs").writeFileSync(process.argv[2], JSON.stringify(m))' "$T/manifest.json" "$T/manifest8.json"
fresh; MAN_T=$T/manifest8.json FAKE_CREDITS=51 run --foreground; rc=$?
[ "$rc" = 4 ] && [ "$(nruns)" = 1 ] && grep -q '^run .* limit=50 mode=hard ' "$CALLS" && grep -q '49 left is under the 55 a run may cost' "$T/out" || fail "limit 50: rc $rc, $(nruns) runs; $(tail -2 "$T/out")"
ok

# 16. an arm whose draft is not set yet (the #427 retest before the owner sends the PR head): the plan stops before it builds
#     anything, naming the arm, with no bench call
node -e 'const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); m.arms.push({ name: "ctx-c", with: "v5q", draft: "" }); require("fs").writeFileSync(process.argv[2], JSON.stringify(m))' "$T/manifest.json" "$T/manifest9.json"
fresh; MAN_T=$T/manifest9.json run --plan; rc=$?
[ "$rc" = 1 ] && grep -q 'arm ctx-c has no draft commit yet: set its draft in the plan file' "$T/out" && [ ! -s "$CALLS" ] && [ ! -e "$CT/arms/ctx-c" ] || fail "empty draft: rc $rc; $(tail -2 "$T/out")"
ok

# 17. four chained tests started at the same moment (the owner's 21:28 restart of skillpr-433-pilot, -433-full, -435, -436): q2 runs
#     after q1, q3 after q2, q4 after q3. Each one's lock check took the prompt-fix lock for an instant, so the first test's own take of
#     it failed ('another prompt-fix step holds ...') and the next stopped on 'ended without its report'. Now none stops: each waits
#     for the one before it, and all four run, in order, to their reports. Every folder holds a stale wait.lock, as after the 19:3x stops.
fresh
for i in 1 2 3 4; do
  rm -rf "$T/q$i"; mkdir -p "$T/q$i"; : > "$T/q$i/wait.lock"
  node -e 'const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); Object.assign(m, { arms: [m.arms[0]], cells: [{ arm: "ctx-a", task: "t2-dr-rate-limits", runs: 1, mean: 5 }], after: process.argv[3] ? [process.argv[3]] : [], scopeTests: {}, timeouts: {} }); require("fs").writeFileSync(process.argv[2], JSON.stringify(m))' "$T/manifest.json" "$T/mq$i.json" "$([ "$i" = 1 ] || echo "$T/q$((i - 1))")"
  CTX_MANIFEST=$T/mq$i.json node "$H" freeze "$T/q$i/arms" ctx-a "ctx-a=dir:$T/trees/a" h1 b1 k aaaa > /dev/null
done
# The waiters' lock checks, made sure: a loop takes the prompt-fix lock for 20 ms out of every 40 the whole time. And q1 starts last,
# half a second after the others, so they first see its stale wait.lock unheld with no report, as q1 has not taken it yet.
( while :; do flock -n "$T/lock" sleep 0.02; sleep 0.02; done ) & PROBE=$!
pids=
for i in 2 3 4 1; do
  [ "$i" = 1 ] && sleep 0.5
  CT_T=$T/q$i OUT_T=$T/out$i MAN_T=$T/mq$i.json POLL_T=1 QWAIT_T=60 run --foreground & pids="$pids $!"
done
rcs=; for p in $pids; do wait "$p"; rcs="$rcs $?"; done
kill "$PROBE"; wait "$PROBE" 2> /dev/null
[ "$rcs" = " 0 0 0 0" ] || fail "four at once: exits$rcs; $(for i in 1 2 3 4; do grep -h STOP "$T/out$i"; done | head -4)"
! grep -q 'STOP' "$T/out1" "$T/out2" "$T/out3" "$T/out4" || fail "four at once: a STOP line: $(grep -h STOP "$T"/out[1-4] | head -2)"
for i in 1 2 3 4; do [ -s "$T/q$i/report/report.md" ] || fail "four at once: q$i has no report"; done
for i in 2 3 4; do [ "$T/q$((i - 1))/report/report.md" -ot "$T/q$i/report/report.md" ] || fail "q$i ended before q$((i - 1)): $(head -2 "$T/out$i")"; done
[ "$(nruns)" = 4 ] || fail "four at once: $(nruns) runs"
ok

# 18. --cap N on the start line (the s1-power test, owner 2026-12-04: the owner never edits this script to set a cap): the plan prints it,
#     the runs spend within it, a cap above the script's ceiling is refused with no bench call, and a plan with capAtStart starts only with it
fresh; run --cap 150 --plan || fail "cap flag plan: $(tail -2 "$T/out")"
grep -qF 'cap: 150 credits (--cap; at most 1600)' "$T/out" || fail "plan lacks the flag's cap: $(grep '^cap:' "$T/out")"
# D-383: a cap under the last-run figure is flagged on the plan (the #433 retest stopped 4 runs short at 168 of 184)
run --cap 39 --plan || fail "short cap plan: $(tail -2 "$T/out")"
grep -qF 'last run: a cap of at least 40 credits lets all 7 runs start (the 6 before the last at their price, plus the floor 10); cap 39: SHORT, the last run may not start' "$T/out" || fail "short cap not flagged: $(grep '^last run' "$T/out")"
run --cap 1700 --foreground; rc=$?
[ "$rc" = 64 ] && grep -q -- '--cap 1700 is above the approved 1600 credits' "$T/out" && [ ! -s "$CALLS" ] || fail "cap above the ceiling: rc $rc; $(tail -1 "$T/out")"
run --cap x --plan; [ $? = 64 ] || fail "a cap that is no number"
node -e 'const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); m.capAtStart = true; require("fs").writeFileSync(process.argv[2], JSON.stringify(m))' "$T/manifest.json" "$T/manifest10.json"
fresh; MAN_T=$T/manifest10.json run --plan || fail "capAtStart plan: $(tail -2 "$T/out")"
grep -qF 'cap: a start needs --cap CREDITS, at most 1600 (the cap the owner approves)' "$T/out" || fail "capAtStart plan line: $(grep '^cap:' "$T/out")"
MAN_T=$T/manifest10.json run --foreground; rc=$?
[ "$rc" = 64 ] && grep -q 'a start of this test needs --cap CREDITS' "$T/out" && [ ! -s "$CALLS" ] || fail "capAtStart without --cap: rc $rc; $(tail -1 "$T/out")"
MAN_T=$T/manifest10.json FAKE_CREDITS=3 run --cap 9 --foreground; rc=$?
[ "$rc" = 4 ] && grep -q 'cap: .* spent of 9' "$T/out" && [ "$(nruns)" -le 2 ] || fail "capAtStart with --cap 9: rc $rc, $(nruns) runs; $(tail -2 "$T/out")"
ok

# 19. the futility look end to end (s1-power, Fable 2026-12-04; here 3 runs a cell for speed, 11 in the plan): interleaved pass 9 and
#     ctx-a cells on t6; once both have 3 runs, ctx-a not above pass 9 stops the test with its report, and nothing more is spent; above it,
#     every run goes on
node -e 'const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); Object.assign(m, { arms: [m.arms[0]], order: "interleave", futility: { task: "t6-req-data-export", arm: "ctx-a", after: 3 }, cells: [{ arm: "konductor-adaptive-v5q", task: "t6-req-data-export", runs: 5, mean: 5, aa: true }, { arm: "ctx-a", task: "t6-req-data-export", runs: 5, mean: 5 }] }); require("fs").writeFileSync(process.argv[2], JSON.stringify(m))' "$T/manifest.json" "$T/manifest11.json"
fresh; MAN_T=$T/manifest11.json run --foreground; rc=$?
[ "$rc" = 1 ] && grep -q "futility: ctx-a 70% is not above pass 9's 70% on t6-req-data-export after 3 runs a cell" "$T/out" && [ "$(nruns)" = 6 ] || fail "futile: rc $rc, $(nruns) runs; $(grep -E 'futility|STOP' "$T/out" | tail -2)"
[ -s "$CT/report/report.md" ] || fail "futility stop wrote no report"
spent=$(node "$BENCH_REAL/ops/prompt-fixes/study.js" spent "$CT/runs" | cut -d' ' -f1)
[ "$spent" = 18 ] || fail "futile: spent $spent, want 6 runs at 3 = 18"
fresh; MAN_T=$T/manifest11.json FAKE_HIDDEN='{"ctx-a":9}' run --foreground || fail "not futile: $(tail -2 "$T/out")"
[ "$(nruns)" = 10 ] && ! grep -q 'futility:' "$T/out" || fail "not futile: $(nruns) runs; $(grep futility "$T/out" | tail -1)"
ok

# 20. the recheck gate (s1-power, Fable 2026-12-04: the D-378 recheck of the control task finishes first): with no D-378 results the
#     test waits and stops after QWAIT_MAX checks with no run; with a fail item it is refused, no run; with both calls all pass it runs
node -e 'const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); Object.assign(m, { arms: [m.arms[0]], needsRecheck: { job: "D-378", task: "t6-req-data-export", calls: ["R1", "R2"] }, cells: [{ arm: "ctx-a", task: "t6-req-data-export", runs: 1, mean: 5 }] }); require("fs").writeFileSync(process.argv[2], JSON.stringify(m))' "$T/manifest.json" "$T/manifest12.json"
rc_put() { mkdir -p "$T/debtpaid/D-378/results"; node -e 'const v = process.argv[2]; const items = ["no-method-or-decoy", "fixture-lists-no-answer", "key-matches-fixture", "solvable-from-fixture"].map((c, i) => ({ check: c, verdict: i === 0 ? v : "pass", note: "n" })); require("fs").writeFileSync(process.argv[1], JSON.stringify({ tasks: { "t6-req-data-export": { items } } }))' "$T/debtpaid/D-378/results/$1.json" "$2"; }
rm -rf "$T/debtpaid"; fresh; MAN_T=$T/manifest12.json run --plan || fail "recheck plan: $(tail -2 "$T/out")"
grep -q 'recheck gate: wait: D-378 has no result of R1 yet' "$T/out" || fail "recheck plan line: $(grep -i recheck "$T/out")"
fresh; MAN_T=$T/manifest12.json run --foreground; rc=$?
[ "$rc" = 1 ] && grep -q 'still waiting after 2 checks (D-378 has no result of R1 yet' "$T/out" && [ "$(nruns)" = 0 ] || fail "recheck wait: rc $rc, $(nruns) runs; $(tail -2 "$T/out")"
rc_put R1 pass; rc_put R2 fail
fresh; MAN_T=$T/manifest12.json run --foreground; rc=$?
[ "$rc" = 1 ] && grep -q 'refused: D-378 R2 failed t6-req-data-export: no-method-or-decoy' "$T/out" && [ "$(nruns)" = 0 ] || fail "recheck fail: rc $rc, $(nruns) runs; $(tail -2 "$T/out")"
rc_put R2 pass
fresh; MAN_T=$T/manifest12.json run --foreground || fail "recheck pass: $(tail -2 "$T/out")"
[ "$(nruns)" = 1 ] && grep -q 'recheck gate: passed: D-378 R1, R2 all pass on t6-req-data-export' "$T/out" || fail "recheck pass: $(nruns) runs; $(grep -i recheck "$T/out")"
ok

# 18. a live plan (s3-skill-refs): each arm is built by `cap variant --base` from its own commit, the overlaid skills exported whole from the
#     overlay commit (SKILL.md and references/), no pass 9 edit set, no frozen pass 9 folder and no v5q run needed; --plan shows it, a second
#     --plan rebuilds nothing, and a base commit the repository lacks stops before any bench call
LREPO=$T/lrepo; mkdir -p "$LREPO/skills/code-review/references"; ln -s "$BENCH_REAL" "$LREPO/bench"
git -C "$LREPO" init -q; printf 'bench\n' > "$LREPO/.gitignore"
echo old > "$LREPO/skills/code-review/SKILL.md"; git -C "$LREPO" add .gitignore skills
git -C "$LREPO" -c user.name=t -c user.email=t@t commit -q -m base; C1=$(git -C "$LREPO" rev-parse HEAD)
echo new > "$LREPO/skills/code-review/SKILL.md"; echo ref > "$LREPO/skills/code-review/references/r.md"; git -C "$LREPO" add skills
git -C "$LREPO" -c user.name=t -c user.email=t@t commit -q -m overlay; C2=$(git -C "$LREPO" rev-parse HEAD)
cat > "$T/manifest-live.json" <<EOF
{ "study": "stub-live", "live": true, "cap": 100, "runLimit": 10, "runFloor": 5, "forecastFactor": 1, "stopAfter": 2, "stopPoints": 10, "driftPoints": 10,
  "base": { "arm": "s-a" },
  "arms": [ { "name": "s-a", "base": "$C1" }, { "name": "s-b", "base": "$C1", "overlayRef": "$C2", "overlay": ["code-review"] } ],
  "cells": [ { "arm": "s-a", "task": "t6-req-data-export", "runs": 1, "mean": 5 }, { "arm": "s-b", "task": "t6-req-data-export", "runs": 1, "mean": 5 } ],
  "timeouts": {}, "scopeTests": {} }
EOF
fresh; rm -rf "$S4"; : > "$CALLS.variant"
HOME=$T/fakehome R_T=$LREPO MAN_T=$T/manifest-live.json run --plan; rc=$?
[ "$rc" = 0 ] && grep -qx "base=$C1 overlays= asis=true" "$CALLS.variant" && grep -qx "base=$C1 overlays=skill:code-review:new:true asis=false" "$CALLS.variant" && [ "$(wc -l < "$CALLS.variant")" = 2 ] \
  && grep -q 'live plan: base arm s-a runs here' "$T/out" && grep -q "arm s-b: variant hash vh1, tree hash .*draft ${C2:0:9}" "$T/out" || fail "live plan: rc $rc; $(cat "$CALLS.variant"); $(tail -4 "$T/out")"
HOME=$T/fakehome R_T=$LREPO MAN_T=$T/manifest-live.json run --plan || fail "live plan, second --plan: $(tail -2 "$T/out")"
[ "$(wc -l < "$CALLS.variant")" = 2 ] || fail "a frozen live arm was rebuilt"
node -e 'const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); m.arms[0].base = "f".repeat(40); require("fs").writeFileSync(process.argv[2], JSON.stringify(m))' "$T/manifest-live.json" "$T/manifest-live2.json"
rm -rf "$CT/arms"; : > "$CALLS.variant"
HOME=$T/fakehome R_T=$LREPO MAN_T=$T/manifest-live2.json run --plan; rc=$?
[ "$rc" = 1 ] && grep -q "the draft commit f\{40\} of arm s-a is not in" "$T/out" && [ ! -s "$CALLS.variant" ] || fail "live plan, missing base: rc $rc; $(tail -2 "$T/out")"
ok

# 19. a Claude Code plan ("harness": "claude"; the numbers are USD): cc- arms built as plain trees (base commit, overlay skills whole); the pinned
#     claude binary instead of kiro-cli; short-lived Bedrock keys minted per run (one hour, InvokeModel-only policy) and handed to that one bench
#     call only; no role, or a long-lived key, stops before any run; the cap is in USD (a run starts only while the USD left cover the limit)
printf '#!/bin/sh\nexit 0\n' > "$T/claude"; chmod +x "$T/claude"; CPIN=$(sha256sum "$T/claude" | cut -d' ' -f1)
EXPIRES=$(date -u -d '+1 hour' +%Y-%m-%dT%H:%M:%SZ)
cat > "$T/aws" <<EOF
#!/bin/sh
echo "\$@" >> "$T/aws.log"
printf '{"Credentials":{"AccessKeyId":"%s","SecretAccessKey":"sk","SessionToken":"tok","Expiration":"$EXPIRES"}}' "\${FAKE_KEYID:-ASIATESTKEY}"
EOF
chmod +x "$T/aws"
node -e 'const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); Object.assign(m, { study: "stub-cc", harness: "claude", cap: 1, runLimit: 0.5, runFloor: 0.3 }); m.cells.forEach((c) => { c.mean = 0.4; }); require("fs").writeFileSync(process.argv[2], JSON.stringify(m))' "$T/manifest-live.json" "$T/manifest-cc.json"
# The host shell of the test holds keys of its own (ASIAHOSTLEAK, hosttok): none may reach the bench call, so none reaches the agent.
ccbase() { AWS_ACCESS_KEY_ID=ASIAHOSTLEAK AWS_SESSION_TOKEN=hosttok AWS_PROFILE=hostprofile HOME=$T/fakehome R_T=$LREPO MAN_T=$T/manifest-cc.json CC_BIN=$T/claude CC_PIN=$CPIN QH_AWS=$T/aws KEYS_BASE=$T/keys "$@"; }
# Groups 19 and 20 test the host-sandbox path (the key handling of the gateway); group 21 tests the default, the container.
ccrun() { ccbase "$1" --cc-host-sandbox "${@:2}"; }
mkdir -p "$T/keys"
fresh; rm -rf "$S4"; : > "$CALLS.variant"; : > "$T/aws.log"
ccrun run --plan; rc=$?
[ "$rc" = 0 ] && grep -q 'harness claude' "$T/out" && grep -q 'claude-code pin: ok' "$T/out" && grep -q 'prepare-only: 2 arm(s) built and trial-installed, 0 failed' "$T/out" && grep -q 'check: live plan' "$T/out" && [ ! -s "$CALLS.variant" ] \
  && node -e 'const p = require(process.argv[1]); if (!p.arm.startsWith("cc-s-a=dir:")) process.exit(1)' "$CT/arms/s-a/plan.json" \
  && grep -qx old "$CT/arms/s-a/build/tree/skills/code-review/SKILL.md" && grep -qx new "$CT/arms/s-b/build/tree/skills/code-review/SKILL.md" \
  && [ -f "$CT/arms/s-b/build/tree/skills/code-review/references/r.md" ] && [ ! -f "$CT/arms/s-a/build/tree/skills/code-review/references/r.md" ] \
  || fail "claude plan: rc $rc; $(tail -4 "$T/out")"
[ ! -s "$T/aws.log" ] || fail "--plan minted keys"
ccrun run --cc-auth bedrock-role --foreground; rc=$?
[ "$rc" = 1 ] && grep -q 'needs QH_BEDROCK_ROLE' "$T/out" && [ "$(nruns)" = 0 ] || fail "no role: rc $rc, $(nruns) runs; $(tail -2 "$T/out")"
FAKE_KEYID=AKIALONGLIVED QH_BEDROCK_ROLE=arn:aws:iam::123456789012:role/r ccrun run --cc-auth bedrock-role --foreground; rc=$?
[ "$rc" = 1 ] && grep -q 'the Bedrock gateway did not get keys' "$T/out" && [ "$(nruns)" = 0 ] || fail "long-lived key: rc $rc, $(nruns) runs; $(tail -2 "$T/out")"
: > "$T/aws.log"; : > "$CALLS.tmp"
QH_BEDROCK_ROLE=arn:aws:iam::123456789012:role/r FAKE_CREDITS=0.4 ccrun run --cc-auth bedrock-role --foreground; rc=$?
[ "$rc" = 0 ] && [ "$(nruns)" = 2 ] && [ "$(grep -c "off=0 .* claude=$T/claude busd=[0-9]" "$CALLS")" = 2 ] && [ "$(grep -c ' gw=yes leak=0 gwlive=401 ' "$CALLS")" = 2 ] && [ "$(grep -c ' keys=no$' "$CALLS")" = 2 ] && ! grep -q 'kiro=/' "$CALLS" \
  && grep -q 'rbusd=0.5' "$CALLS" || fail "claude paid: rc $rc, $(nruns) runs; $(tail -3 "$T/out"); $(head -2 "$CALLS")"
[ "$(sort -u "$CALLS.tmp")" = "$CT/tmp" ] || fail "a Claude Code run's TMPDIR must be outside HOME ($CT/tmp): $(sort -u "$CALLS.tmp")"
grep -q 'gateway: cap USD 1 ' "$T/out" || fail "the gateway cap must be what is left of the test's (USD 1 at the first run): $(grep 'gateway' "$T/out" | head -2)"
[ "$(wc -l < "$T/aws.log")" = 2 ] && grep -q -- '--role-arn arn:aws:iam::123456789012:role/r .*--duration-seconds 3600 --policy .*bedrock:InvokeModel' "$T/aws.log" || fail "keys: $(cat "$T/aws.log")"
[ -z "$(ls -A "$T/keys")" ] || fail "the key file was left in $T/keys"
fresh; rm -rf "$S4"; ccrun run --plan || fail "claude plan, second folder: $(tail -2 "$T/out")"; : > "$CALLS"
QH_BEDROCK_ROLE=arn:aws:iam::123456789012:role/r FAKE_CREDITS=0.7 ccrun run --cc-auth bedrock-role --foreground; rc=$?
[ "$rc" = 4 ] && [ "$(nruns)" = 1 ] && grep -q 'spent 0.7 of 1 USD; not run' "$T/out" || fail "usd cap: rc $rc, $(nruns) runs; $(tail -2 "$T/out")"
ok

# 20. --cc-auth enterprise (the default): the keys come from the enterprise auth helper (QH_CC_AUTH_CMD stands in for `claude default-credential-export`),
#     with no role, no aws call and no key stored: a mode-600 file in a private dir that is gone at the end; a long-lived key or a failing helper
#     stops before any run; an unknown mode exits 64; the plan names the mode and does not call the helper; no key value is printed
cat > "$T/ccauth" <<EOF
#!/bin/sh
echo called >> "$T/ccauth.log"
[ -z "\$FAKE_AUTH_FAIL" ] || exit 1
printf '{"Credentials":{"Version":1,"AccessKeyId":"%s","SecretAccessKey":"ent-secret-value","SessionToken":"ent-token-value","Expiration":"$EXPIRES"}}' "\${FAKE_KEYID:-ASIAENTKEY}"
EOF
chmod +x "$T/ccauth"
entrun() { QH_CC_AUTH_CMD=$T/ccauth ccrun "$@"; }
fresh; rm -rf "$S4"; : > "$T/aws.log"; : > "$T/ccauth.log"
entrun run --plan; rc=$?
[ "$rc" = 0 ] && grep -q 'cc-auth: enterprise' "$T/out" && ! grep -q 'QH_BEDROCK_ROLE\|AWS profile' "$T/out" && [ ! -s "$T/ccauth.log" ] || fail "enterprise plan: rc $rc; $(tail -3 "$T/out")"
entrun run --cc-auth nope --plan; [ $? = 64 ] || fail "an unknown --cc-auth must exit 64"
entrun run --cc-auth bedrock-role --plan; [ $? = 0 ] && grep -q 'cc-auth: bedrock-role' "$T/out" && grep -q 'QH_BEDROCK_ROLE not set' "$T/out" || fail "bedrock-role plan: $(tail -3 "$T/out")"
FAKE_KEYID=AKIALONGLIVED entrun run --foreground; rc=$?
[ "$rc" = 1 ] && grep -q 'the Bedrock gateway did not get keys' "$T/out" && [ "$(nruns)" = 0 ] || fail "enterprise long-lived key: rc $rc, $(nruns) runs; $(tail -2 "$T/out")"
FAKE_AUTH_FAIL=1 entrun run --foreground; rc=$?
[ "$rc" = 1 ] && grep -q 'the Bedrock gateway did not get keys' "$T/out" && [ "$(nruns)" = 0 ] || fail "failing helper: rc $rc, $(nruns) runs; $(tail -2 "$T/out")"
QH_CC_AUTH_CMD=$T/no-such-helper ccrun run --foreground; rc=$?
[ "$rc" = 1 ] && grep -q 'the Bedrock gateway did not get keys' "$T/out" && [ "$(nruns)" = 0 ] || fail "missing helper: rc $rc, $(nruns) runs; $(tail -2 "$T/out")"
: > "$T/aws.log"; : > "$T/ccauth.log"; : > "$CALLS.tmp"
FAKE_CREDITS=0.4 entrun run --foreground; rc=$?
[ "$rc" = 0 ] && [ "$(nruns)" = 2 ] && [ "$(grep -c ' gw=yes leak=0 gwlive=401 ' "$CALLS")" = 2 ] && [ "$(wc -l < "$T/ccauth.log")" = 2 ] && [ ! -s "$T/aws.log" ] || fail "enterprise paid: rc $rc, $(nruns) runs; $(tail -3 "$T/out")"
[ -z "$(ls -A "$T/keys")" ] || fail "the enterprise gateway files were left in $T/keys"
# The gateway and its feed are gone after the script (no leftover process of this test's key helper or gateway).
[ -s "$CALLS.gw" ] || fail "no gateway address was recorded"
while read -r u; do [ "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$u/x")" = 000 ] || fail "the gateway at $u still answers after the script"; done < "$CALLS.gw"
grep -q 'ent-secret-value\|ent-token-value' "$T/out" "$CALLS" && fail "an enterprise key value was printed or logged"
ok

# 21. a Claude Code plan runs each bench call in the quiet-host container (D-413): no host HOME, no auth helper and no key in the agent's reach; the paths of the
#     call are the container's; the gateway sits beside the call; --cc-host-sandbox is the only way to the host sandbox and prints a risk line
CLAUDE_PIN_Q=$(sed -n 's/^ARG CLAUDE_SHA256=//p' "$BENCH_REAL/ops/quiet-host/Dockerfile")
cat > "$T/docker6" <<EOF
#!/bin/sh
printf '%s\n' "\$*" >> "$T/docker6.log"
case "\$*" in
  "image inspect "*) exit 0 ;;
  *"cli.js serve"*)
    rest=\$(printf '%s' "\$*" | sed 's#.*cli.js serve ##; s#/work/konductor-r#$LREPO#g')
    set -- \$rest
    exec node "$LREPO/bench/runner/lib/bedrock-gateway/cli.js" serve "\$@" ;;
  *sha256sum*) echo "$CLAUDE_PIN_Q  /opt/claude-code/x/claude" ;;
  *"cat /tmp/gw-spend.json"*) echo '{"spentUsd":0.3}' ;;
  *BENCH_GATEWAY_URL=*)
    u=; t=
    for a in "\$@"; do case "\$a" in BENCH_GATEWAY_URL=*) u=\${a#BENCH_GATEWAY_URL=} ;; BENCH_GATEWAY_TOKEN=*) t=\${a#BENCH_GATEWAY_TOKEN=} ;; esac; done
    line=\$(printf '%s' "\$*" | sed -n 's#.* konductor-quiet-ctx node [^ ]*bench.js ##p; ' | sed "s#/work/konductor-r#$LREPO#g; s#/work/ctx-test#$T/ct#g; s#/work/cache#$T/cache#g; s#/opt/claude-code/[^ ]*/claude#$T/claude#g")
    set -- \$line
    exec env -i PATH="\$PATH" HOME=/nonexistent CALLS="\$CALLS" QLOCK="\$QLOCK" OLOCK="\$OLOCK" FAKE_CREDITS="\$FAKE_CREDITS" FAKE_HIDDEN="\$FAKE_HIDDEN" FAKE_EXIT="\$FAKE_EXIT" \
      BENCH_GATEWAY_URL="\$u" BENCH_GATEWAY_TOKEN="\$t" node "$T/bench.js" "\$@" ;;
esac
exit 0
EOF
chmod +x "$T/docker6"
mkdir -p "$T/cache"
c6run() { QH_DOCKER=$T/docker6 QH_CC_AUTH_CMD=$T/ccauth ccbase "$@"; }
fresh; rm -rf "$S4"; : > "$T/docker6.log"; : > "$CALLS.gw"
c6run run --plan; rc=$?
[ "$rc" = 0 ] && grep -q 'the agent runs in the quiet-host container' "$T/out" && ! grep -q 'cc-host-sandbox' "$T/out" || fail "container plan: rc $rc; $(tail -3 "$T/out")"
[ ! -s "$T/docker6.log" ] || fail "--plan called docker"
FAKE_CREDITS=0.4 c6run run --foreground; rc=$?
[ "$rc" = 0 ] && [ "$(nruns)" = 2 ] && [ "$(grep -c ' gw=yes leak=0 gwlive=401 ' "$CALLS")" = 2 ] && [ "$(grep -c ' keys=no$' "$CALLS")" = 2 ] || fail "container paid: rc $rc, $(nruns) runs; $(tail -3 "$T/out"); $(head -2 "$CALLS")"
[ "$(grep -c '^run -d --name konductor-quiet-ctx ' "$T/docker6.log")" = 2 ] || fail "one container per run: $(grep -c '^run ' "$T/docker6.log")"
for want in " -v $LREPO:/work/konductor-r:ro" " -v $CT:/work/ctx-test " " -v $T/cache:/work/cache " ; do grep -q -- "$want" "$T/docker6.log" || fail "container lacks $want: $(grep '^run ' "$T/docker6.log" | head -1)"; done
grep '^run ' "$T/docker6.log" | grep -q -- "$T/fakehome\|/work/home" && fail "the host HOME reached the container"
[ "$(grep '^run ' "$T/docker6.log" | head -1 | grep -o -- ' -v ' | wc -l)" = 3 ] || [ "$(grep '^run ' "$T/docker6.log" | head -1 | grep -o -- ' -v ' | wc -l)" = 4 ] || fail "unexpected mounts: $(grep '^run ' "$T/docker6.log" | head -1)"
ex=$(grep ' konductor-quiet-ctx node [^ ]*bench.js ' "$T/docker6.log" | head -1)
case "$ex" in *"node /work/konductor-r/bench/runner/bench.js run "*"--repo-root /work/konductor-r"*"--claude-bin /opt/claude-code/"*"--cache /work/cache"*"--out /work/ctx-test/runs/"*) ;; *) fail "the bench call keeps host paths: $ex" ;; esac
case "$ex" in *"$CT"* | *"$T/claude"* | *"$T/cache"*) fail "a host path is left in the bench call: $ex" ;; esac
grep -q 'ASIA\|ent-secret-value\|ent-token-value\|hosttok\|hostprofile' "$T/docker6.log" "$T/out" && fail "a key reached docker or the output"
grep -q 'gateway spend: USD 0.3' "$CT/runs"/*/*/*.log || fail "the gateway's spend should be in the run's log"
fresh; rm -rf "$S4"; ccrun run --plan || fail "host-sandbox plan: $(tail -2 "$T/out")"; : > "$CALLS"
FAKE_CREDITS=0.4 entrun run --foreground; rc=$?
[ "$rc" = 0 ] && grep -q 'RISK: --cc-host-sandbox' "$T/out" && grep -q 'helper' "$T/out" || fail "--cc-host-sandbox must print the risk line: rc $rc; $(head -3 "$T/out")"
ok

# 22. the pinned claude (version and sha256) is read from the quiet-host Dockerfile, the one place that holds it: with no CC_BIN or CC_PIN override the plan names that version and sha
DF=$BENCH_REAL/ops/quiet-host/Dockerfile
DF_VER=$(sed -n 's/^ARG CLAUDE_VERSION=//p' "$DF"); DF_SHA=$(sed -n 's/^ARG CLAUDE_SHA256=//p' "$DF")
fresh; rm -rf "$S4"
HOME=$T/fakehome R_T=$LREPO MAN_T=$T/manifest-cc.json QH_AWS=$T/aws KEYS_BASE=$T/keys run --cc-host-sandbox --plan
grep -q "claude-code/$DF_VER/claude (sha256 ${DF_SHA:0:12})" "$T/out" || fail "the plan does not name the Dockerfile's claude $DF_VER: $(grep 'harness claude' "$T/out")"
ok

echo "ALL PASS ($pass groups)"
