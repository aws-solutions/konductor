#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Stub test of run-study-t.sh (study T): a fake bench.js, a fake kiro-cli, a small git repository with the split skills and the server, and stand-ins for
# the owner queue, the frozen v5q arm and study R's folder (its re-scored report and its lock) replace the real ones, so no model call or spend happens.
# T builds its own arms from study R's commits without study R's edits (--prepare-only or the first start). Cases: --plan writes nothing; the gate refuses and says
# why when study R is not WORKS or no route read; the paid path waits holding no lock for the queue and for study R, then runs the 40 cells in order with
# the hard limit, the arm specs of the chosen route, the prefix, and the queue, study R and study locks held; the gate choice is frozen; resume calls
# nothing; the cap, the kiro-cli sha, a frozen arm with another hash, a changed arm tree, a held study lock and a refused read stop it; no case touches a
# real lock or the real shared REFUSED file.
#   bash test-run-study-t.sh
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
SUT=$HERE/run-study-t.sh
BENCH_REAL=$(cd "$HERE/../.." && pwd -P)
T=$(mktemp -d "${KIROCREW_SCRATCH:-${TMPDIR:-/tmp}}/test-refs-tail.XXXX")
trap 'rm -rf "$T"' EXIT
CALLS=$T/calls
pass=0
fail() { echo "FAIL: $*"; echo "--- out"; cat "$T/out" 2>/dev/null; echo "--- calls"; head -5 "$CALLS" 2>/dev/null; exit 1; }
ok() { pass=$((pass + 1)); }

# R: a small git repository with the five skills (split at a second commit) and the skills server (its reference route at a third), and the real
# bench through a symlink (the helpers and the manifests come from it); a fake bench.js and kiro-cli. Study R's manifest is the real one with these
# three commits; its edits stay in, and their anchors are not in these skills, so a T build that laid them would stop.
REPO=$T/repo; mkdir -p "$REPO"; ln -s "$BENCH_REAL" "$REPO/bench"
g() { git -C "$REPO" -c user.name=t -c user.email=t@t "$@"; }
g init -q
SK="humanize-writing policy-validation iam-policy-design e2e-test-strategy test-coverage-analysis"
for s in $SK; do mkdir -p "$REPO/skills/$s"; echo "old $s" > "$REPO/skills/$s/SKILL.md"; done
mkdir -p "$REPO/mcp/servers/skill-lookup/src"; echo old > "$REPO/mcp/servers/skill-lookup/src/handlers.rs"
g add skills mcp; g commit -q -m main; MAIN=$(g rev-parse HEAD)
for s in $SK; do mkdir -p "$REPO/skills/$s/references"; echo "split $s" > "$REPO/skills/$s/SKILL.md"; echo ref > "$REPO/skills/$s/references/r.md"; done
g add skills; g commit -q -m split; SKILLS=$(g rev-parse HEAD)
echo 'new get_skill_reference' > "$REPO/mcp/servers/skill-lookup/src/handlers.rs"; g add mcp; g commit -q -m server; SERVER=$(g rev-parse HEAD)
node -e "
const fs = require('fs'); const m = JSON.parse(fs.readFileSync('$BENCH_REAL/packs/konductor/suites/references-read-split.manifest.json', 'utf8'));
Object.assign(m.source, { mainSha: '$MAIN', skillsSha: '$SKILLS', serverSha: '$SERVER' });
fs.writeFileSync('$T/rmanifest.json', JSON.stringify(m, null, 2));"
HASH=$(node -p "require('$T/rmanifest.json').source.baseArmHash")
cat > "$T/bench.js" <<'EOF'
const fs = require('fs'); const path = require('path');
const [cmd, ...rest] = process.argv.slice(2);
const opt = (k) => { const i = rest.indexOf('--' + k); return i < 0 ? null : rest[i + 1]; };
const held = (f) => !!f && require('child_process').spawnSync('flock', ['-n', f, 'true']).status !== 0;
fs.appendFileSync(process.env.CALLS, `${cmd} qheld=${held(process.env.QLOCK) ? 'yes' : 'no'} rheld=${held(process.env.RLOCK) ? 'yes' : 'no'} suite=${opt('suite')} tasks=${opt('tasks')} arms=${opt('arms')} agent=${opt('arm-agent')} prefix=${opt('arm-prefix')} off=${opt('replicate-offset')} budget=${opt('budget-credits')} limit=${opt('run-credit-limit')} mode=${opt('run-credit-limit-mode')} kiro=${opt('kiro-bin')} out=${opt('out')}\n`);
if (cmd === 'run') {
  const out = opt('out'); fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'run-config.json'), '{}');
  fs.appendFileSync(path.join(out, 'credit-ledger.jsonl'), JSON.stringify({ at: new Date().toISOString(), kind: 'run', unit: 'credits', credits: Number(process.env.FAKE_CREDITS || 3), cached: false, ok: true }) + '\n');
  if (process.env.FAKE_REFUSE) {
    const arm = String(opt('arms')).split('=')[0]; const task = opt('tasks');
    const d = path.join(out, task, String(Number(opt('replicate-offset')) + 1)); fs.mkdirSync(path.join(d, 'workspace'), { recursive: true });
    const ev = (u) => ({ type: 'sessionUpdate', data: { sessionId: 's', update: u } });
    const tc = (id, title, rawInput, message, status, kind) => [ev({ sessionUpdate: 'tool_call', toolCallId: id, title, kind, rawInput }), ev({ sessionUpdate: 'tool_call_update', toolCallId: id, status, rawOutput: { message } })];
    const skill = require(process.env.TM).tasks[task].skill;
    const P = '/h/.konductor/skills/' + skill + '/references/some-file.md';
    const events = [{ type: 'runStarted', data: {} },
      ...tc('a', 'Tool Load', { id: 'tool::konductor-skills::get_skill' }, '{"loaded":[{"tool_id":"tool::konductor-skills::get_skill"}],"not_found":[]}', 'completed'),
      ...tc('b', '@konductor-skills/get_skill', { tool_id: 'tool::konductor-skills::get_skill', arguments: { name: skill } }, JSON.stringify({ name: skill, content: '---\\nname: ' + skill + '\\n---\\nx' }), 'completed'),
      ...tc('c', 'Read File', { path: P }, 'Path ' + P + ' is outside the workspace and cannot be read.', 'failed', 'read'),
      { type: 'runFinished', data: { status: 'success', finalText: 'could not read' } }];
    fs.writeFileSync(path.join(d, 'stream.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
    fs.writeFileSync(path.join(d, 'result.json'), JSON.stringify({ armId: arm, taskId: task, replicate: Number(opt('replicate-offset')) + 1, agent: 'k-architect', status: 'success', creditsCharged: 3 }));
    fs.writeFileSync(path.join(d, 'workspace', 'x.md'), 'x\n');
  }
  process.exit(Number(process.env.FAKE_EXIT || 0));
}
EOF
printf '#!/bin/sh\nexit 0\n' > "$T/kiro"; chmod +x "$T/kiro"
KSHA=$(sha256sum "$T/kiro" | cut -d' ' -f1)

# The frozen v5q arm (frozen by v5q-plan.js as the queue does) and the arm trees T builds from it.
S4=$T/v4; QDIR=$T/qdir; RR=$T/rr; RT=$T/rt
FROZEN_TREE=$T/frozen-tree; FS_TREE=$RT/arms/refs-split-fs/tree; GET_TREE=$RT/arms/refs-split-get/tree
mkdir -p "$FROZEN_TREE/context" "$FROZEN_TREE/mcp/servers/skill-lookup/src"
for s in $SK; do mkdir -p "$FROZEN_TREE/skills/$s"; echo "v5q $s" > "$FROZEN_TREE/skills/$s/SKILL.md"; done
echo "v5q rules" > "$FROZEN_TREE/context/k-core-rules.md"; echo old > "$FROZEN_TREE/mcp/servers/skill-lookup/src/handlers.rs"
freeze() { rm -rf "$S4/followup/v5q"; node "$BENCH_REAL/ops/prompt-fixes/v5q-plan.js" freeze "$S4/followup/v5q" "konductor-adaptive-v5q=dir:$FROZEN_TREE" "${1:-$HASH}" abc def; }
hash_of() { node -p "require('$BENCH_REAL/ops/prompt-fixes/carddemo-git.js').treeHash('$1')"; }
write_r() { # study R's re-scored report with the given decision and route shares; the first report (NO-FOLLOW) stays beside it, never read
  mkdir -p "$RR/report-rescored" "$RR/report-first-scorer" "$RR/runs"
  node -e "
const fs = require('fs');
fs.writeFileSync('$RR/report-first-scorer/refs-report.json', JSON.stringify({ decision: { key: 'no-follow', text: 'NO-FOLLOW: the first scorer' }, table: [] }));
fs.writeFileSync('$RR/report-rescored/refs-report.json', JSON.stringify({ decision: { key: '${1:-works}', text: '${1:-works}: stub' }, table: [
  { arm: 'refs-split-fs', loaded: 6, okRuns: { fs: ${2:-4}, get_skill: 0 } }, { arm: 'refs-split-get', loaded: 6, okRuns: { fs: 0, get_skill: ${3:-5} } } ] }));"
}
fresh() {
  rm -rf "$RR" "$RT" "$S4" "$QDIR" "$T/lock" "$T/qlock" "$T/rest.lock" "$T/heavy" "$T/refused"; mkdir -p "$S4" "$QDIR"; : > "$CALLS"
  freeze; touch "$QDIR/v5q.done"; printf 'ok v5q\nok D-334 recheck (90 counted credits)\nqueue: all 8 steps done\n' > "$QDIR/summary.txt"
  write_r
}
run() {
  R=$REPO RT=$RT RR=$RR S4=$S4 QDIR=$QDIR QUEUE_LOCK=$T/qlock REST_LOCK=$T/rest.lock OWN_LOCK=$T/lock HEAVY_LOCK=$T/heavy BENCH_JS=$T/bench.js KBIN=$T/kiro \
    KBIN_PIN=${KBIN_PIN_T:-$KSHA} CACHE=$T/cache RMANIFEST=$T/rmanifest.json REFS_REFUSED_FILE=$T/refused HOST_CHECK=0 GIT_CHECK=0 POLL_S=${POLL_T:-0} QWAIT_MAX=${QWAIT_T:-2} WAIT_MAX=0 WAIT_STEP=0 CALLS=$CALLS \
    QLOCK=$T/qlock RLOCK=$T/rr/wait.lock TM=$BENCH_REAL/packs/konductor/suites/references-tail.manifest.json FAKE_CREDITS=${FAKE_CREDITS:-3} FAKE_REFUSE=${FAKE_REFUSE:-} FAKE_EXIT=${FAKE_EXIT:-0} bash "$SUT" "$@" > "$T/out" 2>&1
}
snap() { (cd "$1" && find . -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum) 2>/dev/null; }
nruns() { grep -c '^run ' "$CALLS"; }
touch "$T/qlock" "$T/rest.lock"

# 0. the overrides need a test lock
(cd "$T" && R=$REPO bash "$SUT" --plan > "$T/out" 2>&1); [ $? = 2 ] && grep -q 'refusing: R is set' "$T/out" || fail "overrides without a test lock were not refused"
(cd "$T" && REFS_REFUSED_FILE=$T/x bash "$SUT" --plan > "$T/out" 2>&1); [ $? = 2 ] || fail "REFS_REFUSED_FILE without a test lock was not refused"
ok

# 1. --plan: 40 runs, forecast (mid 140, high 224, worst 280), cap 300, limit 7, the gate state, the waits; writes nothing, calls nothing
fresh; before=$(snap "$RR"); sbefore=$(snap "$S4")
run --plan || fail "--plan exit"
grep -q '^runs: 40, one bench call each' "$T/out" && grep -q 'forecast: 40 runs, mid 140, high 224, worst case 280 of the cap 300 (limit 7 a run)' "$T/out" && grep -q 'cap: 300 credits, hard run limit 7 each' "$T/out" || fail "plan lacks runs, cost or cap"
grep -q 'gate: OPEN, get refs-split-get' "$T/out" && grep -q 'waits for (holding no lock' "$T/out" && grep -q 'e2e-test-strategy and test-coverage-analysis included' "$T/out" || fail "plan lacks the gate, the waits or the skills"
grep -q "study R: $RR, report $RR/report-rescored/refs-report.json" "$T/out" || fail "plan does not name the re-scored report: $(grep '^study R' "$T/out")"
grep -q "check: T's arms not built yet" "$T/out" || fail "plan does not say the arms are not built"
[ ! -e "$RT" ] && [ ! -s "$CALLS" ] && [ "$(snap "$RR")" = "$before" ] && [ "$(snap "$S4")" = "$sbefore" ] || fail "--plan wrote or called the bench"
write_r mixed; run --plan; grep -q 'gate: CLOSED, study R decided MIXED, not WORKS' "$T/out" || fail "plan did not show a closed gate"
rm -rf "$RR/report-rescored"; run --plan; grep -q 'gate: not decided' "$T/out" || fail "plan did not say the gate is undecided"
ok

# 1b. --prepare-only builds T's arms from study R's commits WITHOUT study R's edits (its anchors are not in these skills: a build with them would stop),
#     with the route of each arm checked, and calls no bench; the plan then shows the arm trees ok and the gate open
fresh; rbefore=$(snap "$RR")
run --prepare-only || fail "prepare exit: $(tail -3 "$T/out")"
[ ! -s "$CALLS" ] && [ -s "$RT/arms.json" ] && [ "$(snap "$RR")" = "$rbefore" ] || fail "prepare called the bench, built nothing or wrote study R's folder"
[ "$(cat "$GET_TREE/skills/iam-policy-design/SKILL.md")" = "split iam-policy-design" ] && [ "$(cat "$GET_TREE/skills/policy-validation/SKILL.md")" = "split policy-validation" ] || fail "the split cores are not as split"
[ "$(node -p "JSON.stringify(require('$RT/arms.json').source.edits)")" = '[]' ] || fail "the arms record says edits were laid"
[ "$(cat "$GET_TREE/mcp/servers/skill-lookup/src/handlers.rs")" = 'new get_skill_reference' ] && [ "$(cat "$FS_TREE/mcp/servers/skill-lookup/src/handlers.rs")" = old ] || fail "server files per arm"
run --plan; grep -q "check: T's arm trees under $RT (study R's trees without its edits): ok" "$T/out" && grep -q 'gate: OPEN, get refs-split-get' "$T/out" || fail "plan after prepare: $(grep -E '^check: T|^gate' "$T/out")"
ok

# 2. the gate refuses when study R is not WORKS, and when no route read in half of the loaded runs; it says why and starts nothing
fresh; write_r mixed; run --foreground; [ $? = 1 ] || fail "a closed gate should stop"
grep -q 'the gate is closed: study R decided MIXED, not WORKS' "$T/out" && [ "$(nruns)" = 0 ] && [ -s "$RT/GATE_REFUSED" ] || fail "mixed gate: $(tail -2 "$T/out")"
fresh; write_r refused; run --foreground; [ $? = 1 ] || fail "R REFUSED decision should stop"
grep -q 'study R decided REFUSED' "$T/out" && [ "$(nruns)" = 0 ] || fail "refused decision"
fresh; write_r works 2 2; run --foreground; [ $? = 1 ] || fail "a route below half should stop"
grep -q 'no route read in at least half of the loaded runs' "$T/out" && [ "$(nruns)" = 0 ] || fail "route share"
ok

# 3. gate open (get route): 40 runs in order, hard limit 7, the T arm names, R's get tree and the frozen arm, the prefix of each skill, the three locks held
fresh; before=$(snap "$FROZEN_TREE"); qbefore=$(snap "$QDIR"); rbefore=$(snap "$RR/report-rescored")
run --foreground || fail "foreground exit: $(tail -3 "$T/out")"
[ "$(nruns)" = 40 ] || fail "expected 40 runs, got $(nruns)"
grep '^run ' "$CALLS" | grep -q 'suite=references-tail' && [ "$(grep '^run ' "$CALLS" | grep -c 'mode=hard')" = 40 ] && [ "$(grep '^run ' "$CALLS" | grep -c 'limit=7 ')" = 40 ] && grep '^run ' "$CALLS" | grep -q "kiro=$T/kiro" || fail "run flags"
[ "$(grep '^run ' "$CALLS" | grep -c 'qheld=yes rheld=yes')" = 40 ] || fail "the queue lock and study R's lock were not held during the runs"
grep '^run ' "$CALLS" | sed -n 1p | grep -q "tasks=tail-humanize-dashes arms=refs-tail-split=dir:$GET_TREE agent=refs-tail-split=k-architect prefix=refs-tail-split=$RT/prefix/humanize-writing.txt off=0 " || fail "first run flags: $(grep '^run ' "$CALLS" | sed -n 1p)"
grep '^run ' "$CALLS" | sed -n 2p | grep -q "tasks=tail-humanize-dashes arms=refs-tail-base=dir:$FROZEN_TREE " || fail "second run is not the baseline on the frozen arm"
[ "$(grep '^run ' "$CALLS" | sed -n 's/.* arms=\([^=]*\)=.*/\1/p' | sort | uniq -c | awk '{printf "%s=%s ", $2, $1}')" = "refs-tail-base=10 refs-tail-split=30 " ] || fail "arm counts"
for s in humanize-writing policy-validation iam-policy-design e2e-test-strategy test-coverage-analysis; do [ -s "$RT/prefix/$s.txt" ] || fail "no prefix for $s"; done
grep -q 'gate ok: study R shows models read references; split arm = study R.s refs-split-get' "$T/out" && [ "$(cat "$RT/gate.txt")" = "get refs-split-get" ] || fail "gate choice"
[ -s "$RT/report/tail-report.md" ] || fail "no report"
[ "$(snap "$FROZEN_TREE")" = "$before" ] && [ "$(snap "$QDIR")" = "$qbefore" ] && [ "$(snap "$RR/report-rescored")" = "$rbefore" ] || fail "the frozen tree, the queue's folder or study R's report changed"
flock -n "$T/qlock" true && flock -n "$RR/wait.lock" true && flock -n "$T/lock" true || fail "a lock was not released at the end"
ok

# 4. resume: no run call; the gate choice stays frozen even if study R's report changes after the first start
: > "$CALLS"; write_r mixed; run --foreground || fail "resume exit: $(tail -2 "$T/out")"
[ "$(nruns)" = 0 ] || fail "resume called the bench for a finished run"
ok

# 5. gate open with only the file-read route: the split arm is study R's fs tree
fresh; write_r works 4 1; run --foreground || fail "fs run exit: $(tail -2 "$T/out")"
grep '^run ' "$CALLS" | sed -n 1p | grep -q "arms=refs-tail-split=dir:$FS_TREE " && [ "$(cat "$RT/gate.txt")" = "fs refs-split-fs" ] || fail "fs route: $(grep '^run ' "$CALLS" | sed -n 1p)"
ok

# 6. waits, holding no lock: study R still running, study R never started, the queue still running; each stops after its checks and calls nothing
fresh; ( flock -x 9; sleep 6 ) 9> "$RR/wait.lock" & P1=$!; sleep 0.5
QWAIT_T=2 run --foreground; [ $? = 1 ] || fail "R running should stop at its check limit"
grep -q 'waiting (owner queue: finished; study R: running)' "$T/out" && grep -q 'still waiting after 2 checks' "$T/out" && [ "$(nruns)" = 0 ] || fail "R wait: $(cat "$T/out")"
flock -n "$T/lock" true || fail "a waiting script held the study lock"
wait "$P1"
fresh; rm -rf "$RR/report-rescored" "$RR/runs"
QWAIT_T=2 run --foreground; [ $? = 1 ] || fail "R not started should stop"
grep -q 'study R: notstarted' "$T/out" && [ "$(nruns)" = 0 ] || fail "R not started"
fresh; ( flock -x 9; sleep 6 ) 9> "$T/qlock" & P2=$!; sleep 0.5
QWAIT_T=2 run --foreground; [ $? = 1 ] || fail "queue running should stop at its check limit"
grep -q 'owner queue: running' "$T/out" && [ "$(nruns)" = 0 ] || fail "queue wait"
wait "$P2"
# the wait ends by itself when the lock is let go: a start that waits is not stuck
fresh; ( flock -x 9; sleep 3 ) 9> "$RR/wait.lock" & P3=$!; sleep 0.3
POLL_T=1 QWAIT_T=30 run --foreground || fail "wait then run exit: $(tail -3 "$T/out")"
[ "$(nruns)" = 40 ] || fail "the waiting script did not run once study R ended"
wait "$P3"
ok

# 7. study R ended without a report, the queue ended before all steps, a refused read recorded: stop at once
fresh; rm -rf "$RR/report-rescored"; run --foreground; [ $? = 1 ] || fail "R without a report should stop"
grep -q 'study R ended without a report' "$T/out" && [ "$(nruns)" = 0 ] || fail "R stopped message"
fresh; printf 'ok v5q\nFAILED carddemo (400 credits)\nqueue: stopped\n' > "$QDIR/summary.txt"; run --foreground; [ $? = 1 ] || fail "stopped queue should stop"
grep -q 'the owner queue ended without finishing all its steps' "$T/out" && [ "$(nruns)" = 0 ] || fail "stopped queue"
fresh; echo refused > "$T/refused"; run --foreground; [ $? = 1 ] || fail "a recorded refusal should stop"
grep -q 'a refused read stopped the studies' "$T/out" && [ "$(nruns)" = 0 ] && [ ! -e "$RT/gate.txt" ] || fail "recorded refusal (a WORKS report must not open the gate): $(tail -2 "$T/out")"
run --plan; grep -q 'PRESENT (a start would stop)' "$T/out" || fail "plan did not show the marker"
ok

# 8. cap: 30 credits a run, cap 300 and limit 7: ten runs start (300 spent leaves 0, under the 7 needed), the eleventh does not
fresh; FAKE_CREDITS=30 run --foreground; [ $? = 4 ] || fail "cap run should end partial (exit 4)"
[ "$(nruns)" = 10 ] && grep -q 'cap: .* credits spent of 300' "$T/out" || fail "cap stop: $(nruns) runs; $(tail -2 "$T/out")"
# 8b. 40 credits a run, past the limit 7 (D-347): the larger of the limit and the largest charge seen must be left, so 7 runs
#     start (280 spent, 20 left under 40) and the cap of 300 holds; the limit alone would start an eighth and spend 320.
fresh; FAKE_CREDITS=40 run --foreground; [ $? = 4 ] || fail "cap run should end partial (exit 4)"
[ "$(nruns)" = 7 ] && grep -q 'cap: 280 credits spent of 300; 20 left is under the 40 a run may cost (the larger of its limit 7 and the largest charge seen, 40)' "$T/out" || fail "largest-charge stop: $(nruns) runs; $(tail -2 "$T/out")"
# a cap stop is a planned partial end: the report of the 7 finished runs is written with a PARTIAL first line and the runs not run
grep -q 'PARTIAL: study T stopped at its cap: 7 of [0-9]* runs done, spent 280 of 300 credits; not run: ' "$T/out" || fail "no PARTIAL line: $(tail -3 "$T/out")"
head -n 1 "$RT/report/tail-report.md" | grep -q '^> PARTIAL: study T stopped at its cap: 7 of ' || fail "the report does not say PARTIAL on top: $(head -n 2 "$RT/report/tail-report.md")"
ok

# 9. a wrong kiro-cli sha, a frozen arm with another hash, a missing frozen arm, a changed study R tree, a held study lock: nothing starts
fresh; KBIN_PIN_T=deadbeef run --foreground; [ $? = 1 ] || fail "wrong sha should stop"
grep -q 'is not the pinned kiro-cli' "$T/out" && [ "$(nruns)" = 0 ] || fail "wrong sha"
fresh; freeze "$(printf 'a%.0s' $(seq 64))"; run --foreground; [ $? = 1 ] || fail "wrong arm hash should stop"
grep -q "the frozen v5q arm is aaaaaaaaaaaa, not ${HASH:0:12}" "$T/out" && [ "$(nruns)" = 0 ] || fail "wrong arm hash: $(tail -2 "$T/out")"
fresh; rm -rf "$S4/followup"; run --foreground; [ $? = 1 ] || fail "missing frozen arm should stop"
grep -q 'no frozen v5q arm' "$T/out" && [ "$(nruns)" = 0 ] || fail "missing frozen arm"
fresh; run --prepare-only > /dev/null; echo edit >> "$GET_TREE/skills/iam-policy-design/SKILL.md"; run --foreground; [ $? = 1 ] || fail "a changed T tree should stop"
grep -q 'refs-split-get tree changed after it was frozen' "$T/out" && [ "$(nruns)" = 0 ] || fail "changed tree: $(tail -2 "$T/out")"
fresh; ( flock -x 9; sleep 4 ) 9> "$T/lock" & HP=$!; sleep 0.5
run --foreground; [ $? = 1 ] || fail "held study lock should stop"
grep -q "another prompt-fix step holds $T/lock" "$T/out" && [ "$(nruns)" = 0 ] || fail "held study lock"
wait "$HP"
ok

# 10. a refused read stops the study after the run that showed it, writes the shared REFUSED file, blocks a restart and every later paid call
fresh; FAKE_REFUSE=1 run --foreground; [ $? = 1 ] || fail "refused read should stop"
[ "$(nruns)" = 1 ] && [ -s "$T/refused" ] && grep -q 'outside the workspace' "$T/refused" && grep -q 'no further paid call' "$T/refused" || fail "refused: $(nruns) runs; $(cat "$T/refused" 2>/dev/null)"
: > "$CALLS"; run --foreground; [ $? = 1 ] || fail "restart while REFUSED should stop"
[ "$(nruns)" = 0 ] || fail "restart not blocked"
ok

# 11. a failed run stops the study
fresh; FAKE_EXIT=7 run --foreground; [ $? = 1 ] || fail "exit 7 should stop"
grep -q 'bench exit 7' "$T/out" && [ "$(nruns)" = 1 ] || fail "exit 7"
fresh; FAKE_EXIT=3 run --foreground; grep -q 'bench credit guard stopped' "$T/out" && [ "$(nruns)" = 1 ] || fail "exit 3"
ok

# 11b. the detached start must not hand a test override to its child (the 23:41 start died of REFS_REFUSED_FILE, which this script had exported itself),
#      the default value of REFS_REFUSED_FILE is no override, and the guard says which variable to unset (its block alone, D-468: a --plan opened the real lock)
mkdir -p "$T/shim"
printf '#!/bin/sh\necho "${REFS_REFUSED_FILE-unset}" > "%s/childenv"\nexit 0\n' "$T" > "$T/shim/setsid"; chmod +x "$T/shim/setsid"
fresh; rm -f "$T/childenv"
( R=$REPO RT=$RT RR=$RR S4=$S4 QDIR=$QDIR QUEUE_LOCK=$T/qlock REST_LOCK=$T/rest.lock OWN_LOCK=$T/lock HEAVY_LOCK=$T/heavy BENCH_JS=$T/bench.js KBIN=$T/kiro KBIN_PIN=$KSHA CACHE=$T/cache RMANIFEST=$T/rmanifest.json HOST_CHECK=0 GIT_CHECK=0 PATH="$T/shim:$PATH" bash "$SUT" > "$T/out" 2>&1 ); sleep 0.5
[ "$(cat "$T/childenv" 2>/dev/null)" = unset ] || fail "the detached start exported REFS_REFUSED_FILE to its child: $(cat "$T/childenv" 2>/dev/null)"
(cd "$T" && sed -n '/^REAL_LOCK=/,/^fi$/p' "$SUT" | env -u OWN_LOCK REFS_REFUSED_FILE=/var/tmp/konductor-refs-split/REFUSED bash > "$T/out" 2>&1); [ $? = 0 ] || fail "the default REFS_REFUSED_FILE was refused as an override: $(head -2 "$T/out")"
(cd "$T" && sed -n '/^REAL_LOCK=/,/^fi$/p' "$SUT" | env -u OWN_LOCK REFS_REFUSED_FILE=/tmp/x bash > "$T/out" 2>&1); [ $? = 2 ] && grep -q 'unset REFS_REFUSED_FILE' "$T/out" || fail "the guard did not name the variable to unset: $(head -2 "$T/out")"
ok

# 11c. --retest (Fable, 2026-12-03): the four tasks retargeted to k-quality-assurance, 2 split and 1 baseline run each (12), cap 50, in their own folder;
#      the plan says so and writes nothing; a run uses k-quality-assurance as the entry agent
fresh; RRT=$T/rt2
RT=$RRT run --retest --plan || fail "--retest --plan exit: $(tail -3 "$T/out")"
grep -q '^runs: 12, one bench call each, one at a time: 4 tasks, 2 split and 1 baseline each, under k-quality-assurance; ' "$T/out" && grep -q 'forecast: 12 runs, mid 30, high 48, worst case 84 of the cap 50 (limit 7 a run)' "$T/out"
grep -q '^pass bar: 2 of 2 split runs' "$T/out" && grep -q '^alternative (not approved): 3 split reps, 16 runs, cap 70' "$T/out" && grep -q 'cap: 50 credits' "$T/out" && grep -q 're-test of 4 tasks' "$T/out" || fail "retest plan: $(head -5 "$T/out")"
[ ! -e "$RRT" ] && [ ! -s "$CALLS" ] || fail "--retest --plan wrote or called the bench"
FAKE_CREDITS=2 RT=$RRT run --retest --foreground || fail "retest run exit: $(tail -3 "$T/out")"
[ "$(nruns)" = 12 ] && grep '^run ' "$CALLS" | sed -n 1p | grep -q "tasks=tail-e2e-priority arms=refs-tail-split=dir:$RRT/arms/refs-split-get/tree agent=refs-tail-split=k-quality-assurance " || fail "retest runs: $(nruns); $(grep '^run ' "$CALLS" | sed -n 1p)"
! grep '^run ' "$CALLS" | grep -q 'tail-iam\|tail-policy\|tail-humanize' || fail "the retest ran a task outside the four"
ok

# 12. usage error
run --bogus; [ $? = 64 ] || fail "usage exit"
ok

echo "ALL PASS ($pass groups)"
