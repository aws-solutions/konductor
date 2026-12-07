#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Stub test of run-rerun-v5.sh (modes lite, standard, full): a fake bench.js and a fake kiro-cli stand in, so no model call or spend happens.
# Cases: --plan writes nothing and lists the refusals; a reduced LITE is refused; the paid path runs the cells in pair order with hard
# limits, the frozen gate and the arm, resumes with no call, stops at its cap and on a wrong kiro-cli sha; no cap refuses before it
# detaches; a CAP under the forecast is refused; a held study lock and a busy or stopped paid queue make it wait or stop; LITE checks
# each rep for refused reads and cleanliness; a refused read stops the mode and blocks a restart; full runs lite, standard, the judges
# once each under JUDGE_CAP and both reports, and a rerun repeats no paid call; ARM_FROM builds the konductor-main arm, freezes it
# with the checkout and its own study folder, and a study frozen for another commit refuses; a test override without its own
# lock, and an old study folder, refuse (D-332).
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
fs.appendFileSync(process.env.CALLS, `${cmd} arms=${opt('arms')} tasks=${opt('tasks')} off=${opt('replicate-offset')} budget=${opt('budget-credits')} limit=${opt('run-credit-limit')} mode=${opt('run-credit-limit-mode')} py=${opt('python')} kiro=${opt('kiro-bin')} prep=${rest.includes('--prepare-only')} plan=${rest.includes('--plan')} out=${opt('out')} run=${opt('run')} baseline=${opt('baseline')}\n`);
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
  fs.appendFileSync(path.join(out, 'credit-ledger.jsonl'), JSON.stringify({ at: new Date().toISOString(), kind: 'run', unit: 'credits', credits: Number(process.env.FAKE_CREDITS || 10), cached: false, ok: true }) + '\n');
  if (process.env.FAKE_REFUSE) {
    const task = opt('tasks'); const d = path.join(out, task, '1'); fs.mkdirSync(d, { recursive: true });
    const ev = (u) => ({ type: 'sessionUpdate', data: { sessionId: 's', update: u } });
    const tc = (id, title, rawInput, message, status, kind) => [ev({ sessionUpdate: 'tool_call', toolCallId: id, title, kind, rawInput }), ev({ sessionUpdate: 'tool_call_update', toolCallId: id, status, rawOutput: { message } })];
    const P = '/h/.konductor/skills/iam-policy-design/references/security-controls.md';
    const events = [{ type: 'runStarted', data: {} }, ...tc('c', 'Read File', { path: P }, 'Path ' + P + ' is outside the workspace and cannot be read.', 'failed', 'read'),
      { type: 'runFinished', data: { status: 'success', finalText: 'could not read' } }];
    fs.writeFileSync(path.join(d, 'stream.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
    fs.writeFileSync(path.join(d, 'result.json'), JSON.stringify({ armId: 'x', taskId: task, replicate: 1, status: 'success', creditsCharged: 3 }));
  }
}
EOF
printf '#!/bin/sh\nexit 0\n' > "$T/kiro"; chmod +x "$T/kiro"; cp "$T/kiro" "$T/py"
KSHA=$(sha256sum "$T/kiro" | cut -d' ' -f1)
printf '#!/usr/bin/env node\nprocess.exit(process.env.FAKE_STAGE_BAD ? 1 : 0);\n' > "$T/stage.js"
# A gate of 2 tasks in 2 batches, and a gate with a skipped task.
cat > "$T/gate.json" <<'EOF'
{"run":[{"id":"t1-bug-date-range","batch":"t1","credits":1.4},{"id":"t2-dr-rate-limits","batch":"t2","credits":7}],
 "skipped":[{"id":"t9-x","why":"lock blocked: hand-edited, recheck missing"}],
 "batches":{"t1":{"tasks":["t1-bug-date-range"],"expected":1.4},"t2":{"tasks":["t2-dr-rate-limits"],"expected":7}}}
EOF
# The same gate with nothing skipped: what LITE needs once D-334 is closed.
sed '/"skipped"/d' "$T/gate.json" > "$T/gate-full.json"
fresh() { rm -rf "$T/S" "$T/rr" "$T/rt" "$T/db" "$T/td"; : > "$CALLS"; rm -f "$T/lock" "$T/qlock"; }
ARMSPEC=konductor-main=dir:/x/main
run() {
  S=${S_T-$T/S} R=$T/R BENCH_JS=$T/bench.js HOST_CHECK=0 GIT_CHECK=0 KBIN=$T/kiro KBIN_PIN=${KBIN_PIN_T:-$KSHA} OWN_LOCK=$T/lock CACHE=$T/cache CALLS=$CALLS \
    PY312=$T/py ARM_SPEC=${ARM_SPEC_T-$ARMSPEC} ARM_FROM=${ARM_FROM_T:-} GATE_LITE=${GATE_LITE_T:-$T/gate-full.json} GATE_STD=$T/gate-full.json STAGE_JS=$T/stage.js \
    HEAVY_LOCK=$T/heavy WAIT_MAX=0 WAIT_STEP=0 QUEUE_LOCK=$T/qlock REST_LOCK=$T/rest QW_RR=$T/rr QW_RT=$T/rt DBROOT=$T/db TEST_DIRS=${TD_T:-$T/none} POLL_S=0 QWAIT_MAX=1 \
    FAKE_CREDITS=${FAKE_CREDITS:-10} FAKE_USD=${FAKE_USD:-0.5} FAKE_STAGE_BAD=${FAKE_STAGE_BAD:-} FAKE_REFUSE=${FAKE_REFUSE:-} \
    PANEL=${PANEL_T:-gpt-5.6-luna,deepseek-3.2,qwen3-coder-next} CAP=${CAP_T:-} JUDGE_CAP=${JUDGE_CAP_T:-} TMPDIR=$T/tmp bash "$SUT" "$@" > "$T/out" 2>&1
}
mkdir -p "$T/tmp"
# PANEL defaults to a stub three-judge list here: the script's own default is the calibrated panel of judge/calibrated-panel.json (D-354),
# which has two judges and a pending third seat, so it cannot give the three judges these cases read.
cruns() { grep -c '^run .*prep=false' "$CALLS"; }
R_REAL=$(cd "$HERE/../../.." && pwd -P)
mkdir -p "$T/R"; ln -s "$R_REAL/bench" "$T/R/bench"

# 1. lite --plan: 12 runs (2 tasks x 2 arms x 3 reps), forecast against the cap, limits, the skipped task refused (D-334), no cap; writes nothing
fresh
GATE_LITE_T=$T/gate.json run lite --plan || fail "lite --plan exit"
grep -q '^lite: 12 runs' "$T/out" && grep -q 'proposed cap:' "$T/out" && grep -q 'hard run limit:' "$T/out" && grep -q 'skipped t9-x' "$T/out" || fail "lite --plan lacks runs, cap, limit or skipped task"
grep -q 'forecast against the cap: expected .*CAP not set' "$T/out" && grep -q 'no cap approved' "$T/out" && grep -q 'a reduced LITE is not run' "$T/out" || fail "lite --plan refusals"
[ ! -e "$T/S" ] && [ ! -s "$CALLS" ] || fail "lite --plan wrote or called the bench"
GATE_LITE_T=$T/gate.json CAP_T=900 run lite --foreground
grep -q 'a reduced LITE is not run' "$T/out" && [ "$(cruns)" = 0 ] || fail "a reduced LITE ran"
ok
# 2. paid standard: 4 runs, vanilla then the arm per task, hard mode, limits 30 and 80, python, kiro pin path, frozen gate, refused scan, finished mark
fresh; CAP_T=500 run standard --foreground || fail "standard exit: $(tail -3 "$T/out")"
[ "$(cruns)" = 4 ] || fail "expected 4 runs, got $(cruns)"
[ "$(grep '^run ' "$CALLS" | sed -n 's/.*arms=\([^ ]*\) .*/\1/p' | paste -sd' ')" = "vanilla $ARMSPEC vanilla $ARMSPEC" ] || fail "arm order"
grep '^run ' "$CALLS" | grep -q "mode=hard" && grep '^run ' "$CALLS" | grep -q "py=$T/py" && grep '^run ' "$CALLS" | grep -q "kiro=$T/kiro" || fail "run flags"
grep '^run ' "$CALLS" | head -1 | grep -q 'limit=30 ' && grep '^run ' "$CALLS" | sed -n 2p | grep -q 'limit=80 ' || fail "hard limits 30 and 80"
[ -s "$T/S/rerun/gate-standard.json" ] && [ -e "$T/S/rerun/standard-a.finished" ] && grep -q 'standard-a: no refused reference read' "$T/out" || fail "no frozen gate, finished mark or refused scan"
ok
# 3. resume: no call
: > "$CALLS"; CAP_T=500 run standard --foreground || fail "resume exit"
[ "$(cruns)" = 0 ] || fail "resume called the bench"
ok
# 4. cap: 40 credits a run, cap 160: a run starts only while its hard limit fits, so not every run starts; a CAP under the forecast refuses
fresh; CAP_T=160 FAKE_CREDITS=40 run standard --foreground
grep -q 'STOP: cap: ' "$T/out" && [ "$(cruns)" -lt 4 ] || fail "the cap did not hold: $(cruns) runs: $(tail -2 "$T/out")"
fresh; CAP_T=1 run standard --foreground
grep -q 'CAP 1 is under the expected' "$T/out" && [ "$(cruns)" = 0 ] || fail "a CAP under the forecast started"
ok
# 5. no cap: refuses before it detaches; a wrong kiro-cli sha stops before any run
fresh; run standard || true
grep -q 'STOP: no cap approved' "$T/out" && ! grep -q 'started (pid' "$T/out" && [ "$(cruns)" = 0 ] || fail "no-cap start did not refuse"
fresh; CAP_T=500 KBIN_PIN_T=deadbeef run standard --foreground
grep -q 'not the pinned kiro-cli' "$T/out" && [ "$(cruns)" = 0 ] || fail "ran with a wrong pin"
ok
# 6. the paid queue: a held study lock or owner queue lock makes it wait (and stop after QWAIT_MAX); a ctx test that ended without its
#    report stops it; neither starts a run
fresh; mkdir -p "$T/S"; exec 7> "$T/lock"; flock -n 7
CAP_T=500 run standard --foreground
grep -q 'still waiting after 1 checks (another prompt-fix step' "$T/out" && [ "$(cruns)" = 0 ] || fail "held study lock"
exec 7>&-
fresh; exec 7> "$T/qlock"; flock -n 7
CAP_T=500 run standard --foreground
grep -q 'still waiting after 1 checks (the owner queue' "$T/out" && [ "$(cruns)" = 0 ] || fail "held queue lock"
exec 7>&-
fresh; mkdir -p "$T/td"; : > "$T/td/wait.lock"
TD_T=$T/td CAP_T=500 run standard --foreground
grep -q "the test in $T/td ended without its report" "$T/out" && [ "$(cruns)" = 0 ] || fail "a stopped ctx test did not stop it"
mkdir -p "$T/td/report"; echo done > "$T/td/report/report.md"
TD_T=$T/td CAP_T=500 run standard --foreground || fail "a finished ctx test blocked it: $(tail -2 "$T/out")"
ok
# 7. lite: 3 reps of 4 runs, offsets 0 to 2, a refused scan and a clean check between reps; an unclean rep stops it
fresh; CAP_T=900 run lite --foreground || fail "lite exit: $(tail -3 "$T/out")"
[ "$(cruns)" = 12 ] && grep -q 'off=2 ' "$CALLS" && grep -q 'lite rep 1: no refused reference read' "$T/out" && grep -q 'lite rep 2 is clean' "$T/out" || fail "lite runs: $(cruns)"
fresh; FAKE_STAGE_BAD=1 CAP_T=900 run lite --foreground
grep -q 'lite rep 1 is not clean' "$T/out" && [ "$(cruns)" = 4 ] || fail "lite went on after an unclean rep: $(cruns)"
ok
# 8. a refused read stops LITE after rep 1, writes REFUSED, and a restart starts no run
fresh; FAKE_REFUSE=1 CAP_T=900 run lite --foreground
[ "$(cruns)" = 4 ] && [ -s "$T/S/rerun/REFUSED" ] && grep -q 'outside the workspace' "$T/S/rerun/REFUSED" || fail "refused: $(cruns) runs"
: > "$CALLS"; CAP_T=900 run lite --foreground
grep -q 'REFUSED exists' "$T/out" && [ "$(cruns)" = 0 ] || fail "restart after REFUSED ran"
ok
# 9. full: --plan shows the judges and the order; no JUDGE_CAP refuses; then lite (12), standard (4), one judge call a run, two reports;
#    a rerun makes no run or judge call and rebuilds the reports; JUDGE_CAP holds
fresh; run full --plan || fail "full --plan exit"
grep -q 'judges (after both runs): panel gpt-5.6-luna,deepseek-3.2,qwen3-coder-next, 16 runs' "$T/out" && grep -q 'paid order: lite, standard, judge lite, judge standard, reports' "$T/out" && grep -q 'no judge cap approved' "$T/out" || fail "full --plan"
CAP_T=2000 run full; grep -q 'STOP: no judge cap approved' "$T/out" && [ "$(cruns)" = 0 ] || fail "full without JUDGE_CAP"
CAP_T=2000 JUDGE_CAP_T=20 run full --foreground || fail "full exit: $(tail -3 "$T/out")"
[ "$(cruns)" = 16 ] && [ "$(grep -c '^judge .*plan=false' "$CALLS")" = 16 ] && [ "$(grep -c '^report .*baseline=vanilla' "$CALLS")" = 2 ] || fail "full: $(cruns) runs, $(grep -c '^judge .*plan=false' "$CALLS") judged"
grep -q "out=$T/S/rerun/report-lite/kiro" "$CALLS" && grep -q "out=$T/S/rerun/report-standard-a/kiro" "$CALLS" || fail "full reports"
: > "$CALLS"; CAP_T=2000 JUDGE_CAP_T=20 run full --foreground || fail "full rerun exit"
[ "$(cruns)" = 0 ] && [ "$(grep -c '^judge .*plan=false' "$CALLS")" = 0 ] && [ "$(grep -c '^report ' "$CALLS")" = 2 ] || fail "full rerun repeated a paid call"
fresh; CAP_T=2000 JUDGE_CAP_T=2 FAKE_USD=0.5 run full --foreground
grep -q 'STOP: cap' "$T/out" && [ "$(grep -c '^judge .*plan=false' "$CALLS")" -lt 16 ] || fail "judge cap"
ok
# 10. prepare-only: one bench call a gate (full: two), no run
fresh; run full --prepare-only || fail "prepare-only exit"
[ "$(grep -c 'prep=true' "$CALLS")" = 2 ] && [ "$(cruns)" = 0 ] || fail "prepare-only"
ok
# 11. ARM_FROM: the arm is konductor-main=<full sha>, frozen with the checkout at the first paid start; another commit on that study refuses;
#     the default study folder is /var/tmp/konductor-bench-<sha12>, and --plan writes nothing there
SHA=$(git -C "$R_REAL" rev-parse HEAD); OLDSHA=$(git -C "$R_REAL" rev-parse HEAD~1)
fresh; ARM_SPEC_T= ARM_FROM_T=$SHA CAP_T=500 run standard --foreground || fail "ARM_FROM run: $(tail -3 "$T/out")"
grep '^run ' "$CALLS" | sed -n 2p | grep -q "arms=konductor-main=$SHA " && [ "$(node -p "require('$T/S/arm/plan.json').konductorSha")" = "$SHA" ] || fail "main arm"
: > "$CALLS"; ARM_SPEC_T= ARM_FROM_T=$OLDSHA CAP_T=500 run standard --foreground
grep -q "frozen for konductor ${SHA:0:12}, not ${OLDSHA:0:12}" "$T/out" && [ "$(cruns)" = 0 ] || fail "another commit on a frozen study"
fresh; S_T= ARM_SPEC_T= ARM_FROM_T=$SHA run standard --plan || fail "default folder plan"
grep -q "study folder: /var/tmp/konductor-bench-${SHA:0:12} " "$T/out" && [ ! -e "/var/tmp/konductor-bench-${SHA:0:12}" ] || fail "default study folder"
ARM_SPEC_T= ARM_FROM_T=no-such-ref run standard --plan; grep -q 'ARM_FROM no-such-ref is not a commit' "$T/out" || fail "bad ARM_FROM"
ARM_SPEC_T= run standard --plan; grep -q 'no ARM_FROM' "$T/out" || fail "plan without ARM_FROM"
ok
# 11b. ARM_NAME: a named arm off main (the six-PR combined arm) runs as <name>=<full sha> and is frozen under that name; a reserved
#      or malformed name refuses before any run
fresh; ARM_SPEC_T= ARM_FROM_T=$SHA ARM_NAME=konductor-6pr CAP_T=500 run standard --foreground || fail "ARM_NAME run: $(tail -3 "$T/out")"
grep '^run ' "$CALLS" | sed -n 2p | grep -q "arms=konductor-6pr=$SHA " && [ "$(node -p "require('$T/S/arm/plan.json').arm")" = "konductor-6pr=$SHA" ] || fail "named arm"
fresh; ARM_SPEC_T= ARM_FROM_T=$SHA ARM_NAME=vanilla CAP_T=500 run standard --foreground
grep -q 'ARM_NAME vanilla is reserved or not a bench arm name' "$T/out" && [ "$(cruns)" = 0 ] || fail "reserved ARM_NAME ran"
fresh; ARM_SPEC_T= ARM_FROM_T=$SHA ARM_NAME='Bad Name' run standard --plan
grep -q 'ARM_NAME Bad Name is reserved or not a bench arm name' "$T/out" || fail "bad ARM_NAME plan"
ok
# 11c. STD_REPS=2: STANDARD runs rep 1 (standard-a), a clean check, then rep 2 (standard-b), as the last STANDARD study had 2 runs a
#      task; full judges and reports both; any other value refuses
fresh; STD_REPS=2 CAP_T=500 run standard --foreground || fail "STD_REPS=2 exit: $(tail -3 "$T/out")"
[ "$(cruns)" = 8 ] && grep -q 'off=1 ' "$CALLS" && grep -q 'standard-a is clean' "$T/out" && [ -e "$T/S/rerun/standard-b.finished" ] || fail "STD_REPS=2: $(cruns) runs"
fresh; STD_REPS=2 run full --plan || fail "STD_REPS=2 full --plan"
grep -q 'standard-b: 4 runs' "$T/out" && grep -q 'judges (after both runs): panel .*, 20 runs' "$T/out" || fail "STD_REPS=2 full plan"
fresh; STD_REPS=3 run standard --plan; grep -q 'STD_REPS must be 1 or 2' "$T/out" || fail "STD_REPS=3 not refused"
ok
# 12. a test override without its own lock, and an old study folder, refuse
ARM_SPEC=x OWN_LOCK= bash "$SUT" lite --plan > "$T/out" 2>&1; [ $? = 2 ] || fail "ARM_SPEC without OWN_LOCK was not refused"
S=$T/S bash "$SUT" lite --plan > "$T/out" 2>&1; [ $? = 2 ] || fail "S without OWN_LOCK was not refused"
S=/var/tmp/konductor-standard-v2 OWN_LOCK=$T/lock bash "$SUT" lite --plan > "$T/out" 2>&1; grep -q 'must not be an old study folder' "$T/out" || fail "old folder not refused"
ok
# 12b. PANEL sets the judge panel: one to three judges of one family each (none Claude) are accepted (luna alone is marked "second judge pending"); a Claude judge, two judges of one family,
#      and a judge parked on opencode (amazon-ergo, judge-models.json) are each refused with their own reason
fresh; PANEL_T=gpt-5.6-luna,glm-5 run full --plan || fail "PANEL two judges: exit"
grep -q 'panel gpt-5.6-luna,glm-5, 16 runs' "$T/out" && ! grep -q 'judge panel' "$T/out" || fail "PANEL two judges: shown or refused"
fresh; PANEL_T=gpt-5.6-luna,claude-x run full --plan; grep -q 'has a Claude judge' "$T/out" || fail "PANEL with Claude not refused"
fresh; PANEL_T=gpt-5.6-luna,gpt-6-luna run full --plan; grep -q 'is not one to three families' "$T/out" || fail "PANEL of one family not refused"
fresh; PANEL_T=gpt-5.6-luna run full --plan; grep -q 'second judge pending' "$T/out" && ! grep -q 'judge panel' "$T/out" || fail "luna alone refused or not marked pending"
fresh; PANEL_T=gpt-5.6-luna CAP_T=2000 JUDGE_CAP_T=20 run full --foreground || fail "luna-alone full exit"
[ -s "$T/S/rerun/report-lite/SECOND-JUDGE-PENDING.txt" ] || fail "no second-judge-pending note in the report folder"
fresh; PANEL_T=gpt-5.6-luna,amazon-ergo run full --plan; grep -q 'amazon-ergo is parked on opencode' "$T/out" || fail "PANEL with a parked judge not refused"
ok
# 13. no temp file is left behind (the gates made in subshells included)
[ -z "$(ls -A "$T/tmp")" ] || fail "temp files left: $(ls "$T/tmp" | head -3)"
ok
echo "ALL PASS ($pass cases)"
