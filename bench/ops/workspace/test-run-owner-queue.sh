#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Stub test of run-owner-queue.sh: stub step scripts, a stub aws and a stub kiro-cli stand in, so no model call or spend happens.
# Cases: --plan prints the order and caps and writes nothing; any other flag is refused; a test override without a test lock
# refuses; the paid path waits for the study chain's lock, freezes and checks the v5q arm, runs the nine steps in order with
# the approved caps (an owner shell's exported cap is ignored) and the D-334 --plan before --go --cap 90; a rerun skips every
# done step; a failed step stops the queue; an expired AWS profile stops it before a judge step; a wrong arm hash or kiro-cli
# sha stops it; a high load stops it before D-334; the summary and the one-line log say what happened.
#   bash test-run-owner-queue.sh
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
SUT=$HERE/run-owner-queue.sh
T=$(mktemp -d "${KIROCREW_SCRATCH:-${TMPDIR:-/tmp}}/test-owner-queue.XXXX")
trap 'rm -rf "$T"' EXIT
export KONDUCTOR_WS=$T/ws
pass=0
fail() { echo "FAIL: $*"; echo "--- out"; cat "$T/out" 2>/dev/null; echo "--- log"; cat "$T/q.log" 2>/dev/null; echo "--- calls"; cat "$T/calls" 2>/dev/null; exit 1; }
ok() { pass=$((pass + 1)); }

# A fake repo R (a clean git checkout) with stub step scripts that log their name, arguments and caps to $T/calls.
mkdir -p "$T/R/bench/ops/workspace" "$T/bin"
for s in run-v4-followups.sh run-pack-rejudge.sh run-explain-probe.sh run-debt-d334-recheck.sh; do
  cat > "$T/R/bench/ops/workspace/$s" <<EOF
#!/usr/bin/env bash
T=$T
EOF
  cat >> "$T/R/bench/ops/workspace/$s" <<'EOF'
name=$(basename "$0" .sh)
echo "$name $* caps=PACK:${PACK_CAP:-} EXPLAIN:${EXPLAIN_CAP:-} PAIR:${PAIR_CAP:-} CARD:${CARD_CAP:-}/${CARD_RUN_LIMIT:-} L1:${L1_CAP:-} SP:${SP_CAP:-}/${SP_LIMIT:-} PO:${PO_CAP:-}/${PO_LIMIT:-} V5Q:${V5Q_CAP:-}/${V5Q_JUDGE_CAP:-}/${V5Q_LIMIT_VANILLA:-}/${V5Q_LIMIT_ADAPTIVE:-} S:${S:-} OWN_LOCK:${OWN_LOCK:-} WS:${KONDUCTOR_WS:-}" >> "$T/calls"
key="$name-${1:-}"
[ "$name $1 $2" = "run-v4-followups skillprobe --plan" ] && echo "fit: 5 of the 10 runs left are sure to start (worst case 30 each, 157.84 left of 270); the other 5 start only while earlier runs cost less: x r1"
if [ "$name $1 $2" = "run-v4-followups v5q --plan" ]; then
  mkdir -p "$T/S/followup/v5q"; echo "{\"variantHash\":\"$(cat "$T/hash")\"}" > "$T/S/followup/v5q/plan.json"
fi
[ -e "$T/fail-$key" ] && { echo "STOP: stub failure"; exit 1; }
[ -e "$T/partial-$key" ] && [ "${2:-}" = --foreground ] && { echo "[17:08] CAP STOP: cap: 258.02 credits spent of 270"; echo "[17:08] PARTIAL: $1: 9 of 18 runs done, spent 258.02 of 270 credits; not run: t9 v5q r1"; exit 4; }
exit 0
EOF
  chmod +x "$T/R/bench/ops/workspace/$s"
done
git -C "$T/R" init -q && git -C "$T/R" add -A && git -C "$T/R" -c user.email=t@t -c user.name=t commit -qm stub || fail "git init"
printf '#!/bin/sh\nexit 0\n' > "$T/kiro"; chmod +x "$T/kiro"
KSHA=$(sha256sum "$T/kiro" | cut -d' ' -f1)
printf '#!/bin/sh\n[ -e %s/aws-expired ] && exit 255\nexit 0\n' "$T" > "$T/bin/aws"; chmod +x "$T/bin/aws"
GOOD=57e487c3199ad3fe0cd61337c1f8f6695682dc688e7de167b32b8bb9f938e420

fresh() {
  rm -rf "$T/S" "$T/Q" "$T/q.log" "$T/calls" "$T"/fail-* "$T"/partial-* "$T/aws-expired"; mkdir -p "$T/S"
  echo "$GOOD" > "$T/hash"; echo "0.50 0.40 0.30 1/100 1" > "$T/load"; : > "$T/calls"
}
run() {
  PATH=$T/bin:$PATH QUEUE_LOCK=$T/queue.lock R=$T/R S=$T/S QDIR=$T/Q QLOG=$T/q.log REST_LOCK=$T/rest.lock POLL_S=${POLL_T:-1} \
    KBIN=$T/kiro KBIN_SHA=${KBIN_SHA_T:-$KSHA} LOAD_FILE=$T/load LOAD_WAIT_MAX=${LOAD_MAX_T:-2} EARLY_LOCK=$T/early.lock bash "$SUT" "$@" > "$T/out" 2>&1
}
calls() { grep -c . "$T/calls"; }
order() { awk '{ a = $2; if (a ~ /^caps=/) a = ""; print $1 "-" a }' "$T/calls" | paste -sd' ' -; }
FULL='run-v4-followups-v5q run-explain-probe- run-v4-followups-pairwise run-v4-followups-l1probe run-v4-followups-skillprobe run-v4-followups-skillprobe run-v4-followups-planonly run-v4-followups-v5q run-v4-followups-carddemo run-debt-d334-recheck---plan run-debt-d334-recheck---go'

# 1. --plan: the order and the caps, nothing written, no step called
fresh; run --plan || fail "--plan exit"
grep -q 'pack rejudge' "$T/out" && fail '--plan still lists the pack rejudge (N5: it is two owner steps now)'
for s in 'explain probe' 'USD 1' 'pairwise' 'USD 5' 'l1probe' 'skillprobe' '270 credits' 'planonly' '30 credits' 'v5q' '1200 credits and USD 10' 'carddemo' '400 credits' 'D-334' '90 counted credits' '57e487c3199a'; do
  grep -q "$s" "$T/out" || fail "--plan lacks '$s'"
done
[ ! -e "$T/Q" ] && [ ! -e "$T/q.log" ] && [ "$(calls)" = 0 ] || fail "--plan wrote or ran"
ok
# 2. a cap flag or any other argument is refused; no step called
fresh; run --cap 500; [ $? = 64 ] && [ "$(calls)" = 0 ] || fail "an extra flag was not refused"
fresh; run --foreground --cap 9; [ $? = 64 ] && [ "$(calls)" = 0 ] || fail "--foreground --cap was not refused"
ok
# 3. a test override without a test QUEUE_LOCK refuses before anything (the owner's real queue lock is never taken)
for ov in "R=$T/R" "S=$T/S" "QDIR=$T/Q" "KBIN=$T/kiro" "POLL_S=1" "REST_LOCK=$T/x"; do
  env -u QUEUE_LOCK "$ov" bash "$SUT" --plan > "$T/out" 2>&1; rc=$?
  [ "$rc" = 2 ] && grep -q 'test override' "$T/out" || fail "$ov without QUEUE_LOCK did not refuse (exit $rc)"
done
ok
# 4. the paid path: every step once, in order, with the approved caps; an exported owner cap does not leak in
fresh; V5Q_CAP=5000 SP_CAP=999 PACK_CAP=40 run --foreground || fail "paid exit: $(tail -3 "$T/out")"
[ "$(order)" = "$FULL" ] || fail "order: $(order)"
! grep -q '^run-pack-rejudge' "$T/calls" || fail "the queue still calls run-pack-rejudge.sh"
grep -q '^run-explain-probe  caps=PACK: EXPLAIN:1.00 ' "$T/calls" || fail "explain cap"
grep -q '^run-v4-followups pairwise --foreground caps=.*PAIR:5 ' "$T/calls" || fail "pairwise cap"
grep -q '^run-v4-followups l1probe --foreground caps=.*L1:5 ' "$T/calls" || fail "l1probe cap"
grep -q '^run-v4-followups skillprobe --foreground caps=.*SP:270/30 ' "$T/calls" || fail "skillprobe cap"
grep -q '^run-v4-followups planonly --foreground caps=.*PO:30/10 ' "$T/calls" || fail "planonly cap"
grep -q '^run-v4-followups v5q --foreground caps=.*V5Q:1200/10/30/80 ' "$T/calls" || fail "v5q cap: $(grep 'v5q --foreground' "$T/calls")"
grep -q '^run-v4-followups carddemo --foreground caps=.*CARD:400/270 ' "$T/calls" || fail "carddemo cap"
grep -q '^run-debt-d334-recheck --go --cap 90 caps=' "$T/calls" || fail "d334 cap"
! grep -q '5000\|999\|PACK:40' "$T/calls" || fail "an exported cap leaked into a step"
! grep -q "S:$T/S\|OWN_LOCK:[^ ]" "$T/calls" || fail "a test override leaked into a step"
grep -q 'WS:/' "$T/calls" || fail "KONDUCTOR_WS not passed"
[ "$(grep -c ': ok$' "$T/q.log")" = 8 ] && grep -q 'queue: all 8 steps done' "$T/q.log" || fail "log lines: $(cat "$T/q.log")"
[ "$(grep -c '^ok ' "$T/Q/summary.txt")" = 8 ] || fail "summary: $(cat "$T/Q/summary.txt")"
ok
# 5. a rerun skips every done step and calls nothing
: > "$T/calls"; run --foreground || fail "rerun exit"
[ "$(calls)" = 0 ] && [ "$(grep -c ': skipped (done)' "$T/q.log")" = 8 ] || fail "rerun: $(calls) calls"
ok
# 6. a failed step stops the queue: nothing after it runs, the log and summary say where, the exit is not 0
fresh; touch "$T/fail-run-v4-followups-skillprobe"; run --foreground && fail "a failed step exited 0"
[ "$(order)" = 'run-v4-followups-v5q run-explain-probe- run-v4-followups-pairwise run-v4-followups-l1probe run-v4-followups-skillprobe run-v4-followups-skillprobe' ] || fail "after a failure: $(order)"
grep -q 'skillprobe (270 credits, 30 a run): FAILED (exit 1)' "$T/q.log" && grep -q 'skillprobe fit: 5 of the 10 runs left are sure to start' "$T/q.log" && grep -q '^FAILED skillprobe' "$T/Q/summary.txt" && grep -q '^not run planonly' "$T/Q/summary.txt" || fail "failure lines: $(cat "$T/q.log")"
# and the rerun resumes at the failed step
rm -f "$T/fail-run-v4-followups-skillprobe"; : > "$T/calls"; run --foreground || fail "resume exit"
[ "$(order)" = 'run-v4-followups-v5q run-v4-followups-skillprobe run-v4-followups-skillprobe run-v4-followups-planonly run-v4-followups-v5q run-v4-followups-carddemo run-debt-d334-recheck---plan run-debt-d334-recheck---go' ] || fail "resume order: $(order)"
ok
# 7. an expired AWS profile stops the queue before the first judge step, with one clear line and no retry
fresh; touch "$T/aws-expired"; run --foreground && fail "expired AWS exited 0"
[ "$(order)" = 'run-v4-followups-v5q' ] && grep -q 'STOP: AWS profile default is expired or missing before explain probe' "$T/q.log" || fail "aws stop: $(order) $(cat "$T/q.log")"
ok
# 8. a wrong arm hash or a wrong kiro-cli sha stops the queue before any paid step
fresh; echo 99525e679f17aaaa > "$T/hash"; run --foreground && fail "wrong arm exited 0"
[ "$(order)" = 'run-v4-followups-v5q' ] && grep -q 'STOP: the frozen v5q arm is 99525e679f17' "$T/q.log" || fail "arm stop: $(cat "$T/q.log")"
fresh; KBIN_SHA_T=deadbeef run --foreground && fail "wrong pin exited 0"
[ "$(calls)" = 0 ] && grep -q 'STOP: .* is not the pinned kiro-cli' "$T/q.log" || fail "pin stop: $(cat "$T/q.log")"
ok
# 9. a load of 4 or more before D-334 waits LOAD_WAIT_MAX polls, then stops (D-334 refuses at that load)
fresh; echo "7.10 6.00 5.00 1/100 1" > "$T/load"; run --foreground && fail "high load exited 0"
! grep -q 'd334-recheck --go' "$T/calls" && grep -q 'STOP: the load stayed at 4 or more' "$T/q.log" || fail "load stop: $(cat "$T/q.log")"
ok
# 10. the study chain holds its lock: the queue waits, logs it once, and goes on when the lock is free
fresh; exec 7> "$T/rest.lock"; flock -n 7 || fail "test could not take the rest lock"
(exec 7>&-; run --foreground) & qpid=$!
sleep 3; [ "$(calls)" = 0 ] || fail "a step ran while the chain held its lock"
exec 7>&-
wait "$qpid" || fail "queue after the wait: $(tail -3 "$T/out")"
grep -q 'waiting for the study chain' "$T/q.log" && grep -q 'study chain ended' "$T/q.log" && [ "$(order)" = "$FULL" ] || fail "wait: $(cat "$T/q.log")"
ok
# 10b. a queue that started on one arm and waits on the chain while its checkout moves to a new arm (pass 6): when the chain
#      ends, the free freeze builds the new arm, the hash check fails and the queue stops before any paid step
fresh; exec 7> "$T/rest.lock"; flock -n 7 || fail "test could not take the rest lock"
(exec 7>&-; run --foreground) & qpid=$!
sleep 2; echo 1111222233334444aaaa > "$T/hash"
exec 7>&-
wait "$qpid" && fail "a queue whose arm moved exited 0"
[ "$(order)" = 'run-v4-followups-v5q' ] && grep -q 'STOP: the frozen v5q arm is 1111222233334444aaaa, not 57e487c3199a' "$T/q.log" || fail "moved arm: $(order) $(cat "$T/q.log")"
[ "$(tail -n 1 "$T/Q/summary.txt")" = 'queue: stopped' ] && ! ls "$T/Q"/*.done > /dev/null 2>&1 || fail "moved arm summary: $(cat "$T/Q/summary.txt")"
ok
# 10c. the early judge steps hold their lock when a step comes up: the queue waits, then re-reads the done mark and skips the step
#      the early run finished (no double start of a judge step)
fresh; exec 5> "$T/early.lock"; flock -n 5 || fail "test could not take the early lock"
(exec 5>&-; run --foreground) & qpid=$!
sleep 2; [ ! -s "$T/calls" ] || [ "$(order)" = 'run-v4-followups-v5q' ] || fail "a step ran while the early lock was held: $(order)"
touch "$T/Q/explain-probe.done"; exec 5>&-
wait "$qpid" || fail "queue after the early wait: $(tail -3 "$T/out")"
grep -q 'explain probe: waiting for the early judge steps' "$T/q.log" && grep -q 'explain probe: skipped (done)' "$T/q.log" && ! grep -q '^run-explain-probe' "$T/calls" || fail "early wait: $(cat "$T/q.log")"
ok
# 11. a second queue refuses while one runs (the queue lock)
fresh; exec 6> "$T/queue.lock"; flock -n 6 || fail "test could not take the queue lock"
run --foreground && fail "a second queue ran"
[ "$(calls)" = 0 ] && grep -q 'another owner queue' "$T/out" || fail "second queue: $(cat "$T/out")"
exec 6>&-
ok
# no workspace set: STOP with what to set, before any step (DEBT D-343: no host path in committed code)
fresh; KONDUCTOR_WS= run --plan; [ $? = 2 ] && grep -q 'set KONDUCTOR_WS' "$T/out" && [ "$(calls)" = 0 ] || fail "an unset KONDUCTOR_WS did not stop"

# a step that stops at its own cap with runs left (exit 4, a PARTIAL line) is done (partial): the queue goes on to every later
# step, the summary and the log say partial with the runs not run, and the queue ends with its done line (all its steps); a rerun skips it
fresh; touch "$T/partial-run-v4-followups-skillprobe"; run --foreground || fail "a partial step stopped the queue: $(tail -3 "$T/out")"
[ "$(order)" = "$FULL" ] || fail "partial order: $(order)"
grep -q '^done (partial: skillprobe: 9 of 18 runs done, spent 258.02 of 270 credits; not run: t9 v5q r1) skillprobe (270 credits, 30 a run)$' "$T/Q/summary.txt" || fail "summary: $(cat "$T/Q/summary.txt")"
[ "$(tail -n 1 "$T/Q/summary.txt")" = 'queue: all 8 steps done' ] || fail "end line: $(tail -n 1 "$T/Q/summary.txt")"
grep -q 'skillprobe (270 credits, 30 a run): done (partial: skillprobe: 9 of 18' "$T/q.log" && ! grep -q FAILED "$T/q.log" || fail "log: $(grep skillprobe "$T/q.log")"
: > "$T/calls"; run --foreground || fail "rerun after partial"; [ "$(calls)" = 0 ] || fail "the rerun ran a step again: $(cat "$T/calls")"
ok
echo "ALL PASS ($pass cases)"
