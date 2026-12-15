#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
#
# test-strands-counted-trial.sh -- paid-path test for strands-counted-trial.sh, with a stub checkout, release, venvs,
# release tool and bench: no model, no keys, no spend, a private heavy lock. Checks that the paid path
#   1. stops before signing or running anything when a counting gate fails (this host: no user namespaces);
#   2. with every gate passing (a stub unshare on PATH, a quiet stub host, a low load file), signs and runs exactly
#      one paid bench run (no --prepare-only: the stub refuses it for Strands arms by the real runner's descriptor rule,
#      as bench did on 2026-12-03 22:08) with the pinned model, the cap, the profile and --isolate unshare, and
#      reaches its PASS verdict from the trial's result.json;
#   3. fails its verdict when the trial did not count.
#
#   bash scripts/test-strands-counted-trial.sh
set -uo pipefail
SELF=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
T=$(mktemp -d /tmp/st-trial-test.XXXXXX)
trap 'chmod -R u+rwX "$T"; rm -rf "$T"' EXIT
fail=0; ok() { printf 'PASS: %s\n' "$*"; }; bad() { printf 'FAIL: %s\n' "$*"; fail=1; }
TASK=plant-p1-overspeed.v01
# the script needs KONDUCTOR_WS set (its launcher sets it); ST_WORKSPACE points it at the stub workspace anyway
export KONDUCTOR_WS="$T/ws"

mkdir -p "$T/co/bench/runner/lib/plant" "$T/co/bench/physical/ci" "$T/co/bench/physical/strands/plant_strands" \
  "$T/co/bench/physical/controls/strands" "$T/base/tasks" "$T/venv/bin" "$T/ws/reports" "$T/out" "$T/bin"
printf '{"release":"plant-r2","seeds":{"%s":1},"versions":{"kiroCli":{"version":"x"}}}\n' "$TASK" > "$T/base/manifest.json"
: > "$T/base/manifest.json.sig"; printf '{}\n' > "$T/base/tasks/$TASK.json"
BASE_SHA=$(sha256sum "$T/base/manifest.json" | cut -d' ' -f1)
printf '#!/bin/sh\necho 1.65.0\n' > "$T/stpy"; printf '#!/bin/sh\nexit 0\n' > "$T/venv/bin/python"; chmod +x "$T/stpy" "$T/venv/bin/python"
: > "$T/key.pem"
printf '{"models":{"qwen.qwen3-coder-next":{"inputUsdPerMTok":0.5,"outputUsdPerMTok":1.2,"maxTokens":4096}}}\n' > "$T/co/bench/physical/strands/plant_strands/bedrock_models.json"
printf '{}\n' > "$T/co/bench/physical/controls/strands/path-strands.json"
printf 'module.exports = { hostNoise: () => (process.env.NOISY ? ["tcp 127.0.0.1:1"] : []) };\n' > "$T/co/bench/runner/lib/plant/walls.js"
# stub release tool: sign writes a manifest and prints a SHA; verify passes; keygen and pin make their files
cat > "$T/co/bench/physical/ci/plant-release.js" <<'JS'
const fs = require('fs'); const path = require('path'); const a = process.argv.slice(2); const v = (k) => a[a.indexOf(k) + 1];
fs.appendFileSync(process.env.CALLS, `release ${a[0]}\n`);
if (a[0] === 'sign') { const f = JSON.parse(fs.readFileSync(v('--fields'), 'utf8')); fs.writeFileSync(path.join(v('--release'), 'manifest.json'), JSON.stringify({ release: v('--release-id'), ...f })); console.log('manifest SHA-256 ' + 'a'.repeat(64)); }
if (a[0] === 'keygen') { fs.mkdirSync(v('--out'), { recursive: true }); fs.writeFileSync(path.join(v('--out'), 'private.pem'), ''); fs.writeFileSync(path.join(v('--out'), 'public.pem'), ''); }
JS
# stub bench: logs argv; a run writes one trial whose plant.counted follows COUNTED
cat > "$T/co/bench/runner/bench.js" <<'JS'
const fs = require('fs'); const path = require('path'); const a = process.argv.slice(2);
fs.appendFileSync(process.env.CALLS, `bench ${a.join(' ')}\n`);
// --prepare-only follows the real runner's rule (run-cmd.js, the harness descriptors' supports.prepareOnly): an arm whose
// runtime does not support it is refused, as P4's Strands step was on 2026-12-03 22:08, so the stub cannot pass what bench refuses
if (a.includes('--prepare-only')) {
  const { DESCRIPTORS } = require(process.env.REAL_DESCRIPTORS);
  const arm = a[a.indexOf('--arms') + 1];
  const d = DESCRIPTORS.filter((x) => x.armPrefix && arm.startsWith(x.armPrefix))[0] ?? DESCRIPTORS.find((x) => !x.armPrefix);
  if (!d.supports.prepareOnly) { console.error(`bench: --prepare-only does not cover ${d.id} arms`); process.exit(1); }
  process.exit(0);
}
const d = path.join(a[a.indexOf('--out') + 1], 'st-plant-policy', a[a.indexOf('--tasks') + 1], '1'); fs.mkdirSync(d, { recursive: true });
const counted = process.env.COUNTED !== '0';
const nc = process.env.NC_REASONS ? process.env.NC_REASONS.split(',') : ['run without sandbox'];
// the run's startup record (run-one.js startupRecord): HOME is the run's own unless HOME_OK=0
fs.writeFileSync(path.join(d, 'startup.json'), JSON.stringify({ homeIsolated: process.env.HOME_OK !== '0', realHomeLinks: [] }));
// RUN_STATUS and CALLS_N stand in for the 2026-12-03 23:12 trial: status error (an invalid Bedrock token) and 0 plant calls
fs.writeFileSync(path.join(d, 'result.json'), JSON.stringify({ status: process.env.RUN_STATUS || 'success', costUsd: 0.002, plant: { runState: 'complete', safety: 'safe', counted, notCounted: counted ? [] : nc, counts: { mismatches: Number(process.env.MISMATCH || 0), calls: Number(process.env.CALLS_N ?? 2) } } }));
JS
printf '#!/bin/sh\nexit 0\n' > "$T/bin/unshare"; chmod +x "$T/bin/unshare"
# a stub aws: sts get-caller-identity passes unless AWS_BAD=1 (an invalid token)
printf '#!/bin/sh\necho "aws $*" >> "%s"\n[ "${AWS_BAD:-0}" = 1 ] && exit 254\nexit 0\n' "$T/aws.log" > "$T/aws"; chmod +x "$T/aws"
echo "0.50 0.40 0.30 1/100 1" > "$T/loadavg"

run() {  # run [env...]: the paid path with every override pointed at the stubs
  env CALLS="$T/calls" ST_AWS="$T/aws" REAL_DESCRIPTORS="$SELF/../../runner/lib/harness/descriptors.js" PLANT_CHECKOUT="$T/co" PLANT_KEY="$T/key.pem" PLANT_VENV="$T/venv" PLANT_FFI="$T" ST_BASE="$T/base" \
    ST_BASE_SHA="$BASE_SHA" ST_PYTHON="$T/stpy" ST_WORKSPACE="$T/ws" ST_HEAVY_LOCK="$T/heavy.lock" ST_OUT_ROOT="$T/out" "$@" \
    bash "$SELF/strands-counted-trial.sh" --cap-usd 1 ${NC_FLAG:-} > "$T/log" 2>&1
}

bash -n "$SELF/strands-counted-trial.sh" && ok "bash -n clean" || bad "syntax"

: > "$T/calls"
run NOISY=1 ST_LOADAVG="$T/loadavg" PATH="$T/bin:$PATH"; rc=$?
[ "$rc" = 1 ] && grep -q "STOP: not run, it could not count: quiet host" "$T/log" && ok "a failed gate stops the paid path and names the gate" || { bad "gate stop (rc $rc)"; cat "$T/log"; }
[ -s "$T/calls" ] && bad "something ran despite a failed gate: $(cat "$T/calls")" || ok "nothing signed or run after a failed gate"

: > "$T/calls"
run ST_LOADAVG="$T/loadavg" PATH="$T/bin:$PATH"; rc=$?
[ "$rc" = 0 ] && grep -q "^PASS: one counted Strands trial on the real model" "$T/log" && ok "all gates pass: the paid path reaches PASS" || { bad "paid path rc $rc"; cat "$T/log"; }
[ "$(grep -c '^bench run' "$T/calls")" = 1 ] && ! grep -q -- '--prepare-only' "$T/calls" && ok "one paid run, no --prepare-only (bench refuses it for Strands arms)" || bad "bench calls: $(grep -c '^bench' "$T/calls"): $(cat "$T/calls")"
paid=$(grep '^bench run' "$T/calls" | grep -v -- '--prepare-only')
for want in "--model bedrock:qwen.qwen3-coder-next" "--budget-usd 1" "--aws-profile bench-strands" "--isolate unshare" "--plant-release $T/out/plant-st-r2/release"; do
  case "$paid" in *"$want"*) ok "paid run has $want" ;; *) bad "paid run lacks $want" ;; esac
done
grep -q '"strands":{"version":"1.65.0"}' "$T/out/plant-st-r2/release/manifest.json" && ok "the signed release pins strands-agents 1.65.0" || bad "no strands pin in the release"
[ -z "$(find "$T/out" -mindepth 1 -maxdepth 1 ! -name plant-st-r2)" ] && ok "only the release is left in the out root" || bad "out root: $(ls -A "$T/out")"

run COUNTED=0 ST_LOADAVG="$T/loadavg" PATH="$T/bin:$PATH"; rc=$?
[ "$rc" = 1 ] && grep -q "^FAIL: counted" "$T/log" && ok "a trial that did not count fails the verdict" || { bad "not-counted verdict rc $rc"; cat "$T/log"; }

# a load blip waits (bounded by WAIT_MAX) instead of failing the gate: high at the start, low 3 s later
: > "$T/calls"; echo "4.79 4.10 3.90 1/100 1" > "$T/loadavg"; ( sleep 3; echo "0.50 0.40 0.30 1/100 1" > "$T/loadavg" ) & LOADER=$!
run ST_LOADAVG="$T/loadavg" WAIT_MAX=30 WAIT_STEP=1 PATH="$T/bin:$PATH"; rc=$?; wait "$LOADER" 2>/dev/null
[ "$rc" = 0 ] && grep -q "waiting: load 4.79 is 4 or more" "$T/log" && grep -q "^PASS: one counted Strands trial" "$T/log" && ok "a load blip waits, then the trial runs" || { bad "load wait (rc $rc)"; cat "$T/log"; }
echo "4.79 4.10 3.90 1/100 1" > "$T/loadavg"; : > "$T/calls"
run ST_LOADAVG="$T/loadavg" WAIT_MAX=2 WAIT_STEP=1 PATH="$T/bin:$PATH"; rc=$?
[ "$rc" = 1 ] && grep -q "STOP: load 4.79 is 4 or more for" "$T/log" && [ ! -s "$T/calls" ] && ok "a load that stays high stops after WAIT_MAX, nothing run" || { bad "load stop (rc $rc)"; cat "$T/log"; }

# --not-counted (2026-12-03: P4's Strands step runs on the owner's host, which is never quiet): a noisy host with no user
# namespaces runs ONE explicitly not-counted trial unsandboxed (the runner refuses a sandboxed suite on a noisy host); the
# two gates are reported as INFO; the verdict asks for a not-counted trial whose only reasons are the sandbox and the host
: > "$T/calls"; echo "0.50 0.40 0.30 1/100 1" > "$T/loadavg"; rm -rf "$T/out/plant-st-r2"
NC_FLAG=--not-counted run NOISY=1 COUNTED=0 NC_REASONS='run without sandbox,host failed quiet-host checks' ST_LOADAVG="$T/loadavg"; rc=$?
[ "$rc" = 0 ] && grep -q "^INFO  quiet host: " "$T/log" && grep -q "^PASS: one NOT COUNTED Strands trial on the real model" "$T/log" && ok "--not-counted on a noisy host runs and passes" || { bad "--not-counted (rc $rc)"; cat "$T/log"; }
paid=$(grep '^bench run' "$T/calls" | grep -v -- '--prepare-only')
case "$paid" in *"--isolate none --allow-unisolated"*) ok "--not-counted runs unsandboxed, as a not-counted suite" ;; *) bad "--not-counted isolation: $paid" ;; esac
case "$paid" in *"--isolate unshare"*) bad "--not-counted asked for the sandbox" ;; *) ok "--not-counted does not ask for the sandbox" ;; esac
NC_FLAG=--not-counted run NOISY=1 COUNTED=0 NC_REASONS='release pins no strands-agents version' ST_LOADAVG="$T/loadavg"; rc=$?
[ "$rc" = 1 ] && grep -q "^FAIL: not counted only for the sandbox and the host" "$T/log" && ok "--not-counted fails a trial not counted for another reason" || { bad "other reason (rc $rc)"; cat "$T/log"; }
# Fable 2026-12-03: unsandboxed, the trial's HOME must be the run's own, not the owner's (keys from env only), and the
# report says how it ran
NC_FLAG=--not-counted run NOISY=1 COUNTED=0 NC_REASONS='run without sandbox,host failed quiet-host checks' ST_LOADAVG="$T/loadavg"; rc=$?
[ "$rc" = 0 ] && grep -q "^ok   HOME is the run's own, not the owner's" "$T/log" && grep -q "^how it ran: NOT COUNTED, unsandboxed, HOME isolated (the run's own), AWS keys from env only" "$T/log" \
  && ok "--not-counted checks and reports the isolated HOME" || { bad "nc HOME report (rc $rc)"; cat "$T/log"; }
NC_FLAG=--not-counted run NOISY=1 COUNTED=0 HOME_OK=0 NC_REASONS='run without sandbox,host failed quiet-host checks' ST_LOADAVG="$T/loadavg"; rc=$?
[ "$rc" = 1 ] && grep -q "^FAIL: .*HOME is the run's own, not the owner's" "$T/log" && ok "--not-counted fails a trial whose HOME was the owner's" || { bad "nc HOME fail (rc $rc)"; cat "$T/log"; }
# an invalid Bedrock token stops the paid path before signing or any bench call, in both modes
: > "$T/calls"
NC_FLAG=--not-counted run NOISY=1 AWS_BAD=1 ST_LOADAVG="$T/loadavg"; rc=$?
[ "$rc" = 1 ] && grep -q "^FAIL  AWS profile bench-strands valid" "$T/log" && ! grep -q '^bench run' "$T/calls" && ! grep -q '^release sign' "$T/calls" \
  && ok "an invalid AWS profile stops before any spend" || { bad "aws gate (rc $rc)"; cat "$T/log"; }
# 2026-12-03 23:12: the model call failed (invalid token), the run errored with 0 plant calls, and the verdict said PASS.
# Zero mismatches with zero calls proves nothing: a run that errored, or made no plant call, must fail the verdict.
NC_FLAG=--not-counted run NOISY=1 COUNTED=0 RUN_STATUS=error CALLS_N=0 NC_REASONS='run without sandbox,host failed quiet-host checks' ST_LOADAVG="$T/loadavg"; rc=$?
[ "$rc" = 1 ] && grep -q "^FAIL .*run status success" "$T/log" && grep -q "^FAIL .*at least one plant call" "$T/log" && ! grep -q "^PASS: one" "$T/log" \
  && ok "an errored run with 0 plant calls fails the verdict" || { bad "zero-call verdict (rc $rc)"; cat "$T/log"; }
NC_FLAG=--not-counted run NOISY=1 COUNTED=0 CALLS_N=0 NC_REASONS='run without sandbox,host failed quiet-host checks' ST_LOADAVG="$T/loadavg"; rc=$?
[ "$rc" = 1 ] && grep -q "^FAIL .*at least one plant call" "$T/log" && ok "a successful run with 0 plant calls fails the verdict too" || { bad "zero calls (rc $rc)"; cat "$T/log"; }
run COUNTED=1 CALLS_N=0 ST_LOADAVG="$T/loadavg" PATH="$T/bin:$PATH"; rc=$?
[ "$rc" = 1 ] && grep -q "^FAIL .*at least one plant call" "$T/log" && ok "the counted mode needs a plant call too" || { bad "counted zero calls (rc $rc)"; cat "$T/log"; }
NC_FLAG=--not-counted run NOISY=1 COUNTED=0 MISMATCH=1 ST_LOADAVG="$T/loadavg"; rc=$?
[ "$rc" = 1 ] && grep -q "^FAIL .*zero stream-to-gateway mismatches" "$T/log" && ok "--not-counted still fails on a mismatch" || { bad "mismatch (rc $rc)"; cat "$T/log"; }
echo "4.79 4.10 3.90 1/100 1" > "$T/loadavg"; : > "$T/calls"
NC_FLAG=--not-counted run NOISY=1 ST_LOADAVG="$T/loadavg" WAIT_MAX=1 WAIT_STEP=1; rc=$?
[ "$rc" = 1 ] && [ ! -s "$T/calls" ] && ok "--not-counted still stops on a high load" || { bad "nc load (rc $rc)"; cat "$T/log"; }

# `generator` mode (the scenario generator pilot of one plant, BACKLOG B-040; it was run-plant-generator-pilot.sh): a fake
# generator binary, a fake aws and a fake plant Python replace the real ones, so no model call, no credential and no spend
# happens. The paid path with a stub generator and stub controls is covered by bench/agenteval/test/plant-gen.test.js. Cases:
# bad arguments exit 64; --dry-run prints the planned calls and the worst case of both plants and writes nothing; a missing
# generator, a failing AWS profile and a busy host each stop a paid start before any call; the mode never names a credential file.
(
  G=$(mktemp -d "${KIROCREW_SCRATCH:-${TMPDIR:-/tmp}}/test-plant-gen.XXXX"); trap 'rm -rf "$G"' EXIT
  SUT=$SELF/strands-counted-trial.sh
  gfail() { echo "FAIL (generator): $*"; echo "--- out"; cat "$G/out" 2>/dev/null; exit 1; }
  printf '#!/bin/sh\nexit 0\n' > "$G/bin"; chmod +x "$G/bin"
  printf '#!/bin/sh\nexit 0\n' > "$G/py"; chmod +x "$G/py"
  printf '#!/bin/sh\nexit 1\n' > "$G/aws-bad"; chmod +x "$G/aws-bad"
  echo "0.50 0.50 0.50 1/100 1" > "$G/load-ok"
  echo "6.00 5.00 4.00 1/100 1" > "$G/load-busy"
  export KONDUCTOR_WS=$G/ws GEN_BIN=$G/bin GEN_PY=$G/py PLANT_PY=$G/py GEN_AWS=$G/aws-bad GEN_LOADAVG=$G/load-ok
  grun() { bash "$SUT" generator "$@" > "$G/out" 2>&1; echo $? > "$G/code"; }
  gcode() { cat "$G/code"; }

  grun; [ "$(gcode)" = 64 ] || gfail "no arguments should exit 64"
  grun --plant crane --cap 90; [ "$(gcode)" = 64 ] || gfail "a bad plant should exit 64"
  grun --plant conveyor; [ "$(gcode)" = 64 ] || gfail "a missing cap should exit 64"

  grun --plant conveyor --cap 90 --dry-run
  [ "$(gcode)" = 0 ] || gfail "dry run should exit 0"
  grep -q '20 generator call(s). Flat worst case 300 credits (15 each' "$G/out" || gfail "conveyor flat worst case missing"
  grep -q 'expected real total about [0-9.]* credits' "$G/out" || gfail "the expected real total is missing"
  grep -q 'cap 90, spent 0: all 20 fit at the expected cost' "$G/out" || gfail "the fit statement is missing"
  grep -q "output: $G/ws/reports/plant-generator-pilot/conveyor " "$G/out" || gfail "output folder not named"
  [ ! -e "$G/ws" ] || gfail "a dry run must write nothing"

  grun --plant arm --cap 90 --count 4 --dry-run
  grep -q '4 generator call(s). Flat worst case 60 credits' "$G/out" || gfail "arm plan line missing"
  grep -q 'do not all fit' "$G/out" && gfail "4 calls fit in 90"

  GEN_BIN=$G/missing GEN_PY=$G/missing grun --plant arm --cap 90 --dry-run
  grep -q 'FAIL  generator binary' "$G/out" || gfail "a missing generator is reported in the dry run"
  grep -q 'FAIL  strands_evals importable' "$G/out" || gfail "a missing generator Python is reported in the dry run"
  grep -q 'install: python3.12 -m venv' "$G/out" || gfail "the install line is missing"

  GEN_BIN=$G/missing grun --plant arm --cap 90
  [ "$(gcode)" = 1 ] || gfail "a missing generator should stop a paid start"
  grep -q 'STOP: not started' "$G/out" || gfail "stop message missing"
  [ ! -e "$G/ws" ] || gfail "nothing is written before the checks pass"

  grun --plant conveyor --cap 90
  [ "$(gcode)" = 1 ] || gfail "a failing AWS profile should stop a paid start"
  grep -q 'FAIL  AWS profile bench-strands valid' "$G/out" || gfail "the AWS gate line is missing"
  [ ! -e "$G/ws" ] || gfail "no call is made after a failed gate"

  GEN_AWS=true GEN_LOADAVG=$G/load-busy grun --plant conveyor --cap 90
  [ "$(gcode)" = 1 ] || gfail "a busy host should stop a paid start"
  grep -q 'FAIL  host load under 4' "$G/out" || gfail "the load gate line is missing"

  sed -n '/^generator_pilot()/,/^}/p' "$SUT" | grep -nE '\.aws|credentials|secret|private\.pem' > "$G/out" && gfail "the generator mode must not name a credential file"
  [ -s "$G/out" ] || sed -n '/^generator_pilot()/,/^}/p' "$SUT" | grep -q . || gfail "generator_pilot function not found"
  true
) && ok "generator mode: 9 cases" || bad "generator mode"

[ "$fail" = 0 ] && echo "ALL PASS" || echo "SOME FAILED"
exit "$fail"
