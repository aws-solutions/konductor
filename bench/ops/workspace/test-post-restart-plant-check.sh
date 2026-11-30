#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
#
# test-post-restart-plant-check.sh -- stub test for post-restart-plant-check.sh. No model, no sim, no host check, no
# spend: a stub bench and a stub plant-wave.sh stand in for the real ones. Checks the verdict on a quiet and a
# not-quiet host, each refusal, and that the paid command and its cap come from the wave's own --plan.
#
#   bash bench/ops/workspace/test-post-restart-plant-check.sh
set -uo pipefail
SELF=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SCRIPT="$SELF/post-restart-plant-check.sh"
T=$(mktemp -d "${TMPDIR:-/tmp}/prpc-test.XXXXXX")
trap 'find "$T" -mindepth 1 -delete; rmdir "$T"' EXIT
fail=0; ok() { printf 'PASS: %s\n' "$*"; }; bad() { printf 'FAIL: %s\n' "$*"; fail=1; }

SHA=7c32fd66b8a3fe8dc7ef159594205d9a44177df1d8b1a6ccf3b46bdb6fb9a360
mkdir -p "$T/r/release" "$T/cs/release/tasks" "$T/co/bench/runner" "$T/venv/bin" "$T/bin"
: > "$T/co/bench/runner/bench.js"
printf '%s\n' "$SHA" > "$T/r/release.sha256"
printf "{}\n" > "$T/r/release/manifest.json"
printf '#!/bin/sh\nexit 0\n' > "$T/venv/bin/python"; printf '#!/bin/sh\nexit 0\n' > "$T/bin/kiro-cli"
chmod +x "$T/venv/bin/python" "$T/bin/kiro-cli"

# stub bench: prints the host-check lines; HC_RC picks the verdict
cat > "$T/stub-bench.sh" <<'S'
#!/usr/bin/env bash
echo "$@" >> "$CALLS"
if [ "${HC_RC:-0}" = 0 ]; then echo "PASS  sandbox     user namespaces work"; echo "counted plant run here: YES"; exit 0; fi
echo "FAIL  sandbox     --isolate unshare is not usable: blocked"
echo "      fix: use a host whose kernel allows user namespaces"
echo "FAIL  quiet-host  listeners outside the release allowlist: 22, 631"
echo "      fix: stop each listed service"
echo "counted plant run here: NO"; exit 1
S
# stub plant-wave.sh: records env and args; WAVE_FAIL=prepare fails the prepare-only step; WAVE_PLAN=none prints no total
cat > "$T/stub-wave.sh" <<'S'
#!/usr/bin/env bash
echo "wave $* R=$PLANT_R CS=$PLANT_CS" >> "$CALLS"
case "$*" in
  *--prepare-only*) [ "${WAVE_FAIL:-}" = prepare ] && { echo "STOP: policy test failed" >&2; exit 1; }
    echo "kiro login: NOT ready (a paid run would STOP here; --prepare-only goes on). run: kiro-cli login"; echo "prepare-only passed." ;;
  *--plan*) w=$1
    [ "${WAVE_PLAN:-}" = none ] && { echo "nothing"; exit 0; }
    if [ "$w" = 0 ]; then echo "wave 0 total: 40 trials, ceiling 45 credits, expected about 14.8 credits (pilot mean 0.37 a trial)"
    else echo "wave 1 total: 40 trials, ceiling 47 credits, expected about 14.8 credits (pilot mean 0.37 a trial)"; fi ;;
esac
S
chmod +x "$T/stub-bench.sh" "$T/stub-wave.sh"

run() { # extra env assignments as args; sets OUT, RC
  : > "$T/calls"
  OUT=$(env CALLS="$T/calls" PCHK_CHECKOUT="$T/co" PCHK_R="$T/r" PCHK_CS="$T/cs" PCHK_KBIN="$T/bin/kiro-cli" \
    PCHK_VENV="$T/venv/bin/python" PCHK_BENCH_CMD="bash $T/stub-bench.sh" PCHK_WAVE="$T/stub-wave.sh" PCHK_LOG="$T/log" \
    "$@" bash "$SCRIPT" 2>&1); RC=$?
}

bash -n "$SCRIPT" && ok "script: bash -n clean" || bad "script syntax"

run
[ "$RC" = 0 ] && ok "quiet host: exit 0" || bad "quiet host: exit $RC: $OUT"
grep -q "THIS HOST IS QUIET" <<<"$OUT" && ok "quiet host: says so" || bad "quiet host: no verdict"
grep -q "plant-host-check --release $T/r/release --release-sha256 $SHA --kiro-bin $T/bin/kiro-cli --plant-python $T/venv/bin/python" "$T/calls" \
  && ok "host check gets the r2 release, its sha, the pinned kiro-cli and the python" || bad "host check args: $(cat "$T/calls")"
grep -q "wave 0 --prepare-only R=$T/r CS=$T/cs" "$T/calls" && ok "wave 0 --prepare-only runs with PLANT_R and PLANT_CS" || bad "prepare-only call"
grep -q "ceiling 45 credits" <<<"$OUT" && ok "wave 0 cost printed" || bad "wave 0 cost missing"
grep -q "PLANT_CS=$T/cs PLANT_R=$T/r PLANT_VENV=$T/venv/bin/python bash $T/stub-wave.sh 1" <<<"$OUT" && ok "paid command for wave 1 printed" || bad "paid command: $OUT"
grep -q "cap 47 credits" <<<"$OUT" && ok "cap comes from the plan" || bad "cap missing"
grep -q "NOT ready.*kiro-cli login" <<<"$OUT" && ok "a not-ready login is shown as a warning" || bad "login warning missing"
grep -q "THIS HOST IS QUIET" "$T/log" && ok "output is logged" || bad "log empty"

run HC_RC=1
[ "$RC" != 0 ] && ok "not-quiet host: non-zero exit" || bad "not-quiet host exited 0"
grep -q "NOT QUIET" <<<"$OUT" && grep -q "quiet-host.*22, 631" <<<"$OUT" && grep -q "fix: stop each listed service" <<<"$OUT" \
  && ok "not-quiet host: each failed check and its fix shown" || bad "failed checks not shown: $OUT"
grep -q "wave" "$T/calls" && bad "wave ran on a not-quiet host" || ok "not-quiet host: plant-wave not started"

run PCHK_SHA=deadbeef
[ "$RC" != 0 ] && grep -q "release.sha256" <<<"$OUT" && ok "wrong manifest sha: refused" || bad "wrong sha accepted: $OUT"

run PCHK_CS="$T/nope"
[ "$RC" != 0 ] && grep -q "counted-set" <<<"$OUT" && ok "missing counted-set folder: refused" || bad "missing CS: $OUT"

run WAVE_FAIL=prepare
[ "$RC" != 0 ] && grep -q "prepare-only FAILED" <<<"$OUT" && ok "prepare-only failure: non-zero exit with message" || bad "prepare failure: rc=$RC $OUT"

run WAVE_PLAN=none
[ "$RC" != 0 ] && grep -q "no ceiling" <<<"$OUT" && ok "plan without a ceiling: refused" || bad "plan parse: rc=$RC $OUT"

[ "$fail" = 0 ] && echo "ALL PASS" || echo "SOME FAILED"
exit "$fail"
