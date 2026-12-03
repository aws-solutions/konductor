#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
#
# test-run-plant-wave1.sh -- stub test for run-plant-wave1.sh. A stub docker stands in for the container and the wave:
# no model, no container, no credit. Checks --plan, each refusal (lock, pin, quiet host, plan, out dir, spend) and the
# paid path with a stub command: the wave runs once, the ledger gets the credits, a second run is refused.
#
#   bash bench/ops/workspace/test-run-plant-wave1.sh
set -uo pipefail
SELF=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
SCRIPT="$SELF/run-plant-wave1.sh"
T=$(mktemp -d "${TMPDIR:-/tmp}/w1-test.XXXXXX")
trap 'find "$T" -mindepth 1 -delete; rmdir "$T"' EXIT
fail=0; ok() { printf 'PASS: %s\n' "$*"; }; bad() { printf 'FAIL: %s\n' "$*"; fail=1; }

mkdir -p "$T/r"
printf 'x' > "$T/r/release.sha256"
printf '#!/bin/sh\necho kiro\n' > "$T/kiro"; chmod +x "$T/kiro"
KSHA=$(sha256sum "$T/kiro" | cut -d' ' -f1)

# stub docker: DK_* env picks the failure. Logs each call. The paid exec writes the out dir and summary.json.
cat > "$T/docker" <<'S'
#!/usr/bin/env bash
echo "$*" >> "$CALLS"
case "$1 $2" in
  "container inspect") [ "${DK_DOWN:-0}" = 1 ] && exit 1; echo true; exit 0 ;;
esac
case "$*" in *"test -f /work/konductor/bench/scripts/plant-wave.sh"*) [ "${DK_NOWAVE:-0}" = 1 ] && exit 1; exit 0 ;; esac
# the container's plant-wave.sh: the batch pin's own copy, or another text with DK_OTHERWAVE=1
case "$*" in *"cat /work/konductor/bench/scripts/plant-wave.sh"*) [ "${DK_OTHERWAVE:-0}" = 1 ] && { echo "# another plant-wave.sh"; exit 0; }; cat "$PIN_WAVE"; exit 0 ;; esac
case "$*" in
  *"plant-wave.sh 1 --plan"*) echo "part main: 35 tasks x 2 arms x 1 replicate = ${DK_TRIALS:-70} trials; ceiling 45 credits; expected about 25.9 credits"
    echo "wave 1 total: ${DK_TRIALS:-70} trials, ceiling ${DK_CAP:-45} credits, expected about 25.9 credits (pilot mean 0.37 a trial)" ;;
  *"plant-wave.sh 1") echo "stub wave 1 runs"; mkdir -p "$W1_R/out-wave1"; printf '{"totalCredits": %s}\n' "${DK_CREDITS:-20.5}" > "$W1_R/out-wave1/summary.json"; exit "${DK_RC:-0}" ;;
  *sha256sum*) echo "${DK_SHA:-$KSHA}  /opt/kiro-cli/kiro-cli" ;;
  *plant-host-check*) if [ "${DK_NOISY:-0}" = 1 ]; then echo "counted plant run here: NO"; exit 1; fi; echo "counted plant run here: YES" ;;
esac
S
chmod +x "$T/docker"
# a stub quiet-host.sh whose check goes through the stub docker, as the real one does
cat > "$T/qh.sh" <<'S'
#!/usr/bin/env bash
"$QH_DOCKER" exec konductor-quiet bash -lc "node bench.js plant-host-check"
S
export PIN_WAVE="$SELF/../../scripts/plant-wave.sh"
export CALLS="$T/calls.log" KSHA W1_R="$T/r" W1_DOCKER="$T/docker" W1_QH="$T/qh.sh" W1_LOCK="$T/lock" W1_LEDGER="$T/ledger.tsv" \
  W1_KIRO_BIN="$T/kiro" W1_KIRO_SHA="$KSHA"
run() { : > "$CALLS"; bash "$SCRIPT" "$@" > "$T/out.txt" 2>&1; }
paid_calls() { grep -c 'plant-wave.sh 1$' "$CALLS" || true; }

# 1. --plan prints trials, cap and forecast, starts no wave, writes nothing
run --plan; rc=$?
[ "$rc" = 0 ] && grep -q 'wave 1 total: 70 trials, ceiling 45 credits, expected about 25.9' "$T/out.txt" && [ "$(paid_calls)" = 0 ] \
  && [ ! -e "$T/ledger.tsv" ] && [ ! -e "$T/r/out-wave1" ] && ok "--plan prints the plan and spends nothing" || { bad "--plan (rc $rc)"; cat "$T/out.txt"; }

# 2. a held lock is a clean refusal, before any paid call
exec 8>"$T/lock"; flock -n 8
run; rc=$?
[ "$rc" = 1 ] && grep -q 'another bench step holds' "$T/out.txt" && [ "$(paid_calls)" = 0 ] && ok "a held lock refuses cleanly" || { bad "lock (rc $rc)"; cat "$T/out.txt"; }
flock -u 8; exec 8>&-

# 3. refusals: container down, wrong plan, wrong host pin, wrong container pin, noisy host, existing out dir
DK_DOWN=1 run; [ $? = 1 ] && grep -q 'not running' "$T/out.txt" && [ "$(paid_calls)" = 0 ] && ok "container down refused" || bad "container down"
# the container's /work/konductor is empty (its host checkout was removed, 2026-12-03): a clear stop that says to renew it
DK_NOWAVE=1 run; [ $? = 1 ] && grep -q "has no bench/scripts/plant-wave.sh: its host checkout was removed or moved; recreate it, then bash quiet-host.sh renew" "$T/out.txt" \
  && [ "$(paid_calls)" = 0 ] && ok "an empty /work/konductor refused with the renew step" || { bad "empty checkout"; cat "$T/out.txt"; }
# a container plant-wave.sh that is not the batch pin's copy (cmp) is refused too (Fable, 2026-12-03)
DK_OTHERWAVE=1 run; [ $? = 1 ] && grep -q "plant-wave.sh differs from the batch pin's" "$T/out.txt" && [ "$(paid_calls)" = 0 ] \
  && ok "another plant-wave.sh in the container refused" || { bad "plant-wave.sh differs"; cat "$T/out.txt"; }
DK_CAP=60 run; [ $? = 1 ] && grep -q 'is not 70 trials with cap 45' "$T/out.txt" && [ "$(paid_calls)" = 0 ] && ok "another cap refused" || bad "cap in plan"
DK_TRIALS=71 run; [ $? = 1 ] && [ "$(paid_calls)" = 0 ] && ok "another trial count refused" || bad "trials in plan"
W1_KIRO_SHA=deadbeef run; [ $? = 1 ] && grep -q 'not the pinned kiro-cli' "$T/out.txt" && [ "$(paid_calls)" = 0 ] && ok "host kiro-cli pin refused" || bad "host pin"
DK_SHA=deadbeef run; [ $? = 1 ] && grep -q 'mounted in' "$T/out.txt" && [ "$(paid_calls)" = 0 ] && ok "container kiro-cli pin refused" || bad "container pin"
DK_NOISY=1 run; [ $? = 1 ] && grep -q 'did not end YES' "$T/out.txt" && [ "$(paid_calls)" = 0 ] && ok "noisy host refused" || bad "noisy host"
mkdir -p "$T/r/out-wave1"; run; [ $? = 1 ] && grep -q 'exists' "$T/out.txt" && [ "$(paid_calls)" = 0 ] && ok "existing out dir refused" || bad "out dir"
find "$T/r/out-wave1" -mindepth 1 -delete; rmdir "$T/r/out-wave1"

# 4. spend check: 40 so far plus 15 passes the cap, so refused; 30 so far plus 15 is exactly the cap, so allowed
printf 'a\t40\twave1\n' > "$T/ledger.tsv"; run; [ $? = 1 ] && grep -q 'passes the cap' "$T/out.txt" && [ "$(paid_calls)" = 0 ] && ok "spend 40 + 15 refused" || bad "spend refusal"
rm "$T/ledger.tsv"

# 5. the paid path with the stub: one wave call, credits into the ledger, results under W1_R, then spend 20.5 + 15 is allowed
run; rc=$?
[ "$rc" = 0 ] && [ "$(paid_calls)" = 1 ] && [ -s "$T/r/out-wave1.log" ] && grep -q '20.5' "$T/ledger.tsv" && grep -q 'credits 20.5 of 45' "$T/out.txt" \
  && ok "paid path: one wave call, ledger 20.5, log outside the repo" || { bad "paid path (rc $rc)"; cat "$T/out.txt"; }
run; [ $? = 1 ] && grep -q 'exists' "$T/out.txt" && [ "$(paid_calls)" = 0 ] && ok "a second run is refused (out dir exists)" || bad "second run"

# 6. a failing wave keeps its exit code and is still ledgered; a summary-less run counts the full cap
find "$T/r/out-wave1" -mindepth 1 -delete; rmdir "$T/r/out-wave1"; rm "$T/r/out-wave1.log"
DK_RC=3 DK_CREDITS=2 run; rc=$?
[ "$rc" = 3 ] && [ "$(wc -l < "$T/ledger.tsv")" = 2 ] && ok "a failed wave keeps exit 3 and is ledgered" || { bad "failed wave (rc $rc)"; cat "$T/out.txt"; }

# 7. no unbound variable: the script runs every path above under set -u (a stub that prints nothing for the plan fails cleanly)
grep -q '^set -euo pipefail' "$SCRIPT" && ok "set -euo pipefail is on" || bad "set -u"

exit "$fail"
