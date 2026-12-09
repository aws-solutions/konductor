#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Stub test of run-judge-panel-test.sh: a fake bench.js, a stub aws and a stub load file, so no judge call is made and nothing is
# spent. Cases: --plan writes nothing and prints the calls, the worst case, the cap and the fit; an item that does not fit is
# named as dropped; the paid path judges each item with the candidates and luna in a clean environment at nice 19 with the
# load gate, leaves the stored copy as it was, writes the table and resumes with no call; the cap stops before an item that may
# pass it; an expired AWS profile stops before the first call; a bundle whose stored luna call is not cached stops; a refused
# read stops; a detached start reaches the load wait and holds its lock; a test override without a test lock is refused; a
# bad argument exits 64; --judges writes its own folder, prints each candidate's Bedrock access and judges with those candidates
# under a lowered --cap; a raised cap, a Claude judge, two of one family or an unknown model exit 64; a paid start moves a clean
# judging checkout behind the pin to it by fast-forward and leaves a dirty one.
#   bash test-run-judge-panel-test.sh
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
SUT=$HERE/run-judge-panel-test.sh
REPO=$(cd "$HERE/../../.." && pwd -P)
T=$(mktemp -d "${KIROCREW_SCRATCH:-${TMPDIR:-/tmp}}/test-judge-panel.XXXX")
trap 'pkill -f "$T/" 2> /dev/null; rm -rf "$T"' EXIT
pass=0
fail() { echo "FAIL: $*"; echo "--- out"; cat "$T/out" 2>/dev/null; echo "--- log"; cat "$T/S/followup/panel-test-e1daa0ab7c06/run.log" 2>/dev/null; echo "--- calls"; cat "$T/calls" 2>/dev/null; exit 1; }
ok() { pass=$((pass + 1)); }
S=$T/S
STORED=$S/followup/pack-e1daa0ab7c06/runs
OUT=$S/followup/panel-test-e1daa0ab7c06/runs
mkdir -p "$T/bin" "$T/ws" "$T/sheet" "$S/followup/rating-sheet" "$S/tasks-c/tasks"
cat > "$T/bin/aws" <<STUB
#!/bin/sh
# A stub of the read-only aws calls the plan makes. Switches (files in $T): aws-expired, no-bedrock (every lookup fails), only-arn
# (an inference profile is found by its ARN only), only-list (get-inference-profile fails, list-inference-profiles finds it).
[ -e $T/aws-expired ] && exit 255
case "\$*" in
  *get-foundation-model*) [ -e $T/no-bedrock ] && exit 254 ;;
  *get-inference-profile*)
    [ -e $T/no-bedrock ] && { echo "An error occurred (AccessDeniedException) when calling the GetInferenceProfile operation" >&2; exit 254; }
    [ -e $T/only-list ] && { echo "An error occurred (ResourceNotFoundException) when calling the GetInferenceProfile operation" >&2; exit 254; }
    if [ -e $T/only-arn ]; then case "\$*" in *"identifier arn:"*) echo ACTIVE; exit 0 ;; esac; echo "An error occurred (ValidationException)" >&2; exit 254; fi
    echo ACTIVE ;;
  *list-inference-profiles*)
    [ -e $T/only-arn ] && { echo "An error occurred (ValidationException) when calling the ListInferenceProfiles operation" >&2; exit 254; }
    [ -e $T/no-bedrock ] && { echo "An error occurred (AccessDeniedException) when calling the ListInferenceProfiles operation" >&2; exit 254; }
    echo ACTIVE ;;
esac
exit 0
STUB
chmod +x "$T/bin/aws"
cat > "$T/bench.js" <<'EOF'
const fs = require('fs'); const path = require('path'); const os = require('os');
const [cmd, ...rest] = process.argv.slice(2);
const opt = (k) => { const i = rest.indexOf('--' + k); return i < 0 ? null : rest[i + 1]; };
const run = opt('run'); const plan = rest.includes('--plan');
const rev = opt('criteria-pack') === 'quality-strict' ? fs.readFileSync(path.join(__dirname, 'strict-rev'), 'utf8').trim() : 'e1daa0ab7c06';
// SR-24 as the real judge command applies it: a family table (the tree's own when this stub sits in a checkout), at least 3 known families.
const famJs = [path.join(__dirname, '..', 'judge', 'family.js'), '@REPO@/bench/judge/family.js'].find((f) => fs.existsSync(f));
const familyOf = require(famJs).familyOf;
const panel = (opt('judges') || '').split(',').filter(Boolean);
const seededIn = (r, j) => { const c = path.join(r, 'judge', 'cache'); return fs.existsSync(c) && fs.readdirSync(c).some((f) => { try { const e = JSON.parse(fs.readFileSync(path.join(c, f), 'utf8')); return e.model === j && e.reusedFrom; } catch { return false; } }); };
const eligible = new Set(panel.map((j) => familyOf(j)).filter(Boolean));
if (cmd === 'judge' && panel.length && eligible.size < 3) {
  const unknown = panel.filter((j) => !familyOf(j)).map((j) => `${j}: its model family is unknown`);
  console.error(`the judge panel has ${eligible.size} eligible model families (${panel.filter((j) => familyOf(j)).join(', ')}); SR-24 needs at least 3${unknown.length ? `; not eligible: ${unknown.join('; ')}` : ''}`);
  process.exit(1);
}
fs.appendFileSync(path.join(__dirname, 'calls'), `${cmd} ${path.basename(path.dirname(path.dirname(run)))} plan=${plan} judges=${opt('judges')} budget=${opt('budget-usd') ?? opt('budget-credits')} nice=${os.getPriority()} load=${process.env.JUDGE_LOAD_MAX || ''} pause=${process.env.JUDGE_PAUSE_LOG ? 'set' : ''} aws=${process.env.AWS_PROFILE || ''} args=${rest.join(' ')}\n`);
if (plan) {
  // the stored panel's judges are cached unless the run holds a NOT-CACHED-<judge> mark; on kiro-cli only when the run's cache holds
  // their stored reply copied in under the kiro key (seeded, with reusedFrom)
  const cached = panel.filter((j) => ['gpt-5.6-luna', 'deepseek-3.2', 'qwen3-coder-next'].includes(j) && !fs.existsSync(path.join(run, `NOT-CACHED-${j}`)) && (opt('judge-backend') !== 'kiro' || seededIn(run, j))).length;
  const n = panel.length;
  console.log(`arm cues: none (every bundle is blind)\npack quality revision ${rev}: ${n} judge call(s)\nalready cached: ${cached} of ${n} (free); live calls: ${n - cached}`);
  process.exit(0);
}
const d = path.join(run, 'judge', 'quality-pack'); fs.mkdirSync(d, { recursive: true });
const at = new Date().toISOString();
// tok: a file the test writes; the first judge's live call then reports USD 0 and these tokens, as opencode does for a model it cannot price.
const tokFile = path.join(__dirname, 'tok'); const tok = fs.existsSync(tokFile) ? JSON.parse(fs.readFileSync(tokFile, 'utf8')) : null;
// kiro-cli judges bill credits: with --judge-backend kiro the ledger lines are credit lines, and the first judge's live call reports the
// credits the test writes in the file cred (null: the call reported none), as the kiro metering does.
const kiro = opt('judge-backend') === 'kiro';
const credFile = path.join(__dirname, 'cred'); const cred = fs.existsSync(credFile) ? JSON.parse(fs.readFileSync(credFile, 'utf8')) : { credits: 6 };
const line = (judge, usd, cached, tokens, ok = true) => JSON.stringify(kiro
  ? { at, kind: 'judge', unit: 'credits', judge, mode: 'quality-pack', credits: cached ? 0 : (judge === js0 ? cred.credits : 2), cached, ok: judge === js0 && !cached ? (cred.ok ?? true) : ok }
  : { at, kind: 'judge', unit: 'usd', judge, mode: 'quality-pack', usd, cached, ok, ...(tokens ? { tokens } : {}) });
const anchorLive = fs.existsSync(path.join(__dirname, 'anchor-live'));
const js = opt('judges').split(','); const [j0, ja] = [js[0], js[js.length - 1]]; const mid = js.slice(1, -1);
const js0 = j0;
fs.appendFileSync(path.join(d, 'credit-ledger.jsonl'), [tok ? line(j0, tok.usd ?? 0, false, tok.tokens, tok.ok ?? true) : line(j0, 0.02, false), ...mid.map((j) => line(j, 0, ['gpt-5.6-luna', 'deepseek-3.2', 'qwen3-coder-next'].includes(j) && (!kiro || seededIn(run, j)) && !anchorLive)), line(ja, 0, (!kiro || seededIn(run, ja)) && !anchorLive)].join('\n') + '\n');
const rec = (judge, verdict) => ({ judge, packRevision: rev, criteria: [{ id: 'c1', status: 'judged', verdict }, { id: 'c2', status: 'judged', verdict: 'fail' }] });
fs.writeFileSync(path.join(run, 'judgments-quality.json'), JSON.stringify({ records: [rec(j0, 'pass'), ...mid.map((j) => rec(j, 'partial')), rec(ja, 'pass')] }));
if (fs.existsSync(path.join(run, 'BUDGET-STOP'))) { console.error(kiro ? 'credit guard: HARD STOP, this command spent past 100% of --budget-credits; calls in flight were counted, and no further call started' : 'usd guard: HARD STOP, this command spent past 100% of --budget-usd; no further call started'); process.exit(3); }
if (fs.existsSync(path.join(run, 'CALLER-STOP'))) { console.error('opencode: repeated credential failures; the remaining calls were not made'); process.exit(3); }
EOF
node -e "const f = process.argv[1]; const fs = require('fs'); fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace('@REPO@', process.argv[2]))" "$T/bench.js" "$REPO" || fail "bench stub"
# The key (three items), the sheets, and the stored copy of each run: a stored judge cache entry and old records.
node -e "
const fs = require('fs'); const S = process.argv[1]; const T = process.argv[2];
const runs = { 'item-01': 'A/t1/vanilla/r1', 'item-02': 'A/t1/konductor-adaptive/r1', 'item-03': 'A/t2/vanilla/r1' };
fs.writeFileSync(S + '/followup/rating-sheet/key.json', JSON.stringify({ pack: 'e1daa0ab7c06', root: S + '/followup/blind/runs', items: Object.fromEntries(Object.entries(runs).map(([i, r]) => [i, { run: r }])) }));
const sheet = (v) => ({ pack: 'e1daa0ab7c06', items: Object.keys(runs).map((itemId) => ({ itemId, labels: { c1: { verdict: v }, c2: { verdict: 'fail' } } })) });
fs.writeFileSync(T + '/sheet/sheet.json', JSON.stringify(sheet('pass'))); fs.writeFileSync(T + '/sheet/sheet-fable.json', JSON.stringify(sheet('partial')));
for (const r of Object.values(runs)) {
  const d = S + '/followup/pack-e1daa0ab7c06/runs/' + r;
  fs.mkdirSync(d + '/judge/cache', { recursive: true }); fs.mkdirSync(d + '/judge/raw', { recursive: true });
  fs.writeFileSync(d + '/judge/cache/abc.json', JSON.stringify({ model: 'gpt-5.6-luna', prompt: 'x'.repeat(40000), response: '{}', backend: 'opencode' }));
  fs.writeFileSync(d + '/judge/cache/def.json', JSON.stringify({ model: 'deepseek-3.2', prompt: 'x'.repeat(40000), response: '{}', backend: 'opencode' }));
  fs.writeFileSync(d + '/judgments-quality.json', JSON.stringify({ records: [{ judge: 'gpt-5.6-luna', packRevision: 'e1daa0ab7c06', criteria: [] }] }));
  fs.writeFileSync(d + '/summary.json', '{}');
}" "$S" "$T" || fail "fixture"
echo 0.50 0.40 0.30 1/100 1 > "$T/load"
# JR: a small clean checkout whose quality pack hashes to e1daa0ab7c06, at the pin JP_PIN.
mkdir -p "$T/jr/bench/judge/pack" "$T/jr/bench/packs/konductor/suites"
echo "module.exports = { loadPack: () => ({ revision: 'e1daa0ab7c06' }) };" > "$T/jr/bench/judge/pack/load.js"
echo '{ "extraTasks": [] }' > "$T/jr/bench/packs/konductor/suites/pack.json"
git -C "$T/jr" init -q && git -C "$T/jr" add -A && git -C "$T/jr" -c user.email=t@t -c user.name=t commit -qm jr || fail "jr git"
# The pin adds the opencode map (as the real pin adds kimi and mistral): a checkout at the commit before it is behind the pin.
mkdir -p "$T/jr/bench/plugins/opencode"
echo "module.exports = { OPENCODE_MODELS: { 'glm-5': { bedrockId: 'zai.glm-5' }, 'minimax-m2.5': { bedrockId: 'minimax.minimax-m2.5' }, 'kimi-k2.5': { bedrockId: 'moonshotai.kimi-k2.5' }, 'mistral-large-3': { bedrockId: 'mistral.mistral-large-3-675b-instruct' }, 'gpt-6-luna': { bedrockId: 'global.openai.gpt-6-luna' }, 'amazon-ergo': { bedrockId: 'global.amazon.ergo-1.0', region: 'us-west-2' }, 'grok-4': { bedrockId: 'xai.grok-4' } } };" > "$T/jr/bench/plugins/opencode/judge.js"
echo '{ "amazon-ergo": { "bedrockId": "global.amazon.ergo-1.0", "region": "us-west-2", "profileArn": "arn:aws:bedrock:us-west-2:145494715079:inference-profile/global.amazon.ergo-1.0" } }' > "$T/jr/bench/plugins/opencode/judge-models.json"
git -C "$T/jr" add -A && git -C "$T/jr" -c user.email=t@t -c user.name=t commit -qm map || fail "jr git 2"
PIN=$(git -C "$T/jr" rev-parse HEAD)
snapshot() { (cd "$STORED" && find . -type f -exec sha256sum {} + | sort); }
BEFORE=$(snapshot)
fresh() { rm -rf "$S/followup/panel-test-e1daa0ab7c06" "$T/anchor-live" "$T/calls" "$T/aws-expired" "$T/out" "$S/REFUSED"; find "$STORED" -name 'NOT-CACHED-*' -delete; echo 0.50 > "$T/load"; }
# A stand-in for the pinned kiro-cli 3.7.0 (the judge calls go to the stub bench.js; the plan asks it only for its version).
printf '#!/bin/sh\necho "kiro-cli 3.7.0"\n' > "$T/kiro-cli"; chmod +x "$T/kiro-cli"
KIRO_SHA=$(sha256sum "$T/kiro-cli" | cut -d' ' -f1)
envs() { echo PATH="$T/bin:$PATH" KONDUCTOR_WS="$T/ws" S="$S" JP_SHEET="$T/sheet" JP_LOCK="$T/jp.lock" OWN_LOCK="$T/own.lock" JP_JR="$T/jr" JP_PIN="$PIN" R="$REPO" BENCH_JS="$T/bench.js" GIT_CHECK=0 LOADAVG="$T/load" HEAVY_LOCK="$T/heavy.lock" REFS_REFUSED_FILE="$S/REFUSED" WAIT_MAX=0 WAIT_STEP=1 JP_KIRO_BIN="$T/kiro-cli" JP_KIRO_SHA="$KIRO_SHA" JP_AUTH_DB="$T/no-auth.sqlite3"; }
run() { env $(envs) bash "$SUT" "$@" > "$T/out" 2>&1; }
paid() { awk '/plan=false/ { n++ } END { print n + 0 }' "$T/calls" 2> /dev/null || echo 0; }

# 1. --plan: the calls, the worst case, the cap and the fit; nothing written, no paid call
fresh; run --plan || fail "--plan exit"
for s in 'calls: 6 live' 'worst case USD 0.24, counting each stored third judge' 'USD 0.18 with every stored call cached' 'cap USD 2 (USD 5 at most, never raised)' 'glm-5: amazon-bedrock/zai.glm-5: ok in us-east-1' 'fit: all items fit under USD 2, even if every stored call missed' 'glm-5 0.04; minimax-m2.5 0.02; gpt-5.6-luna 0.02; deepseek-3.2 0.03; qwen3-coder-next 0.03' 'Do not open the folder panel-test-e1daa0ab7c06/runs until the 30-cell blind sheet is rated: its folder names carry arm names.' 'beside the queue: yes' 'check: AWS profile default: ok' 'families glm, minimax' 'cached third judge gpt-5.6-luna' 'hashes to e1daa0ab7c06: ok'; do grep -qF "$s" "$T/out" || fail "--plan lacks '$s'"; done
[ ! -e "$S/followup/panel-test-e1daa0ab7c06" ] && [ "$(paid)" = 0 ] || fail "--plan wrote or paid"
grep -q "output folder $S/followup/panel-test-e1daa0ab7c06\$" "$T/out" || fail "the first test's folder"
ok
# 2. --plan with a large charge already seen: only the items that fit are kept, the rest are named as dropped
fresh; mkdir -p "$OUT/X/t/a/r1/judge/quality-pack"; date -u +%Y-%m-%dT%H:%M:%S.000Z > "$S/followup/panel-test-e1daa0ab7c06/started-at"
echo '{"at":"2099-01-01T00:00:00.000Z","kind":"judge","unit":"usd","judge":"glm-5","usd":0.9,"cached":false}' > "$OUT/X/t/a/r1/judge/quality-pack/credit-ledger.jsonl"
run --plan || fail "--plan 2 exit"
grep -qF 'fit: NOT all; dropped: item-03(cap)' "$T/out" || fail "no dropped items: $(grep fit: "$T/out")"
# the totals count every item, the dropped one too: 3 items at 0.9 + 0.02 + 0.02 = 2.82 (2.76 with the stored calls cached)
grep -qF 'calls: 6 live (one per candidate per item); worst case USD 2.82, ' "$T/out" && grep -qF '(USD 2.76 with every stored call cached' "$T/out" || fail "totals: $(grep calls: "$T/out")"
ok
# 3. the paid path: each item judged with the two candidates and luna, clean env, nice 19, load gate; the table; stored copy unchanged
fresh; AWS_PROFILE=stale run --foreground || fail "paid exit: $(tail -3 "$T/out")"
[ "$(paid)" = 3 ] || fail "paid calls: $(paid)"
grep 'plan=false' "$T/calls" | grep -v -q 'judges=glm-5,minimax-m2.5,gpt-5.6-luna budget=[0-9.]* nice=19 load=4 pause=set aws= args=' && fail "paid call args: $(grep plan=false "$T/calls")"
grep -q 'plan=false' "$T/calls" || fail "no paid call"
[ "$(ls "$OUT"/A/*/*/*.judged | wc -l)" = 3 ] || fail "judged marks"
[ ! -e "$OUT/A/t1/vanilla/r1/judge/raw" ] && [ -e "$OUT/A/t1/vanilla/r1/judge/cache/abc.json" ] || fail "copy kept raw or lost the cache"
grep -q '| glm-5 | glm | candidate | 6 | 50% | 100% |' "$S/followup/panel-test-e1daa0ab7c06/table.md" || fail "table: $(cat "$S/followup/panel-test-e1daa0ab7c06/table.md")"
grep -q 'counted USD 0.18 of 2 (real 0.06)' "$T/out" || fail "counted line (minimax's 0 counts at its worst case)"
grep -q 'item-01: judge (counted USD 0 of 2, worst case 0.08; cached third judge gpt-5.6-luna)' "$T/out" || fail "the item worst case leaves out the third judge"
grep -qx 'Do not open the folder panel-test-e1daa0ab7c06/runs until the 30-cell blind sheet is rated: its folder names carry arm names.' "$S/followup/panel-test-e1daa0ab7c06/table.md" || fail "the table lacks the folder warning"
[ "$(snapshot)" = "$BEFORE" ] || fail "the stored copy changed"
grep -q -E 'vanilla|konductor-adaptive' "$S/followup/panel-test-e1daa0ab7c06/run.log" && fail "the log names a run or an arm"
# a rerun resumes with no paid call
: > "$T/calls"; run --foreground || fail "rerun exit"; [ "$(paid)" = 0 ] || fail "rerun paid"
ok
# 3b. a stored third judge whose cache missed at run time (asked live) counts at its worst case, so the cap still holds
fresh; touch "$T/anchor-live"; run --foreground || fail "anchor-live exit: $(tail -2 "$T/out")"
grep -q 'counted USD 0.24 of 2 (real 0.06)' "$T/out" || fail "a live third judge is not counted at its worst case: $(grep counted "$T/out" | tail -1)"
rm -f "$T/anchor-live"
ok
# 4. the cap: an item whose worst case does not fit the counted spend does not start, and the step ends partial (exit 4):
#    the table says PARTIAL with the items not run, from the items judged (none here)
fresh; mkdir -p "$OUT/X/t/a/r1/judge/quality-pack"; date -u +%Y-%m-%dT%H:%M:%S.000Z > "$S/followup/panel-test-e1daa0ab7c06/started-at"
echo '{"at":"2099-01-01T00:00:00.000Z","kind":"judge","unit":"usd","judge":"glm-5","usd":1.95,"cached":false}' > "$OUT/X/t/a/r1/judge/quality-pack/credit-ledger.jsonl"
run --foreground; rc=$?
[ "$rc" = 4 ] && grep -q 'CAP STOP: cap: USD 1.95 counted of 2' "$T/out" && [ "$(paid)" = 0 ] || fail "cap stop: rc $rc"
head -n 1 "$S/followup/panel-test-e1daa0ab7c06/table.md" | grep -q '^PARTIAL: 0 of 3 items; not run: item-01, item-02, item-03 (cap: ' || fail "table first line: $(head -n 1 "$S/followup/panel-test-e1daa0ab7c06/table.md")"
grep -q 'PARTIAL: panel test: 0 of 3 items judged, counted USD 1.95 of 2; not run: item-01, item-02, item-03' "$T/out" || fail "no PARTIAL line"
ok
# 4b. bench judge's own budget stop (exit 3 with its usd guard line) on item-02 is a cap stop too: item-01 is in the table,
#     item-02 is not (its records are cut), the step ends partial; a stopped caller (exit 3 without that line) is a real error
fresh; touch "$STORED/A/t1/konductor-adaptive/r1/BUDGET-STOP"; run --foreground; rc=$?
rm -f "$STORED/A/t1/konductor-adaptive/r1/BUDGET-STOP"
[ "$rc" = 4 ] && [ "$(paid)" = 2 ] || fail "budget stop: rc $rc, $(paid) paid"
head -n 1 "$S/followup/panel-test-e1daa0ab7c06/table.md" | grep -q '^PARTIAL: 1 of 3 items; not run: item-02, item-03 (bench judge reached its --budget-usd' || fail "budget table: $(head -n 1 "$S/followup/panel-test-e1daa0ab7c06/table.md")"
grep -q '| glm-5 | glm | candidate | 2 | ' "$S/followup/panel-test-e1daa0ab7c06/table.md" || fail "the table does not hold item-01 alone: $(grep glm-5 "$S/followup/panel-test-e1daa0ab7c06/table.md")"
# (the item's log already holds a guard line from an earlier run: only this run's part of the log is read)
fresh; touch "$STORED/A/t1/konductor-adaptive/r1/CALLER-STOP"
mkdir -p "$OUT/A/t1/konductor-adaptive"; echo 'usd guard: HARD STOP, this command spent past 100% of --budget-usd (an earlier run)' > "$OUT/A/t1/konductor-adaptive/r1.judge-quality.log"
run --foreground; rc=$?
rm -f "$STORED/A/t1/konductor-adaptive/r1/CALLER-STOP"; BEFORE=$(snapshot)
[ "$rc" = 1 ] && grep -q 'STOP: item-02: judge exit 3' "$T/out" || fail "a stopped caller is not a real error: rc $rc"
ok
# 5. an expired AWS profile stops before the first call; so does a refused read
fresh; touch "$T/aws-expired"; run --foreground && fail "expired AWS ran"
grep -q 'STOP: AWS profile default is missing or expired' "$T/out" && [ ! -s "$T/calls" ] || fail "AWS stop"
fresh; touch "$S/REFUSED"; run && fail "refused read started"; grep -q 'STOP: .*REFUSED exists' "$T/out" && [ ! -s "$T/calls" ] || fail "REFUSED stop"
ok
# 6. an item whose stored luna call is not cached takes the next stored judge whose call is; with none cached (not the stored
# prompt) it stops before its call; a judging checkout off the pin stops before any call
fresh; touch "$STORED/A/t1/konductor-adaptive/r1/NOT-CACHED-gpt-5.6-luna"; run --foreground || fail "luna fallback exit: $(tail -2 "$T/out")"
grep 'plan=false' "$T/calls" | grep -q 'judges=glm-5,minimax-m2.5,deepseek-3.2 ' || fail "no deepseek anchor: $(grep plan=false "$T/calls")"
grep -q 'item-02: judge (.*cached third judge deepseek-3.2)' "$T/out" || fail "anchor not logged"
fresh; for j in gpt-5.6-luna deepseek-3.2 qwen3-coder-next; do touch "$STORED/A/t1/konductor-adaptive/r1/NOT-CACHED-$j"; done
run --foreground && fail "an uncached bundle ran"
grep -q "STOP: item-02: no stored judge's call is cached" "$T/out" && [ "$(paid)" = 1 ] || fail "bundle stop ($(paid) paid)"
fresh; env $(envs | sed "s/JP_PIN=$PIN/JP_PIN=0000000000000000000000000000000000000000/") bash "$SUT" --foreground > "$T/out" 2>&1 && fail "off-pin ran"
grep -q 'is not at the pin 000000000' "$T/out" && [ "$(paid)" = 0 ] || fail "pin stop"
find "$STORED" -name 'NOT-CACHED-*' -delete; BEFORE=$(snapshot)
ok
# 7. a detached start reaches the load wait (load 5), holds its lock, and makes no call
fresh; echo 5.00 > "$T/load"; env $(envs | sed 's/WAIT_MAX=0/WAIT_MAX=600/') bash "$SUT" > "$T/out" 2>&1 || fail "detached start exit"
grep -q 'judge panel test started (pid' "$T/out" || fail "no start line"
for _ in $(seq 1 50); do grep -q 'waiting: load 5.00 is 4 or more' "$S/followup/panel-test-e1daa0ab7c06/run.log" 2> /dev/null && break; sleep 0.2; done
grep -q 'waiting: load 5.00 is 4 or more' "$S/followup/panel-test-e1daa0ab7c06/run.log" || fail "no load wait in the log"
flock -n "$T/jp.lock" true && fail "the detached start does not hold its lock"
[ "$(paid)" = 0 ] || fail "paid while waiting"
env $(envs) bash "$SUT" > "$T/out2" 2>&1 && fail "a second start ran"; grep -q 'REFUSED: another panel test holds' "$T/out2" || fail "second start not refused"
pkill -f "$SUT --pack"; sleep 0.5
ok
# 8. a test override without a test lock is refused; a bad argument exits 64
fresh; S="$S" KONDUCTOR_WS="$T/ws" bash "$SUT" --plan > "$T/out" 2>&1; [ $? = 2 ] && grep -q 'refusing: S is set' "$T/out" || fail "D-332"
run --cap 6; [ $? = 64 ] || fail "bad argument"
run --bogus; [ $? = 64 ] || fail "unknown argument"
ok
# 9. --judges and --cap: another judge list has its own folder, its families and each candidate's Bedrock access in the plan;
#    its paid path judges with those candidates under the lowered cap and leaves the first test's folder alone
D2=$S/followup/panel-test-e1daa0ab7c06-kimi-k2.5+mistral-large-3
fresh; rm -rf "$D2"; run --judges kimi-k2.5,mistral-large-3 --cap 1 --plan || fail "--judges plan exit"
for s in 'families kimi, mistral' "output folder $D2" 'kimi-k2.5: amazon-bedrock/moonshotai.kimi-k2.5: ok in us-east-1' 'mistral-large-3: amazon-bedrock/mistral.mistral-large-3-675b-instruct: ok in us-east-1' 'calls: 6 live' 'cap USD 1 (USD 5 at most' 'kimi-k2.5 0.04; mistral-large-3 0.025;'; do grep -qF "$s" "$T/out" || fail "--judges plan lacks '$s'"; done
grep -q '^check: judges' "$T/out" && fail "a good judge list is flagged"
[ ! -e "$D2" ] && [ "$(paid)" = 0 ] || fail "--judges plan wrote or paid"
touch "$T/no-bedrock"; run --judges kimi-k2.5,mistral-large-3 --plan || fail "no-bedrock plan exit"
grep -qF 'kimi-k2.5: amazon-bedrock/moonshotai.kimi-k2.5: NOT seen in us-east-1' "$T/out" || fail "no access not said"
rm -f "$T/no-bedrock"
run --judges kimi-k2.5,mistral-large-3 --cap 1 --foreground || fail "--judges paid exit: $(tail -3 "$T/out")"
[ "$(grep -c 'plan=false judges=kimi-k2.5,mistral-large-3,gpt-5.6-luna ' "$T/calls")" = 3 ] || fail "--judges paid calls: $(grep plan=false "$T/calls")"
grep -q '| kimi-k2.5 | kimi | candidate | 6 |' "$D2/table.md" || fail "--judges table: $(cat "$D2/table.md")"
grep -q 'counted USD 0.195 of 1 ' "$T/out" || fail "--judges counted line: $(grep counted "$T/out" | tail -1)"
[ ! -e "$S/followup/panel-test-e1daa0ab7c06" ] || fail "the first test's folder was written"
rm -rf "$D2"
ok
# 10. the cap may be lowered, never raised; a Claude judge, two of one family or an unknown model are refused (exit 64), and the
#     plan names why
fresh; for c in 6 5.01 0 -1 abc; do run --cap "$c" --plan; [ $? = 64 ] || fail "--cap $c not refused"; done
# a typed quote is data, not code: refused with the usage line (Fable, 2026-12-02)
run --cap "1'" --plan; [ $? = 64 ] && grep -q "^--cap 1': the cap is a number" "$T/out" || fail "--cap with a quote: $(head -3 "$T/out")"
run --cap "9');process.exit(0);('" --plan; [ $? = 64 ] || fail "a quoted --cap ran as code and passed the check"
run --cap 2 --plan || fail "--cap 2 refused"
run --cap 5 --plan || fail "--cap 5 refused"
for j in glm-5,claude-opus-5 glm-5,zai.glm-5 glm-5,nosuch-model; do
  run --judges "$j" --foreground; [ $? = 64 ] || fail "--judges $j not refused"
  run --judges "$j" --plan; grep -q '^check: judges: .*(a start would stop)' "$T/out" || fail "--judges $j plan: no check line"
done
[ "$(paid)" = 0 ] || fail "a refused judge list paid"
ok
# 11. a paid start moves a clean judging checkout behind the pin to it by fast-forward; a dirty one is left and stops
fresh; rm -rf "$T/jr2"; git clone -q "$T/jr" "$T/jr2" && git -C "$T/jr2" checkout -q --detach HEAD~1 || fail "jr2"
echo 5.00 > "$T/load"; env $(envs | sed "s|JP_JR=$T/jr |JP_JR=$T/jr2 |; s/WAIT_MAX=0/WAIT_MAX=600/") bash "$SUT" > "$T/out" 2>&1 || fail "ff start exit: $(cat "$T/out")"
[ "$(git -C "$T/jr2" rev-parse HEAD)" = "$PIN" ] && grep -q "judging checkout $T/jr2 moved to ${PIN:0:9} by fast-forward" "$T/out" || fail "no fast-forward"
pkill -f "$SUT --pack"; sleep 0.5
fresh; git -C "$T/jr2" checkout -q --detach HEAD~1 && echo x > "$T/jr2/dirty"
env $(envs | sed "s|JP_JR=$T/jr |JP_JR=$T/jr2 |") bash "$SUT" > "$T/out" 2>&1 && fail "a dirty checkout started"
[ "$(git -C "$T/jr2" rev-parse HEAD)" != "$PIN" ] && grep -q 'is not at the pin' "$T/out" && [ "$(paid)" = 0 ] || fail "dirty checkout moved or ran"
ok
# 12. three candidates, one of them of luna's family (gpt-6-luna, test 2b): luna is not the cached third judge, deepseek is
#     (qwen where deepseek's call is not cached); the cache check counts one cached call of four; the prices are the measured lines
fresh; touch "$STORED/A/t1/konductor-adaptive/r1/NOT-CACHED-deepseek-3.2"
run --judges gpt-6-luna,mistral-large-3,kimi-k2.5 --plan || fail "2b plan exit"
for s in 'families gpt, mistral, kimi' 'calls: 9 live' 'gpt-6-luna 0.0066; mistral-large-3 0.025; kimi-k2.5 0.04;' 'item-01: small prompt' 'cached third judge deepseek-3.2' 'cached third judge qwen3-coder-next' 'worst case USD 0.3048, ' '(USD 0.2148 with every stored call cached'; do grep -qF "$s" "$T/out" || fail "2b plan lacks '$s'"; done
grep -q 'judges=gpt-6-luna,mistral-large-3,kimi-k2.5,gpt-5.6-luna' "$T/calls" && fail "luna was asked as the third judge beside gpt-6-luna"
run --judges gpt-6-luna,mistral-large-3,kimi-k2.5 --foreground || fail "2b paid exit: $(tail -3 "$T/out")"
[ "$(grep -c 'plan=false judges=gpt-6-luna,mistral-large-3,kimi-k2.5,deepseek-3.2 ' "$T/calls")" = 2 ] && [ "$(grep -c 'plan=false judges=gpt-6-luna,mistral-large-3,kimi-k2.5,qwen3-coder-next ' "$T/calls")" = 1 ] || fail "2b paid calls: $(grep plan=false "$T/calls")"
rm -rf "$S/followup/panel-test-e1daa0ab7c06-gpt-6-luna+mistral-large-3+kimi-k2.5"
ok
# 13. --pack quality-strict (the stricter pass wording, 2026-12-02): its own judging checkout and folder, three candidates and no
#     stored third judge (no cache fits new wording, so every call is live), refused until the pack's log says Fable's AGREE
#     FREEZE; then every item judged on the new pack, the table reads the candidates on it and adds the 0.4 bar line; fewer than
#     three candidates or an unknown pack exit 64
STRICT=$(cd "$REPO/bench" && node -p "require('./judge/pack/load.js').loadPack('quality-strict').revision") || fail "strict rev"
echo "$STRICT" > "$T/strict-rev"
D3=$S/followup/panel-test-$STRICT-gpt-5.6-luna+deepseek-3.2+qwen3-coder-next
mkdir -p "$T/jr3/bench/judge/pack" "$T/jr3/bench/packs/konductor/suites" "$T/jr3/bench/plugins/opencode"
cat > "$T/jr3/bench/judge/pack/load.js" <<EOF
const fs = require('fs');
module.exports = { loadPack: (n) => ({ revision: n === 'quality-strict' ? '$STRICT' : '7a4704facfda' }),
  packRevisions: () => [fs.existsSync('$T/frozen') ? { revision: '$STRICT', frozen: { by: 'Fable, AGREE FREEZE' } } : { revision: '$STRICT', freeze: { state: "awaiting Fable's AGREE FREEZE" } }] };
EOF
echo '{ "extraTasks": [] }' > "$T/jr3/bench/packs/konductor/suites/pack.json"
echo "module.exports = { OPENCODE_MODELS: { 'gpt-5.6-luna': { bedrockId: 'openai.gpt-5.6-luna' }, 'deepseek-3.2': { bedrockId: 'deepseek.v3.2' }, 'qwen3-coder-next': { bedrockId: 'qwen.qwen3-coder-next' } } };" > "$T/jr3/bench/plugins/opencode/judge.js"
git -C "$T/jr3" init -q && git -C "$T/jr3" add -A && git -C "$T/jr3" -c user.email=t@t -c user.name=t commit -qm jr3 || fail "jr3 git"
PIN3=$(git -C "$T/jr3" rev-parse HEAD)
srun() { env $(envs | sed "s|JP_JR=$T/jr |JP_JR=$T/jr3 |; s/JP_PIN=$PIN/JP_PIN=$PIN3/") bash "$SUT" --pack quality-strict "$@" > "$T/out" 2>&1; }
fresh; rm -rf "$D3" "$T/frozen"; touch "$T/anchor-live"
srun --plan || fail "strict plan exit"
for s in 'families gpt, deepseek, qwen' "output folder $D3" 'calls: 9 live' 'no third judge: three candidates, every call live' 'worst case USD 0.24' "check: freeze: pack quality-strict $STRICT is not frozen yet" "hashes to $STRICT: ok" 'gpt-5.6-luna: amazon-bedrock/openai.gpt-5.6-luna: ok in us-east-1'; do grep -qF "$s" "$T/out" || fail "strict plan lacks '$s'"; done
grep -q 'cached third judge\|stored third judge.s call\|; gpt-5.6-luna 0.02; deepseek-3.2 0.03; qwen3-coder-next 0.03; gpt-5.6-luna' "$T/out" && fail "the strict plan names a stored third judge"
[ ! -e "$D3" ] && [ "$(paid)" = 0 ] || fail "strict plan wrote or paid"
srun --foreground && fail "an unfrozen strict pack ran"
grep -q "STOP: pack quality-strict $STRICT is not frozen yet" "$T/out" && [ "$(paid)" = 0 ] || fail "freeze gate: $(tail -2 "$T/out")"
touch "$T/frozen"; srun --foreground || fail "strict paid exit: $(tail -3 "$T/out")"
[ "$(grep -c 'plan=false judges=gpt-5.6-luna,deepseek-3.2,qwen3-coder-next budget=' "$T/calls")" = 3 ] || fail "strict paid calls: $(grep plan=false "$T/calls")"
grep -q "candidates judged on pack $STRICT" "$D3/table.md" && grep -q '| deepseek-3.2 | deepseek | candidate | 6 |' "$D3/table.md" && grep -q '^bar (kappa vs Fable 0.4 or more; Fable is a Claude-family rater' "$D3/table.md" || fail "strict table: $(cat "$D3/table.md")"
grep -q 'counted USD 0.24 of 2 ' "$T/out" || fail "strict counted: $(grep counted "$T/out" | tail -1)"
[ ! -e "$S/followup/panel-test-e1daa0ab7c06" ] && [ "$(snapshot)" = "$BEFORE" ] || fail "the strict rescore wrote outside its folder"
srun --judges kimi-k2.5,mistral-large-3 --foreground; [ $? = 64 ] || fail "two candidates on the strict pack were not refused"
run --pack nosuch --plan; [ $? = 64 ] || fail "an unknown pack was not refused"
rm -rf "$D3" "$T/anchor-live" "$T/frozen"
ok
# 14. Amazon Ergo calibration (owner approved 2026-12-04: USD 5, --aws-profile default): the plan prices Ergo from its own measured
#     line and reads its access through its inference profile in us-west-2; the judge calls name --aws-profile default; a cap that
#     fits fewer items ends partial; a judge with no cost line of its own is refused (never priced from another model's line)
fresh; run --judges amazon-ergo --cap 5 --plan || fail "ergo plan exit"
for s in 'families ergo' 'cap USD 5 (USD 5 at most' 'amazon-ergo 0.18;' 'amazon-ergo: amazon-bedrock/global.amazon.ergo-1.0: inference profile ACTIVE in us-west-2' 'cached third judges gpt-5.6-luna, deepseek-3.2' 'panel: amazon-ergo,gpt-5.6-luna,deepseek-3.2: 3 families (ergo, gpt, deepseek); SR-24 needs at least 3: ok' 'fit: all items'; do grep -qF "$s" "$T/out" || fail "ergo plan lacks '$s'"; done
[ "$(paid)" = 0 ] || fail "ergo plan paid"
# the access check reads an inference profile with get-inference-profile (by id, then by ARN), then list-inference-profiles, and says what
# aws said when none finds it; a foundation-model lookup is never used for it
touch "$T/only-arn"; run --judges amazon-ergo --probe --plan || fail "ergo plan only-arn exit"
grep -qF 'amazon-ergo: amazon-bedrock/global.amazon.ergo-1.0: inference profile ACTIVE in us-west-2' "$T/out" || fail "profile not found by its ARN: $(grep 'amazon-ergo:' "$T/out")"
rm -f "$T/only-arn"; touch "$T/only-list"; run --judges amazon-ergo --probe --plan || fail "ergo plan only-list exit"
grep -qF 'amazon-ergo: amazon-bedrock/global.amazon.ergo-1.0: inference profile ACTIVE in us-west-2' "$T/out" || fail "profile not found by list: $(grep 'amazon-ergo:' "$T/out")"
rm -f "$T/only-list"; touch "$T/no-bedrock"; run --judges amazon-ergo --probe --plan || fail "ergo plan no-bedrock exit"
grep -qF 'amazon-ergo: amazon-bedrock/global.amazon.ergo-1.0: NOT seen in us-west-2 (AccessDeniedException' "$T/out" || fail "missing profile not said with aws's error: $(grep 'amazon-ergo:' "$T/out")"
rm -f "$T/no-bedrock"
ED=$S/followup/panel-test-e1daa0ab7c06-amazon-ergo
ergo_calls() { [ "$(grep -c 'plan=false judges=amazon-ergo,gpt-5.6-luna,deepseek-3.2 ' "$T/calls")" = "$1" ] || fail "ergo paid calls (want $1): $(grep plan=false "$T/calls")"; }
# 14b. a start with no probe is refused: Ergo's price is an assumption until a probe has read its tokens
fresh; rm -rf "$ED" "$T/tok"; run --judges amazon-ergo --cap 5 --foreground; rc=$?
[ "$rc" = 1 ] && grep -q '^REFUSED: amazon-ergo: run the probe first' "$T/out" && [ "$(paid)" = 0 ] || fail "no probe not refused: rc $rc"
# 14c. the probe: one item under USD 0.2 (--cap above it is refused), its plan names it
run --judges amazon-ergo --probe --cap 0.3 --plan; [ $? = 64 ] || fail "a probe cap above 0.25 not refused"
run --judges amazon-ergo --probe --plan || fail "probe plan exit"
for s in 'probe: 1 of 3 items' 'cap USD 0.25 ' 'calls: 1 live' 'item-01: small prompt' 'cached third judges gpt-5.6-luna, deepseek-3.2' '3 families (ergo, gpt, deepseek); SR-24 needs at least 3: ok'; do grep -qF "$s" "$T/out" || fail "probe plan lacks '$s': $(grep -E 'calls:|probe' "$T/out")"; done
[ "$(paid)" = 0 ] && [ ! -e "$ED" ] || fail "probe plan paid or wrote"
# the second stored judge: with deepseek's call not cached the pair is luna and qwen; with only luna cached the plan stops (a panel of
# two families is never accepted, and --allow-small-panel is never passed)
touch "$STORED/A/t1/vanilla/r1/NOT-CACHED-deepseek-3.2"
run --judges amazon-ergo --probe --plan || fail "probe plan 2 exit"
grep -qF 'item-01: small prompt (40 KB), worst case USD 0.23, cached third judges gpt-5.6-luna, qwen3-coder-next' "$T/out" || fail "no luna and qwen pair: $(grep item-01 "$T/out")"
touch "$STORED/A/t1/vanilla/r1/NOT-CACHED-qwen3-coder-next"
run --judges amazon-ergo --probe --plan || fail "probe plan 3 exit"
grep -qF "item-01: STOP (no stored judge's call is cached" "$T/out" || fail "one cached stored judge did not stop: $(grep item-01 "$T/out")"
grep -q 'allow-small-panel' "$T/calls" 2> /dev/null && fail "--allow-small-panel was passed"
find "$STORED" -name 'NOT-CACHED-*' -delete
# 14d. the probe, paid: one call, USD 0 from opencode but 20000 in / 3000 out tokens, priced at 3/12 per 1M = USD 0.096
echo '{"usd":0,"tokens":{"input":20000,"output":3000}}' > "$T/tok"
run --judges amazon-ergo --probe --foreground || fail "probe exit: $(tail -3 "$T/out")"
ergo_calls 1
grep -q 'counted USD 0.096 of 0.25 ' "$T/out" || fail "probe counted: $(grep counted "$T/out" | tail -1)"
grep -qF 'measured.txt line to add: amazon-ergo judge-usd small' "$T/out" && grep -q 'tokens in 20000 out 3000' "$T/out" || fail "the probe does not print its tokens line: $(tail -5 "$T/out")"
[ -e "$ED/probe-ok" ] && [ -e "$ED/runs/A/t1/vanilla/r1.judged" ] && [ ! -e "$ED/runs/A/t1/konductor-adaptive/r1.judged" ] || fail "probe marks"
# 14e. the rest, after the probe: the other two items, the probe's item skipped, the probe's spend counted (0.096 each, 0.288)
run --judges amazon-ergo --cap 5 --foreground || fail "rest exit: $(tail -3 "$T/out")"
ergo_calls 3
[ "$(grep -c 'plan=false .* --aws-profile default ' "$T/calls")" = 3 ] || fail "the judge calls do not name --aws-profile default"
grep -q 'counted USD 0.288 of 5 ' "$T/out" || fail "rest counted: $(grep counted "$T/out" | tail -1)"
grep -q 'item-01: done before, skipped' "$T/out" || fail "the probe item was judged again"
# 14f. a probe call over a ceiling stops the step and gives no probe-ok: over 26k in, over 8k out, a real cost over USD 0.18,
#      no tokens at all (unpriced); a rest start after it is refused
for t in '{"usd":0,"tokens":{"input":27000,"output":100}}:over the ceiling 26000' '{"usd":0,"tokens":{"input":100,"output":8100}}:over the ceiling 8000' '{"usd":0.19,"tokens":{"input":100,"output":100}}:cost USD 0.19' '{"usd":0,"tokens":null}:no tokens recorded' '{"usd":0,"tokens":null,"ok":false}:a live call failed'; do
  fresh; rm -rf "$ED"; echo "${t%:*}" > "$T/tok"
  run --judges amazon-ergo --probe --foreground; rc=$?
  { [ "$rc" != 0 ] && grep -q "${t##*:}" "$T/out" && [ ! -e "$ED/probe-ok" ]; } || fail "ceiling '${t##*:}': rc $rc: $(tail -3 "$T/out")"
  run --judges amazon-ergo --cap 5 --foreground; [ $? = 1 ] && [ "$(paid)" = 1 ] || fail "a rest start after a failed probe ran"
  [ ! -e "$ED/runs/A/t1/vanilla/r1.judged" ] || fail "a stopped probe item was marked judged"
done
# 14f2. the probe of 2026-12-04 16:21: Ergo's call failed (Bedrock: model identifier invalid), the item was marked judged and the probe
#       could never run again. A mark left by such a run is not trusted before the probe is done: the probe judges the item again.
fresh; rm -rf "$ED"; mkdir -p "$ED/runs/A/t1/vanilla"; touch "$ED/runs/A/t1/vanilla/r1.judged"
echo '{"usd":0,"tokens":{"input":20000,"output":3000}}' > "$T/tok"
run --judges amazon-ergo --probe --plan || fail "plan over a stale mark exit"
grep -q 'item-01: .*, done$' "$T/out" && fail "the plan calls a stale-marked probe item done"
run --judges amazon-ergo --probe --foreground || fail "probe over a stale mark exit: $(tail -3 "$T/out")"
ergo_calls 1
[ -e "$ED/probe-ok" ] || fail "no probe-ok after judging over a stale mark"
# 14g. the cap: with the probe done, an item whose worst case (0.18 + 0.02) does not fit the counted spend does not start
fresh; rm -rf "$ED"; mkdir -p "$ED"; touch "$ED/probe-ok"; echo '{"usd":0,"tokens":{"input":20000,"output":3000}}' > "$T/tok"
run --judges amazon-ergo --cap 0.25 --foreground; rc=$?
[ "$rc" = 4 ] && grep -q 'CAP STOP' "$T/out" && [ "$(paid)" = 1 ] || fail "ergo cap stop: rc $rc paid $(paid)"
grep -q 'PARTIAL' "$ED/table.md" || fail "the partial table is not marked"
rm -rf "$ED" "$T/tok"
fresh; run --judges grok-4 --cap 5 --plan || fail "grok plan exit"
grep -qF 'check: grok-4: no cost line of its own in measured.txt (a start would stop)' "$T/out" || fail "no unknown-cost check: $(grep -i 'grok' "$T/out")"
run --judges grok-4 --cap 5 --foreground; rc=$?
[ "$rc" = 1 ] && grep -q '^REFUSED: grok-4: no cost line of its own' "$T/out" && [ "$(paid)" = 0 ] || fail "unknown cost not refused: rc $rc"
ok
# 15. Ergo on kiro-cli (owner, 2026-12-04: the Bedrock route is parked): the same panel test through --judge-backend kiro. The judge is
#     the pinned kiro-cli (its sha256 checked), spend is credits from each call's own report (an unknown cost counts at 15), and no
#     AWS is needed. The two third-family judges are the stored panel's replies (owner): copied into the run copy's cache under the
#     kiro key and served from it, never called; a stored reply that does not match (judge id, prompt, view) stops the item. Every
#     candidate call is priced at 15 credits in the plan. The folder is its own (suffix -kiro).
ED2=$S/followup/panel-test-e1daa0ab7c06-amazon-ergo-kiro
kiro() { run --judge-backend kiro "$@"; }
ergo_k() { [ "$(grep -c 'plan=false judges=amazon-ergo,gpt-5.6-luna,deepseek-3.2 ' "$T/calls")" = "$1" ] || fail "kiro ergo paid calls (want $1): $(grep plan=false "$T/calls")"; }
fresh; rm -rf "$ED2" "$T/cred"
kiro --judges amazon-ergo --probe --plan || fail "kiro probe plan exit"
for s in 'backend: kiro-cli, spend in credits' 'kiro-cli 3.7.0' 'sha256 ok' 'families ergo' 'two stored judges from the stored panel' 'probe: 1 of 3 items, cap 15 credits' 'amazon-ergo 15;' 'item-01: small prompt (40 KB), worst case 15 credits, cached third judges gpt-5.6-luna, deepseek-3.2 (stored replies, 0 credits)' 'panel: amazon-ergo,gpt-5.6-luna,deepseek-3.2: 3 families (ergo, gpt, deepseek); SR-24 needs at least 3: ok' 'calls: 1 live' 'worst case 15 credits' 'amazon-ergo in the kiro-cli model list: not checked'; do grep -qF "$s" "$T/out" || fail "kiro probe plan lacks '$s': $(head -30 "$T/out")"; done
grep -qi 'bedrock\|AWS profile' "$T/out" && fail "the kiro plan mentions AWS: $(grep -i 'bedrock\|aws' "$T/out")"
[ "$(paid)" = 0 ] && [ ! -e "$ED2" ] || fail "kiro probe plan paid or wrote"
[ -z "$(find "$STORED" -name '*.json' -newer "$T/load" -path '*judge/cache*')" ] || fail "the plan wrote into the stored cache"
# a stored reply that would not hit (here: the stored deepseek reply of item-01 is missing) stops that item in the plan
mv "$STORED/A/t1/vanilla/r1/judge/cache/def.json" "$T/def.json.saved"
kiro --judges amazon-ergo --probe --plan || fail "kiro probe plan 2 exit"
grep -qF "item-01: STOP (no stored judge's call is cached" "$T/out" || fail "a missing stored reply did not stop the item: $(grep item-01 "$T/out")"
mv "$T/def.json.saved" "$STORED/A/t1/vanilla/r1/judge/cache/def.json"
# the full plan: 3 sheet items are 3 calls, 45 credits worst (the real sheet: 24 items, 360); the cap is required, at most 400
kiro --judges amazon-ergo --cap 360 --plan || fail "kiro full plan exit"
for s in 'calls: 3 live' 'worst case 45 credits' 'cap 360 credits (400 credits at most' 'fit: all items fit under 360 credits'; do grep -qF "$s" "$T/out" || fail "kiro full plan lacks '$s': $(grep -E 'calls:|fit:' "$T/out")"; done
kiro --judges amazon-ergo --foreground; [ $? = 64 ] && grep -q 'needs --cap' "$T/out" || fail "a kiro start with no --cap not refused: $(head -2 "$T/out")"
kiro --judges amazon-ergo --cap 401 --foreground; [ $? = 64 ] || fail "--cap 401 credits not refused"
# the pinned binary: its sha256 must match; a mismatch refuses before any call
env $(envs) JP_KIRO_SHA=0000 bash "$SUT" --judge-backend kiro --judges amazon-ergo --probe --foreground > "$T/out" 2>&1; rc=$?
[ "$rc" = 1 ] && grep -q '^REFUSED: .*kiro-cli.*sha256' "$T/out" && [ "$(paid)" = 0 ] || fail "a wrong kiro sha256 was not refused: rc $rc: $(head -2 "$T/out")"
# the probe: one call, Ergo reports 6 credits; luna and deepseek are served from the seeded cache (0 credits)
echo '{"credits":6}' > "$T/cred"
kiro --judges amazon-ergo --probe --foreground || fail "kiro probe exit: $(tail -3 "$T/out")"
ergo_k 1
grep -q -- '--judge-backend kiro --kiro-bin '"$T"'/kiro-cli .*--budget-credits 15$' "$T/calls" || fail "kiro judge args: $(grep plan=false "$T/calls")"
grep -q -- '--aws' "$T/calls" && fail "an AWS flag reached the kiro judge call"
grep -q 'counted 6 credits of 15 credits' "$T/out" || fail "kiro probe counted: $(grep counted "$T/out" | tail -1)"
[ "$(grep -l '"reusedFrom"' "$ED2"/runs/A/t1/vanilla/r1/judge/cache/*.json | wc -l)" = 2 ] || fail "the run copy does not hold the two stored replies"
grep -qF 'measured.txt line to add: amazon-ergo judge-credits small' "$T/out" || fail "no credits line to add: $(tail -4 "$T/out")"
[ -e "$ED2/probe-ok" ] || fail "no probe-ok"
# the rest: the other two items, the probe's item skipped (6 credits each, 18 in all)
kiro --judges amazon-ergo --cap 360 --foreground || fail "kiro rest exit: $(tail -3 "$T/out")"
ergo_k 3
grep -q 'counted 18 credits of 360 credits' "$T/out" || fail "kiro rest counted: $(grep counted "$T/out" | tail -1)"
# the table (Fable on cf1ad4eb1): item-01 runs (the probe) but is left out of Ergo's numbers and shown flagged; the result line
# records the system-prompt gap of the stored third judges
for s in 'left out of the numbers: item-01' 'with item-01 (flagged): amazon-ergo:' 'result note: system prompt: amazon-ergo on kiro-cli has none; the stored third judges were made with the opencode one-line judge system prompt'; do grep -qF "$s" "$ED2/table.md" || fail "the kiro table lacks '$s': $(cat "$ED2/table.md")"; done
# a call that reports no credits counts at 15, never 0
rm -rf "$ED2"; echo '{"credits":null}' > "$T/cred"; fresh
kiro --judges amazon-ergo --probe --foreground || fail "kiro unknown-cost probe exit: $(tail -3 "$T/out")"
grep -q 'counted 15 credits of 15 credits' "$T/out" || fail "an unknown cost not counted at 15: $(grep counted "$T/out" | tail -1)"
kiro --judges amazon-ergo --cap 360 --foreground || fail "kiro unknown-cost rest exit"
grep -q 'counted 45 credits of 360 credits' "$T/out" || fail "unknown costs not counted at 15 each: $(grep counted "$T/out" | tail -1)"
# a failed call, a call over 15 credits, and a stored judge asked live each stop the probe, with no probe-ok and no judged mark
for t in '{"credits":6,"ok":false}:a live call failed' '{"credits":15.5}:over the ceiling 15' '{"credits":6}:asked live'; do
  rm -rf "$ED2"; fresh; echo "${t%:*}" > "$T/cred"; case "$t" in *asked\ live) touch "$T/anchor-live" ;; esac
  kiro --judges amazon-ergo --probe --foreground; rc=$?
  { [ "$rc" != 0 ] && grep -q "${t##*:}" "$T/out" && [ ! -e "$ED2/probe-ok" ] && [ ! -e "$ED2/runs/A/t1/vanilla/r1.judged" ]; } || fail "kiro stop '${t##*:}': rc $rc: $(tail -3 "$T/out")"
done
# the rerun of 2026-12-05 14:12: item-02's Ergo call failed on 12-04 and passed on the rerun, but the guard read the old failed
# line (the ledger keeps it and started-at is the first start), so every rerun stopped. Only this item's own call is checked now;
# the old call still counts (6 + 6 failed + 6 + 6 = 24 credits).
rm -rf "$ED2"; fresh; echo '{"credits":6}' > "$T/cred"
kiro --judges amazon-ergo --probe --foreground || fail "kiro rerun probe exit: $(tail -3 "$T/out")"
echo '{"credits":6,"ok":false}' > "$T/cred"
kiro --judges amazon-ergo --cap 360 --foreground; [ $? != 0 ] && grep -q 'item-02: amazon-ergo: a live call failed' "$T/out" || fail "a failed item-02 call did not stop: $(tail -3 "$T/out")"
echo '{"credits":6}' > "$T/cred"; sleep 0.01
kiro --judges amazon-ergo --cap 360 --foreground || fail "a rerun stopped on an earlier failed call: $(tail -3 "$T/out")"
[ -e "$ED2/runs/A/t1/konductor-adaptive/r1.judged" ] || fail "the rerun did not mark the failed item judged"
grep -q 'counted 24 credits of 360 credits' "$T/out" || fail "the old failed call is not counted: $(grep counted "$T/out" | tail -1)"
# the cap: with the probe done, an item whose worst case (15) does not fit what is left does not start
rm -rf "$ED2"; fresh; mkdir -p "$ED2"; touch "$ED2/probe-ok"; echo '{"credits":6}' > "$T/cred"
kiro --judges amazon-ergo --cap 20 --foreground; rc=$?
[ "$rc" = 4 ] && grep -q 'CAP STOP' "$T/out" && [ "$(paid)" = 1 ] || fail "kiro cap stop: rc $rc paid $(paid)"
grep -q 'PARTIAL' "$ED2/table.md" || fail "the kiro partial table is not marked"
rm -rf "$ED2" "$T/cred"
ok
# 16. grok-4.7 on kiro-cli (owner, 2026-12-06, cap 120 credits): family grok, a cost line of its own (15 per call), no probe step
#     (the 15-credit guard stops the first call over it), the stored luna and deepseek replies as the other two families, and the
#     table's note names the candidate, not Ergo.
ED3=$S/followup/panel-test-e1daa0ab7c06-grok-4.7-kiro
grok_k() { [ "$(grep -c 'plan=false judges=grok-4.7,gpt-5.6-luna,deepseek-3.2 ' "$T/calls")" = "$1" ] || fail "kiro grok paid calls (want $1): $(grep plan=false "$T/calls")"; }
fresh; rm -rf "$ED3" "$T/cred"
kiro --judges grok-4.7 --cap 120 --plan || fail "kiro grok plan exit"
for s in 'families grok' 'grok-4.7 15;' 'panel: grok-4.7,gpt-5.6-luna,deepseek-3.2: 3 families (grok, gpt, deepseek); SR-24 needs at least 3: ok' 'calls: 3 live' 'worst case 45 credits' 'cap 120 credits'; do grep -qF "$s" "$T/out" || fail "kiro grok plan lacks '$s': $(head -30 "$T/out")"; done
grep -qF 'no cost line' "$T/out" && fail "grok-4.7 has no cost line: $(grep 'cost line' "$T/out")"
grep -qF 'run the probe first' "$T/out" && fail "grok-4.7 asks for a probe"
[ "$(paid)" = 0 ] && [ ! -e "$ED3" ] || fail "kiro grok plan paid or wrote"
echo '{"credits":6}' > "$T/cred"
kiro --judges grok-4.7 --cap 120 --foreground || fail "kiro grok run exit: $(tail -3 "$T/out")"
grok_k 3
grep -q 'counted 18 credits of 120 credits' "$T/out" || fail "kiro grok counted: $(grep counted "$T/out" | tail -1)"
grep -qF 'result note: system prompt: grok-4.7 on kiro-cli has none' "$ED3/table.md" || fail "the grok table note: $(grep -i note "$ED3/table.md")"
rm -rf "$ED3" "$T/cred"
ok
# 17. the two judge-pass modes (--refs for D-141, --plant-variants for D-407; formerly test-run-judge-pass-modes.sh). Free: only
#     --plan and the refusals run. No default panel (--judges and --cap are required); the caps (USD 0.5 for --refs, USD 0.1 for
#     --plant-variants); a plan prints each judge's calibrated-panel.json state with a WARNING on a failed judge and refuses a panel
#     of fewer than three families; a plan of --plant-variants names the unjudged cases and the fit and writes nothing; a plan of
#     --refs builds its folder in a scratch dir, prices the pass, warns on a task with no criteria and removes the folder; a paid
#     start needs --foreground.
PM=$T/pm
PANEL=gpt-5.6-luna,deepseek-3.2,qwen3-coder-next
PSET=$PM/set
mkdir -p "$PM/ws" "$PSET/sheets"
printf '# Judge sheet: plant-px\n\nYou review cases.\n\n### A\n\nTask A\n\n### B\n\nTask B\n\n### C\n\nTask C\n' > "$PSET/sheets/plant-px.judge.md"
printf '{"A":{"id":"px.1","tier":"T1","expectRules":["R1"]},"B":{"id":"px.2","tier":"T2","expectRules":["R2"]},"C":{"id":"px.3","tier":"T2","expectRules":["R3"]}}\n' > "$PSET/sheets/plant-px.key.json"
printf '{"perLetter":[{"letter":"A","id":"px.1"}]}\n' > "$PSET/sheets/plant-px.judge-results.json"
pm() { env KIROCREW_SCRATCH="$PM" KONDUCTOR_WS="$PM/ws" OWN_LOCK="$PM/own.lock" JP_LOCK="$PM/jp.lock" JP_PASS_SET="$PSET" R="$REPO" GIT_CHECK=0 HOST_CHECK=0 bash "$SUT" "$@" > "$T/out" 2>&1; }

pm --refs --tasks t7-scope-cut --cap 0.5; [ $? = 64 ] && grep -q 'no default panel' "$T/out" || fail "--refs without --judges must exit 64"
pm --refs --tasks t7-scope-cut --judges "$PANEL"; [ $? = 64 ] && grep -q -- '--cap USD' "$T/out" || fail "--refs without --cap must exit 64"
pm --refs --tasks t7-scope-cut --judges "$PANEL" --cap 0.6; [ $? = 64 ] && grep -q 'at most USD 0.5' "$T/out" || fail "--refs over USD 0.5 must exit 64"
pm --plant-variants --probes plant-px --judges "$PANEL" --cap 0.2; [ $? = 64 ] && grep -q 'at most USD 0.1' "$T/out" || fail "--plant-variants over USD 0.1 must exit 64"
pm --refs --judges "$PANEL" --cap 0.5; [ $? = 64 ] && grep -q -- '--tasks' "$T/out" || fail "--refs needs --tasks"
pm --plant-variants --judges "$PANEL" --cap 0.1; [ $? = 64 ] && grep -q -- '--probes' "$T/out" || fail "--plant-variants needs --probes"

before=$(find "$PM" -type f | wc -l)
pm --plant-variants --probes plant-px --judges "$PANEL" --cap 0.1 --set "$PSET" --plan
[ $? = 0 ] || fail "plant plan must exit 0"
grep -q 'gpt-5.6-luna (gpt): calibrated, kappa 0.44' "$T/out" || fail "plan names luna as calibrated"
grep -q 'WARNING: deepseek-3.2 (deepseek) FAILED calibration' "$T/out" || fail "plan warns on a failed judge"
grep -q 'plant-px: 2 case(s) (B,C), 3 call(s)' "$T/out" || fail "plan names the 2 unjudged cases"
grep -q 'worst case USD 0.0999 of the USD 0.1 cap: fits' "$T/out" || fail "plan states the fit"
[ "$(find "$PM" -type f | wc -l)" = "$before" ] || fail "a plan wrote a file"

pm --plant-variants --probes plant-px --judges gpt-5.6-luna,deepseek-3.2 --cap 0.1 --plan
[ $? = 1 ] && grep -q 'PANEL REFUSED: the panel has 2 families' "$T/out" || fail "a two-family panel is refused in the plan"
pm --plant-variants --probes plant-px --judges gpt-5.6-luna,deepseek-3.2 --cap 0.1 --foreground
[ $? = 1 ] && grep -q 'REFUSED: the panel may not judge' "$T/out" || fail "a two-family panel is refused before a paid start"
pm --plant-variants --probes plant-px --judges gpt-5.6-luna,amazon-ergo,grok-4.7 --cap 0.1 --plan
grep -q 'check: --cap-credits CREDITS is missing' "$T/out" || fail "a panel with a kiro-cli judge and no credit cap is named in the plan"
pm --plant-variants --probes plant-px --judges gpt-5.6-luna,amazon-ergo,grok-4.7 --cap 0.1 --foreground
[ $? = 1 ] && grep -q 'REFUSED: --cap-credits CREDITS is required' "$T/out" || fail "a kiro-cli judge with no credit cap stops a paid start"
pm --plant-variants --probes plant-px --judges "$PANEL" --cap 0.1
[ $? = 1 ] && grep -q 'add --foreground' "$T/out" || fail "a paid start needs --foreground"

pm --refs --tasks t7-scope-cut,t8-pm-cache-stampede --judges "$PANEL" --cap 0.5 --plan
[ $? = 0 ] || fail "refs plan must exit 0"
grep -q '^reference|t7-scope-cut|1: ' "$T/out" || fail "refs plan lists the task"
grep -q 'WARNING: reference|t8-pm-cache-stampede: 0 criteria judged' "$T/out" || fail "refs plan warns on a task with no criteria"
grep -q 'worst case USD [0-9.]* of the USD 0.5 cap: fits' "$T/out" || fail "refs plan states the fit"
grep -q 'nothing started, no model call' "$T/out" || fail "refs plan says it started nothing"
[ -z "$(find "$PM" -maxdepth 1 -name 'judge-refs.*')" ] || fail "the refs plan left its folder"
rm -rf "$PM"
ok
echo "ALL PASS ($pass cases)"
