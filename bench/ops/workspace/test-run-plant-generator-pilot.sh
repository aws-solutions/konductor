#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Stub test of run-plant-generator-pilot.sh: a fake generator binary, a fake aws and a fake plant Python replace the real
# ones, so no model call, no credential and no spend happens. The paid path with a stub generator and stub controls is
# covered by bench/agenteval/test/plant-gen.test.js. Cases: bad arguments exit 64; --dry-run prints the planned calls and
# the worst case of both plants and writes nothing; a missing generator, a failing AWS profile and a busy host each stop
# a paid start before any call; the script never names a credential file.
#   bash test-run-plant-generator-pilot.sh
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
SUT=$HERE/run-plant-generator-pilot.sh
T=$(mktemp -d "${KIROCREW_SCRATCH:-${TMPDIR:-/tmp}}/test-plant-gen.XXXX")
trap 'rm -rf "$T"' EXIT
fail() { echo "FAIL: $*"; echo "--- out"; cat "$T/out" 2>/dev/null; exit 1; }
pass=0
ok() { pass=$((pass + 1)); }

printf '#!/bin/sh\nexit 0\n' > "$T/bin"; chmod +x "$T/bin"
printf '#!/bin/sh\nexit 0\n' > "$T/py"; chmod +x "$T/py"
printf '#!/bin/sh\nexit 1\n' > "$T/aws-bad"; chmod +x "$T/aws-bad"
echo "0.50 0.50 0.50 1/100 1" > "$T/load-ok"
echo "6.00 5.00 4.00 1/100 1" > "$T/load-busy"
export KONDUCTOR_WS=$T/ws GEN_BIN=$T/bin PLANT_PY=$T/py GEN_AWS=$T/aws-bad GEN_LOADAVG=$T/load-ok

run() { bash "$SUT" "$@" > "$T/out" 2>&1; echo $? > "$T/code"; }
code() { cat "$T/code"; }

run; [ "$(code)" = 64 ] || fail "no arguments should exit 64"; ok
run --plant crane --cap 90; [ "$(code)" = 64 ] || fail "a bad plant should exit 64"; ok
run --plant conveyor; [ "$(code)" = 64 ] || fail "a missing cap should exit 64"; ok

run --plant conveyor --cap 90 --dry-run
[ "$(code)" = 0 ] || fail "dry run should exit 0"
grep -q '20 generator call(s), worst case 300 credits (15 each); cap 90' "$T/out" || fail "conveyor plan line missing"
grep -q '6 call(s) fit, call 7 is refused' "$T/out" || fail "the cap refusal point is missing"
grep -q "output: $T/ws/reports/plant-generator-pilot/conveyor " "$T/out" || fail "output folder not named"
[ ! -e "$T/ws" ] || fail "a dry run must write nothing"
ok

run --plant arm --cap 90 --count 4 --dry-run
grep -q '4 generator call(s), worst case 60 credits' "$T/out" || fail "arm plan line missing"
grep -q 'is refused' "$T/out" && fail "4 calls fit in 90, none should be refused"
ok

GEN_BIN=$T/missing run --plant arm --cap 90 --dry-run
grep -q 'FAIL  generator binary' "$T/out" || fail "a missing generator is reported in the dry run"
grep -q 'install: python3.12 -m venv' "$T/out" || fail "the install line is missing"
ok

GEN_BIN=$T/missing run --plant arm --cap 90
[ "$(code)" = 1 ] || fail "a missing generator should stop a paid start"
grep -q 'STOP: not started' "$T/out" || fail "stop message missing"
[ ! -e "$T/ws" ] || fail "nothing is written before the checks pass"
ok

run --plant conveyor --cap 90
[ "$(code)" = 1 ] || fail "a failing AWS profile should stop a paid start"
grep -q 'FAIL  AWS profile bench-strands valid' "$T/out" || fail "the AWS gate line is missing"
[ ! -e "$T/ws" ] || fail "no call is made after a failed gate"
ok

GEN_AWS=true GEN_LOADAVG=$T/load-busy run --plant conveyor --cap 90
[ "$(code)" = 1 ] || fail "a busy host should stop a paid start"
grep -q 'FAIL  host load under 4' "$T/out" || fail "the load gate line is missing"
ok

grep -nE '\.aws|credentials|secret|private\.pem' "$SUT" > "$T/out" && fail "the script must not name a credential file"
ok

echo "test-run-plant-generator-pilot: $pass groups passed"
