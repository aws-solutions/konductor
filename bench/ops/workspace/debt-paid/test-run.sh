#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# test-run.sh: free test of debt-paid/run.sh and its job wrappers with a stub kiro-cli (no model, no keys, no
# spend). Bundles and prompts are built from PIN (default: the checkout this file sits in).
#   case 1: every job's --plan makes no call and no ledger line and prints its calls, counted floor and cap
#   case 2: a map job: one call per task, the reply's names filtered to the catalogue, 15 counted per call
#   case 3: a rerun skips finished calls
#   case 4: a write then its recheck: the recheck reads the writer's files; a 22-credit call counts 22
#   case 5: the cap refuses a call before it starts (writer 22 + 15 > 30)
#   case 6: a new-task writer (task-draft.json) is laid out as tasks/<id>/ for its recheck
#   case 7: another paid job running, or another debt-paid run holding the lock, refuses --go before any call
#   case 19: a call that left its result but exited non-zero (a timeout, rc 124) is named in the PARTIAL line of a later cap
#            refusal ("rc not 0: W1 rc=124"), so the done mark shows it (Fable, 2026-12-03, D-115 W1)
#   case 8: a call that writes no result is counted and stops the job, no retry
#   case 9: a job with a Claude model, or a recheck by its writer's own family, is refused at --plan
#   case 10: each wrapper runs its own job
#   case 12: --call-worst: a call whose worst case would pass the cap is refused before it starts (a 22-credit call
#            counts 22 against cap 50: 22 + 30 > 50, while 22 + 15 would fit); the ledger records worst=N; the wrapper
#            passes the flag on
#   case 11: the D-275 CardDemo recheck: its bundle holds rules, interface, hidden tests and goldens and no answer key
#            or authorship; --go needs --cap; the cap stops the job; no Claude model
#   case 13: the D-284 recheck: three deepseek-3.2 rechecks of the three time-limit-only versions, each bundle the task's
#            current version; the hard cap 45 stops a call whose worst case could pass it; the wrapper takes no cap or
#            --call-worst flag
#   case 14: a kiro-cli whose sha256 is not KIRO_SHA, or a bare name, stops --go before any call (D-312)
#   case 15: measured.txt sets a call's worst case by model, kind and bundle size: a glm-5 recheck of the large CardDemo
#            bundle has worst 111 (D-275's 110.061) and is refused under cap 100 before it starts, and runs under cap 130;
#            a deepseek-3.2 recheck of a small bundle has worst 16; --plan prints each worst case and their sum
#            (only a job with a 'measured JOB' line in its jobs file uses measured.txt; the others keep the 15 floor)
set -uo pipefail
: "${KONDUCTOR_WS:?set KONDUCTOR_WS to the owner workspace (the launcher in <workspace>/scripts sets it)}"
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
PIN=${1:-$(cd "$HERE/../../../.." && pwd)}
T=$(mktemp -d /var/tmp/debt-paid-test.XXXXXX)
trap 'pkill -P "${HOLDER:-0}" 2>/dev/null; kill "${HOLDER:-0}" "${BUSY:-0}" 2>/dev/null; rm -rf -- "$T"' EXIT
fail=0; ok() { printf 'PASS: %s\n' "$*"; }; bad() { printf 'FAIL: %s\n' "$*"; fail=1; }

# Stub kiro-cli: whoami succeeds; chat logs "HOME model kind" and acts by what the prompt asks for.
cat > "$T/kiro" <<'SH'
#!/usr/bin/env bash
[ "$1" = whoami ] && exit 0
model=$5; prompt=$8
kind=other
case "$prompt" in *'Reply with one JSON object'*) kind=map ;; *'write `rewrite.json`'*) kind=write ;; *'task-draft.json'*) kind=author ;; *'recheck.json'*) kind=recheck ;; esac
printf '%s %s %s\n' "$HOME" "$model" "$kind" >> "$CALLS"
printf '{"type":"metadata","data":{"meteringUsage":[{"unit":"credit","value":%s}]}}\n' "${STUB_CREDITS:-0.2}"
[ -n "${STUB_NOJSON:-}" ] && exit 1
case $kind in
  map) printf '%s\n' '{"type":"runFinished","data":{"status":"success","finalText":"{\"targetSkills\":[\"code-review\",\"no-such-skill\"],\"targetSop\":\"k-verify\",\"targetAgent\":null,\"why\":\"stub\"}"}}' ;;
  write) for d in tasks/*/; do node -e 'const f=process.argv[1];const t=JSON.parse(require("fs").readFileSync(f,"utf8"));t.prompt+=" STUB-REWRITE";require("fs").writeFileSync(f,JSON.stringify(t))' "$d/task.json"; done
         echo '{"tasks":{"stub":{"why":"nested note"}}}' > rewrite.json
         # STUB_NESTED: a writer that puts rewrite.json inside the task folder, as qwen3-coder-next did for D-81 W1 on 2026-12-03
         [ -n "${STUB_NESTED:-}" ] && mv rewrite.json "$(ls -d tasks/*/ | head -n 1)" ;;
  author) mkdir -p fixture hidden solution; echo x > fixture/README.md; echo y > hidden/a.test.js
          echo '{"id":"stub","prompt":"STUB-NEW","checks":[],"rubric":[]}' > task-draft.json ;;
  recheck) cat tasks/*/task.json > seen.txt; echo '{"tasks":{}}' > recheck.json ;;
esac
exit "${STUB_RC:-0}"
SH
chmod +x "$T/kiro"
KSHA=$(sha256sum "$T/kiro" | cut -d' ' -f1)   # the stub is the pin; case 14 tries another
run() { # run TAG JOB [ARGS]: one run of the engine with its state under $T/TAG
  local tag=$1; shift
  ROOT="$T/$tag" PIN_REPO="$PIN" PIN_CLEAN=0 KIRO="$T/kiro" KIRO_SHA="$KSHA" HEAVY_LOCK="$T/heavy.lock" HOST_CHECK=0 JOB_LOCK="$T/job.lock" \
    PAID_PAT="${PAID_PAT:-no-such-paid-job-x9}" CALLS="$T/calls" bash "$HERE/run.sh" "$@" > "$T/log" 2>&1
}
calls() { [ -f "$T/calls" ] && wc -l < "$T/calls" | tr -d ' ' || echo 0; }
counted() { awk '{ s += $3 } END { printf "%g", s + 0 }' "$1"; }

bash -n "$HERE/run.sh" && ok "bash -n clean" || bad syntax

# case 1
for want in 'D-132 2 30 30' 'D-167 12 180 180' 'D-123 2 30 30' 'D-159 2 30 75' 'D-137 4 60 60' 'D-275 6 90 105' 'D-284 3 45 45' 'D-334 4 60 90'; do
  read -r job n floor cap <<<"$want"
  : > "$T/calls"; run p1 "$job" --plan; rc=$?
  [ "$rc" = 0 ] && [ "$(calls)" = 0 ] && grep -q "plan: $n calls, at least $floor counted of the $cap cap" "$T/log" && [ ! -s "$T/p1/ledger" ] \
    && ok "plan $job: $n calls, floor $floor, cap $cap, no call" || { bad "plan $job: rc $rc"; tail -4 "$T/log"; }
done
[ ! -e "$T/p1/pin.txt" ] && ok "a plan writes no pin" || bad "a plan wrote pin.txt"

# case 2
: > "$T/calls"; run m D-132 --go; rc=$?
[ "$rc" = 0 ] && [ "$(calls)" = 2 ] && [ "$(counted "$T/m/ledger")" = 30 ] && ok "map job: 2 calls, 15 counted each" || { bad "map: rc $rc, calls $(calls)"; tail -4 "$T/log"; }
node -e 'const r=require(process.argv[1]); if (r.targetSkills.join()!=="code-review"||r.targetSop!=="k-verify") process.exit(1)' "$T/m/results/M1.json" \
  && ok "map result keeps catalogue names only" || bad "map result: $(cat "$T/m/results/M1.json" 2>/dev/null)"
grep -q 'D-132 map' "$T/m/results/M1.json" 2>/dev/null && bad "result carries a label" || true
! grep -q "^$HOME " "$T/calls" && ok "every call runs in its own HOME" || bad "HOME: $(head -1 "$T/calls")"

# case 3
: > "$T/calls"; run m D-132 --go; rc=$?
[ "$rc" = 0 ] && [ "$(calls)" = 0 ] && grep -q 'M2: done, skipped' "$T/log" && ok "rerun skips finished calls" || bad "resume: calls $(calls)"

# case 4
: > "$T/calls"; STUB_CREDITS=22 run w D-159 --go; rc=$?
[ "$rc" = 0 ] && [ "$(calls)" = 2 ] && [ "$(counted "$T/w/ledger")" = 44 ] && ok "write and recheck: 22 counted at 22 each" || { bad "write: rc $rc, ledger $(cat "$T/w/ledger" 2>/dev/null)"; tail -4 "$T/log"; }
grep -q STUB-REWRITE "$T/w/calls/R1/work/seen.txt" 2>/dev/null && ok "the recheck reads the writer's files" || bad "recheck did not see the rewrite"
[ -f "$T/w/results/W1/rewrite.json" ] && [ -f "$T/w/results/R1.json" ] && ok "both results kept" || bad "results: $(ls "$T/w/results")"
grep -q 'deepseek-3.2 recheck\|gpt-5.6-luna recheck' "$T/calls" && ! grep -qi claude "$T/calls" && ok "no Claude model" || bad "models: $(cat "$T/calls")"

# case 5
: > "$T/calls"; STUB_CREDITS=22 run c D-123 --go; rc=$?
[ "$rc" = 4 ] && [ "$(calls)" = 1 ] && grep -q 'REFUSED R1: spent 22 of the 30 cap' "$T/log" && grep -q 'PARTIAL: job D-123: 1 of 2 calls done, spent 22 of 30 counted credits; not done: R1' "$T/log" \
  && ok "cap: the recheck is refused before it starts; the job ends partial (exit 4) and names the call not done" || { bad "cap: rc $rc, calls $(calls)"; tail -3 "$T/log"; }

# case 6
: > "$T/calls"; run n D-137 --go; rc=$?
[ "$rc" = 0 ] && [ "$(calls)" = 4 ] && grep -q STUB-NEW "$T/n/calls/R1/work/tasks/t1-refactor-permission-boundary/task.json" 2>/dev/null \
  && ok "new-task writer: its draft is the recheck's tasks/<id>/task.json" || { bad "new task: rc $rc, calls $(calls)"; tail -4 "$T/log"; }
sed -n 1p "$T/calls" | grep -q ' author$' && ok "a new task gets the batch's author prompt" || bad "first D-137 call: $(sed -n 1p "$T/calls")"

# case 7
sleep 61 & BUSY=$!
: > "$T/calls"; PAID_PAT='sleep 61' WAIT_MAX=0 run b D-132 --go; rc=$?
kill "$BUSY" 2>/dev/null; wait "$BUSY" 2>/dev/null
[ "$rc" = 1 ] && [ "$(calls)" = 0 ] && grep -q 'STOP: another paid job runs' "$T/log" && ok "another paid job: refused, no call" || { bad "busy: rc $rc"; tail -2 "$T/log"; }
flock -x "$T/job.lock" sleep 60 & HOLDER=$!; sleep 0.3
: > "$T/calls"; run l D-132 --go; rc=$?
pkill -P "$HOLDER" 2>/dev/null; kill "$HOLDER" 2>/dev/null; wait "$HOLDER" 2>/dev/null
[ "$rc" = 1 ] && [ "$(calls)" = 0 ] && grep -q 'STOP: another debt-paid run holds' "$T/log" && ok "the job lock: refused, no call" || { bad "lock: rc $rc"; tail -2 "$T/log"; }
# case 7b: the default PAID_PAT counts a paid call (a bench run, a kiro-cli call, the Claude Code kit, an opencode run), never a
# script of the restart chain that only waits (the queue stopped at 05:20 on 2026-12-02: D-334's --go refused on the waiting
# run-cc-plant.sh). The pattern is read from run.sh and matched the way pgrep -f matches it.
DEFAULT_PAT=$(bash -c ". '$HERE/../../lib.sh' > /dev/null 2>&1; echo \"\$PAID_CALL_PAT\"")
paid_match() { printf '%s\n' "$1" | grep -qE -- "$DEFAULT_PAT"; }
grep -q '^PAID_PAT=${PAID_PAT:-$PAID_CALL_PAT}$' "$HERE/run.sh" && [ -n "$DEFAULT_PAT" ] || bad "run.sh's default PAID_PAT is not lib.sh's PAID_CALL_PAT"
busy_ok=1
for c in 'node /w/worktrees/v5p4/bench/runner/bench.js run --arms x --tasks t6' '/var/tmp/k2x2/bin/kiro-cli-3.7.0/kiro-cli chat --no-interactive --trust-all-tools' \
  'bash /w/cc/kit/claude-standard.sh t1' '/h/node_modules/opencode-ai/bin/opencode run --model x'; do paid_match "$c" || { busy_ok=0; bad "a paid call is not counted: $c"; }; done
for c in 'bash /w/worktrees/plant-runs/bench/ops/workspace/run-cc-plant.sh --foreground' 'bash /w/scripts/run-oc-plant.sh' 'bash /w/worktrees/plant-runs/bench/ops/workspace/run-cc-arms-resume.sh' \
  'bash /w/worktrees/refs-split/bench/ops/workspace/run-refs-split.sh --foreground' 'bash /w/run-study-t.sh --foreground' 'bash /w/run-debt-p3.sh' 'bash /w/run-owner-queue.sh --foreground' \
  'bash /w/run-ctx-test.sh --foreground' 'sleep 300'; do paid_match "$c" && { busy_ok=0; bad "a waiting script is counted as a paid job: $c"; }; done
[ "$busy_ok" = 1 ] && ok "default PAID_PAT: four kinds of paid call count, nine waiting scripts do not"

# case 8
: > "$T/calls"; STUB_NOJSON=1 run j D-132 --go; rc=$?
[ "$rc" = 1 ] && [ "$(calls)" = 1 ] && [ "$(wc -l < "$T/j/ledger")" = 1 ] && grep -q 'NORESULT M1' "$T/log" && ok "no result: counted, the job stops, no retry" || { bad "noresult: rc $rc"; tail -2 "$T/log"; }

# case 9
printf 'cap X 30\nX A1 map claude-sonnet-5.5 - t8-heldout-rollback-decision\n' > "$T/jobs-claude.txt"
JOBS="$T/jobs-claude.txt" run q X --plan; rc=$?
[ "$rc" = 1 ] && grep -q 'A1 uses a Claude family' "$T/log" && ok "Claude model refused" || bad "claude: rc $rc; $(tail -1 "$T/log")"
printf 'cap Y 30\nY W1 write deepseek-3.2 - t5-qa-flaky-fix\nY R1 recheck deepseek-3.2 W1 t5-qa-flaky-fix\n' > "$T/jobs-same.txt"
JOBS="$T/jobs-same.txt" run s Y --plan; rc=$?
[ "$rc" = 1 ] && grep -q "R1 rechecks W1 with the writer's own family" "$T/log" && ok "same-family recheck refused" || bad "same family: rc $rc; $(tail -1 "$T/log")"

# case 10
for w in d132-map:D-132 d167-remap:D-167 d123-limiter:D-123 d159-rewrite:D-159 d137-refactor:D-137; do
  f=$HERE/../run-debt-${w%%:*}.sh
  ROOT="$T/wr" PIN_REPO="$PIN" PIN_CLEAN=0 KIRO="$T/kiro" HOST_CHECK=0 bash "$f" --plan > "$T/log" 2>&1
  grep -q "job ${w#*:}:" "$T/log" && ok "run-debt-${w%%:*}.sh plans ${w#*:}" || { bad "wrapper ${w%%:*}"; tail -2 "$T/log"; }
done

# case 11
W=$HERE/../run-debt-d275-cx-recheck.sh
cx() { ROOT="$T/cx" PIN_REPO="$PIN" PIN_CLEAN=0 KIRO="$T/kiro" KIRO_SHA="$KSHA" HEAVY_LOCK="$T/heavy.lock" HOST_CHECK=0 JOB_LOCK="$T/job.lock" \
  PAID_PAT=no-such-paid-job-x9 CALLS="$T/calls" bash "$W" "$@" > "$T/log" 2>&1; }
: > "$T/calls"; cx --go; rc=$?
[ "$rc" = 64 ] && [ "$(calls)" = 0 ] && ok "D-275 --go without --cap is refused, no call" || { bad "D-275 no cap: rc $rc"; tail -2 "$T/log"; }
: > "$T/calls"; cx --go --cap 10; rc=$?
[ "$rc" = 64 ] && [ "$(calls)" = 0 ] && ok "D-275 --cap under 15 is refused" || bad "D-275 cap 10: rc $rc"
: > "$T/calls"; cx --go --cap 35; rc=$?
[ "$rc" = 4 ] && [ "$(calls)" = 2 ] && [ "$(counted "$T/cx/ledger")" = 30 ] && grep -q 'REFUSED C3: spent 30 of the 35 cap' "$T/log" \
  && ok "D-275 --cap 35: two calls, the third refused" || { bad "D-275 cap 35: rc $rc, calls $(calls)"; tail -3 "$T/log"; }
B=$T/cx/calls/C4/work/tasks/cx-carddemo-batchday
: > "$T/calls"; cx --go --cap 90; rc=$?
[ "$(calls)" = 4 ] && [ -f "$B/fixture/docs/REQUIREMENTS.md" ] && [ -f "$B/fixture/docs/INTERFACE.md" ] && [ -d "$B/hidden/golden" ] && ls "$B"/hidden/*.test.js > /dev/null 2>&1 \
  && ok "D-275 bundle: rules, interface, hidden tests, goldens" || { bad "D-275 bundle: $(ls "$B" "$B/hidden" 2>&1 | head -5)"; tail -2 "$T/log"; }
[ ! -e "$B/fixture/.bench-answer-key.md" ] && ! grep -q '"authorship"\|"review"' "$B/task.json" && ok "D-275 bundle: no answer key, authorship or review" || bad "D-275 bundle leaks the key or authorship"
grep -q 'gpt-5.6-luna recheck' "$T/calls" && grep -q 'deepseek-3.2 recheck' "$T/calls" && ! grep -qi claude "$T/calls" && ok "D-275: three non-Claude families" || bad "D-275 models: $(cat "$T/calls")"

# case 12
: > "$T/calls"; rm -rf "$T/k"; STUB_CREDITS=22 run k D-123 --go --call-worst 40; rc=$?
[ "$rc" = 4 ] && [ "$(calls)" = 0 ] && grep -q 'REFUSED W1: spent 0 of the 30 cap leaves no room for its worst case 40' "$T/log" \
  && ok "worst 40 over cap 30: the first call is refused, no call" || { bad "worst refuse: rc $rc, calls $(calls)"; tail -2 "$T/log"; }
rm -rf "$T/k"; : > "$T/calls"; STUB_CREDITS=22 run k D-159 --go --call-worst 20; rc=$?   # cap 75, writer and recheck
[ "$rc" = 0 ] && grep -q 'worst=20 ' "$T/k/ledger" && ok "the ledger line records worst=20" || { bad "worst ledger: $(cat "$T/k/ledger")"; }
rm -rf "$T/k"; : > "$T/calls"; STUB_CREDITS=22 run k D-123 --go --call-worst 5 x; rc=$?
[ "$rc" = 64 ] && ok "a stray argument is a usage error" || bad "usage: rc $rc"
rm -rf "$T/cx"; : > "$T/calls"; STUB_CREDITS=22 cx --go --cap 50 --call-worst 30; rc=$?
[ "$rc" = 4 ] && [ "$(calls)" = 1 ] && grep -q 'REFUSED C2: spent 22 of the 50 cap leaves no room for its worst case 30' "$T/log" \
  && ok "D-275 wrapper passes --call-worst on: 22 + 30 passes 50" || { bad "D-275 worst: rc $rc, calls $(calls)"; tail -2 "$T/log"; }

# case 13
W4=$HERE/../run-debt-d284-recheck.sh
d284() { ROOT="$T/d284" PIN_REPO="$PIN" PIN_CLEAN=0 KIRO="$T/kiro" KIRO_SHA="$KSHA" HEAVY_LOCK="$T/heavy.lock" HOST_CHECK=0 JOB_LOCK="$T/job.lock" \
  PAID_PAT=no-such-paid-job-x9 CALLS="$T/calls" bash "$W4" "$@" > "$T/log" 2>&1; }
: > "$T/calls"; d284 --plan; rc=$?
[ "$rc" = 0 ] && [ "$(calls)" = 0 ] && grep -q 'job D-284: .*cap 45 counted' "$T/log" && grep -q 'plan: 3 calls, at least 45 counted of the 45 cap' "$T/log" \
  && ok "D-284 --plan: 3 calls under the 45 cap, no call" || { bad "D-284 plan: rc $rc"; tail -3 "$T/log"; }
: > "$T/calls"; d284 --go --cap 90; rc=$?
[ "$rc" = 64 ] && [ "$(calls)" = 0 ] && ok "D-284 takes no --cap: the 45 cap is fixed" || bad "D-284 --cap: rc $rc"
: > "$T/calls"; d284 --go --call-worst 1; rc=$?
[ "$rc" = 64 ] && [ "$(calls)" = 0 ] && ok "D-284 takes no --call-worst: the worst case stays 15 or more" || bad "D-284 --call-worst: rc $rc"
: > "$T/calls"; d284 --go; rc=$?
B4=$T/d284/calls
[ "$rc" = 0 ] && [ "$(calls)" = 3 ] && [ "$(counted "$T/d284/ledger")" = 45 ] && [ "$(grep -c 'deepseek-3.2 recheck' "$T/calls")" = 3 ] \
  && grep -q '"version": *4' "$B4/R1/work/tasks/t8-bug-retry-storm/task.json" && grep -q '"version": *3' "$B4/R2/work/tasks/t9-browser-tab-regression/task.json" \
  && grep -q '"version": *2' "$B4/R3/work/tasks/t9-bug-tabs-focus/task.json" \
  && ok "D-284: three deepseek-3.2 rechecks of the current versions, 45 counted" || { bad "D-284 go: rc $rc, calls $(calls), ledger $(cat "$T/d284/ledger" 2>/dev/null)"; tail -3 "$T/log"; }
rm -rf "$T/d284"; : > "$T/calls"; STUB_CREDITS=20 d284 --go; rc=$?
[ "$rc" = 4 ] && [ "$(calls)" = 2 ] && grep -q 'REFUSED R3: spent 40 of the 45 cap leaves no room for its worst case 20' "$T/log" \
  && ok "D-284: a 20-credit call makes the next worst case 20, so the third call is refused at 40 of 45" || { bad "D-284 cap: rc $rc, calls $(calls)"; tail -2 "$T/log"; }

# case 13b: D-334, the ten blocked LITE tasks in four calls of 3, 3, 3 and 1
W5=$HERE/../run-debt-d334-recheck.sh
d334() { ROOT="$T/d334" PIN_REPO="$PIN" PIN_CLEAN=0 KIRO="$T/kiro" KIRO_SHA="$KSHA" HEAVY_LOCK="$T/heavy.lock" HOST_CHECK=0 JOB_LOCK="$T/job.lock" \
  PAID_PAT=no-such-paid-job-x9 CALLS="$T/calls" bash "$W5" "$@" > "$T/log" 2>&1; }
: > "$T/calls"; d334 --plan; rc=$?
[ "$rc" = 0 ] && [ "$(calls)" = 0 ] && [ "$(grep -c ': ok$' "$T/log")" = 10 ] && ! grep -q CLASH "$T/log" && grep -q 'plan: 4 calls, at least 60 counted of the 90 cap' "$T/log" \
  && ok "D-334 --plan: ten tasks with a reviewer of another family, 4 calls under the 90 cap, no call" || { bad "D-334 plan: rc $rc"; tail -4 "$T/log"; }
: > "$T/calls"; d334 --go; rc=$?
[ "$rc" = 64 ] && [ "$(calls)" = 0 ] && ok "D-334 --go needs the owner's own --cap" || bad "D-334 --go without --cap: rc $rc"
: > "$T/calls"; d334 --go --cap 91; rc=$?
[ "$rc" = 64 ] && [ "$(calls)" = 0 ] && ok "D-334 --go refuses a cap above the approved 90" || bad "D-334 --cap 91: rc $rc"
: > "$T/calls"; flock -x "$T/job.lock" sleep 60 & HOLDER=$!; sleep 0.3
d334 --go --cap 90; rc=$?
pkill -P "$HOLDER" 2>/dev/null; kill "$HOLDER" 2>/dev/null; wait "$HOLDER" 2>/dev/null
[ "$rc" = 1 ] && [ "$(calls)" = 0 ] && grep -q 'STOP: another debt-paid run holds' "$T/log" && ok "D-334 --go with the shared paid lock held: refused, no call" || { bad "D-334 lock: rc $rc"; tail -2 "$T/log"; }
: > "$T/calls"; d334 --go --cap 90; rc=$?
B5=$T/d334/calls
[ "$rc" = 0 ] && [ "$(calls)" = 4 ] && [ "$(counted "$T/d334/ledger")" = 60 ] && [ "$(grep -c 'deepseek-3.2 recheck' "$T/calls")" = 2 ] \
  && [ "$(ls "$B5/Q1/work/tasks" | wc -l)" = 3 ] && [ "$(ls "$B5/Q4/work/tasks" | wc -l)" = 1 ] && [ -e "$B5/Q2/work/tasks/t1-bug-event-listeners/edits.md" ] \
  && ok "D-334: four rechecks, 3+3+3+1 tasks, each bundle with its edits, 60 counted" || { bad "D-334 go: rc $rc, calls $(calls), ledger $(cat "$T/d334/ledger" 2>/dev/null)"; tail -3 "$T/log"; }

# case 14
rm -rf "$T/q"; : > "$T/calls"; KSHA=0000 run q D-132 --go; rc=$?
[ "$rc" = 1 ] && [ "$(calls)" = 0 ] && grep -q 'is not the pinned kiro-cli' "$T/log" && [ ! -s "$T/q/ledger" ] \
  && ok "a kiro-cli with another sha256 stops --go before any call" || { bad "sha mismatch: rc $rc, calls $(calls)"; tail -2 "$T/log"; }
rm -rf "$T/q"; : > "$T/calls"
ROOT="$T/q" PIN_REPO="$PIN" PIN_CLEAN=0 KIRO=kiro-cli HEAVY_LOCK="$T/heavy.lock" HOST_CHECK=0 JOB_LOCK="$T/job.lock" \
  PAID_PAT=no-such-paid-job-x9 CALLS="$T/calls" bash "$HERE/run.sh" D-132 --go > "$T/log" 2>&1; rc=$?
[ "$rc" = 1 ] && [ "$(calls)" = 0 ] && grep -q 'no kiro-cli file at kiro-cli' "$T/log" \
  && ok "a bare kiro-cli name (PATH) stops --go before any call" || { bad "bare name: rc $rc"; tail -2 "$T/log"; }

# case 15
printf 'cap Z 100\nmeasured Z\nZ C1 recheck glm-5 - cx-carddemo-port\nZ C2 recheck deepseek-3.2 - t9-browser-tab-regression\n' > "$T/jobs-m.txt"
: > "$T/calls"; JOBS="$T/jobs-m.txt" run mz Z --plan; rc=$?
[ "$rc" = 0 ] && grep -q 'C1 recheck on glm-5.*bundle large; counted 15 or more, worst 111' "$T/log" && grep -q 'C2 recheck on deepseek-3.2.*bundle small; counted 15 or more, worst 16' "$T/log" \
  && grep -q 'worst case: 127 counted, over the 100 cap' "$T/log" && ok "plan: worst 111 for a large glm-5 recheck, 16 for a small deepseek one, sum 127" || { bad "measured plan: rc $rc"; tail -4 "$T/log"; }
: > "$T/calls"; JOBS="$T/jobs-m.txt" run mg Z --go; rc=$?
[ "$rc" = 4 ] && [ "$(calls)" = 0 ] && grep -q 'REFUSED C1: spent 0 of the 100 cap leaves no room for its worst case 111' "$T/log" && [ ! -s "$T/mg/ledger" ] \
  && ok "cap 100 refuses the glm-5 recheck (worst 111) before it starts" || { bad "measured refuse: rc $rc, calls $(calls)"; tail -3 "$T/log"; }
sed -i 's/^cap Z 100$/cap Z 130/' "$T/jobs-m.txt"
: > "$T/calls"; JOBS="$T/jobs-m.txt" run mh Z --go; rc=$?
[ "$(calls)" = 2 ] && [ "$rc" = 0 ] && grep -q '^C1 glm-5 15 .* worst=111 ' "$T/mh/ledger" && grep -q '^C2 deepseek-3.2 15 .* worst=16 ' "$T/mh/ledger" \
  && ok "cap 130: both run, worst=111 and worst=16 in the ledger" || { bad "measured go: rc $rc, calls $(calls), ledger $(cat "$T/mh/ledger" 2>/dev/null)"; tail -3 "$T/log"; }

# case 16: a load blip waits, it does not stop (P3 stopped at once on 2026-12-02 21:50: "STOP: the load is 4 or more; nothing started").
# LOADAVG stands in for /proc/loadavg and is read even with HOST_CHECK=0. High at the start, low 3 s later: the job waits, then runs.
echo "4.79 4.10 3.90 1/100 1" > "$T/loadavg"; ( sleep 3; echo "0.50 1.00 1.50 1/100 1" > "$T/loadavg" ) & LOADER=$!
: > "$T/calls"; LOADAVG="$T/loadavg" WAIT_MAX=30 WAIT_STEP=1 run lw D-132 --go; rc=$?; wait "$LOADER" 2>/dev/null
[ "$rc" = 0 ] && [ "$(calls)" -gt 0 ] && grep -q 'waiting: load 4.79 is 4 or more (waited' "$T/log" && ! grep -q 'STOP' "$T/log" \
  && ok "a load blip at the start waits, then the job runs" || { bad "load wait: rc $rc, calls $(calls)"; tail -3 "$T/log"; }
# still high when the bounded wait ends: it stops, naming the load and that it resumes
echo "4.79 4.10 3.90 1/100 1" > "$T/loadavg"
: > "$T/calls"; LOADAVG="$T/loadavg" WAIT_MAX=2 WAIT_STEP=1 run lb D-132 --go; rc=$?
[ "$rc" = 1 ] && [ "$(calls)" = 0 ] && grep -q 'STOP: load 4.79 is 4 or more for [0-9]*s; nothing more started; rerun this command later (it resumes)' "$T/log" \
  && ok "a load that stays high stops after WAIT_MAX, no call, resumable" || { bad "load stop: rc $rc, calls $(calls)"; tail -3 "$T/log"; }

# case 17: rewrite.json inside the task folder (D-81 W1 stopped the job with NORESULT though the writer did the work)
: > "$T/calls"; STUB_NESTED=1 STUB_CREDITS=22 run nw D-159 --go; rc=$?
[ "$rc" = 0 ] && [ "$(calls)" = 2 ] && ! grep -q NORESULT "$T/log" && [ -f "$T/nw/results/W1/rewrite.json" ] && grep -q 'nested note' "$T/nw/results/W1/rewrite.json" \
  && ok "a rewrite.json inside the task folder is kept and lifted to the result's top" || { bad "nested rewrite.json: rc $rc, calls $(calls)"; tail -3 "$T/log"; }

# case 18: the D-81 W1 state: counted in the ledger, call.out and the work folder on disk, no result. A rerun keeps the result without a call.
rm -rf "$T/nw/results/W1" "$T/nw/results/R1.json"; sed -i '/^R1 /d' "$T/nw/ledger"; : > "$T/calls"
STUB_NESTED=1 STUB_CREDITS=22 run nw D-159 --go; rc=$?
[ "$rc" = 0 ] && [ "$(calls)" = 1 ] && grep -q 'kept the result of the earlier W1' "$T/log" && [ -f "$T/nw/results/W1/rewrite.json" ] && [ "$(grep -c '^W1 ' "$T/nw/ledger")" = 1 ] \
  && ok "an earlier counted call with its output on disk is kept without a new call (W1 counted once)" || { bad "salvage: rc $rc, calls $(calls), ledger $(cat "$T/nw/ledger")"; tail -3 "$T/log"; }

# case 19: D-115's shape: the writer left its result but kiro-cli exited 124, then the next call is refused at the cap
rm -rf "$T/rc"; : > "$T/calls"; STUB_RC=124 STUB_CREDITS=22 run rc D-123 --go; rc=$?
[ "$rc" = 4 ] && grep -q 'PARTIAL: job D-123: 1 of 2 calls done, spent 22 of 30 counted credits; not done: R1; rc not 0: W1 rc=124' "$T/log" \
  && ok "a done call with rc 124 is named in the PARTIAL line" || { bad "rc in partial: rc $rc"; tail -3 "$T/log"; }

[ "$fail" = 0 ] && echo "ALL PASS" || echo "SOME FAILED"
exit "$fail"
