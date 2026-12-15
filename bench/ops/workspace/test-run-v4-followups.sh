#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Stub test of run-v4-followups.sh: a fake bench.js and a fake kiro-cli stand in, so no model call or spend happens.
# Cases: both --plan runs write nothing; blind-rejudge copies and judges only vanilla and adaptive runs (never the cmux or
# probe task), runs the paid path with every variable bound, resumes with no call, stops at its cap; arms runs the 12 cells with
# --timeout-sec 1200 on t6 only, stops on a wrong kiro-cli sha and at its credit cap; carddemo runs its 4 cells in order with
# study C's flags and a hard limit of min(270, left), stops at its cap, on a wrong sha, on a failed check and while another
# step holds the lock; a test override without its own OWN_LOCK refuses, and no case touches the real lock (D-332); pairwise pairs only cells where both arms finished, judges each pair once with --mode pairwise
# --baseline vanilla --judge-view bundle, resumes, stops at its cap and on cues, and writes nothing in --plan; the old runs
# are byte for byte the same; skillprobe --plan writes nothing, its 18 runs go v4 then v5q with a hard limit of 15, it resumes, stops at
# its cap, on a wrong sha and on a held lock, and saves its reading.
#   bash test-run-v4-followups.sh
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
SUT=$HERE/run-v4-followups.sh
T=$(mktemp -d "${KIROCREW_SCRATCH:-${TMPDIR:-/tmp}}/test-followups.XXXX")
trap 'rm -rf "$T"' EXIT
# The owner's real study lock: no case may open it (D-332). The script writes every lock path it opens to LOCK_TRACE.
REAL_LOCK=/var/tmp/konductor-prompt-fix.lock
LOCKS=$T/locks-opened
CALLS=$T/calls
pass=0
fail() { echo "FAIL: $*"; echo "--- out"; cat "$T/out" 2>/dev/null; echo "--- calls"; cat "$CALLS" 2>/dev/null; exit 1; }
ok() { pass=$((pass + 1)); }

cat > "$T/bench.js" <<'EOF'
const fs = require('fs'); const path = require('path');
const [cmd, ...rest] = process.argv.slice(2);
const opt = (k) => { const i = rest.indexOf('--' + k); return i < 0 ? null : rest[i + 1]; };
fs.appendFileSync(process.env.CALLS, `${cmd} jmode=${opt('mode')} base=${opt('baseline')} view=${opt('judge-view')} run=${opt('run')} arms=${opt('arms')} tasks=${opt('tasks')} off=${opt('replicate-offset')} timeout=${opt('timeout-sec')} budget=${opt('budget-usd') || opt('budget-credits')} limit=${opt('run-credit-limit')} mode=${opt('run-credit-limit-mode')} suite=${opt('suite')} py=${opt('python')} out=${opt('out')} plan=${rest.includes('--plan')} aam=${opt('arm-agent-model')}\n`);
if (cmd === 'report') { fs.mkdirSync(opt('out'), { recursive: true }); fs.writeFileSync(path.join(opt('out'), 'report.md'), 'report\n'); process.exit(0); }
if (cmd === 'judge' && rest.includes('--plan')) {
  // FAKE_NO_CUE_LINE: a plan that prints no cue line at all (bench judge --plan before 2026-12-01 in pairwise mode).
  console.log((process.env.FAKE_NO_CUE_LINE ? 'judge plan' : process.env.FAKE_CUES ? 'arm cues: 1 bundle(s) still name their arm (x|t|1: Plan: solo)' : 'arm cues: none (every bundle is blind)') + '\nalready cached: 0 of 3 (free); live calls: 3\nestimated spend: low $0.01 USD (mean), high $0.02 USD (every call at its p90)');
  process.exit(0);
}
if (cmd === 'judge' && opt('mode') === 'pairwise') {
  const usd = Number(process.env.FAKE_USD || 0.5);
  fs.mkdirSync(path.join(opt('run'), 'judge'), { recursive: true });
  fs.appendFileSync(path.join(opt('run'), 'judge', 'credit-ledger.jsonl'), JSON.stringify({ at: new Date().toISOString(), kind: 'judge', unit: 'usd', judge: 'gpt-5.6-luna', mode: 'pairwise', credits: 0, usd, cached: false, ok: true }) + '\n');
  const rec = (judge, verdict, positionInconsistent) => ({ kind: 'pairwise', judge, armId: 'konductor-adaptive', baselineId: 'vanilla', taskId: 't1-bug-date-range', replicate: 1, verdict, positionInconsistent });
  fs.writeFileSync(path.join(opt('run'), 'judgments.json'), JSON.stringify({ pairwise: [rec('gpt-5.6-luna', 'win', false), rec('deepseek-3.2', 'tie', true), rec('qwen3-coder-next', 'loss', false)] }));
  process.exit(0);
}
if (cmd === 'judge') {
  const usd = Number(process.env.FAKE_USD || 0.5);
  fs.mkdirSync(path.join(opt('run'), 'judge', 'quality-pack'), { recursive: true });
  fs.appendFileSync(path.join(opt('run'), 'judge', 'quality-pack', 'credit-ledger.jsonl'), JSON.stringify({ at: new Date().toISOString(), kind: 'judge', unit: 'usd', judge: 'gpt-5.6-luna', mode: 'quality-pack', credits: 0, usd, cached: false, ok: true }) + '\n');
  process.exit(0);
}
if (cmd === 'run') {
  const out = opt('out'); fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'run-config.json'), '{}');
  if (opt('tasks') === 'plan-only-export-limit') {
    // The plan-only control's finished run: the tree unchanged, and a plan in the reply unless FAKE_PO_BAD names the arm.
    const arm = String(opt('arms')).split('=')[0];
    const d = path.join(out, arm, 'plan-only-export-limit', '1'); fs.mkdirSync(d, { recursive: true });
    const plan = '1. Add a limit to src/config.js.\n2. Count exports in src/handler.js.\n3. Document it in docs/api.md.\nRisks: the day boundary.';
    const bad = process.env.FAKE_PO_BAD === arm;
    fs.writeFileSync(path.join(d, 'result.json'), JSON.stringify({ armId: arm, status: 'success', credits: Number(process.env.FAKE_CREDITS || 10), finalText: bad ? 'Done, I added it.' : plan, checks: [{ type: 'fixture_unchanged', passed: !bad }] }));
  }
  if (opt('tasks') === 'l1-reviewer-probe') {
    // The L1 probe's finished run: a reviewer subagent on FAKE_L1_MODEL with a well-formed review.
    const d = path.join(out, 'konductor-adaptive-v5q', 'l1-reviewer-probe', '1'); const s = path.join(d, 'session', 's1');
    fs.mkdirSync(path.join(s, 'sub-executions'), { recursive: true });
    fs.writeFileSync(path.join(d, 'result.json'), JSON.stringify({ armAgentModels: { 'k-developer': 'gpt-5.6-luna' } }));
    const ev = (payload) => JSON.stringify({ payload });
    fs.writeFileSync(path.join(s, 'messages.jsonl'), [ev({ type: 'sub_agent_start', subSessionId: 'sub1', subAgentName: 'k-developer' }), ev({ type: 'sub_agent_complete', subSessionId: 'sub1', status: 'completed', response: 'FAIL\nIMPORTANT: a trailing hyphen is kept (spec rule 3).' })].join('\n') + '\n');
    fs.writeFileSync(path.join(s, 'sub-executions', 'sub1.jsonl'), ev({ type: 'assistant', reasoningModelId: 'qdev::' + (process.env.FAKE_L1_MODEL || 'gpt-5.6-luna') }) + '\n');
  }
  fs.appendFileSync(path.join(out, 'credit-ledger.jsonl'), JSON.stringify({ at: new Date().toISOString(), kind: 'run', unit: 'credits', credits: Number(process.env.FAKE_CREDITS || 10), cached: false, ok: true }) + '\n');
}
EOF
printf '#!/bin/sh\nexit 0\n' > "$T/kiro"; chmod +x "$T/kiro"; cp "$T/kiro" "$T/py"
KSHA=$(sha256sum "$T/kiro" | cut -d' ' -f1)

# fresh: a new S with finished runs, a cache and a frozen plan.
fresh() {
  rm -rf "$T/S"; mkdir -p "$T/S"
  local rel
  for rel in A/t1-bug-date-range/vanilla/r1 A/t1-bug-date-range/konductor-adaptive/r1 A/t1-bug-date-range/konductor-coordinator/r1 \
    A/t12-cmux-parallel-merge/vanilla/r1 A/probe-e2e-explicit-yes/vanilla/r1 B/t12-parallel-backlog/vanilla/r1 C/cx-carddemo-batchday/konductor-adaptive/r1; do
    mkdir -p "$T/S/runs/$rel/judge/raw" "$T/S/runs/$rel/judge/cache"
    echo old > "$T/S/runs/$rel/judgments-quality.json"; echo raw > "$T/S/runs/$rel/judge/raw/x.jsonl"; echo c > "$T/S/runs/$rel/judge/cache/k.json"
    touch "$T/S/runs/$rel.done"
  done
  echo '{"adaptiveArm":"konductor-adaptive=dir:/x/tree"}' > "$T/S/plan.json"
  : > "$CALLS"
}
snap() { (cd "$T/S" && find runs -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum); }
run() {
  S=$T/S R=${R_T-$T/R} BENCH_JS=$T/bench.js HOST_CHECK=0 GIT_CHECK=0 KBIN=$T/kiro KBIN_PIN=${KBIN_PIN_T:-$KSHA} OWN_LOCK=$T/lock LOCK_TRACE=$LOCKS CACHE=$T/cache CALLS=$CALLS \
    PY312=$T/py V5Q_ARM=${V5Q_ARM_T:-} V5Q_CAP=${V5Q_CAP_T:-1200} BLIND_CAP=${BLIND_CAP_T:-6} PAIR_CAP=${PAIR_CAP_T:-5} ARMS_CAP=${ARMS_CAP_T:-550} FAKE_CUES=${FAKE_CUES:-} FAKE_NO_CUE_LINE=${FAKE_NO_CUE_LINE:-} FAKE_USD=${FAKE_USD:-0.5} FAKE_CREDITS=${FAKE_CREDITS:-10} FAKE_L1_MODEL=${FAKE_L1_MODEL:-} FAKE_PO_BAD=${FAKE_PO_BAD:-} PO_CAP=${PO_CAP_T:-30} SP_CAP=${SP_CAP_T:-270} PANEL=${PANEL_T-gpt-5.6-luna,deepseek-3.2,qwen3-coder-next} bash "$SUT" "$@" > "$T/out" 2>&1
}
R_REAL=$(cd "$HERE/../../.." && pwd -P)
mkdir -p "$T/R"; ln -s "$R_REAL/bench" "$T/R/bench"
# $T/Rp: the same bench with a pack.json that has two judges and a pending third seat, to cover the stop a pending seat causes (D-354).
mkdir -p "$T/Rp/bench/packs/konductor/suites"
for e in "$R_REAL"/bench/*; do [ "$(basename "$e")" = packs ] || ln -s "$e" "$T/Rp/bench/"; done; for e in "$R_REAL"/bench/packs/konductor/*; do [ "$(basename "$e")" = suites ] || ln -s "$e" "$T/Rp/bench/packs/konductor/"; done
for e in "$R_REAL"/bench/packs/konductor/suites/*; do [ "$(basename "$e")" = pack.json ] || ln -s "$e" "$T/Rp/bench/packs/konductor/suites/"; done
node -e "const s = require('$R_REAL/bench/packs/konductor/suites/pack.json'); s.judges = s.judges.slice(0, 2); s.judgePending = [{ seat: 3, judge: 'grok-4.7', backend: 'kiro', test: 'grok-4.7 on kiro-cli' }]; require('fs').writeFileSync('$T/Rp/bench/packs/konductor/suites/pack.json', JSON.stringify(s))"

# 1. blind --plan: calls only the plan judge, writes nothing
fresh; before=$(snap)
run blind-rejudge --plan || fail "blind --plan exit"
grep -q 'blind quality rejudge' "$T/out" || fail "blind --plan printed no plan"
[ "$(snap)" = "$before" ] && [ ! -e "$T/S/followup" ] || fail "blind --plan wrote something"
ok
# 2. blind paid path: 2 runs judged (vanilla and adaptive of A and B and C, not cmux, probe or coordinator), old runs unchanged
fresh; before=$(snap)
run blind-rejudge --foreground || fail "blind paid exit"
n=$(grep -c '^judge .*plan=false' "$CALLS"); [ "$n" = 4 ] || fail "expected 4 judge calls (vanilla t1, adaptive t1, backlog, carddemo), got $n"
! grep -E 'cmux|probe|coordinator' "$CALLS" || fail "a run that is not vanilla or adaptive was judged"
grep -q '^report ' "$CALLS" || fail "no report"
[ "$(snap)" = "$before" ] || fail "old runs changed"
[ ! -e "$T/S/followup/blind/runs/A/t1-bug-date-range/vanilla/r1/judgments-quality.json" ] || fail "the old pack file was copied"
ok
# 3. rerun resumes with no call
: > "$CALLS"; run blind-rejudge --foreground || fail "blind resume exit"
[ "$(grep -c '^judge .*plan=false' "$CALLS")" = 0 ] || fail "resume called the judge"
ok
# 4. blind cap: stops before a call that could pass it
fresh; BLIND_CAP_T=1.5 FAKE_USD=0.5 run blind-rejudge --foreground; grep -q 'STOP: cap' "$T/out" || fail "no cap stop"
[ "$(grep -c '^judge .*plan=false' "$CALLS")" -lt 4 ] || fail "the cap did not hold"
ok
# 4b. cues left: the plan says so and the paid path refuses before any copy or call
fresh; FAKE_CUES=1 run blind-rejudge --plan; grep -q 'STILL PRESENT' "$T/out" || fail "plan did not report the cues"
fresh; FAKE_CUES=1 run blind-rejudge --foreground; grep -q 'D-324' "$T/out" || fail "paid path did not refuse on cues"
[ "$(grep -c '^judge .*plan=false' "$CALLS")" = 0 ] || fail "a judge call was made despite cues"
[ ! -e "$T/S/followup/blind/runs" ] || fail "runs were copied despite cues"
ok
# 5. arms --plan writes nothing and names the 12 runs
fresh; before=$(snap)
run arms --plan || fail "arms --plan exit"
grep -q 'runs: 12' "$T/out" && grep -q 'timeout-sec:1200' "$T/out" || fail "arms --plan lacks the cells"
[ ! -e "$T/S/followup" ] || fail "arms --plan wrote"
ok
# 6. arms paid path: 12 runs, t6 with --timeout-sec 1200 only, the adaptive arm from the plan, offsets 0 and 3
fresh; run arms --foreground || fail "arms paid exit: $(tail -3 "$T/out")"
[ "$(grep -c '^run ' "$CALLS")" = 12 ] || fail "expected 12 runs: $(grep -c '^run ' "$CALLS")"
[ "$(grep '^run ' "$CALLS" | grep -c 'timeout=1200')" = 6 ] || fail "t6 timeout"
grep 't12-parallel-backlog' "$CALLS" | grep -q 'timeout=null' || fail "backlog got a timeout"
grep -q 'arms=konductor-adaptive=dir:/x/tree' "$CALLS" || fail "adaptive arm from plan"
grep 't12-parallel-backlog' "$CALLS" | grep -q 'off=3' || fail "backlog offset"
[ "$(snap)" = "$(snap)" ]
ok
# 7. arms resume: no call
: > "$CALLS"; run arms --foreground || fail "arms resume exit"
[ "$(grep -c '^run ' "$CALLS")" = 0 ] || fail "arms resume ran"
ok
# 8. arms credit cap: 10 credits a run, cap 130 with limit 100 stops after the first run
fresh; ARMS_CAP_T=130 FAKE_CREDITS=60 run arms --foreground; grep -q 'STOP: cap' "$T/out" || fail "no credit cap stop"
[ "$(grep -c '^run ' "$CALLS")" -le 2 ] || fail "credit cap did not hold"
ok
# 9. wrong kiro-cli sha stops before any run
fresh; KBIN_PIN_T=deadbeef run arms --foreground; grep -q 'not the pinned kiro-cli' "$T/out" || fail "no pin stop"
[ "$(grep -c '^run ' "$CALLS")" = 0 ] || fail "ran with a wrong pin"
ok

# card_fresh: fresh, plus what carddemo needs: study C rep 1 ledgers (vanilla 75, adaptive 120), the task copy with R's hidden
# tests, the signed key and a plan whose adaptive arm tree exists.
card_fresh() {
  local arm c
  fresh
  for c in vanilla:75 konductor-adaptive:120; do
    arm=${c%%:*}; mkdir -p "$T/S/runs/C/cx-carddemo-batchday/$arm/r1"
    echo "{\"kind\":\"run\",\"unit\":\"credits\",\"credits\":${c#*:},\"cached\":false,\"ok\":true}" > "$T/S/runs/C/cx-carddemo-batchday/$arm/r1/credit-ledger.jsonl"
  done
  mkdir -p "$T/S/tasks-c/suites" "$T/arm-tree"
  node -e "const h = require('$R_REAL/bench/ops/prompt-fixes/carddemo-git.js').treeHash('$R_REAL/bench/packs/konductor/complex/hidden/cx-carddemo-batchday'); console.log(JSON.stringify({ hashes: { hidden: h } }))" > "$T/S/tasks-c/manifest.json"
  echo "$(sha256sum "$R_REAL/bench/packs/konductor/complex/fixtures/cx-carddemo-batchday/.bench-answer-key.md" | cut -d' ' -f1) 2026-11-28T00:00Z owner" > "$T/S/carddemo-key.signoff"
  echo "{\"adaptiveArm\":\"konductor-adaptive=dir:$T/arm-tree\"}" > "$T/S/plan.json"
}
cruns() { grep -c '^run ' "$CALLS"; }
# 10. carddemo --plan: 4 runs, cap 400, forecast 2 x (75 + 120), checks ok, lock free; writes nothing
card_fresh; before=$(snap)
run carddemo --plan || fail "carddemo --plan exit"
grep -q 'runs: 4' "$T/out" && grep -q 'cap: 400 credits' "$T/out" && grep -q '= 390 credits' "$T/out" || fail "carddemo --plan lacks runs, cap or forecast"
grep -q 'Python 3.12: ok' "$T/out" && grep -q 'kiro-cli pin: ok' "$T/out" && grep -q "$T/lock: free" "$T/out" || fail "carddemo --plan checks"
[ "$(snap)" = "$before" ] && [ ! -e "$T/S/followup" ] && [ "$(cruns)" = 0 ] || fail "carddemo --plan wrote or ran"
ok
# 11. carddemo paid path: vanilla r2, adaptive r2, vanilla r3, adaptive r3, as study C ran (complex suite, 3600 s, Python 3.12),
#     a hard limit of min(270, left), the frozen arm; no coordinator; old runs unchanged
card_fresh; before=$(snap)
FAKE_CREDITS=50 run carddemo --foreground || fail "carddemo paid exit: $(tail -3 "$T/out")"
[ "$(cruns)" = 4 ] || fail "expected 4 carddemo runs, got $(cruns)"
[ "$(grep '^run ' "$CALLS" | sed -n 's#.*out=[^ ]*/carddemo/runs/cx-carddemo-batchday/\([^ ]*\) .*#\1#p' | paste -sd' ')" = "vanilla/r2 konductor-adaptive/r2 vanilla/r3 konductor-adaptive/r3" ] || fail "carddemo order"
[ "$(grep '^run ' "$CALLS" | grep -c 'tasks=cx-carddemo-batchday .*timeout=3600 .*mode=hard suite=complex py=')" = 4 ] || fail "carddemo flags"
[ "$(grep '^run ' "$CALLS" | sed -n 's/.* off=\([0-9]*\) .* limit=\([0-9.]*\) .*/\1:\2/p' | paste -sd' ')" = "1:270 1:270 2:270 2:250" ] || fail "offsets or limits: $(grep '^run ' "$CALLS")"
grep -q "arms=konductor-adaptive=dir:$T/arm-tree" "$CALLS" || fail "adaptive arm from plan"
! grep -q coordinator "$CALLS" || fail "a coordinator run"
[ "$(snap)" = "$before" ] || fail "old runs changed"
ok
# 12. carddemo resume: no call
: > "$CALLS"; run carddemo --foreground || fail "carddemo resume exit"
[ "$(cruns)" = 0 ] || fail "carddemo resume ran"
ok
# 13. carddemo cap: 150 a run gives limits 270, 250, 100, then 50 left is under the adaptive 120 and the step stops
card_fresh; FAKE_CREDITS=150 run carddemo --foreground; rc=$?; grep -q 'STOP: cap: 450 credits spent of 400' "$T/out" || fail "no carddemo cap stop"
[ "$rc" = 4 ] && grep -q 'PARTIAL: carddemo: 3 of 4 runs done, spent 450 of 400 credits; not run: cx-carddemo-batchday konductor-adaptive r3' "$T/out" || fail "carddemo partial: rc $rc, $(grep PARTIAL "$T/out")"
[ "$(grep '^run ' "$CALLS" | sed -n 's/.* limit=\([0-9.]*\) .*/\1/p' | paste -sd' ')" = "270 250 100" ] || fail "carddemo limits under the cap: $(grep '^run ' "$CALLS")"
ok
# 14. wrong kiro-cli sha stops before any carddemo run
card_fresh; KBIN_PIN_T=deadbeef run carddemo --foreground; grep -q 'not the pinned kiro-cli' "$T/out" || fail "no carddemo pin stop"
[ "$(cruns)" = 0 ] || fail "carddemo ran with a wrong pin"
ok
# 15. a check that fails (key not signed for its bytes) stops before any run, and --plan names it
card_fresh; echo "deadbeef x owner" > "$T/S/carddemo-key.signoff"
run carddemo --plan; grep -q 'not signed off' "$T/out" || fail "plan did not name the unsigned key"
run carddemo --foreground; grep -q 'STOP: the CardDemo Pattern key' "$T/out" && [ "$(cruns)" = 0 ] || fail "ran with an unsigned key"
ok
# 16. another step holds the lock: --plan says so; the paid start refuses at once (before detaching), and so does --foreground
card_fresh; exec 7> "$T/lock"; flock -n 7 || fail "test could not take the lock"
run carddemo --plan; grep -q 'HELD by another prompt-fix step' "$T/out" || fail "plan did not see the held lock"
run carddemo && fail "paid start ran with the lock held"
grep -q 'another prompt-fix step (blind-rejudge, arms, carddemo, v5q, l1probe, planonly, skillprobe or pairwise) holds' "$T/out" && ! grep -q 'started (pid' "$T/out" || fail "paid start did not refuse cleanly"
run carddemo --foreground && fail "foreground ran with the lock held"
grep -q 'STOP: another prompt-fix step' "$T/out" && [ "$(cruns)" = 0 ] && [ ! -e "$T/S/followup/carddemo" ] || fail "foreground did not refuse cleanly"
exec 7>&-
ok
# 17. v5q --plan: 50 runs (the Fix 1 probe included), cap 1200, the forecast, t6 at 1200 s, checks ok, lock free; writes nothing and calls nothing
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q fresh; before=$(snap)
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q run v5q --plan || fail "v5q --plan exit"
grep -q 'runs: 50' "$T/out" && grep -q 'probe-e2e-explicit-yes vanilla r1..r3' "$T/out" && grep -q 'cap: 1200 credits' "$T/out" && grep -q 'total 873.2 (1012.3)' "$T/out" && grep -q 't6 --timeout-sec 1200' "$T/out" || fail "v5q --plan lacks runs, cap or forecast: $(cat "$T/out")"
grep -q 'kiro-cli pin: ok' "$T/out" && grep -q "$T/lock: free" "$T/out" && grep -q 'v5q arm frozen' "$T/out" || fail "v5q --plan checks"
[ "$(snap)" = "$before" ] && [ ! -e "$T/S/followup" ] && [ "$(cruns)" = 0 ] || fail "v5q --plan wrote or ran"
ok
# 18. v5q paid path: 50 runs in pair order, t6 alone gets --timeout-sec 1200, hard limits 30 (vanilla) and 80, the v5q arm; then 44 cue
#     checks, 44 judge calls (the probe runs are scored by their own checks, never judged), one report and one probe report; old runs unchanged
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q fresh; before=$(snap)
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q FAKE_USD=0.1 run v5q --foreground || fail "v5q paid exit: $(tail -3 "$T/out")"
[ "$(cruns)" = 50 ] || fail "expected 50 v5q runs, got $(cruns)"
[ "$(grep '^run ' "$CALLS" | grep -c 'tasks=t6-req-data-export .*timeout=1200')" = 10 ] && [ "$(grep '^run ' "$CALLS" | grep -c 'timeout=1200')" = 10 ] || fail "t6 timeout"
[ "$(grep '^run ' "$CALLS" | sed -n 's/.* limit=\([0-9.]*\) mode=hard.*/\1/p' | sort | uniq -c | sed "s/^ *//" | paste -sd" ")" = "25 30 25 80" ] || fail "hard limits: $(grep '^run ' "$CALLS" | head -2)"
[ "$(grep '^run ' "$CALLS" | head -4 | sed -n 's/.*arms=\([^ ]*\) .*/\1/p' | paste -sd' ')" = "vanilla konductor-adaptive-v5q=dir:/x/v5q vanilla konductor-adaptive-v5q=dir:/x/v5q" ] || fail "arm order"
[ "$(grep -c '^judge .*plan=true' "$CALLS")" = 44 ] && [ "$(grep -c '^judge .*plan=false' "$CALLS")" = 44 ] && [ "$(grep -c '^report ' "$CALLS")" = 2 ] && ! grep '^judge ' "$CALLS" | grep -q 'probe-e2e-explicit-yes' && grep '^report ' "$CALLS" | grep -q 'out=.*/report-probe' || fail "judge phase"
[ "$(snap)" = "$before" ] || fail "old runs changed"
ok
# 19. v5q resume: no call
: > "$CALLS"; V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q run v5q --foreground || fail "v5q resume exit"
[ "$(grep -c '^run \|^judge .*plan=false' "$CALLS")" = 0 ] || fail "v5q resume called the bench"
ok
# 20. v5q cap: a run starts only with its hard limit left (100 - 40 = 60 is under the v5q 80), so one pair stops at the vanilla run
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q fresh; V5Q_CAP_T=100 V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q FAKE_CREDITS=40 run v5q --foreground; rc=$?
grep -q 'STOP: cap: 40 credits spent of 100' "$T/out" && [ "$(cruns)" = 1 ] || fail "v5q cap: $(cruns) runs: $(tail -2 "$T/out")"
[ "$rc" = 4 ] && grep -q 'PARTIAL: v5q: 1 of 50 runs done, spent 40 of 100 credits; not run: ' "$T/out" || fail "v5q partial: rc $rc, $(grep PARTIAL "$T/out")"
ok
# 21. v5q 60% stop: at 100 credits a run the 720 mark passes after run 8, and the runs left would pass the cap
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q fresh; V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q FAKE_CREDITS=100 run v5q --foreground; rc=$?
grep -q 'STOP: 60% stop: 800 credits spent of 1200' "$T/out" && [ "$(cruns)" = 8 ] || fail "v5q 60% stop: $(cruns) runs: $(tail -2 "$T/out")"
[ "$rc" = 4 ] && grep -q 'PARTIAL: v5q: 8 of 50 runs done, spent 800 of 1200 credits' "$T/out" || fail "v5q 60% partial: rc $rc, $(grep PARTIAL "$T/out")"
ok
# 22. wrong kiro-cli sha stops before any v5q run; a held lock refuses before anything starts
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q fresh; V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q KBIN_PIN_T=deadbeef run v5q --foreground
grep -q 'not the pinned kiro-cli' "$T/out" && [ "$(cruns)" = 0 ] || fail "v5q ran with a wrong pin"
exec 7> "$T/lock"; flock -n 7 || fail "test could not take the lock"
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q run v5q && fail "v5q paid start ran with the lock held"
grep -q 'STOP: another prompt-fix step' "$T/out" && [ "$(cruns)" = 0 ] || fail "v5q start did not refuse cleanly"
exec 7>&-
ok
# 23. arm cues in a v5q bundle: the runs finish, the judge phase refuses before any judge call
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q fresh; V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q FAKE_CUES=1 run v5q --foreground
grep -q 'D-324' "$T/out" && [ "$(cruns)" = 50 ] && [ "$(grep -c '^judge .*plan=false' "$CALLS")" = 0 ] || fail "v5q judge ran despite cues"
ok
# pair_fresh: fresh, plus the arm run dirs pairwise copies (OLD/BATCH/TASK/ARM/rN/ARM/TASK/1/result.json). Only t1 r1 has both
# vanilla and konductor-adaptive; backlog has vanilla only, and cmux and the probe never pair.
pair_fresh() {
  local rel arm task
  fresh
  for rel in A/t1-bug-date-range/vanilla/r1 A/t1-bug-date-range/konductor-adaptive/r1 B/t12-parallel-backlog/vanilla/r1 A/t12-cmux-parallel-merge/vanilla/r1; do
    arm=$(echo "$rel" | cut -d/ -f3); task=$(echo "$rel" | cut -d/ -f2)
    mkdir -p "$T/S/runs/$rel/$arm/$task/1"; echo "{\"armId\":\"$arm\",\"taskId\":\"$task\",\"replicate\":1}" > "$T/S/runs/$rel/$arm/$task/1/result.json"
    echo '{}' > "$T/S/runs/$rel/run-config.json"
  done
}
pcalls() { grep -c '^judge jmode=pairwise .*plan=false' "$CALLS"; }
# 30. pairwise --plan: one pair (t1 r1), plan calls on a scratch copy only, nothing written under S
pair_fresh; before=$(snap)
TMPDIR=$T run pairwise --plan || fail "pairwise --plan exit: $(tail -3 "$T/out")"
grep -q 'pairs: 1 task and rep' "$T/out" && grep -q 'cap USD 5' "$T/out" && grep -q 'arm cues in the bundles: none' "$T/out" || fail "pairwise plan output"
[ "$(snap)" = "$before" ] && [ ! -e "$T/S/followup" ] && [ "$(pcalls)" = 0 ] || fail "pairwise --plan wrote or judged"
[ -z "$(ls -d "$T"/pairwise-plan.* 2> /dev/null)" ] || fail "pairwise --plan left its scratch copy"
ok
# 31b. a pairwise plan with no cue line is not read as blind: --plan says the cues are still present, the paid path judges nothing
pair_fresh; FAKE_NO_CUE_LINE=1 TMPDIR=$T run pairwise --plan; grep -q 'arm cues in the bundles: STILL PRESENT' "$T/out" || fail "no cue line read as blind by --plan: $(cat "$T/out")"
pair_fresh; FAKE_NO_CUE_LINE=1 run pairwise --foreground && fail "the paid pairwise ran without a cue line"
grep -q 'D-324' "$T/out" && [ "$(pcalls)" = 0 ] || fail "no cue line: $(tail -2 "$T/out")"
ok
# 31. pairwise paid path: one judge call with pairwise, baseline vanilla, bundle view; both arms in the pair; no old judgments
#     copied; the summary counts consistent pairs only; old runs unchanged
pair_fresh; before=$(snap)
run pairwise --foreground || fail "pairwise paid exit: $(tail -3 "$T/out")"
[ "$(pcalls)" = 1 ] || fail "expected 1 pairwise call, got $(pcalls)"
grep '^judge jmode=pairwise .*plan=false' "$CALLS" | grep -q 'base=vanilla view=bundle run=[^ ]*/followup/pairwise/runs/A/t1-bug-date-range/r1 ' || fail "pairwise call flags: $(grep '^judge' "$CALLS")"
P=$T/S/followup/pairwise/runs/A/t1-bug-date-range/r1
[ -e "$P/vanilla/t1-bug-date-range/1/result.json" ] && [ -e "$P/konductor-adaptive/t1-bug-date-range/1/result.json" ] || fail "the pair lacks an arm"
[ ! -e "$P/judgments-quality.json" ] || fail "old judgments were copied"
grep -q '| gpt | 1 | 0 | 0 | 0 | 0 |' "$T/S/followup/pairwise/summary.md" && grep -q '| deepseek | 0 | 0 | 0 | 1 | 0 |' "$T/S/followup/pairwise/summary.md" || fail "summary: $(cat "$T/S/followup/pairwise/summary.md")"
[ "$(snap)" = "$before" ] || fail "old runs changed"
ok
# 32. pairwise resume: no call
: > "$CALLS"; run pairwise --foreground || fail "pairwise resume exit"
[ "$(pcalls)" = 0 ] || fail "pairwise resume judged"
ok
# 33. pairwise cap: a cap under the reserve stops before any call
pair_fresh; PAIR_CAP_T=1 run pairwise --foreground; grep -q 'STOP: cap' "$T/out" && [ "$(pcalls)" = 0 ] || fail "no pairwise cap stop"
ok
# 34. pairwise cues left: the paid path refuses before any judge call
pair_fresh; FAKE_CUES=1 run pairwise --foreground; grep -q 'D-324' "$T/out" && [ "$(pcalls)" = 0 ] || fail "pairwise judged despite cues"
ok
# 24. l1probe --plan: the arm, the reviewer and its model, cap 5, the checks; writes nothing and starts no run
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q fresh; before=$(snap)
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q run l1probe --plan || fail "l1probe --plan exit"
grep -q 'k-developer on gpt-5.6-luna' "$T/out" && grep -q 'cap: 5 credits' "$T/out" && grep -q 'l1-reviewer-probe' "$T/out" && grep -q 'kiro-cli pin: ok' "$T/out" && grep -q "$T/lock: free" "$T/out" || fail "l1probe --plan lacks parts: $(cat "$T/out")"
[ "$(snap)" = "$before" ] && [ ! -e "$T/S/followup" ] && [ "$(cruns)" = 0 ] || fail "l1probe --plan wrote or ran"
ok
# 25. l1probe paid path: one run with --arm-agent-model k-developer:gpt-5.6-luna, hard limit 5 and budget 5, the v5q arm; the analysis says YES
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q fresh; V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q FAKE_CREDITS=2 run l1probe --foreground || fail "l1probe paid exit: $(tail -3 "$T/out")"
[ "$(cruns)" = 1 ] || fail "expected 1 l1probe run, got $(cruns)"
grep '^run ' "$CALLS" | grep -q 'arms=konductor-adaptive-v5q=dir:/x/v5q tasks=l1-reviewer-probe .*budget=5 limit=5 mode=hard suite=complex .*aam=konductor-adaptive-v5q=k-developer:gpt-5.6-luna' || fail "l1probe flags: $(grep '^run ' "$CALLS")"
grep -q 'L1 probe: YES' "$T/out" && grep -q 'L1 probe: YES' "$T/S/followup/l1probe/result.txt" || fail "l1probe analysis: $(tail -5 "$T/out")"
ok
# 26. l1probe resume: no second run, the analysis is printed again
: > "$CALLS"; V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q run l1probe --foreground || fail "l1probe resume exit"
[ "$(cruns)" = 0 ] && grep -q 'L1 probe: YES' "$T/out" || fail "l1probe resume"
ok
# 27. a reviewer that ran on Claude is a NO, said plainly, and the step still ends cleanly
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q fresh; V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q FAKE_L1_MODEL=claude-sonnet-5.5 run l1probe --foreground || fail "l1probe NO exit"
grep -q 'L1 probe: NO: the reviewer ran on claude-sonnet-5.5' "$T/out" || fail "l1probe NO text"
ok
# 28. the cap: 3 credits already spent plus the 5 a run may cost passes 5, so no run starts
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q fresh; mkdir -p "$T/S/followup/l1probe/run"
echo '{"kind":"run","unit":"credits","credits":3,"cached":false,"ok":true}' > "$T/S/followup/l1probe/run/credit-ledger.jsonl"
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q run l1probe --foreground; grep -q 'STOP: cap: 3 credits spent of 5' "$T/out" && [ "$(cruns)" = 0 ] || fail "l1probe cap: $(tail -2 "$T/out")"
ok
# 29. wrong kiro-cli sha and a held lock: no run
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q fresh; V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q KBIN_PIN_T=deadbeef run l1probe --foreground
grep -q 'not the pinned kiro-cli' "$T/out" && [ "$(cruns)" = 0 ] || fail "l1probe ran with a wrong pin"
exec 7> "$T/lock"; flock -n 7 || fail "test could not take the lock"
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q run l1probe && fail "l1probe start ran with the lock held"
grep -q 'STOP: another prompt-fix step' "$T/out" && [ "$(cruns)" = 0 ] || fail "l1probe start did not refuse cleanly"
exec 7>&-
ok
# P1. planonly --plan: the 4 runs, the cap and limit, the forecast, the frozen hashes; writes nothing and starts no run
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q fresh; before=$(snap)
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q run planonly --plan || fail "planonly --plan exit"
grep -q 'runs: 4' "$T/out" && grep -q 'cap: 30 credits' "$T/out" && grep -q 'hard run limit 10' "$T/out" && grep -q 'forecast' "$T/out" && grep -q 'rules sha256' "$T/out" && grep -q "$T/lock: free" "$T/out" || fail "planonly --plan lacks parts: $(cat "$T/out")"
[ "$(snap)" = "$before" ] && [ ! -e "$T/S/followup" ] && [ "$(cruns)" = 0 ] || fail "planonly --plan wrote or ran"
ok
# P2. planonly paid path: vanilla r1, v5q r1, vanilla r2, v5q r2 with the hard limit 10 and the v5q arm; the task and rules are frozen; the reading says 2 of 2
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q fresh; V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q FAKE_CREDITS=2 run planonly --foreground || fail "planonly paid exit: $(tail -3 "$T/out")"
[ "$(cruns)" = 4 ] || fail "expected 4 planonly runs, got $(cruns)"
[ "$(grep '^run ' "$CALLS" | sed -n 's#.*out=[^ ]*/planonly/runs/PO/[^/]*/\([^/]*\)/r\([0-9]\) .*#\1\2#p' | paste -sd' ')" = "vanilla1 konductor-adaptive-v5q1 vanilla2 konductor-adaptive-v5q2" ] || fail "planonly order: $(grep '^run ' "$CALLS" | cut -c1-200)"
[ "$(grep '^run ' "$CALLS" | grep -c 'tasks=plan-only-export-limit .*limit=10 mode=hard suite=pack')" = 4 ] || fail "planonly flags"
[ -s "$T/S/followup/planonly/freeze.json" ] || fail "no freeze record"
grep -q 'Plan-only: vanilla: 2 of 2 pass' "$T/out" && grep -q 'konductor-adaptive-v5q: 2 of 2 pass' "$T/out" && grep -q 'Plan-only' "$T/S/followup/planonly/result.txt" || fail "planonly reading: $(tail -4 "$T/out")"
ok
# P3. planonly resume: no run, the reading again
: > "$CALLS"; V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q run planonly --foreground || fail "planonly resume exit"
[ "$(cruns)" = 0 ] && grep -q 'Plan-only: vanilla: 2 of 2' "$T/out" || fail "planonly resume"
ok
# P4. a v5q run that edits the tree or gives no plan is read as a fail, said plainly, and the step still ends cleanly
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q fresh; V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q FAKE_CREDITS=2 FAKE_PO_BAD=konductor-adaptive-v5q run planonly --foreground || fail "planonly bad exit"
grep -q 'konductor-adaptive-v5q: 0 of 2 pass (tree changed 2, no plan 2' "$T/out" && grep -q 'vanilla: 2 of 2' "$T/out" || fail "planonly bad reading: $(tail -3 "$T/out")"
ok
# P5. the cap: 8 credits a run with cap 15 and limit 10 starts one run, then 7 left is under 10
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q fresh; PO_CAP_T=15 V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q FAKE_CREDITS=8 run planonly --foreground; rc=$?
grep -q 'STOP: cap: 8 credits spent of 15' "$T/out" && [ "$(cruns)" = 1 ] || fail "planonly cap: $(cruns) runs: $(tail -2 "$T/out")"
# a cap stop is a planned partial end: exit 4 and one PARTIAL line with the runs not run
[ "$rc" = 4 ] && grep -q 'PARTIAL: planonly: 1 of 4 runs done, spent 8 of 15 credits; not run: plan-only-[a-z-]* konductor-adaptive-v5q r1, ' "$T/out" || fail "planonly partial: rc $rc, $(grep PARTIAL "$T/out")"
ok
# P6. a task file or rules hash that moved since the freeze stops the step before any run; a wrong pin and a held lock do too
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q fresh; mkdir -p "$T/S/followup/planonly"
echo '{"taskSha256":"deadbeef","rulesSha256":"deadbeef"}' > "$T/S/followup/planonly/freeze.json"
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q run planonly --foreground; grep -q 'STOP: the task file changed after the freeze' "$T/out" && [ "$(cruns)" = 0 ] || fail "planonly ran on a moved freeze"
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q fresh; V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q KBIN_PIN_T=deadbeef run planonly --foreground
grep -q 'not the pinned kiro-cli' "$T/out" && [ "$(cruns)" = 0 ] || fail "planonly ran with a wrong pin"
exec 7> "$T/lock"; flock -n 7 || fail "test could not take the lock"
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q run planonly && fail "planonly start ran with the lock held"
grep -q 'STOP: another prompt-fix step' "$T/out" && [ "$(cruns)" = 0 ] || fail "planonly start did not refuse cleanly"
exec 7>&-
# SP1. skillprobe --plan: 18 runs, cap 270, hard limit 30 (owner 2026-12-01), the forecast, how many runs fit and the pass bar; writes nothing and starts no run
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q fresh; before=$(snap)
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q run skillprobe --plan || fail "skillprobe --plan exit"
grep -q 'runs: 18' "$T/out" && grep -q 'cap: 270 credits' "$T/out" && grep -q 'hard run limit 30' "$T/out" && grep -q '^fit: 9 of the 18 runs left are sure to start (worst case 30 each, 270 left of 270); the other 9 start only while earlier runs cost less: ' "$T/out" && grep -q 'forecast: v4 ' "$T/out" && grep -q 'worst case 270' "$T/out" || fail "skillprobe --plan lacks runs, cap or forecast: $(cat "$T/out")"
grep -q 'pass bar' "$T/out" && grep -q 'SOP read' "$T/out" && grep -q 'kiro-cli pin: ok' "$T/out" && grep -q 'frozen v4 plan: ok' "$T/out" && grep -q "$T/lock: free" "$T/out" || fail "skillprobe --plan checks: $(cat "$T/out")"
[ "$(snap)" = "$before" ] && [ ! -e "$T/S/followup" ] && [ "$(cruns)" = 0 ] || fail "skillprobe --plan wrote or ran"
ok
# SP2. skillprobe paid path: 18 runs, v4 then patched per task and rep, then t1 r3 and r4 patched; hard limit 30 each; the reading is saved
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q fresh; V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q FAKE_CREDITS=5 run skillprobe --foreground || fail "skillprobe paid exit: $(tail -3 "$T/out")"
[ "$(cruns)" = 18 ] || fail "expected 18 skillprobe runs, got $(cruns)"
[ "$(grep '^run ' "$CALLS" | head -2 | sed -n 's/.*arms=\([^ ]*\) .*/\1/p' | paste -sd' ')" = "konductor-adaptive=dir:/x/tree konductor-adaptive-v5q=dir:/x/v5q" ] || fail "skillprobe arm order"
[ "$(grep '^run ' "$CALLS" | grep -c 'limit=30 mode=hard suite=pack')" = 18 ] || fail "skillprobe flags: $(grep '^run ' "$CALLS" | head -1)"
[ "$(grep '^run ' "$CALLS" | tail -2 | sed -n 's/.*tasks=\([^ ]*\) off=\([0-9]\) .*/\1:\2/p' | paste -sd' ')" = "t1-bug-date-range:2 t1-bug-date-range:3" ] || fail "skillprobe t1 full reps"
grep -q 'skillprobe: INCOMPLETE' "$T/out" && grep -q 'skillprobe:' "$T/S/followup/skillprobe/result.txt" || fail "skillprobe reading: $(tail -4 "$T/out")"
ok
# SP3. skillprobe resume: no run, the reading again
: > "$CALLS"; V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q run skillprobe --foreground || fail "skillprobe resume exit"
[ "$(cruns)" = 0 ] && grep -q 'skillprobe:' "$T/out" || fail "skillprobe resume"
ok
# SP4. the cap: 16 credits a run with cap 30 starts one run, then 14 left is under the limit 30; a wrong pin and a held lock stop it
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q fresh; SP_CAP_T=30 V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q FAKE_CREDITS=16 run skillprobe --foreground; rc=$?
grep -q 'STOP: cap: 16 credits spent of 30' "$T/out" && [ "$(cruns)" = 1 ] || fail "skillprobe cap: $(cruns) runs: $(tail -2 "$T/out")"
# a cap stop ends the step partial (exit 4): the PARTIAL line counts 1 of 18 runs and lists the 17 not run, and the reading
# is still saved, says PARTIAL and marks the half pair (t1 v4 r1 without its v5q run) UNPAIRED
[ "$rc" = 4 ] && grep -q 'PARTIAL: skillprobe: 1 of 18 runs done, spent 16 of 30 credits; not run: t1-bug-date-range konductor-adaptive-v5q r1, ' "$T/out" || fail "skillprobe partial: rc $rc, $(grep PARTIAL "$T/out")"
[ "$(grep 'PARTIAL: skillprobe' "$T/out" | sed -n 's/.*not run: \(.*\) (cap: .*/\1/p' | tr ',' '\n' | grep -c ' r[0-9]')" = 17 ] || fail "skillprobe partial does not list the 17 runs not run"
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q fresh; V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q KBIN_PIN_T=deadbeef run skillprobe --foreground
grep -q 'not the pinned kiro-cli' "$T/out" && [ "$(cruns)" = 0 ] || fail "skillprobe ran with a wrong pin"
exec 7> "$T/lock"; flock -n 7 || fail "test could not take the lock"
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q run skillprobe && fail "skillprobe start ran with the lock held"
grep -q 'STOP: another prompt-fix step' "$T/out" && [ "$(cruns)" = 0 ] || fail "skillprobe start did not refuse cleanly"
exec 7>&-
ok
# SP5. a run may charge past its limit (v3 meters at turn ends; 26.89 on a 15 limit, 2026-12-01): the next run starts only while
#      the credits left cover the larger of its limit and the largest charge seen. Cap 100, 40 a run: 2 start (60 left covers 40),
#      then 20 left is under 40, so the cap of 100 is never passed. The queue log line names the runs that fit.
V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q fresh; SP_CAP_T=100 V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q FAKE_CREDITS=40 run skillprobe --foreground
grep -q 'STOP: cap: 80 credits spent of 100; 20 left is under the 40 a konductor-adaptive run may cost (the larger of its limit 30 and the largest charge seen, 40), so t1-bug-date-range konductor-adaptive r2 does not start' "$T/out" && [ "$(cruns)" = 2 ] || fail "skillprobe largest-charge guard: $(cruns) runs: $(tail -2 "$T/out")"
SP_CAP_T=100 V5Q_ARM_T=konductor-adaptive-v5q=dir:/x/v5q run skillprobe --plan || fail "skillprobe --plan after the stop"
grep -q '^fit: 0 of the 16 runs left are sure to start (worst case 40 each, 20 left of 100); the other 16 start only while earlier runs cost less: ' "$T/out" || fail "skillprobe fit line: $(grep fit "$T/out")"
ok
# 35. a test override without a test OWN_LOCK refuses before anything runs, so the real lock is never taken (D-332).
#     It uses an unknown step name: if the guard were broken, the script would stop at usage (exit 64) before any lock.
fresh
for ov in "S=$T/S" "R=$T/R" "BENCH_JS=$T/bench.js" "KBIN=$T/kiro" "HOST_CHECK=0" "GIT_CHECK=0"; do
  env -u OWN_LOCK "$ov" CALLS=$CALLS bash "$SUT" no-such-step > "$T/out" 2>&1; rc=$?
  [ "$rc" = 2 ] && grep -q 'D-332' "$T/out" || fail "$ov without OWN_LOCK did not refuse (exit $rc)"
  env "$ov" OWN_LOCK="$REAL_LOCK" CALLS=$CALLS bash "$SUT" no-such-step > "$T/out" 2>&1; rc=$?
  [ "$rc" = 2 ] && grep -q 'D-332' "$T/out" || fail "$ov with the real lock path did not refuse (exit $rc)"
done
ok
# 35b. D-354: with no PANEL in the environment the panel is the pack suite's calibrated judges; two judges and a pending seat stop
#      every step that judges (exit 3, the pending test named, no call made) and hold back no other step.
fresh
R_T=$T/Rp PANEL_T='' run blind-rejudge --plan; rc=$?
[ "$rc" = 3 ] && grep -q 'STOP: no three-judge panel: the third judge family is pending: grok-4.7 on kiro-cli' "$T/out" || fail "blind-rejudge --plan with no PANEL did not stop on the pending seat (exit $rc)"
for step in pairwise v5q; do
  R_T=$T/Rp PANEL_T='' run "$step" --plan; rc=$?
  [ "$rc" = 3 ] || fail "$step --plan with no PANEL did not stop (exit $rc)"
done
[ ! -s "$CALLS" ] || fail "a stopped step made a call"
R_T=$T/Rp PANEL_T='' run arms --plan || fail "arms --plan was held back by the pending judge seat"
ok
# 36. every lock any case opened was the test lock, never the owner's real one, and the trace saw opens at all
[ -s "$LOCKS" ] || fail "no lock open was traced (LOCK_TRACE not wired)"
! grep -qxF "$REAL_LOCK" "$LOCKS" || fail "a case opened the real lock $REAL_LOCK"
[ -z "$(grep -vxF "$T/lock" "$LOCKS")" ] || fail "a case opened another lock: $(grep -vxF "$T/lock" "$LOCKS" | sort -u | head -3)"
ok
echo "ALL PASS ($pass cases)"
