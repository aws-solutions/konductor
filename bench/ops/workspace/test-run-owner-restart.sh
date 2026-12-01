#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Stub test of run-owner-restart.sh: fake waiting jobs, fake git checkouts of a fake origin, stub queue and study scripts, a stub
# aws and kiro-cli, and a stub arm check, so no model call, no spend and no real process is touched.
# Cases: --plan writes nothing and stops nothing; a job that is not waiting (a child other than sleep, or a last log line that is
# not a wait line) makes it refuse before it stops anything; a dirty tree, a wrong arm hash or an expired AWS profile refuses
# before it stops anything; the full path stops R then the queue, fast-forwards both trees, checks both --plan outputs, starts
# the queue, then R, then T when its script exists; any other argument is refused; a test override needs a test lock.
#   bash test-run-owner-restart.sh
set -u
HERE=$(cd "$(dirname "$0")" && pwd)
SUT=$HERE/run-owner-restart.sh
T=$(mktemp -d "${KIROCREW_SCRATCH:-${TMPDIR:-/tmp}}/test-owner-restart.XXXX")
pids=()
cleanup() { for p in "${pids[@]}"; do kill "$p" 2>/dev/null; pkill -P "$p" 2>/dev/null; done; [ -s "$T/kids" ] && kill $(cat "$T/kids") 2>/dev/null; rm -rf "$T"; }
trap cleanup EXIT
export KONDUCTOR_WS=$T/ws
pass=0
fail() { echo "FAIL: $*"; echo "--- out"; cat "$T/out" 2>/dev/null; echo "--- log"; cat "$T/restart.log" 2>/dev/null; echo "--- calls"; cat "$T/calls" 2>/dev/null; exit 1; }
ok() { pass=$((pass + 1)); }
G() { git -c user.email=t@t -c user.name=t "$@"; }
HASH=e978eb0f999a1ed9de04ca3468ebbdb07b79f879e71b7f6b5252b6b79f4be8d0
mkdir -p "$T/bin"
printf '#!/bin/sh\nexit 0\n' > "$T/kiro"; chmod +x "$T/kiro"; KSHA=$(sha256sum "$T/kiro" | cut -d' ' -f1)
printf '#!/bin/sh\n[ -e %s/aws-expired ] && exit 255\nexit 0\n' "$T" > "$T/bin/aws"; chmod +x "$T/bin/aws"
# The arm check stub: prints the hash; with gap-queue or gap-refs it also moves that job on, as if it left its wait during the build.
cat > "$T/armcheck.sh" <<EOF
[ -e $T/gap-queue ] && echo '[19:10] study chain ended; last line of its log: all done' >> $T/qlog
[ -e $T/gap-refs ] && echo '[19:10] the owner queue is over: starting' >> $T/rlog
cat $T/hash
EOF

# The fake origin: commit A (the old trees), commit B (pass 6, with the stub scripts the restart runs).
stub() { # stub NAME: a step script that answers --plan with the lines the restart reads, and logs a start
  cat > "$1" <<EOF
#!/usr/bin/env bash
T=$T
EOF
  cat >> "$1" <<'EOF'
n=$(basename "$0" .sh)
echo "$n ${1:-start} $0" >> "$T/where"
if [ "${1:-}" = --plan ]; then
  echo "$n $1" >> "$T/calls"
  [ -e "$T/plan-bad-$n" ] && { echo "check: kiro-cli pin: NO"; exit 0; }
  case "$n" in
    run-owner-queue) echo "v5q arm: must freeze as $(cut -c1-12 "$T/hash") (now: not frozen yet)"; echo "check: kiro-cli pin: ok"; echo "check: x clean: yes"; echo "check: AWS profile default: ok" ;;
    run-refs-split) echo "arms: the frozen v5q arm (variant hash $(cut -c1-12 "$T/hash")) plus the five split skills"; echo "check: kiro-cli pin: ok"; echo "check: no frozen v5q arm at x (the owner queue freezes it) (a paid start would stop)" ;;
    *) echo "study T plan"; echo "check: kiro-cli pin: ok" ;;
  esac
  exit 0
fi
echo "$n start $*" >> "$T/calls"
[ "$n" = run-owner-queue ] && [ ! -e "$T/queue-silent" ] && echo "[$(date -u +%H:%M)] queue: start (R x at y)" >> "$T/qlog"
# A started job lives on detached, as the real queue and studies do: it keeps every fd it was given.
sleep 30 > /dev/null 2>&1 < /dev/null & echo $! >> "$T/kids"
echo "$n started (pid 4242)"
EOF
  chmod +x "$1"
}
mk_origin() {
  rm -rf "$T/origin" "$T/v5p4" "$T/refs" "$T/self" "$T/tail"
  G init -q -b feat/bench-pilot-nk "$T/origin"
  mkdir -p "$T/origin/bench/ops/workspace"; echo a > "$T/origin/f"; G -C "$T/origin" add -A; G -C "$T/origin" commit -qm A
  A=$(git -C "$T/origin" rev-parse HEAD)
  for s in run-owner-queue run-refs-split; do stub "$T/origin/bench/ops/workspace/$s.sh"; done
  [ "${WITH_T:-0}" = 1 ] && stub "$T/origin/bench/ops/workspace/run-study-t.sh"
  git clone -q "$T/origin" "$T/refs"; git -C "$T/refs" checkout -q --detach "$A"
  echo b > "$T/origin/f"; G -C "$T/origin" add -A; G -C "$T/origin" commit -qm B
  B=$(git -C "$T/origin" rev-parse HEAD)
  for d in v5p4 self tail; do git clone -q "$T/origin" "$T/$d"; done
  git -C "$T/v5p4" checkout -q --detach "$A"; git -C "$T/self" checkout -q --detach "$B"; git -C "$T/tail" checkout -q --detach "$A"
}
# fake_job NAME LOG LINE: a waiting job (a bash process named like the real one, with only a sleep child) whose log ends with LINE.
fake_job() {
  local name=$1 log=$2 line=$3
  mkdir -p "$T/jobs"
  printf '#!/usr/bin/env bash\nsleep 300\n' > "$T/jobs/$name"
  echo "$line" >> "$log"
  bash "$T/jobs/$name" --foreground & pids+=("$!")
}
fresh() {
  for p in "${pids[@]}"; do kill "$p" 2>/dev/null; pkill -P "$p" 2>/dev/null; done; pids=()
  rm -f "$T/calls" "$T/restart.log" "$T/qlog" "$T/rlog" "$T"/plan-bad-* "$T/aws-expired" "$T/queue-silent" "$T/gap-queue" "$T/gap-refs" "$T/where"; rm -rf "$T/Q" "$T/tail-runs"; mkdir -p "$T/Q"; : > "$T/calls"
  echo "$HASH" > "$T/hash"
  mk_origin
  fake_job run-owner-queue.sh "$T/qlog" '[2026-11-30T18:50] waiting for the study chain (x held); checking every 300 s'
  fake_job run-refs-split.sh "$T/rlog" '[21:21] waiting for the owner queue (running; x); checking every 300s'
  sleep 0.5
}
run() {
  PATH=$T/bin:$PATH RESTART_LOCK=$T/restart.lock RESTART_LOG=$T/restart.log V5P4=$T/v5p4 REFS=$T/refs SELF=$T/self PASS_COMMIT=$B \
    QUEUE_PAT="$T/jobs/run-owner-queue.sh --foreground" REFS_PAT="$T/jobs/run-refs-split.sh --foreground" QLOG=$T/qlog RLOG=$T/rlog \
    ARMCHECK="bash $T/armcheck.sh" QDIR=$T/Q KBIN=$T/kiro KBIN_SHA=$KSHA STOP_WAIT=5 QSTART_WAIT=3 EARLY_LOCK=$T/early.lock TAIL=$T/tail TAIL_RUNS=$T/tail-runs bash "$SUT" "$@" > "$T/out" 2>&1
}
alive() { local n=0 p; for p in "${pids[@]}"; do kill -0 "$p" 2>/dev/null && n=$((n + 1)); done; echo "$n"; }
head_of() { git -C "$T/$1" rev-parse HEAD; }

# 1. --plan: names both jobs as waiting, the trees and their targets, the checks and the starts; stops nothing, moves nothing, starts nothing
fresh; run --plan || fail "--plan exit"
grep -q 'owner queue: pid [0-9]* waiting' "$T/out" && grep -q 'study R: pid [0-9]* waiting' "$T/out" && grep -q "would fast-forward $T/v5p4" "$T/out" && grep -q 'study T: not built' "$T/out" || fail "--plan text"
[ "$(alive)" = 2 ] && [ "$(head_of v5p4)" = "$A" ] && [ ! -s "$T/calls" ] && [ ! -e "$T/restart.log" ] || fail "--plan stopped, moved, started or logged"
ok
# 2. any argument but --plan is refused; a test override without a test lock refuses
fresh; run --cap 999; [ $? = 64 ] && [ "$(alive)" = 2 ] || fail "an extra flag was not refused"
env -u RESTART_LOCK V5P4=$T/v5p4 bash "$SUT" --plan > "$T/out" 2>&1; [ $? = 2 ] && grep -q 'test override' "$T/out" || fail "override without a test lock"
ok
# 3. a job that is not waiting: a child that is not sleep, or a last log line that is not a wait line; nothing stopped or moved
fresh; echo '[19:00] pack rejudge (USD 4): start' >> "$T/qlog"; run && fail "ran with the queue mid-step"
grep -q 'REFUSED: owner queue is not waiting' "$T/out" && [ "$(alive)" = 2 ] && [ "$(head_of v5p4)" = "$A" ] || fail "mid-step log"
fresh; printf '#!/usr/bin/env bash\nnode -e "setTimeout(()=>{},300000)"\n' > "$T/jobs/busy.sh"; kill "${pids[1]}"; pkill -P "${pids[1]}"
cp "$T/jobs/busy.sh" "$T/jobs/run-refs-split.sh"; bash "$T/jobs/run-refs-split.sh" --foreground & pids[1]=$!; sleep 0.5
run && fail "ran with study R running a child"
grep -q 'REFUSED: study R is not waiting' "$T/out" && [ "$(head_of refs)" = "$A" ] || fail "busy child: $(cat "$T/out")"
ok
# 4. a dirty tree, a wrong arm hash or an expired AWS profile refuses before anything is stopped
fresh; echo x > "$T/refs/dirty"; run && fail "ran with a dirty tree"
grep -q "REFUSED: $T/refs has local changes" "$T/out" && [ "$(alive)" = 2 ] || fail "dirty"
fresh; echo e0f63c70b90d0141c110df1cb73411480967f81ddbd183fab548c49ca5209593 > "$T/hash"; run && fail "ran with the old arm"
grep -q 'REFUSED: the arm builds as e0f63c70b90d, not the pass 9 arm e978eb0f999a' "$T/out" && [ "$(alive)" = 2 ] || fail "arm"
fresh; touch "$T/aws-expired"; run && fail "ran with expired AWS"
grep -q 'REFUSED: AWS profile default is expired' "$T/out" && [ "$(alive)" = 2 ] || fail "aws"
ok
# 5. the full path: R then the queue stopped, both trees fast-forwarded, both plans checked, the queue then R started; T skipped (not built)
fresh; run || fail "restart exit: $(tail -3 "$T/out")"
[ "$(alive)" = 0 ] && [ "$(head_of v5p4)" = "$B" ] && [ "$(head_of refs)" = "$B" ] || fail "not stopped or not moved"
[ "$(paste -sd' ' "$T/calls")" = 'run-owner-queue --plan run-refs-split --plan run-owner-queue start  run-refs-split start ' ] || fail "calls: $(paste -sd'|' "$T/calls")"
grep -q 'stopped study R' "$T/restart.log" && grep -q 'stopped owner queue' "$T/restart.log" && grep -q 'study T: not built' "$T/restart.log" && grep -q 'now: ' "$T/out" || fail "log: $(cat "$T/restart.log")"
[ "$(grep -n 'stopped study R' "$T/restart.log" | cut -d: -f1)" -lt "$(grep -n 'stopped owner queue' "$T/restart.log" | cut -d: -f1)" ] || fail "R must stop before the queue"
ok
# 6. with study T built, it is planned and started after R
WITH_T=1 fresh; run || fail "restart with T exit"
[ "$(tail -n 1 "$T/calls")" = 'run-study-t start ' ] && grep -q '^run-study-t --plan$' "$T/calls" || fail "T: $(paste -sd'|' "$T/calls")"
ok
# 7. a failed check in a new --plan stops before any start (the jobs are already stopped; the log says what to do)
fresh; touch "$T/plan-bad-run-refs-split"; run && fail "started after a failed plan"
! grep -q ' start' "$T/calls" && grep -q 'STOP: study R --plan has a failed check' "$T/restart.log" || fail "plan check: $(cat "$T/restart.log")"
ok
# 8. no waiting job at all (already stopped): it moves, checks and starts
fresh; for p in "${pids[@]}"; do kill "$p"; pkill -P "$p"; done; sleep 0.5; run || fail "no jobs exit"
grep -q 'owner queue: not running' "$T/restart.log" && grep -q 'run-owner-queue start' "$T/calls" || fail "no jobs"
ok
# 9. the refs checkout is another clone that lacks the target until it fetches: the restart fetches, then fast-forwards
fresh; ! git -C "$T/refs" cat-file -e "$B^{commit}" 2> /dev/null || fail "test setup: refs already has B"
run || fail "restart with a refs clone that lacks the target: $(tail -2 "$T/out")"
[ "$(head_of refs)" = "$B" ] || fail "refs not moved"
ok
# 10. R starts only after the new queue's log shows 'queue: start'; a queue that never logs it stops the restart before R starts
fresh; run || fail "restart exit"
[ "$(grep -n 'queue: start' "$T/qlog" | tail -1 | cut -d: -f1)" -gt 0 ] && grep -q 'owner queue logged queue: start' "$T/restart.log" || fail "no queue start wait: $(cat "$T/restart.log")"
[ "$(grep -n 'owner queue logged' "$T/restart.log" | cut -d: -f1)" -lt "$(grep -n 'started study R' "$T/restart.log" | cut -d: -f1)" ] || fail "R started before the queue logged its start"
fresh; touch "$T/queue-silent"; run && fail "the restart went on without the queue's start line"
grep -q 'STOP: the new owner queue did not log .queue: start. within 3 s' "$T/restart.log" && ! grep -q 'run-refs-split start' "$T/calls" || fail "silent queue: $(cat "$T/restart.log")"
ok
# 11. the chain ends in the gap (the queue leaves its wait during the arm build): R was stopped, the queue is not; it says so and moves nothing
fresh; touch "$T/gap-queue"; run && fail "went on after the queue left its wait"
grep -q 'STOP: study R is stopped, but the owner queue is no longer waiting' "$T/restart.log" && [ "$(alive)" = 1 ] && kill -0 "${pids[0]}" && [ "$(head_of v5p4)" = "$A" ] && ! grep -q ' start' "$T/calls" || fail "gap queue: $(cat "$T/restart.log")"
grep -q 'restart study R by hand after the queue' "$T/restart.log" || fail "gap queue: no hint for R"
ok
# 12. R leaves its wait during the arm build: nothing is stopped
fresh; touch "$T/gap-refs"; run && fail "went on after R left its wait"
grep -q 'REFUSED: study R is not waiting' "$T/out" && [ "$(alive)" = 2 ] || fail "gap refs: $(cat "$T/out")"
ok
# 13. a leftover summary.txt without v5q.done is moved aside after the old queue stops, so a new R does not read it and stop
fresh; echo 'queue: stopped' > "$T/Q/summary.txt"; run || fail "restart with a leftover summary"
[ ! -e "$T/Q/summary.txt" ] && ls "$T/Q"/summary.txt.before-restart-* > /dev/null 2>&1 && grep -q 'moved the old queue summary' "$T/restart.log" || fail "summary not moved: $(ls "$T/Q")"
ok
# 14. the old queue already finished a step on the old arm (a v5q-arm done mark): refuse before anything stops
fresh; touch "$T/Q/l1probe.done"; run && fail "ran with an old-arm step done"
grep -q 'REFUSED: the old queue already finished l1probe' "$T/out" && [ "$(alive)" = 2 ] || fail "done mark: $(cat "$T/out")"
ok
# 15. --plan names the exact commands it starts, and with study T built, T's own --plan line and its gate
WITH_T=1 fresh; run --plan || fail "--plan with T"
grep -q "would start: bash $T/v5p4/bench/ops/workspace/run-owner-queue.sh" "$T/out" && grep -q "then, after its log shows 'queue: start': bash $T/refs/bench/ops/workspace/run-refs-split.sh" "$T/out" || fail "--plan start lines: $(cat "$T/out")"
grep -q "then, after R: bash $T/tail/bench/ops/workspace/run-study-t.sh" "$T/out" && grep -q 'study T --plan: study T plan' "$T/out" && grep -q 'gate: T runs only if R' "$T/out" || fail "--plan T lines: $(cat "$T/out")"
ok
# 16. study T's --plan is not ok: the queue and R start, T does not, and the log says so
WITH_T=1 fresh; touch "$T/plan-bad-run-study-t"; run || fail "restart with a bad T plan exit"
grep -q 'run-refs-split start' "$T/calls" && ! grep -q 'run-study-t start' "$T/calls" && grep -q 'study T: NOT started' "$T/restart.log" || fail "bad T: $(cat "$T/restart.log")"
ok
# 17. the early judge steps run (their lock is held): refuse before anything is stopped or moved
fresh; exec 5> "$T/early.lock"; flock -n 5 || fail "test could not take the early lock"
run && fail "restarted while the early judge steps run"
grep -q 'REFUSED: the early judge steps run' "$T/out" && [ "$(alive)" = 2 ] && [ "$(head_of v5p4)" = "$A" ] || fail "early lock: $(cat "$T/out")"
exec 5>&-
ok
# 18. study T runs from its own checkout worktrees/refs-tail: the restart fast-forwards it too, and T's --plan and its start both come from it
WITH_T=1 fresh; run || fail "restart with T exit"
[ "$(head_of tail)" = "$B" ] || fail "refs-tail not moved"
[ "$(grep '^run-study-t' "$T/where" | awk '{ print $3 }' | sort -u)" = "$T/tail/bench/ops/workspace/run-study-t.sh" ] && [ "$(grep -c '^run-study-t' "$T/where")" = 2 ] || fail "T not from one checkout: $(cat "$T/where")"
ok
# 19. a dirty refs-tail, or a T that already has a run folder, refuses before anything is stopped or moved
WITH_T=1 fresh; echo x > "$T/tail/dirty"; run && fail "ran with a dirty refs-tail"
grep -q "REFUSED: $T/tail has local changes" "$T/out" && [ "$(alive)" = 2 ] && [ "$(head_of v5p4)" = "$A" ] || fail "dirty tail: $(cat "$T/out")"
WITH_T=1 fresh; mkdir -p "$T/tail-runs/x"; run && fail "ran with a T run folder"
grep -q 'REFUSED: study T already has runs' "$T/out" && [ "$(alive)" = 2 ] || fail "T runs: $(cat "$T/out")"
ok
# 20. the gap message names the arm the old queue runs on: the pass 6 arm
grep -q 'on the old arm 9d4b704dec83' "$SUT" && ! grep -q -e 'e0f63c70b90d' -e '128d88c721cb' "$SUT" || fail "gap message arm"
ok
# 21. the jobs it started (detached, still alive) do not hold the restart lock: a second restart is not refused as "another restart"
fresh; run || fail "first restart exit"
[ -s "$T/kids" ] && kill -0 $(tail -n 1 "$T/kids") || fail "test setup: no live started job"
run; ! grep -q 'another restart holds' "$T/out" || fail "a started job holds the restart lock: $(cat "$T/out")"
ok
# no workspace set: STOP with what to set, before anything is stopped or logged (DEBT D-343)
fresh; KONDUCTOR_WS= run --plan; [ $? = 2 ] && grep -q 'set KONDUCTOR_WS' "$T/out" && [ "$(alive)" = 2 ] && [ ! -e "$T/restart.log" ] || fail "an unset KONDUCTOR_WS did not stop"
ok
echo "ALL PASS ($pass cases)"
