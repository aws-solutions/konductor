#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Stub test of run-rerun-v5.sh (modes lite, standard, full, ergo): a fake bench.js and a fake kiro-cli stand in, so no model call or spend happens.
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
fs.appendFileSync(process.env.CALLS, `${cmd} arms=${opt('arms')} tasks=${opt('tasks')} off=${opt('replicate-offset')} budget=${opt('budget-credits')} limit=${opt('run-credit-limit')} mode=${opt('run-credit-limit-mode')} py=${opt('python')} kiro=${opt('kiro-bin')} prep=${rest.includes('--prepare-only')} plan=${rest.includes('--plan')} out=${opt('out')} run=${opt('run')} baseline=${opt('baseline')} pairs=${rest.includes('--complete-pairs')} jb=${opt('judge-backend')}\n`);
if (cmd === 'report') { fs.mkdirSync(opt('out'), { recursive: true }); process.exit(0); }
if (cmd === 'judge' && process.env.FAKE_HANG && !rest.includes('--plan')) { fs.appendFileSync(process.env.FAKE_HANG, process.pid + '\n'); setInterval(() => {}, 1000); return; }
if (cmd === 'judge' && rest.includes('--plan')) { console.log('arm cues: none (every bundle is blind)\nalready cached: 0 of 3 (free); live calls: 3'); process.exit(0); }
if (cmd === 'judge') {
  const d = path.join(opt('run'), 'judge', 'quality-pack'); fs.mkdirSync(d, { recursive: true });
  fs.appendFileSync(path.join(d, 'credit-ledger.jsonl'), JSON.stringify({ at: new Date().toISOString(), kind: 'judge', unit: 'usd', judge: 'gpt-5.6-luna', mode: 'quality-pack', credits: 0, usd: Number(process.env.FAKE_USD || 0.5), cached: false, ok: true }) + '\n');
  fs.writeFileSync(path.join(opt('run'), 'judgments-quality.json'), JSON.stringify({ notJudged: [], records: opt('judges').split(',').map((judge) => ({ judge, judgeError: null, dimensions: { a: 1 } })) }));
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
  S=${S_T-$T/S} R=${R_T-$T/R} BENCH_JS=$T/bench.js HOST_CHECK=0 GIT_CHECK=0 KBIN=$T/kiro KBIN_PIN=${KBIN_PIN_T:-$KSHA} OWN_LOCK=$T/lock CACHE=$T/cache CALLS=$CALLS \
    PY312=$T/py ARM_SPEC=${ARM_SPEC_T-$ARMSPEC} ARM_FROM=${ARM_FROM_T:-} GATE_LITE=${GATE_LITE_T:-$T/gate-full.json} GATE_STD=$T/gate-full.json STAGE_JS=$T/stage.js \
    HEAVY_LOCK=$T/heavy WAIT_MAX=0 WAIT_STEP=0 QUEUE_LOCK=$T/qlock REST_LOCK=$T/rest QW_RR=$T/rr QW_RT=$T/rt DBROOT=$T/db TEST_DIRS=${TD_T:-$T/none} POLL_S=0 QWAIT_MAX=1 \
    FAKE_CREDITS=${FAKE_CREDITS:-10} FAKE_USD=${FAKE_USD:-0.5} FAKE_STAGE_BAD=${FAKE_STAGE_BAD:-} FAKE_REFUSE=${FAKE_REFUSE:-} \
    PANEL=${PANEL_T-gpt-5.6-luna,deepseek-3.2,qwen3-coder-next} CAP=${CAP_T:-} JUDGE_CAP=${JUDGE_CAP_T:-} TMPDIR=$T/tmp bash "$SUT" "$@" > "$T/out" 2>&1
}
mkdir -p "$T/tmp"
# PANEL defaults to a stub three-judge list here: the script's own default is the calibrated panel of judge/calibrated-panel.json (D-354),
# which is luna, Ergo and grok-4.7 (grok is a kiro-cli judge and would need a credit cap), not the stub judges these cases read.
cruns() { grep -c '^run .*prep=false' "$CALLS"; }
R_REAL=$(cd "$HERE/../../.." && pwd -P)
mkdir -p "$T/R"; ln -s "$R_REAL/bench" "$T/R/bench"
# $T/Rp: the same bench with a pack.json that has two judges and a pending third seat, to cover the stop a pending seat causes (D-354).
mkdir -p "$T/Rp/bench/packs/konductor/suites"
# packs is built below (a real folder in $T/Rp, so the edited pack.json never lands in the repo tree); suites only exists in an old layout.
for e in "$R_REAL"/bench/*; do case "$(basename "$e")" in suites|packs) ;; *) ln -s "$e" "$T/Rp/bench/" ;; esac; done
for e in "$R_REAL"/bench/packs/*; do [ "$(basename "$e")" = konductor ] || ln -s "$e" "$T/Rp/bench/packs/"; done
for e in "$R_REAL"/bench/packs/konductor/*; do [ "$(basename "$e")" = suites ] || ln -s "$e" "$T/Rp/bench/packs/konductor/"; done
for e in "$R_REAL"/bench/packs/konductor/suites/*; do [ "$(basename "$e")" = pack.json ] || ln -s "$e" "$T/Rp/bench/packs/konductor/suites/"; done
node -e "const s = require('$R_REAL/bench/packs/konductor/suites/pack.json'); s.judges = s.judges.slice(0, 2); s.judgePending = [{ seat: 3, judge: 'grok-4.7', backend: 'kiro', test: 'grok-4.7 on kiro-cli' }]; require('fs').writeFileSync('$T/Rp/bench/packs/konductor/suites/pack.json', JSON.stringify(s))"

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
mkdir -p "$T/td/report"; echo 'done' > "$T/td/report/report.md"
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
fresh; ARM_SPEC_T='' ARM_FROM_T=$SHA CAP_T=500 run standard --foreground || fail "ARM_FROM run: $(tail -3 "$T/out")"
grep '^run ' "$CALLS" | sed -n 2p | grep -q "arms=konductor-main=$SHA " && [ "$(node -p "require('$T/S/arm/plan.json').konductorSha")" = "$SHA" ] || fail "main arm"
: > "$CALLS"; ARM_SPEC_T='' ARM_FROM_T=$OLDSHA CAP_T=500 run standard --foreground
grep -q "frozen for konductor ${SHA:0:12}, not ${OLDSHA:0:12}" "$T/out" && [ "$(cruns)" = 0 ] || fail "another commit on a frozen study"
fresh; S_T='' ARM_SPEC_T='' ARM_FROM_T=$SHA run standard --plan || fail "default folder plan"
grep -q "study folder: /var/tmp/konductor-bench-${SHA:0:12} " "$T/out" && [ ! -e "/var/tmp/konductor-bench-${SHA:0:12}" ] || fail "default study folder"
ARM_SPEC_T='' ARM_FROM_T=no-such-ref run standard --plan; grep -q 'ARM_FROM no-such-ref is not a commit' "$T/out" || fail "bad ARM_FROM"
ARM_SPEC_T='' run standard --plan; grep -q 'no ARM_FROM' "$T/out" || fail "plan without ARM_FROM"
ok
# 11b. ARM_NAME: a named arm off main (the six-PR combined arm) runs as <name>=<full sha> and is frozen under that name; a reserved
#      or malformed name refuses before any run
fresh; ARM_SPEC_T='' ARM_FROM_T=$SHA ARM_NAME=konductor-6pr CAP_T=500 run standard --foreground || fail "ARM_NAME run: $(tail -3 "$T/out")"
grep '^run ' "$CALLS" | sed -n 2p | grep -q "arms=konductor-6pr=$SHA " && [ "$(node -p "require('$T/S/arm/plan.json').arm")" = "konductor-6pr=$SHA" ] || fail "named arm"
grep '^run ' "$CALLS" | sed -n 2p | grep -q 'out=[^ ]*/konductor-6pr/r1 ' && ! grep -q 'out=[^ ]*konductor-adaptive-v5q' "$CALLS" || fail "new study run folder is not named by ARM_NAME"
# a study that already has slot-named folders (a running study) keeps them
fresh; mkdir -p "$T/S/rerun/standard/b/t/konductor-adaptive-v5q"; ARM_SPEC_T='' ARM_FROM_T=$SHA ARM_NAME=konductor-6pr CAP_T=500 run standard --foreground || fail "legacy folder run: $(tail -3 "$T/out")"
grep '^run ' "$CALLS" | sed -n 2p | grep -q 'out=[^ ]*/konductor-adaptive-v5q/r1 ' || fail "a running study's folder label changed"
fresh; ARM_SPEC_T='' ARM_FROM_T=$SHA ARM_NAME=vanilla CAP_T=500 run standard --foreground
grep -q 'ARM_NAME vanilla is reserved or not a bench arm name' "$T/out" && [ "$(cruns)" = 0 ] || fail "reserved ARM_NAME ran"
fresh; ARM_SPEC_T='' ARM_FROM_T=$SHA ARM_NAME='Bad Name' run standard --plan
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
ARM_SPEC=x OWN_LOCK='' bash "$SUT" lite --plan > "$T/out" 2>&1; [ $? = 2 ] || fail "ARM_SPEC without OWN_LOCK was not refused"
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
fresh; PANEL_T=gpt-5.6-luna,amazon-ergo run full --plan
! grep -q 'is parked on opencode' "$T/out" || fail "a kiro-cli judge was refused as parked on opencode"
grep -q 'no judge credit cap approved: the panel gpt-5.6-luna,amazon-ergo has a kiro-cli judge' "$T/out" || fail "kiro-cli judge without JUDGE_CAP_CREDITS not refused"
grep -q 'amazon-ergo (ergo): calibrated, kiro-cli, credits' "$T/out" || fail "the routing lines are missing from the plan"
ok
# 12d. a panel with a kiro-cli judge: the cue check (a --plan call) and every judge call go through --judge-backend panel, never opencode (the 12-09 stop:
#      "no Bedrock mapping for judge amazon-ergo on the opencode backend"); --plan refuses a judge whose mapping fails (the stub record sends Ergo to opencode)
fresh; CAP_T=2000 JUDGE_CAP_T=20 JUDGE_CAP_CREDITS=100 PANEL_T=gpt-5.6-luna,amazon-ergo,grok-4.7 run full --foreground || fail "kiro panel full exit: $(tail -3 "$T/out") / $(tail -4 "$T/S/rerun.log" | cut -c1-300)"
[ "$(grep -c '^judge .*plan=true.*jb=panel' "$CALLS")" -gt 0 ] && ! grep -q '^judge .*jb=opencode' "$CALLS" && grep -q '^judge .*plan=false.*jb=panel' "$CALLS" || fail "a kiro-cli panel did not use --judge-backend panel for the cue check and the judge calls"
# 12e. stopping the script (TERM, as Ctrl-C does) ends the whole tree: the pool and every judge pass under it, for the pool path and the one-at-a-time path
for PN in gpt-5.6-luna,amazon-ergo,grok-4.7 gpt-5.6-luna; do
  fresh; HANG=$T/hang.pids; : > "$HANG"
  (FAKE_HANG=$HANG CAP_T=2000 JUDGE_CAP_T=20 JUDGE_CAP_CREDITS=100 PANEL_T=$PN run full --foreground) &
  for _ in $(seq 1 100); do [ -s "$HANG" ] && break; sleep 0.2; done
  [ -s "$HANG" ] || fail "12e $PN: no judge pass started"
  p=$(head -1 "$HANG"); SUTPID=
  while [ "$p" -gt 1 ]; do tr '\0' ' ' < "/proc/$p/cmdline" | grep -q 'run-rerun-v5.sh' && { SUTPID=$p; break; }; p=$(ps -o ppid= -p "$p" | tr -d ' '); done
  [ -n "$SUTPID" ] || fail "12e $PN: the script is not above the judge pass"
  kill -TERM "$SUTPID"
  for _ in $(seq 1 100); do alive=0; for q in $(cat "$HANG") "$SUTPID"; do kill -0 "$q" 2> /dev/null && alive=1; done; [ "$alive" = 0 ] && break; sleep 0.1; done
  if [ "$alive" != 0 ]; then for q in $(cat "$HANG") "$SUTPID"; do kill "$q" 2> /dev/null; done; fail "12e $PN: stopping the script left a process running"; fi
  wait
done
fresh; PANEL_T=gpt-5.6-luna,amazon-ergo JUDGE_CAP_CREDITS=100 JUDGE_CAP_T=20 run full --plan; ! grep -q 'no Bedrock mapping' "$T/out" || fail "a good panel was refused on its mapping"
sed 's/"judge": "amazon-ergo", "family": "ergo", "kappa": 0.45, "backend": "kiro"/"judge": "amazon-ergo", "family": "ergo", "kappa": 0.45, "backend": "opencode"/' "$R_REAL/bench/judge/calibrated-panel.json" > "$T/bad-panel.json"
fresh; BENCH_PANEL_FILE=$T/bad-panel.json PANEL_T=gpt-5.6-luna,amazon-ergo JUDGE_CAP_CREDITS=100 JUDGE_CAP_T=20 run full --plan
grep -q 'no Bedrock mapping for judge "amazon-ergo" on the opencode backend' "$T/out" || fail "--plan did not refuse a judge with no mapping on its backend"
ok
# 12c. PANEL unset (D-425): the calibrated panel of judge/calibrated-panel.json shows with the pending seat and the steps that stop, in the plan and in the refusals
fresh; R_T=$T/Rp PANEL_T='' JUDGE_CAP_T=20 run full --plan || fail "PANEL unset: exit"
grep -q 'judges (after both runs): no three-judge panel yet' "$T/out" && grep -q 'gpt-5.6-luna, amazon-ergo' "$T/out" && grep -q 'grok-4.7 on kiro-cli' "$T/out" && grep -q 'judge lite, judge standard' "$T/out" && ! grep -q 'panel , ' "$T/out" || fail "PANEL unset: plan names no panel or reason"
grep -q '  - the judge steps would stop: no three-judge panel' "$T/out" || fail "PANEL unset: not under the refusals"
ok
# 14. ergo mode (D-425; the stub test of the former run-ergo-rejudge.sh): a fake bench.js, seeder and kiro-cli, no model call. --plan prices the runs and lists
#     what it cannot see (no cap, wrong kiro-cli sha); a paid start with no cap or a wrong sha starts nothing; the paid path judges each run once with amazon-ergo on
#     the kiro backend into OUT and leaves the study's own runs and judge folders unchanged; a rerun makes no call; the cap check reserves 11 credits a call (the highest
#     measured Ergo call 5.11, twice, for one re-ask) and settles each call to its real credits in an append-only spend.log, so the job stops before a call whose
#     reserve could pass the cap; a call dearer than its reserve, a failed call and a re-asked call (two ledger rows) are settled too.
E=$T/ergo; ECALLS=$E/calls
mkdir -p "$E/R/bench/packs/konductor/suites"; echo '{"extraTasks":["tasks-a"]}' > "$E/R/bench/packs/konductor/suites/pack.json"
cat > "$E/bench.js" <<'EOF'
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
printf '#!/bin/sh\nexit 0\n' > "$E/kiro"; chmod +x "$E/kiro"
echo "process.stdout.write('1 seeded, 0 there already\\n'); require('fs').appendFileSync(process.env.CALLS, 'seed ' + process.argv.slice(2).join(' ') + '\\n');" > "$E/seed.js"
EKSHA=$(sha256sum "$E/kiro" | cut -d' ' -f1)
efresh() {
  rm -rf "$E/study" "$E/study-ergo"; : > "$ECALLS"
  for rel in b1/t1/vanilla/r1 b1/t1/arm/r1 b2/t2/vanilla/r1; do
    mkdir -p "$E/study/$rel/judge"; : > "$E/study/$rel.done"; echo x > "$E/study/$rel/result.json"; echo luna > "$E/study/$rel/judge/keep.txt"
  done
  # A finished run luna never judged (a study that stopped at its cap): Ergo leaves it out, so no seeding misses luna's cache.
  mkdir -p "$E/study/b3/t3/vanilla/r1"; : > "$E/study/b3/t3/vanilla/r1.done"
}
erun() { STUDY=$E/study R=${R_T:-$E/R} RP=${RP_T:-} BENCH_JS=$E/bench.js KBIN=${KBIN_T:-$E/kiro} KBIN_PIN=$EKSHA SEED_JS=$E/seed.js ERGO_CAP=${CAP_T:-} CALLS=$ECALLS FAKE_CREDITS=${FAKE_T:-2} FAKE_ROWS=${ROWS_T:-1} FAKE_FAIL=${FAIL_T:-} FAKE_LUNA_LIVE=${LUNA_LIVE_T:-} bash "$SUT" ergo "$@" > "$T/out" 2>&1; }
ecalls() { grep -c "^$1 " "$ECALLS"; }
# 14a. --plan: 3 runs, expected 9.6 credits (3.2 a run), high 17.7, low 2.82; no cap and no wrong sha; writes nothing
efresh; erun --plan || fail "ergo plan exit"
grep -q '3 finished runs, 0 judged, 3 to judge' "$T/out" && grep -q '1 finished run(s) luna did not judge are left out' "$T/out" && grep -q 'price: expected 9.6 credits' "$T/out" && grep -q 'high 17.7' "$T/out" && grep -q 'low 2.82' "$T/out" && grep -q 'reserved at 11' "$T/out" && grep -q 'no Ergo cap approved' "$T/out" || fail "ergo plan text"
CAP_T=100 erun --plan; grep -q 'covers about 31 runs at the expected price and 16 at the high price' "$T/out" || fail "ergo plan coverage"
[ ! -e "$E/study-ergo" ] && [ ! -s "$ECALLS" ] || fail "ergo plan wrote or called"
ok
# 14b. a paid start with no cap, or a kiro-cli of another sha, starts nothing
efresh; erun --foreground; grep -q 'STOP: no Ergo cap' "$T/out" && [ ! -s "$ECALLS" ] || fail "ergo: no cap started"
efresh; CAP_T=100 KBIN_T=/nonexistent erun --foreground; grep -q 'not the pinned kiro-cli' "$T/out" && [ ! -s "$ECALLS" ] || fail "ergo: wrong sha started"
ok
# 14c. paid: one ergo call a run on the kiro backend, results under OUT, the study untouched; the study's own judge folder is not copied in
efresh; CAP_T=100 erun --foreground || fail "ergo paid exit: $(tail -3 "$T/out")"
[ "$(ecalls judge)" = 3 ] && [ "$(grep -c '^seed .* gpt-5.6-luna$' "$ECALLS")" = 3 ] && ! grep '^judge ' "$ECALLS" | grep -q 'small=false' && ! grep '^judge ' "$ECALLS" | grep -qv 'judges=gpt-5.6-luna,amazon-ergo backend=kiro' && ! grep '^judge ' "$ECALLS" | grep -q 'judgedir=false' || fail "ergo calls"
[ -s "$E/study-ergo/judged/b1/t1/arm/r1/judge/quality-pack/credit-ledger.jsonl" ] && [ -e "$E/study-ergo/judged/b2/t2/vanilla/r1/.ergo-judged" ] || fail "ergo results not kept"
[ "$(cat "$E/study/b1/t1/arm/r1/judge/keep.txt")" = luna ] && [ ! -e "$E/study/b2/t2/vanilla/r1/judge/quality-pack" ] && [ "$(cat "$E/study-ergo/judged/b2/t2/vanilla/r1/judge/keep.txt")" = luna ] || fail "ergo: the study was written, or luna's judge folder is not in the merged copy"
[ ! -e "$E/study-ergo/work/run" ] || fail "ergo work copy left behind"
[ "$(grep -c '^reserve ' "$E/study-ergo/spend.log")" = 3 ] && [ "$(grep -c '^settle .* 2$' "$E/study-ergo/spend.log")" = 3 ] || fail "ergo spend.log: $(cat "$E/study-ergo/spend.log")"
ok
# 14d. --report: stops before any copy exists; after judging it runs the bench report over the merged copies (no judge call)
efresh; erun --report; grep -q 'no merged copy' "$T/out" || fail "ergo report before judging"
CAP_T=100 erun --foreground; : > "$ECALLS"; erun --report || fail "ergo report exit: $(tail -2 "$T/out")"
[ "$(ecalls report)" = 1 ] && grep '^report ' "$ECALLS" | grep -q 'study-ergo/report/kiro' && ! grep -q '^judge ' "$ECALLS" || fail "ergo report call"
ok
# 14e. a rerun makes no call; the plan shows 3 judged, 0 to judge
: > "$ECALLS"; CAP_T=100 erun --foreground || fail "ergo rerun exit"
[ ! -s "$ECALLS" ] || fail "ergo rerun called"
erun --plan; grep -q '3 judged, 0 to judge' "$T/out" || fail "ergo plan after judging"
ok
# 14f. luna must come from the cache: a live luna call (the seeding missed) stops the job after that run
efresh; CAP_T=100 LUNA_LIVE_T=1 erun --foreground; grep -q 'luna was called live' "$T/out" && [ "$(ecalls judge)" = 1 ] || fail "ergo: live luna call not stopped"
ok
# 14g. cap: before a call, settled spend plus the 11 reserve must fit the cap (2 credits a run here): cap 12 allows one run, cap 15 three
efresh; CAP_T=12 erun --foreground
[ "$(ecalls judge)" = 1 ] && grep -q 'STOP: cap: 2 of 12' "$T/out" || fail "ergo cap did not hold: $(ecalls judge) calls"
efresh; CAP_T=15 erun --foreground; [ "$(ecalls judge)" = 3 ] || fail "ergo cap 15 stopped early"
ok
# 14h. a call dearer than its reserve is settled at its real credits and stops the job; a re-asked call (two rows) settles as their sum;
#      a failed judge call is settled too; the log is only appended to
efresh; CAP_T=500 FAKE_T=12 erun --foreground
[ "$(ecalls judge)" = 1 ] && grep -q 'more than its reserve' "$T/out" && grep -q '^settle .* 12$' "$E/study-ergo/spend.log" || fail "ergo dear call: $(cat "$E/study-ergo/spend.log")"
efresh; CAP_T=500 ROWS_T=2 erun --foreground; grep -q '^settle .* 4$' "$E/study-ergo/spend.log" || fail "ergo re-asked call not summed"
efresh; CAP_T=500 FAIL_T=1 erun --foreground; grep -q 'judge exit 1' "$T/out" && grep -q '^settle .* 2$' "$E/study-ergo/spend.log" || fail "ergo failed call not settled"
CAP_T=500 erun --foreground; [ "$(grep -c '^reserve ' "$E/study-ergo/spend.log")" -ge 2 ] || fail "ergo log"
ok
# 12b. judge: the study stopped at its run cap. Judge-only start: no CAP, no run call; judges only the runs of complete pairs; no JUDGE_CAP
#      refuses; a judge-cap stop resumes with the left runs only; the reports are built with --complete-pairs
fresh; CAP_T=500 run standard --foreground || fail "judge: study setup"
rm "$(find "$T/S/rerun/standard-a" -name 'r1.done' -path '*konductor-main*' | sort | head -1)"
: > "$CALLS"; run judge; grep -q 'STOP: no judge cap approved' "$T/out" && [ ! -s "$CALLS" ] || fail "judge without JUDGE_CAP"
JUDGE_CAP_T=20 run judge --foreground || fail "judge exit: $(tail -3 "$T/out")"
[ "$(cruns)" = 0 ] && [ "$(grep -c '^judge .*plan=false' "$CALLS")" = 2 ] || fail "judge: $(cruns) runs, $(grep -c '^judge .*plan=false' "$CALLS") judged (want 0 and 2: only the complete pair)"
grep -q '^report .*out=.*report-standard-a/kiro .*pairs=true' "$CALLS" || fail "judge report without --complete-pairs"
fresh; CAP_T=500 run standard --foreground
: > "$CALLS"; JUDGE_CAP_T=2 FAKE_USD=0.5 run judge --foreground
grep -q 'STOP: cap' "$T/out" && n1=$(grep -c '^judge .*plan=false' "$CALLS") && [ "$n1" -lt 4 ] || fail "judge cap did not stop"
: > "$CALLS"; JUDGE_CAP_T=20 run judge --foreground || fail "judge resume exit"
[ "$(cruns)" = 0 ] && [ $((n1 + $(grep -c '^judge .*plan=false' "$CALLS"))) = 4 ] || fail "judge resume repeated or skipped a run"
# REDO_TASKS (D-441), on the judged study above: judge mode judges again only the runs of the listed tasks; the plan says how many of how many,
# the other runs are untouched and no report is rebuilt; a missing list file stops before any call
printf '%s\n' "$(node -p "require('$T/gate-full.json').run[0].id")" > "$T/redo-tasks.txt"
REDO_TASKS=$T/redo-tasks.txt JUDGE_CAP_T=20 run judge --plan; grep -q 'REDO (D-441): 2 of 4 finished runs, the 1 tasks in ' "$T/out" && grep -q 'judged again on pack [^ (][^ ]* (a score' "$T/out" && grep -q 'the other 2 runs, their bundles and their scores are not touched' "$T/out" || fail "redo plan line: $(grep -i redo "$T/out")"
: > "$CALLS"; REDO_TASKS=$T/redo-tasks.txt JUDGE_CAP_T=20 run judge --foreground || fail "redo exit: $(tail -3 "$T/out")"
[ "$(grep -c '^judge .*plan=false' "$CALLS")" = 0 ] && ! grep -q '^report ' "$CALLS" || fail "redo of judged runs on the same pack revision made $(grep -c '^judge .*plan=false' "$CALLS") judge calls and $(grep -c '^report ' "$CALLS") reports"
: > "$CALLS"; REDO_TASKS=$T/none.txt JUDGE_CAP_T=20 run judge --foreground; grep -q 'REDO_TASKS needs the judge mode and a file of task ids' "$T/out" && [ ! -s "$CALLS" ] || fail "redo without a list file"
ok
# 14i. frozen judge inputs: with the study's arm/plan.json naming the frozen bench commit, Ergo mode refuses (and --plan says so) when a judge
#      input changed in the checkout since that commit, and goes on when only ledger code changed
G=$E/gr; rm -rf "$G"; mkdir -p "$G/bench/packs/konductor/suites" "$G/bench/judge"; echo '{"extraTasks":["tasks-a"]}' > "$G/bench/packs/konductor/suites/pack.json"; echo a > "$G/bench/judge/system-prompt.js"
git -C "$G" init -q -b main; git -C "$G" add -A; git -C "$G" -c user.name=t -c user.email=t@t commit -q -m pin
mkdir -p "$E/arm"; echo "{\"benchSha\":\"$(git -C "$G" rev-parse HEAD)\"}" > "$E/arm/plan.json"
echo b > "$G/bench/judge/run.js"; git -C "$G" add -A; git -C "$G" -c user.name=t -c user.email=t@t commit -q -m ledger
efresh; CAP_T=100 R_T=$G RP_T=$HERE/../prompt-fixes/rerun-plan.js erun --foreground || fail "ergo frozen: unchanged inputs refused: $(tail -2 "$T/out")"
[ "$(ecalls judge)" = 3 ] || fail "ergo frozen: unchanged inputs made $(ecalls judge) calls"
echo b > "$G/bench/judge/system-prompt.js"; git -C "$G" add -A; git -C "$G" -c user.name=t -c user.email=t@t commit -q -m prompt
efresh; CAP_T=100 R_T=$G RP_T=$HERE/../prompt-fixes/rerun-plan.js erun --foreground
grep -q 'bench/judge/system-prompt.js changed since the frozen commit' "$T/out" && [ ! -s "$ECALLS" ] || fail "ergo frozen: a changed judge input did not stop it"
CAP_T=100 R_T=$G RP_T=$HERE/../prompt-fixes/rerun-plan.js erun --plan; grep -q 'system-prompt.js changed since the frozen commit' "$T/out" || fail "ergo frozen: --plan did not say so"
rm -f "$E/arm/plan.json"; efresh; CAP_T=100 R_T=$G RP_T=$HERE/../prompt-fixes/rerun-plan.js erun --foreground; [ "$(ecalls judge)" = 3 ] || fail "ergo: a study with no arm/plan.json should skip the check"
ok
# 13. no temp file is left behind (the gates made in subshells included)
[ -z "$(ls -A "$T/tmp")" ] || fail "temp files left: $(ls "$T/tmp" | head -3)"
ok
echo "ALL PASS ($pass cases)"
