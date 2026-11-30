#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Stub test of run-rerun-v5.sh: a fake bench.js and a fake kiro-cli stand in, so no model call or spend happens.
# Cases: --plan writes nothing and lists the refusals (no cap yet); the paid path runs the cells in pair order with hard limits, the
# frozen gate and the v5q arm, resumes with no call, stops at its cap and on a wrong kiro-cli sha; no cap, a held lock and an old study
# folder refuse; standard-b needs a clean standard-a; claude-a passes claude's flags and USD guard; judge-lite judges each run once
# under its cap; no case touches the real study lock (D-332).
#   bash test-run-rerun-v5.sh
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
SUT=$HERE/run-rerun-v5.sh
T=$(mktemp -d "${KIROCREW_SCRATCH:-${TMPDIR:-/tmp}}/test-rerun.XXXX")
trap 'rm -rf "$T"' EXIT
CALLS=$T/calls
pass=0
fail() { echo "FAIL: $*"; echo "--- out"; cat "$T/out" 2>/dev/null; echo "--- calls"; cat "$CALLS" 2>/dev/null; exit 1; }
ok() { pass=$((pass + 1)); }

cat > "$T/bench.js" <<'EOF'
const fs = require('fs'); const path = require('path');
const [cmd, ...rest] = process.argv.slice(2);
const opt = (k) => { const i = rest.indexOf('--' + k); return i < 0 ? null : rest[i + 1]; };
fs.appendFileSync(process.env.CALLS, `${cmd} arms=${opt('arms')} tasks=${opt('tasks')} off=${opt('replicate-offset')} budget=${opt('budget-usd') || opt('budget-credits')} limit=${opt('run-credit-limit')} mode=${opt('run-credit-limit-mode')} runusd=${opt('run-budget-usd')} claude=${opt('claude-bin')} aws=${opt('aws-profile')} py=${opt('python')} kiro=${opt('kiro-bin')} prep=${rest.includes('--prepare-only')} plan=${rest.includes('--plan')} out=${opt('out')} run=${opt('run')} baseline=${opt('baseline')}\n`);
if (cmd === 'report') { fs.mkdirSync(opt('out'), { recursive: true }); process.exit(0); }
if (cmd === 'judge' && rest.includes('--plan')) { console.log('arm cues: none (every bundle is blind)\nalready cached: 0 of 3 (free); live calls: 3'); process.exit(0); }
if (cmd === 'judge') {
  const d = path.join(opt('run'), 'judge', 'quality-pack'); fs.mkdirSync(d, { recursive: true });
  fs.appendFileSync(path.join(d, 'credit-ledger.jsonl'), JSON.stringify({ at: new Date().toISOString(), kind: 'judge', unit: 'usd', judge: 'gpt-5.6-luna', mode: 'quality-pack', credits: 0, usd: Number(process.env.FAKE_USD || 0.5), cached: false, ok: true }) + '\n');
  process.exit(0);
}
if (cmd === 'run' && !rest.includes('--prepare-only')) {
  const out = opt('out'); fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'run-config.json'), '{}');
  if (opt('claude-bin')) {
    const d = path.join(out, String(opt('arms')).split('=')[0], opt('tasks'), '1'); fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'result.json'), JSON.stringify({ armId: 'cc-x', taskId: opt('tasks'), costUsd: Number(process.env.FAKE_CC_USD || 1) }));
  } else {
    fs.appendFileSync(path.join(out, 'credit-ledger.jsonl'), JSON.stringify({ at: new Date().toISOString(), kind: 'run', unit: 'credits', credits: Number(process.env.FAKE_CREDITS || 10), cached: false, ok: true }) + '\n');
  }
}
EOF
printf '#!/bin/sh\nexit 0\n' > "$T/kiro"; chmod +x "$T/kiro"; cp "$T/kiro" "$T/py"; cp "$T/kiro" "$T/claude"
KSHA=$(sha256sum "$T/kiro" | cut -d' ' -f1)
printf '#!/usr/bin/env node\nconst a = process.argv.slice(2); process.exit(process.env.FAKE_STAGE_BAD ? 1 : 0);\n' > "$T/stage.js"
# A gate of 2 tasks in 2 batches, and a gate with a skipped task.
cat > "$T/gate.json" <<'EOF'
{"run":[{"id":"t1-bug-date-range","batch":"t1","credits":1.4},{"id":"t2-dr-rate-limits","batch":"t2","credits":7}],
 "skipped":[{"id":"t9-x","why":"lock blocked: hand-edited, recheck missing"}],
 "batches":{"t1":{"tasks":["t1-bug-date-range"],"expected":1.4},"t2":{"tasks":["t2-dr-rate-limits"],"expected":7}}}
EOF

# The same gate with nothing skipped: what LITE needs once D-334 is closed.
sed '/"skipped"/d' "$T/gate.json" > "$T/gate-full.json"
fresh() { rm -rf "$T/S"; : > "$CALLS"; rm -f "$T/lock"; }
snap() { (cd "$T" && [ -d S ] && find S -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum) 2>/dev/null; }
run() {
  S=$T/S R=$T/R BENCH_JS=$T/bench.js HOST_CHECK=0 GIT_CHECK=0 KBIN=$T/kiro KBIN_PIN=${KBIN_PIN_T:-$KSHA} OWN_LOCK=$T/lock CACHE=$T/cache CALLS=$CALLS \
    PY312=$T/py V5Q_ARM=konductor-adaptive-v5q=dir:/x/v5q GATE_LITE=${GATE_LITE_T:-$T/gate.json} GATE_STD=$T/gate.json STAGE_JS=$T/stage.js CLAUDE_BIN=$T/claude \
    HEAVY_LOCK=$T/heavy WAIT_MAX=0 WAIT_STEP=0 FAKE_CREDITS=${FAKE_CREDITS:-10} FAKE_CC_USD=${FAKE_CC_USD:-1} FAKE_USD=${FAKE_USD:-0.5} FAKE_STAGE_BAD=${FAKE_STAGE_BAD:-} \
    CAP=${CAP_T:-} JUDGE_CAP=${JUDGE_CAP_T:-} CC_AWS_PROFILE=${CC_T:-} bash "$SUT" "$@" > "$T/out" 2>&1
}
cruns() { grep -c '^run .*prep=false' "$CALLS"; }
R_REAL=$(cd "$HERE/../../.." && pwd -P)
mkdir -p "$T/R"; ln -s "$R_REAL/bench" "$T/R/bench"

# 1. --plan: 12 runs for lite (2 tasks x 2 arms x 3 reps), forecast, cap, limits, skipped task, the refusal for the missing cap; writes nothing
fresh
run lite --plan || fail "lite --plan exit"
grep -q '^lite: 12 runs' "$T/out" && grep -q 'proposed cap:' "$T/out" && grep -q 'hard run limit:' "$T/out" && grep -q 'skipped t9-x' "$T/out" || fail "lite --plan lacks runs, cap, limit or skipped task"
grep -q 'no cap approved' "$T/out" || fail "lite --plan did not list the missing cap"
[ ! -e "$T/S" ] && [ ! -s "$CALLS" ] || fail "lite --plan wrote or called the bench"
ok
# 1b. a LITE gate that skips a task is refused (D-334): the plan lists it, the paid step starts nothing
grep -q 'a reduced LITE is not run' "$T/out" || fail "lite --plan did not refuse the skipped task"
fresh; CAP_T=900 run lite --foreground
grep -q 'a reduced LITE is not run' "$T/out" && [ "$(cruns)" = 0 ] || fail "a reduced LITE ran"
ok
# 2. paid standard-a: 4 runs, vanilla then v5q per task, hard mode, limits, python, kiro pin path, the frozen gate and a finished mark
fresh; CAP_T=500 run standard-a --foreground || fail "standard-a exit: $(tail -3 "$T/out")"
[ "$(cruns)" = 4 ] || fail "expected 4 runs, got $(cruns)"
[ "$(grep '^run ' "$CALLS" | sed -n 's/.*arms=\([^ ]*\) .*/\1/p' | paste -sd' ')" = "vanilla konductor-adaptive-v5q=dir:/x/v5q vanilla konductor-adaptive-v5q=dir:/x/v5q" ] || fail "arm order"
grep '^run ' "$CALLS" | grep -q "mode=hard" && grep '^run ' "$CALLS" | grep -q "py=$T/py" && grep '^run ' "$CALLS" | grep -q "kiro=$T/kiro" || fail "run flags"
grep '^run ' "$CALLS" | head -1 | grep -q 'limit=30 ' && grep '^run ' "$CALLS" | sed -n 2p | grep -q 'limit=80 ' || fail "hard limits 30 and 80"
[ -s "$T/S/rerun/gate-standard.json" ] && [ -e "$T/S/rerun/standard-a.finished" ] || fail "no frozen gate or finished mark"
ok
# 3. resume: no call
: > "$CALLS"; CAP_T=500 run standard-a --foreground || fail "resume exit"
[ "$(cruns)" = 0 ] || fail "resume called the bench"
ok
# 4. cap: 10 credits a run, cap 100: the v5q run needs its 80 left, so the second run stops (10 + 80 <= 100 passes, the third does not: 20 + 30 + 80 > 100)
fresh; CAP_T=100 run standard-a --foreground
grep -q 'STOP: cap: ' "$T/out" && [ "$(cruns)" -lt 4 ] || fail "the cap did not hold: $(cruns) runs: $(tail -2 "$T/out")"
ok
# 5. no cap: refuses before it detaches; a wrong kiro-cli sha stops before any run
fresh; run standard-a || true
grep -q 'STOP: no cap approved' "$T/out" && ! grep -q 'started (pid' "$T/out" && [ "$(cruns)" = 0 ] || fail "no-cap start did not refuse"
fresh; CAP_T=500 KBIN_PIN_T=deadbeef run standard-a --foreground
grep -q 'not the pinned kiro-cli' "$T/out" && [ "$(cruns)" = 0 ] || fail "ran with a wrong pin"
ok
# 6. a held study lock refuses at once
fresh; mkdir -p "$T/S"; exec 7> "$T/lock"; flock -n 7
CAP_T=500 run standard-a && fail "started with the lock held"
grep -q 'STOP: another prompt-fix or rerun step' "$T/out" && [ "$(cruns)" = 0 ] || fail "lock refusal"
exec 7>&-
ok
# 7. standard-b: refuses until standard-a is finished; then needs a clean stage (FAKE_STAGE_BAD stops it); then runs rep 2 (offset 1)
fresh; CAP_T=500 run standard-b --foreground
grep -q 'standard-a is not finished' "$T/out" && [ "$(cruns)" = 0 ] || fail "standard-b started before standard-a"
fresh; CAP_T=500 run standard-a --foreground; : > "$CALLS"
FAKE_STAGE_BAD=1 CAP_T=500 run standard-b --foreground
grep -q 'not clean' "$T/out" && [ "$(cruns)" = 0 ] || fail "standard-b ran on an unclean standard-a"
CAP_T=500 run standard-b --foreground || fail "standard-b exit: $(tail -3 "$T/out")"
[ "$(cruns)" = 4 ] && grep '^run ' "$CALLS" | grep -q 'off=1 ' || fail "standard-b: $(cruns) runs"
ok
# 8. lite: 3 reps of 4 runs, offsets 0 to 2, a clean check between reps
fresh; GATE_LITE_T=$T/gate-full.json CAP_T=900 run lite --foreground || fail "lite exit: $(tail -3 "$T/out")"
[ "$(cruns)" = 12 ] && grep -q 'off=2 ' "$CALLS" || fail "lite runs: $(cruns)"
ok
# 9. claude-a: needs CC_AWS_PROFILE; passes claude's flags, the USD 8 run budget, the guard of what the cap leaves; prefix cc- on both arms
fresh; CAP_T=50 run claude-a --foreground; grep -q 'CC_AWS_PROFILE' "$T/out" && [ "$(cruns)" = 0 ] || fail "claude ran without a profile"
fresh; CAP_T=50 CC_T=prof run claude-a --foreground || fail "claude-a exit: $(tail -3 "$T/out")"
[ "$(cruns)" = 4 ] || fail "claude runs: $(cruns)"
grep '^run ' "$CALLS" | head -1 | grep -q "arms=cc-vanilla .*runusd=8 claude=$T/claude aws=prof" || fail "claude flags: $(head -1 "$CALLS")"
grep '^run ' "$CALLS" | sed -n 2p | grep -q 'arms=cc-konductor-adaptive-v5q=dir:/x/v5q' || fail "claude v5q arm"
grep -q 'kiro=null' "$CALLS" || fail "claude run passed a kiro-bin"
ok
# 10. claude cap in USD: 1 USD a run, cap 10: the run limit 8 must fit, so the run after 3 USD spent stops
fresh; CAP_T=10 FAKE_CC_USD=3 CC_T=prof run claude-a --foreground
grep -q 'STOP: cap: ' "$T/out" && [ "$(cruns)" -lt 4 ] || fail "claude cap: $(cruns)"
ok
# 11. prepare-only: one bench call with --prepare-only, no run
fresh; run standard-a --prepare-only || fail "prepare-only exit"
[ "$(grep -c 'prep=true' "$CALLS")" = 1 ] && [ "$(cruns)" = 0 ] || fail "prepare-only"
ok
# 12. judge-lite: --plan writes nothing and asks for a cap; with the runs done, one judge call per run, once, within the cap; then the report
fresh; GATE_LITE_T=$T/gate-full.json CAP_T=900 run lite --foreground; : > "$CALLS"
run judge-lite --plan || fail "judge --plan exit"
grep -q 'runs finished now: 12 of 12' "$T/out" && grep -q 'no judge cap approved' "$T/out" || fail "judge --plan"
JUDGE_CAP_T=20 run judge-lite --foreground || fail "judge exit: $(tail -3 "$T/out")"
[ "$(grep -c '^judge .*plan=false' "$CALLS")" = 12 ] && grep -q '^report .*baseline=vanilla' "$CALLS" || fail "judge calls: $(grep -c '^judge' "$CALLS")"
: > "$CALLS"; JUDGE_CAP_T=20 run judge-lite --foreground; [ "$(grep -c '^judge .*plan=false' "$CALLS")" = 0 ] || fail "judge resume called the judge"
fresh; GATE_LITE_T=$T/gate-full.json CAP_T=900 run lite --foreground; : > "$CALLS"
JUDGE_CAP_T=2 FAKE_USD=0.5 run judge-lite --foreground; grep -q 'STOP: cap' "$T/out" && [ "$(grep -c '^judge .*plan=false' "$CALLS")" -lt 12 ] || fail "judge cap"
ok
# 13. a test override without its own lock, and an old study folder, refuse
S=$T/S bash "$SUT" lite --plan > "$T/out" 2>&1; [ $? = 2 ] || fail "override without OWN_LOCK was not refused"
S=/var/tmp/konductor-standard-v2 OWN_LOCK=$T/lock bash "$SUT" lite --plan > "$T/out" 2>&1; grep -q 'must not be an old study folder' "$T/out" || fail "old folder not refused"
ok
echo "ALL PASS ($pass cases)"
