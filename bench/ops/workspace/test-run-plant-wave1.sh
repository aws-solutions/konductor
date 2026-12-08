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
  # DK_NOCALL=1: bench stops before its first agent call (the SR-12 refusal of 2026-12-03): only its two start files
  *"plant-wave.sh 1") [ "${DK_NOCALL:-0}" = 1 ] && { mkdir -p "$W1_R/out-wave1"; echo '{}' > "$W1_R/out-wave1/.bench-owner.json"; echo '{}' > "$W1_R/out-wave1/runner.log"; exit 1; }
    # DK_CALLFAIL=1: a run started (its folder and stream exist), then the wave failed with no summary
    [ "${DK_CALLFAIL:-0}" = 1 ] && { mkdir -p "$W1_R/out-wave1/plant-policy/t/1"; echo '{}' > "$W1_R/out-wave1/runner.log"; echo '{}' > "$W1_R/out-wave1/plant-policy/t/1/stream.jsonl"; exit 1; }
    echo "stub wave 1 runs"; mkdir -p "$W1_R/out-wave1"; printf '{"totalCredits": %s}\n' "${DK_CREDITS:-20.5}" > "$W1_R/out-wave1/summary.json"; exit "${DK_RC:-0}" ;;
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
# w1sum LEDGER: the spend, the sum of column 2 (a wave is a reserve row, then a settle row with the difference to its credits; D-369)
w1sum() { awk -F'\t' '{ s += $2 } END { printf "%g", s + 0 }' "$1"; }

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
[ "$rc" = 0 ] && [ "$(paid_calls)" = 1 ] && [ -s "$T/r/out-wave1.log" ] && [ "$(w1sum "$T/ledger.tsv")" = 20.5 ] && [ "$(wc -l < "$T/ledger.tsv")" = 2 ] && sed -n 1p "$T/ledger.tsv" | grep -q "$(printf '\t15\twave1\treserve$')" && grep -q 'counted=20.5 settle$' "$T/ledger.tsv" && grep -q 'credits 20.5 of 45' "$T/out.txt" \
  && ok "paid path: one wave call, a reserve row of 15 then a settle row, ledger 20.5, log outside the repo" || { bad "paid path (rc $rc)"; cat "$T/out.txt"; }
run; [ $? = 1 ] && grep -q 'exists' "$T/out.txt" && [ "$(paid_calls)" = 0 ] && ok "a second run is refused (out dir exists)" || bad "second run"

# 6. a failing wave keeps its exit code and is still ledgered; a summary-less run counts the full cap
find "$T/r/out-wave1" -mindepth 1 -delete; rmdir "$T/r/out-wave1"; rm "$T/r/out-wave1.log"
DK_RC=3 DK_CREDITS=2 run; rc=$?
[ "$rc" = 3 ] && [ "$(wc -l < "$T/ledger.tsv")" = 4 ] && [ "$(w1sum "$T/ledger.tsv")" = 22.5 ] && ok "a failed wave keeps exit 3 and is ledgered" || { bad "failed wave (rc $rc)"; cat "$T/out.txt"; }

# 6b. a wave that stops before its first agent call (its out dir holds only bench's two start files) is ledgered at 0, not
#     the cap (2026-12-03 17:15: SR-12 refused, the ledger counted 45); a failure after a run started still counts the cap
find "$T/r/out-wave1" -mindepth 1 -delete; rmdir "$T/r/out-wave1"; rm -f "$T/r/out-wave1.log"; rm "$T/ledger.tsv"
DK_NOCALL=1 run; rc=$?
[ "$rc" = 1 ] && [ "$(w1sum "$T/ledger.tsv")" = 0 ] && grep -q 'exit 1, no agent call' "$T/ledger.tsv" && grep -q 'stopped before its first agent call' "$T/out.txt" \
  && ok "a wave that stops before any agent call is ledgered at 0" || { bad "no-call wave (rc $rc)"; cat "$T/out.txt" "$T/ledger.tsv"; }
# 6c. a rerun moves such an out dir aside (kept, with its log), then runs the wave
run; rc=$?
# (kept, never deleted: both start files and the log are still there after the new wave ran; Fable 2026-12-03)
[ "$rc" = 0 ] && [ "$(paid_calls)" = 1 ] && compgen -G "$T/r/out-wave1.no-call-*/runner.log" > /dev/null && compgen -G "$T/r/out-wave1.no-call-*/.bench-owner.json" > /dev/null \
  && compgen -G "$T/r/out-wave1.no-call-*.log" > /dev/null \
  && grep -q 'moved aside' "$T/out.txt" && ok "an out dir with no agent call is moved aside and the wave runs" || { bad "no-call move aside (rc $rc)"; cat "$T/out.txt"; }
# 6d. a wave that failed after a run started, with no summary, counts the full cap and its out dir is never moved
find "$T/r/out-wave1" -mindepth 1 -delete; rmdir "$T/r/out-wave1"; rm -f "$T/r/out-wave1.log"; rm "$T/ledger.tsv"
DK_CALLFAIL=1 run; rc=$?
[ "$rc" = 1 ] && [ "$(w1sum "$T/ledger.tsv")" = 45 ] && grep -q 'the ledger counts the full cap 45' "$T/out.txt" \
  && ok "a failure after an agent call counts the full cap" || { bad "call-then-fail (rc $rc)"; cat "$T/out.txt"; }
run; [ $? = 1 ] && grep -q 'exists' "$T/out.txt" && [ "$(paid_calls)" = 0 ] && ok "an out dir with a run in it is not moved aside" || bad "call-then-fail rerun"

# 7. no unbound variable: the script runs every path above under set -u (a stub that prints nothing for the plan fails cleanly)
grep -q '^set -euo pipefail' "$SCRIPT" && ok "set -euo pipefail is on" || bad "set -u"

exit "$fail"
