#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Stub test of run-refs-split.sh (study R): a fake bench.js, a fake kiro-cli and a small git repository stand in, so no model call or spend
# happens. Cases: --plan writes nothing; the paid path waits for the owner queue holding no lock, runs the 15 cells in order with the hard
# limit, the arm flags and the prefix, resumes with no call, stops at the cap, on a wrong kiro-cli sha, a frozen arm with another hash, a
# changed arm tree and a held study lock; a refused read stops the study and blocks a restart; a queue that stopped before v5q stops it;
# --prepare-only builds the arms (the manifest edits laid on, the route of each arm checked) and runs no agent; the frozen v5q tree and the queue's files are never written; no case touches a real lock.
#   bash test-run-refs-split.sh
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
SUT=$HERE/run-refs-split.sh
BENCH_REAL=$(cd "$HERE/../.." && pwd -P)
T=$(mktemp -d "${KIROCREW_SCRATCH:-${TMPDIR:-/tmp}}/test-refs-split.XXXX")
trap 'rm -rf "$T"' EXIT
CALLS=$T/calls
pass=0
fail() { echo "FAIL: $*"; echo "--- out"; cat "$T/out" 2>/dev/null; echo "--- calls"; cat "$CALLS" 2>/dev/null; exit 1; }
ok() { pass=$((pass + 1)); }

# A fake konductor repository with the five skills, the server and the three commits the manifest names (patched into a stub manifest).
REPO=$T/repo
mkdir -p "$REPO"
g() { git -C "$REPO" -c user.name=t -c user.email=t@t "$@"; }
g init -q
SK="humanize-writing policy-validation iam-policy-design e2e-test-strategy test-coverage-analysis"
for s in $SK; do mkdir -p "$REPO/skills/$s"; echo "old $s" > "$REPO/skills/$s/SKILL.md"; done
mkdir -p "$REPO/mcp/servers/skill-lookup/src"; echo old > "$REPO/mcp/servers/skill-lookup/src/handlers.rs"
g add -A; g commit -q -m main; MAIN=$(g rev-parse HEAD)
for s in $SK; do mkdir -p "$REPO/skills/$s/references"; echo "split $s" > "$REPO/skills/$s/SKILL.md"; echo ref > "$REPO/skills/$s/references/r.md"; done
g add -A; g commit -q -m split; SKILLS=$(g rev-parse HEAD)
echo 'new get_skill_reference' > "$REPO/mcp/servers/skill-lookup/src/handlers.rs"; g add -A; g commit -q -m server; SERVER=$(g rev-parse HEAD)
# A server commit without the reference route (the readable arm of the first run had one like it, chat-196).
echo 'new, no route' > "$REPO/mcp/servers/skill-lookup/src/handlers.rs"; g add -A; g commit -q -m noroute; NOROUTE=$(g rev-parse HEAD)
node -e "
const fs = require('fs'); const m = JSON.parse(fs.readFileSync('$BENCH_REAL/packs/konductor/suites/references-read-split.manifest.json', 'utf8'));
Object.assign(m.source, { mainSha: '$MAIN', skillsSha: '$SKILLS', serverSha: '$SERVER', edits: [{ file: 'skills/iam-policy-design/references/r.md', find: 'ref\\n', replace: 'ref CODE-1\\n' }] });
fs.writeFileSync('$T/manifest.json', JSON.stringify(m, null, 2));
m.source.serverSha = '$NOROUTE'; fs.writeFileSync('$T/manifest-noroute.json', JSON.stringify(m, null, 2));"
HASH=$(node -p "require('$T/manifest.json').source.baseArmHash")

# R is the fake repository itself, with the real bench through a symlink (the helpers come from it); a fake bench.js and kiro-cli.
ln -s "$BENCH_REAL" "$REPO/bench"
cat > "$T/bench.js" <<'EOF'
const fs = require('fs'); const path = require('path');
const [cmd, ...rest] = process.argv.slice(2);
const opt = (k) => { const i = rest.indexOf('--' + k); return i < 0 ? null : rest[i + 1]; };
const qheld = process.env.QLOCK && require('child_process').spawnSync('flock', ['-n', process.env.QLOCK, 'true']).status !== 0;
fs.appendFileSync(process.env.CALLS, `${cmd} qheld=${qheld ? 'yes' : 'no'} suite=${opt('suite')} tasks=${opt('tasks')} arms=${opt('arms')} agent=${opt('arm-agent')} prefix=${opt('arm-prefix')} off=${opt('replicate-offset')} budget=${opt('budget-credits')} limit=${opt('run-credit-limit')} mode=${opt('run-credit-limit-mode')} kiro=${opt('kiro-bin')} prep=${rest.includes('--prepare-only')} out=${opt('out')} manifest=${opt('manifest')}\n`);
if (cmd === 'refs-report') { fs.mkdirSync(opt('out'), { recursive: true }); fs.writeFileSync(path.join(opt('out'), 'refs-report.md'), '# report\n\n## DECISION\n\nWORKS: stub\n'); process.exit(0); }
if (cmd === 'run' && !rest.includes('--prepare-only')) {
  const out = opt('out'); fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'run-config.json'), '{}');
  fs.appendFileSync(path.join(out, 'credit-ledger.jsonl'), JSON.stringify({ at: new Date().toISOString(), kind: 'run', unit: 'credits', credits: Number(process.env.FAKE_CREDITS || 3), cached: false, ok: true }) + '\n');
  if (process.env.FAKE_REFUSE) {
    const arm = String(opt('arms')).split('=')[0]; const task = opt('tasks');
    const d = path.join(out, task, String(Number(opt('replicate-offset')) + 1)); fs.mkdirSync(path.join(d, 'workspace'), { recursive: true });
    const ev = (u) => ({ type: 'sessionUpdate', data: { sessionId: 's', update: u } });
    const tc = (id, title, rawInput, message, status, kind) => [ev({ sessionUpdate: 'tool_call', toolCallId: id, title, kind, rawInput }), ev({ sessionUpdate: 'tool_call_update', toolCallId: id, status, rawOutput: { message } })];
    const P = '/h/.konductor/skills/iam-policy-design/references/security-controls.md';
    const events = [{ type: 'runStarted', data: {} },
      ...tc('a', 'Tool Load', { id: 'tool::konductor-skills::get_skill' }, '{"loaded":[{"tool_id":"tool::konductor-skills::get_skill"}],"not_found":[]}', 'completed'),
      ...tc('b', '@konductor-skills/get_skill', { tool_id: 'tool::konductor-skills::get_skill', arguments: { name: 'iam-policy-design' } }, '{"name":"iam-policy-design","content":"---\\nname: iam-policy-design\\n---\\nx"}', 'completed'),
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

# The owner queue's folders and the frozen v5q arm (a tree frozen by v5q-plan.js, as the queue does).
S4=$T/v4; QDIR=$T/qdir; RR=$T/rr
FROZEN_TREE=$T/frozen-tree
mkdir -p "$FROZEN_TREE/context" "$FROZEN_TREE/mcp/servers/skill-lookup/src" "$FROZEN_TREE/skills/other"
for s in $SK; do mkdir -p "$FROZEN_TREE/skills/$s"; echo "v5q $s" > "$FROZEN_TREE/skills/$s/SKILL.md"; done
echo "v5q rules" > "$FROZEN_TREE/context/k-core-rules.md"; echo old > "$FROZEN_TREE/mcp/servers/skill-lookup/src/handlers.rs"; echo o > "$FROZEN_TREE/skills/other/SKILL.md"
freeze() { rm -rf "$S4/followup/v5q"; node "$BENCH_REAL/ops/prompt-fixes/v5q-plan.js" freeze "$S4/followup/v5q" "konductor-adaptive-v5q=dir:$FROZEN_TREE" "${1:-$HASH}" abc def; }
fresh() { rm -rf "$RR" "$S4" "$QDIR" "$T/lock" "$T/qlock" "$T/rest.lock" "$T/heavy"; mkdir -p "$S4" "$QDIR"; : > "$CALLS"; freeze; touch "$QDIR/v5q.done"; printf 'ok v5q\nok D-334 recheck (90 counted credits)\nqueue: all 8 steps done\n' > "$QDIR/summary.txt"; }
run() {
  R=$REPO RR=$RR S4=$S4 QDIR=$QDIR QUEUE_LOCK=$T/qlock REST_LOCK=$T/rest.lock OWN_LOCK=$T/lock HEAVY_LOCK=$T/heavy BENCH_JS=$T/bench.js REPORT_JS=$T/bench.js KBIN=$T/kiro \
    KBIN_PIN=${KBIN_PIN_T:-$KSHA} CACHE=$T/cache MANIFEST=${MANIFEST_T:-$T/manifest.json} HOST_CHECK=0 GIT_CHECK=0 POLL_S=${POLL_T:-0} QWAIT_MAX=${QWAIT_T:-2} WAIT_MAX=0 WAIT_STEP=0 CALLS=$CALLS QLOCK=$T/qlock REFS_REFUSED_FILE=$T/no-such-refused \
    FAKE_CREDITS=${FAKE_CREDITS:-3} FAKE_REFUSE=${FAKE_REFUSE:-} FAKE_EXIT=${FAKE_EXIT:-0} bash "$SUT" "$@" > "$T/out" 2>&1
}
snap() { (cd "$1" && find . -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum) 2>/dev/null; }
nruns() { grep -c '^run .*prep=false' "$CALLS"; }
touch "$T/qlock" "$T/rest.lock"
git -C "$REPO" status > /dev/null

# 0. the overrides need a test lock: without OWN_LOCK the script refuses before it reads anything
(cd "$T" && R=$REPO bash "$SUT" --plan > "$T/out" 2>&1); [ $? = 2 ] && grep -q 'refusing: R is set' "$T/out" || fail "overrides without a test lock were not refused"
(cd "$T" && HOST_CHECK=0 bash "$SUT" --plan > "$T/out" 2>&1); [ $? = 2 ] || fail "HOST_CHECK=0 without a test lock was not refused"
ok

# 1. --plan: 15 runs, forecast, cap, limit, the waits and the stops; writes nothing, calls nothing
fresh; before=$(snap "$S4")
run --plan || fail "--plan exit"
grep -q '^runs: 15, one bench call each' "$T/out" && grep -q 'mid 75, high 120, worst case 105 of the cap 100 (limit 7 a run)' "$T/out" && grep -q 'cap: 100 credits, hard run limit 7 each' "$T/out" || fail "plan lacks runs, cap or limit"
grep -q "^commit: $(git -C "$REPO" rev-parse --short=9 HEAD) " "$T/out" || fail "the plan does not print the commit it serves: $(grep '^commit' "$T/out")"
grep -q 'waits for: the owner queue' "$T/out" && grep -q 'holding no lock' "$T/out" && grep -q 'REFUSED' "$T/out" || fail "plan lacks the waits or the stop rule"
[ ! -e "$RR" ] && [ ! -s "$CALLS" ] && [ "$(snap "$S4")" = "$before" ] || fail "--plan wrote or called the bench"
ok

# 2. paid foreground, queue finished: 15 runs in order, hard limit 7, k-architect, forced prefix, pinned kiro, frozen arms, report written
fresh; before=$(snap "$FROZEN_TREE"); qbefore=$(snap "$QDIR")
run --foreground || fail "foreground exit: $(tail -3 "$T/out")"
[ "$(nruns)" = 15 ] || fail "expected 15 runs, got $(nruns)"
grep -q '^refs-report' "$CALLS" && grep '^refs-report' "$CALLS" | grep -q "manifest=$T/manifest.json" && [ -s "$RR/report/refs-report.md" ] || fail "no report"
grep '^run ' "$CALLS" | grep -q 'suite=references-read-split' && grep '^run ' "$CALLS" | grep -q "mode=hard" && grep '^run ' "$CALLS" | grep -q "kiro=$T/kiro" || fail "run flags"
[ "$(grep '^run ' "$CALLS" | grep -c 'limit=7 ')" = 15 ] || fail "every run needs limit=7"
grep '^run ' "$CALLS" | sed -n 1p | grep -q "tasks=refs-split-edge-tls arms=refs-split-get=dir:$RR/arms/refs-split-get/tree agent=refs-split-get=k-architect prefix=refs-split-get=$RR/prefix/iam-policy-design.txt off=0 " || fail "first run flags: $(grep '^run ' "$CALLS" | sed -n 1p)"
grep '^run ' "$CALLS" | sed -n 2p | grep -q "tasks=refs-split-policy-check .*prefix=refs-split-get=$RR/prefix/policy-validation.txt" || fail "second run prefix"
grep '^run ' "$CALLS" | grep -q "tasks=refs-split-edge-tls-readable arms=refs-split-readable=dir:$RR/arms/refs-split-fs/tree " || fail "the readable arm is not on the fs tree"
! grep -q 'refs-split-base' "$CALLS" || fail "a baseline run in the re-test"
grep '^run ' "$CALLS" | grep -q "arms=refs-split-get=dir:$RR/arms/refs-split-get/tree" || fail "no get arm"
[ "$(grep '^run ' "$CALLS" | sed -n 's/.* arms=\([^=]*\)=.*/\1/p' | sort | uniq -c | awk '{printf "%s=%s ", $2, $1}')" = "refs-split-fs=6 refs-split-get=6 refs-split-readable=3 " ] || fail "arm counts"
[ -e "$RR/runs/refs-split-policy-check/refs-split-get/r3.done" ] || fail "no finished mark"
[ "$(snap "$FROZEN_TREE")" = "$before" ] && [ "$(snap "$QDIR")" = "$qbefore" ] || fail "the frozen v5q tree or the queue's folder changed"
ok

# 3. resume: no run call; a second paid start after the end calls nothing
: > "$CALLS"; run --foreground || fail "resume exit"
[ "$(nruns)" = 0 ] || fail "resume called the bench for a finished run"
ok

# 4. cap: 30 credits a run, past the limit 7 (engine v3 meters at turn ends, D-347). A run starts only while the credits left
#    cover the larger of the limit and the largest charge seen: 3 runs (90 spent, 10 left under 30), so the cap of 100 holds
#    (the old rule, the limit alone, started a fifth and spent 150).
fresh; FAKE_CREDITS=30 run --foreground; [ $? = 4 ] || fail "cap run should end partial (exit 4)"
[ "$(nruns)" = 3 ] && grep -q 'cap: 90 credits spent of 100; 10 left is under the 30 a run may cost (the larger of its limit 7 and the largest charge seen, 30)' "$T/out" || fail "cap stop: $(nruns) runs; $(tail -2 "$T/out")"
# a cap stop is a planned partial end: the report of the 3 finished runs is written and says PARTIAL on top, with the runs not run
grep -q 'PARTIAL: study R stopped at its cap: 3 of [0-9]* runs done, spent 90 of 100 credits; not run: refs-split-' "$T/out" || fail "no PARTIAL line: $(tail -3 "$T/out")"
head -n 1 "$RR/report/refs-report.md" | grep -q '^> PARTIAL: study R stopped at its cap: 3 of ' || fail "the report does not say PARTIAL on top: $(head -n 2 "$RR/report/refs-report.md")"
ok

# 5. the queue is still running: it waits (checking, holding no lock), calls nothing, and stops after QWAIT_MAX checks
fresh
( flock -x 9; sleep 8 ) 9> "$T/qlock" &
QPID=$!; sleep 0.5
QWAIT_T=2 run --foreground; [ $? = 1 ] || fail "waiting run should stop at its check limit"
grep -q 'waiting for the owner queue (running' "$T/out" && grep -q 'the owner queue is running after 2 checks' "$T/out" && [ "$(nruns)" = 0 ] || fail "queue wait: $(cat "$T/out")"
# while it waits it holds neither the study lock nor the queue's locks: a probe of each succeeds from outside
fresh
( flock -x 9; sleep 8 ) 9> "$T/qlock" &
QPID2=$!; sleep 0.5
( R=$REPO RR=$RR S4=$S4 QDIR=$QDIR QUEUE_LOCK=$T/qlock REST_LOCK=$T/rest.lock OWN_LOCK=$T/lock HEAVY_LOCK=$T/heavy BENCH_JS=$T/bench.js REPORT_JS=$T/bench.js KBIN=$T/kiro KBIN_PIN=$KSHA CACHE=$T/cache MANIFEST=$T/manifest.json HOST_CHECK=0 GIT_CHECK=0 POLL_S=1 QWAIT_MAX=30 CALLS=$CALLS bash "$SUT" --foreground > "$T/wait.out" 2>&1 ) &
WPID=$!; sleep 2
flock -n "$T/lock" true && flock -n "$T/rest.lock" true || fail "the waiting script holds the study lock or the chain lock"
(flock -n 8 && echo got) 8> "$T/qlock" > /dev/null 2>&1; true
wait "$QPID2"; sleep 2.5
wait "$WPID"
grep -q 'the owner queue is over, all its steps done: starting' "$T/wait.out" && [ "$(nruns)" = 15 ] || fail "the waiting script did not start when the queue ended: $(tail -3 "$T/wait.out")"
wait "$QPID" 2>/dev/null
ok

# 6. a queue that did not finish all its steps stops it, even with v5q done (a restarted queue would collide with the study);
#    a queue that never started stops it after its checks; a finished queue's lock is held by the study while it runs
fresh; printf 'ok pack rejudge\nok v5q\nFAILED carddemo (400 credits)\nqueue: stopped\n' > "$QDIR/summary.txt"
run --foreground; [ $? = 1 ] || fail "a queue that stopped after v5q should still stop it"
grep -q 'the owner queue ended without finishing all its steps' "$T/out" && grep -q 'queue: stopped' "$T/out" && [ "$(nruns)" = 0 ] || fail "stopped queue message: $(tail -2 "$T/out")"
fresh; rm -f "$QDIR/v5q.done"; echo "queue: stopped" > "$QDIR/summary.txt"
run --foreground; [ $? = 1 ] || fail "stopped queue (before v5q) should stop"
grep -q 'the owner queue ended without finishing all its steps' "$T/out" && [ "$(nruns)" = 0 ] || fail "stopped before v5q message"
fresh; rm -f "$QDIR/v5q.done" "$QDIR/summary.txt"
QWAIT_T=2 run --foreground; [ $? = 1 ] || fail "not started queue should stop"
grep -q 'the owner queue is notstarted after 2 checks' "$T/out" && [ "$(nruns)" = 0 ] || fail "not started queue message"
fresh; run --foreground || fail "finished queue exit"
[ "$(nruns)" = 15 ] && [ "$(grep '^run ' "$CALLS" | grep -c 'qheld=yes')" = 15 ] || fail "the study did not hold the queue lock during its runs"
flock -n "$T/qlock" true || fail "the queue lock was not released at the end"
# a queue that starts again while the study runs refuses at once (its own flock -n on the same file)
fresh; ( flock -x 9; sleep 4 ) 9> "$T/qlock" & QP=$!; sleep 0.5
run --foreground; [ $? = 1 ] || fail "a queue that holds its lock must stop the study"
wait "$QP"
ok

# 7. a wrong kiro-cli sha, a frozen arm with another hash, a missing frozen arm, a held study lock: nothing starts
fresh; KBIN_PIN_T=deadbeef run --foreground; [ $? = 1 ] || fail "wrong sha should stop"
grep -q 'is not the pinned kiro-cli' "$T/out" && [ "$(nruns)" = 0 ] || fail "wrong sha"
fresh; freeze "$(printf 'a%.0s' $(seq 64))"; run --foreground; [ $? = 1 ] || fail "wrong arm hash should stop"
grep -q 'the frozen v5q arm is aaaaaaaaaaaa, not e978eb0f999a' "$T/out" && [ "$(nruns)" = 0 ] || fail "wrong arm hash: $(tail -2 "$T/out")"
fresh; rm -rf "$S4/followup"; run --foreground; [ $? = 1 ] || fail "missing frozen arm should stop"
grep -q 'no frozen v5q arm' "$T/out" && [ "$(nruns)" = 0 ] || fail "missing frozen arm"
fresh; ( flock -x 9; sleep 4 ) 9> "$T/lock" & HP=$!; sleep 0.5
run --foreground; [ $? = 1 ] || fail "held study lock should stop"
grep -q "another prompt-fix step holds $T/lock" "$T/out" && [ "$(nruns)" = 0 ] || fail "held study lock"
wait "$HP"
ok

# 8. an arm tree that changed after it was built stops the next run; the frozen tree changed stops it too
fresh; run --foreground > /dev/null; : > "$CALLS"; rm -f "$RR/runs"/*/*/*.done
echo edit >> "$RR/arms/refs-split-get/tree/skills/iam-policy-design/SKILL.md"
run --foreground; [ $? = 1 ] || fail "changed arm tree should stop"
grep -q 'refs-split-get tree changed after it was frozen' "$T/out" && [ "$(nruns)" = 0 ] || fail "changed arm tree: $(tail -2 "$T/out")"
ok

# 9. a refused read stops the study after the run that showed it, writes REFUSED with the message, and blocks a restart
fresh; FAKE_REFUSE=1 run --foreground; [ $? = 1 ] || fail "refused read should stop"
[ "$(nruns)" = 1 ] && [ -s "$RR/REFUSED" ] && grep -q 'outside the workspace' "$RR/REFUSED" && grep -q 'do not run studies S, F or T' "$RR/REFUSED" || fail "refused: $(nruns) runs; $(cat "$RR/REFUSED" 2>/dev/null)"
grep -q 'a reference read was refused (study R rule)' "$T/out" || fail "no refused stop line"
: > "$CALLS"; run --foreground; [ $? = 1 ] || fail "restart while REFUSED should stop"
grep -q 'REFUSED exists' "$T/out" && [ "$(nruns)" = 0 ] || fail "restart not blocked"
run --plan; grep -q 'REFUSED: PRESENT' "$T/out" || fail "plan did not show the marker"
ok

# 10. a failed run stops the study; an exit 3 or 6 gets its own message
fresh; FAKE_EXIT=3 run --foreground; [ $? = 1 ] || fail "exit 3 should stop"
grep -q 'bench credit guard stopped' "$T/out" && [ "$(nruns)" = 1 ] || fail "exit 3"
fresh; FAKE_EXIT=7 run --foreground; [ $? = 1 ] || fail "exit 7 should stop"
grep -q 'bench exit 7' "$T/out" && [ "$(nruns)" = 1 ] || fail "exit 7"
ok

# 11. --prepare-only builds the arms from the frozen arm and the commits, trial-installs them, and runs no agent
fresh; run --prepare-only || fail "prepare exit: $(tail -3 "$T/out")"
[ "$(nruns)" = 0 ] && grep -q '^run .*prep=true' "$CALLS" && [ -s "$RR/arms.json" ] && [ -s "$RR/prefix/iam-policy-design.txt" ] || fail "prepare"
grep '^run .*prep=true' "$CALLS" | grep -q 'refs-split-fs=dir:.*refs-split-get=dir:' || fail "prepare arms"
! grep '^run .*prep=true' "$CALLS" | grep -q 'refs-split-base' || fail "prepare installs a baseline arm"
[ "$(cat "$RR/arms/refs-split-get/tree/mcp/servers/skill-lookup/src/handlers.rs")" = 'new get_skill_reference' ] && [ "$(cat "$RR/arms/refs-split-fs/tree/mcp/servers/skill-lookup/src/handlers.rs")" = old ] || fail "server files per arm"
[ "$(cat "$RR/arms/refs-split-fs/tree/skills/iam-policy-design/SKILL.md")" = "split iam-policy-design" ] && [ "$(cat "$RR/arms/refs-split-fs/tree/skills/iam-policy-design/references/r.md")" = 'ref CODE-1' ] && [ "$(cat "$RR/arms/refs-split-get/tree/skills/iam-policy-design/references/r.md")" = 'ref CODE-1' ] || fail "split skills with the manifest edit in the fs and get arms"
[ "$(cat "$FROZEN_TREE/skills/iam-policy-design/SKILL.md")" = "v5q iam-policy-design" ] || fail "the frozen tree was written"
ok

# 11b. a server without the reference route stops the build: the get arm and the readable control must have it; nothing runs
fresh; MANIFEST_T=$T/manifest-noroute.json run --prepare-only; [ $? = 1 ] || fail "a server without the route should stop the build"
grep -q 'refs-split-get is meant to read through get_skill but its server has no reference route' "$T/out" && [ ! -s "$CALLS" ] || fail "no-route stop: $(tail -2 "$T/out")"
ok

# 12. usage error
run --bogus; [ $? = 64 ] || fail "usage exit"
ok

echo "ALL PASS ($pass groups)"
