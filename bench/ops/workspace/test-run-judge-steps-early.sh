#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Stub test of run-judge-steps-early.sh: stub step scripts, a stub aws and a fake waiting owner queue, so no judge call is made.
# Cases: --plan writes nothing and runs nothing; the two steps run in order (the pack rejudge left the list: N5) with the queue's own caps and leave the queue's done
# marks; a rerun skips done steps; a failed step stops; an expired AWS profile stops before a step; it refuses when the chain is not
# running, when the queue is not waiting or already ran a judge step, and on any argument but --plan or --foreground; the caps are
# the same strings as in run-owner-queue.sh; a test override needs a test lock.
#   bash test-run-judge-steps-early.sh
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
SUT=$HERE/run-judge-steps-early.sh
T=$(mktemp -d "${KIROCREW_SCRATCH:-${TMPDIR:-/tmp}}/test-judge-early.XXXX")
trap 'rm -rf "$T"' EXIT
export KONDUCTOR_WS=$T/ws
pass=0
fail() { echo "FAIL: $*"; echo "--- out"; cat "$T/out" 2>/dev/null; echo "--- log"; cat "$T/early.log" 2>/dev/null; echo "--- calls"; cat "$T/calls" 2>/dev/null; exit 1; }
ok() { pass=$((pass + 1)); }
mkdir -p "$T/R/bench/ops/workspace" "$T/bin"
for s in run-pack-rejudge run-explain-probe run-v4-followups; do
  cat > "$T/R/bench/ops/workspace/$s.sh" <<EOF
#!/usr/bin/env bash
T=$T
EOF
  cat >> "$T/R/bench/ops/workspace/$s.sh" <<'EOF'
n=$(basename "$0" .sh)
echo "$n $* caps=PACK:${PACK_CAP:-} EXPLAIN:${EXPLAIN_CAP:-} PAIR:${PAIR_CAP:-} OWN_LOCK:${OWN_LOCK:-} S:${S:-} LOADMAX:${JUDGE_LOAD_MAX:-} PAUSELOG:${JUDGE_PAUSE_LOG:-} NICE:$(nice)" >> "$T/calls"
[ -e "$T/fail-$n" ] && { echo "STOP: stub failure"; exit 1; }
exit 0
EOF
done
printf '#!/bin/sh\n[ -e %s/aws-expired ] && exit 255\nexit 0\n' "$T" > "$T/bin/aws"; chmod +x "$T/bin/aws"
# R is a git checkout whose owner queue waits for this script's lock (the pass 7 queue); the queue log names R's head.
echo '# the queue waits while /var/tmp/konductor-judge-early.lock is held' > "$T/R/bench/ops/workspace/run-owner-queue.sh"
git -C "$T/R" init -q && git -C "$T/R" add -A && git -C "$T/R" -c user.email=t@t -c user.name=t commit -qm stub || fail "git init"
RHEAD=$(git -C "$T/R" rev-parse --short HEAD)
# A later commit on R (a fix that came after the queue started): the queue's own start commit still has the early-lock wait.
echo fix > "$T/R/fix.txt"; git -C "$T/R" add fix.txt && git -C "$T/R" -c user.email=t@t -c user.name=t commit -qm fix || fail "git fix commit"
fresh() {
  rm -rf "$T/Q" "$T/calls" "$T/early.log" "$T"/fail-* "$T/aws-expired"; mkdir -p "$T/Q"; : > "$T/calls"
  printf '%s\n' "[2026-12-01T01:00] queue: start (R $T/R at $RHEAD)" '[2026-12-01T01:00] waiting for the study chain (x held); checking every 300 s' > "$T/qlog"
}
hold_chain() { exec 7> "$T/rest.lock"; flock -n 7 || fail "test could not take the rest lock"; }
free_chain() { exec 7>&-; }
run() {
  PATH=$T/bin:$PATH EARLY_LOCK=$T/early.lock EARLY_LOG=$T/early.log R=$T/R QDIR=$T/Q QLOG=$T/qlog REST_LOCK=$T/rest.lock \
    bash "$SUT" "$@" > "$T/out" 2>&1
}
order() { awk '{ print $1 }' "$T/calls" | paste -sd' ' -; }

hold_chain
# 1. --plan: the three steps, their caps and the checks; nothing written, nothing run
fresh; run --plan || fail "--plan exit"
grep -q 'pack rejudge' "$T/out" && fail '--plan still lists the pack rejudge'
for s in 'explain probe: USD 1' 'pairwise: USD 5' 'the study chain: running' 'owner queue: waiting'; do grep -q "$s" "$T/out" || fail "--plan lacks '$s'"; done
[ ! -s "$T/calls" ] && [ ! -e "$T/early.log" ] && [ -z "$(ls "$T/Q")" ] || fail "--plan ran or wrote"
ok
# 2. the three steps in order, each with its own cap in a clean environment, and the queue's done marks after each
fresh; PACK_CAP=40 PAIR_CAP=50 run --foreground || fail "exit: $(tail -3 "$T/out")"
[ "$(order)" = 'run-explain-probe run-v4-followups' ] || fail "order: $(order)"
grep -q '^run-explain-probe  caps=PACK: EXPLAIN:1.00 PAIR: OWN_LOCK: S: ' "$T/calls" && grep -q '^run-v4-followups pairwise --foreground caps=PACK: EXPLAIN: PAIR:5 OWN_LOCK: S: ' "$T/calls" || fail "caps: $(cat "$T/calls")"
# the timing rule: every step at nice 19, and its judge calls pause while the load is 4 or more, logged to the early log
[ "$(grep -c "LOADMAX:4 PAUSELOG:$T/early.log NICE:19$" "$T/calls")" = 2 ] || fail "nice or load gate: $(cat "$T/calls")"
for m in explain-probe pairwise; do [ -e "$T/Q/$m.done" ] || fail "no $m.done"; done
[ "$(grep -c ': ok$' "$T/early.log")" = 2 ] && grep -q 'all 2 judge steps done' "$T/early.log" || fail "log: $(cat "$T/early.log")"
ok
# 3. a rerun skips the done steps
: > "$T/calls"; run --foreground || fail "rerun exit"
[ ! -s "$T/calls" ] && [ "$(grep -c 'skipped (done)' "$T/early.log")" = 2 ] || fail "rerun called a step"
ok
# 4. a failed step stops: no later step, no mark for it
fresh; touch "$T/fail-run-explain-probe"; run --foreground && fail "a failed step exited 0"
[ "$(order)" = 'run-explain-probe' ] && [ ! -e "$T/Q/explain-probe.done" ] && grep -q 'explain probe (USD 1): FAILED' "$T/early.log" || fail "failure: $(cat "$T/early.log")"
ok
# 5. an expired AWS profile stops before the step, with no retry
fresh; touch "$T/aws-expired"; run --foreground && fail "expired AWS exited 0"
[ ! -s "$T/calls" ] && grep -q 'STOP: AWS profile default is expired or missing before explain probe' "$T/early.log" || fail "aws"
ok
# 6. refusals: the queue is not waiting, or already ran a judge step; any other argument
fresh; echo '[2026-12-01T03:00] explain probe (USD 1): start' >> "$T/qlog"; run --foreground && fail "ran while the queue is mid-step"
[ ! -s "$T/calls" ] && grep -q 'REFUSED: the owner queue is not waiting' "$T/out" || fail "queue busy"
fresh; run --cap 9; [ $? = 64 ] && [ ! -s "$T/calls" ] || fail "an extra flag was not refused"
env -u EARLY_LOCK R=$T/R bash "$SUT" --plan > "$T/out" 2>&1; [ $? = 2 ] && grep -q 'test override' "$T/out" || fail "override without a test lock"
ok
# 6b. the running queue is not the pass 7 queue (it started at another head, or its script has no early-lock wait): refuse
fresh; printf '%s\n' '[2026-11-30T22:42] queue: start (R x at 294938f2e)' '[2026-11-30T22:42] waiting for the study chain (x held); checking every 300 s' > "$T/qlog"
run --foreground && fail "ran beside a queue that does not wait for this script"
[ ! -s "$T/calls" ] && grep -q 'REFUSED: the running owner queue started at 294938f2e, which is not in' "$T/out" || fail "old queue: $(cat "$T/out")"
# a queue that started at a commit of R whose queue script has no early-lock wait: refuse
MAINB=$(git -C "$T/R" rev-parse --abbrev-ref HEAD); git -C "$T/R" checkout -q -b nowait
printf 'no wait here\n' > "$T/R/bench/ops/workspace/run-owner-queue.sh"; git -C "$T/R" -c user.email=t@t -c user.name=t commit -qam nowait; NOWAIT=$(git -C "$T/R" rev-parse --short HEAD)
git -C "$T/R" checkout -q "$MAINB"
fresh; printf '%s\n' "[2026-11-30T22:42] queue: start (R x at $NOWAIT)" '[2026-11-30T22:42] waiting for the study chain (x held); checking every 300 s' > "$T/qlog"
run --foreground && fail "ran beside a queue whose script has no early-lock wait"
[ ! -s "$T/calls" ] && grep -q "REFUSED: the running owner queue started at $NOWAIT" "$T/out" || fail "no-wait queue: $(cat "$T/out")"
fresh; run --plan; grep -q 'order: run this after the pass 7 restart' "$T/out" && grep -q 'owner queue: the pass 7 version' "$T/out" || fail "--plan order: $(cat "$T/out")"
ok
# 6c. the queue started at an older commit of R (R holds a later fix): it is the pass 7 queue, so the steps run from R
fresh; [ "$RHEAD" != "$(git -C "$T/R" rev-parse --short HEAD)" ] || fail "test setup: R did not move past the queue start"
run --foreground || fail "refused a queue that started at an older commit of R: $(cat "$T/out")"
[ "$(awk '{ print $1 }' "$T/calls" | paste -sd' ' -)" = 'run-explain-probe run-v4-followups' ] || fail "6c calls: $(cat "$T/calls")"
ok
# 7. the chain is not running (rest.lock free): the queue runs these itself, so refuse
free_chain; fresh; run --foreground && fail "ran with the chain over"
[ ! -s "$T/calls" ] && grep -q 'REFUSED: the study chain is not running' "$T/out" || fail "chain over: $(cat "$T/out")"
hold_chain
ok
# 8. the caps are the queue's own: the env strings match the queue's STEPS lines
! grep -q 'run-pack-rejudge.sh --foreground' "$HERE/run-owner-queue.sh" "$SUT" || fail 'a dead run-pack-rejudge.sh call (no step A or B) is left'
for e in 'EXPLAIN_CAP=1.00' 'PAIR_CAP=5'; do
  grep -q "|$e|" "$HERE/run-owner-queue.sh" && grep -q "|$e|" "$SUT" || fail "cap $e differs from run-owner-queue.sh"
done
ok
# no workspace set: STOP with what to set, before any step (DEBT D-343)
fresh; KONDUCTOR_WS= run --plan; [ $? = 2 ] && grep -q 'set KONDUCTOR_WS' "$T/out" && [ ! -s "$T/calls" ] || fail "an unset KONDUCTOR_WS did not stop"
ok
free_chain
echo "ALL PASS ($pass cases)"
