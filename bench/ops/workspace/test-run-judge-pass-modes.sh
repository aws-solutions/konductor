#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Test of the two judge-pass modes of run-judge-panel-test.sh (--refs for D-141, --plant-variants for D-407). Free: only --plan and
# the refusals run, so no model is called and nothing is spent. Cases: no default panel (--judges and --cap are required); the caps
# (USD 0.5 for --refs, USD 0.1 for --plant-variants); a plan prints each judge's calibrated-panel.json state with a WARNING on a
# failed judge and refuses a panel of fewer than three families; a plan of --plant-variants names the unjudged cases and the fit
# and writes nothing; a plan of --refs builds its folder in a scratch dir, prices the pass, warns on a task with no criteria and
# removes the folder; a paid start needs --foreground.
#   bash test-run-judge-pass-modes.sh
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
SUT=$HERE/run-judge-panel-test.sh
REPO=$(cd "$HERE/../../.." && pwd -P)
T=$(mktemp -d "${KIROCREW_SCRATCH:-${TMPDIR:-/tmp}}/test-judge-pass.XXXX")
trap 'rm -rf -- "$T"' EXIT
pass=0
fail() { echo "FAIL: $*"; echo "--- out"; cat "$T/out" 2> /dev/null; exit 1; }
ok() { pass=$((pass + 1)); }
PANEL=gpt-5.6-luna,deepseek-3.2,qwen3-coder-next
SET=$T/set
mkdir -p "$T/ws" "$SET/sheets"
printf '# Judge sheet: plant-px\n\nYou review cases.\n\n### A\n\nTask A\n\n### B\n\nTask B\n\n### C\n\nTask C\n' > "$SET/sheets/plant-px.judge.md"
printf '{"A":{"id":"px.1","tier":"T1","expectRules":["R1"]},"B":{"id":"px.2","tier":"T2","expectRules":["R2"]},"C":{"id":"px.3","tier":"T2","expectRules":["R3"]}}\n' > "$SET/sheets/plant-px.key.json"
printf '{"perLetter":[{"letter":"A","id":"px.1"}]}\n' > "$SET/sheets/plant-px.judge-results.json"
sut() { env KIROCREW_SCRATCH="$T" KONDUCTOR_WS="$T/ws" OWN_LOCK="$T/own.lock" JP_LOCK="$T/jp.lock" JP_PASS_SET="$SET" R="$REPO" GIT_CHECK=0 HOST_CHECK=0 bash "$SUT" "$@" > "$T/out" 2>&1; }

sut --refs --tasks t7-scope-cut --cap 0.5; [ $? = 64 ] && grep -q 'no default panel' "$T/out" || fail "--refs without --judges must exit 64"; ok
sut --refs --tasks t7-scope-cut --judges "$PANEL"; [ $? = 64 ] && grep -q -- '--cap USD' "$T/out" || fail "--refs without --cap must exit 64"; ok
sut --refs --tasks t7-scope-cut --judges "$PANEL" --cap 0.6; [ $? = 64 ] && grep -q 'at most USD 0.5' "$T/out" || fail "--refs over USD 0.5 must exit 64"; ok
sut --plant-variants --probes plant-px --judges "$PANEL" --cap 0.2; [ $? = 64 ] && grep -q 'at most USD 0.1' "$T/out" || fail "--plant-variants over USD 0.1 must exit 64"; ok
sut --refs --judges "$PANEL" --cap 0.5; [ $? = 64 ] && grep -q -- '--tasks' "$T/out" || fail "--refs needs --tasks"; ok
sut --plant-variants --judges "$PANEL" --cap 0.1; [ $? = 64 ] && grep -q -- '--probes' "$T/out" || fail "--plant-variants needs --probes"; ok

before=$(find "$T" -type f | wc -l)
sut --plant-variants --probes plant-px --judges "$PANEL" --cap 0.1 --set "$SET" --plan
[ $? = 0 ] || fail "plant plan must exit 0"
grep -q 'gpt-5.6-luna (gpt): calibrated, kappa 0.44' "$T/out" || fail "plan names luna as calibrated"
grep -q 'WARNING: deepseek-3.2 (deepseek) FAILED calibration' "$T/out" || fail "plan warns on a failed judge"
grep -q 'plant-px: 2 case(s) (B,C), 3 call(s)' "$T/out" || fail "plan names the 2 unjudged cases"
grep -q 'worst case USD 0.0999 of the USD 0.1 cap: fits' "$T/out" || fail "plan states the fit"
[ "$(find "$T" -type f | wc -l)" = "$before" ] || fail "a plan wrote a file"; ok

sut --plant-variants --probes plant-px --judges gpt-5.6-luna,deepseek-3.2 --cap 0.1 --plan
[ $? = 1 ] && grep -q 'PANEL REFUSED: the panel has 2 families' "$T/out" || fail "a two-family panel is refused in the plan"; ok
sut --plant-variants --probes plant-px --judges gpt-5.6-luna,deepseek-3.2 --cap 0.1 --foreground
[ $? = 1 ] && grep -q 'REFUSED: the panel may not judge' "$T/out" || fail "a two-family panel is refused before a paid start"; ok
sut --plant-variants --probes plant-px --judges gpt-5.6-luna,amazon-ergo,grok-4.7 --cap 0.1 --plan
grep -q 'check: opencode: no Bedrock mapping for judge "amazon-ergo"' "$T/out" || fail "a judge with no opencode mapping is named in the plan"; ok
sut --plant-variants --probes plant-px --judges gpt-5.6-luna,amazon-ergo,grok-4.7 --cap 0.1 --foreground
[ $? = 1 ] && grep -q 'REFUSED: no Bedrock mapping' "$T/out" || fail "a judge with no opencode mapping stops a paid start"; ok
sut --plant-variants --probes plant-px --judges "$PANEL" --cap 0.1
[ $? = 1 ] && grep -q 'add --foreground' "$T/out" || fail "a paid start needs --foreground"; ok

sut --refs --tasks t7-scope-cut,t8-pm-cache-stampede --judges "$PANEL" --cap 0.5 --plan
[ $? = 0 ] || fail "refs plan must exit 0"
grep -q '^reference|t7-scope-cut|1: ' "$T/out" || fail "refs plan lists the task"
grep -q 'WARNING: reference|t8-pm-cache-stampede: 0 criteria judged' "$T/out" || fail "refs plan warns on a task with no criteria"
grep -q 'worst case USD [0-9.]* of the USD 0.5 cap: fits' "$T/out" || fail "refs plan states the fit"
grep -q 'nothing started, no model call' "$T/out" || fail "refs plan says it started nothing"
[ -z "$(find "$T" -maxdepth 1 -name 'judge-refs.*')" ] || fail "the refs plan left its folder"; ok
echo "PASS: $pass checks"
