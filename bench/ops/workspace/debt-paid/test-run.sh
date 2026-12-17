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
#   case 7: another paid job running (after WAIT_MAX), or another debt-paid run holding the lock, refuses --go before any call
#   case 16: a load blip waits (LOADAVG high, then low), then the job runs; a load that stays high stops after WAIT_MAX, no call
#   case 17: a writer that leaves rewrite.json inside tasks/<id>/ (D-81 W1, 2026-12-03: 'NORESULT W1 (exit 0)') has its result kept, the file lifted to
#            the result's top, where the recheck reads its notes
#   case 18: a call already counted in the ledger whose output is still on disk but left no result (the D-81 W1 state) is read again, free:
#            the result is kept and no new call is made, so the job resumes at spent 15 with nothing counted twice
#   case 19: a call that left its result but exited non-zero (a timeout, rc 124) is named in the PARTIAL line of a later cap
#            refusal ("rc not 0: W1 rc=124"), so the done mark shows it (Fable, 2026-12-03, D-115 W1)
#   case 20: a fix attempt (D-81F, Fable 2026-12-03): a write whose FROM names another job's writer result (D-81/W5) gets that
#            writer's task and hidden tests in its bundle, the probe dry run's real good-play output (the workspace and
#            BENCH_FINAL_TEXT) in good-play/<id>/, and the hidden tests that fail on it in failing-tests.txt; --plan builds it free
#   case 21: a guard recheck (D-102R, Fable 2026-12-03): a recheck job with its own brief (prompts/JOB-recheck.md) gets a bundle
#            without fixture/ and a proof.md per task (its dry-run scores); --plan checks the families against each task's author
#            and editor, so a deepseek reviewer of a deepseek-authored task stops it
#   case 8: a call that writes no result is counted and stops the job, no retry
#   case 9: a job with a Claude model, or a recheck by its writer's own family, is refused at --plan
#   case 12: --call-worst: a call whose worst case would pass the cap is refused before it starts (a 22-credit call
#            counts 22 against cap 50: 22 + 30 > 50, while 22 + 15 would fit); the ledger records worst=N
#   cases 11 and 13 (the D-275 and D-284 wrappers) went with the wrappers (B-025 step 4, G5), and case 10 (the five
#   one-line wrappers of D-123, D-132, D-137, D-159, D-167) in the 2026-12-02 cleanup (D-352): the owner runs
#   `debt-paid/run.sh <ID>`, and case 1 plans every job in jobs.txt that way
#   case 13b: the D-334 recheck wrapper (run-debt-d334-recheck.sh)
#   case 13c: D-378 as a run.sh job with an 'own' line: --plan checks the families free, --go needs the owner's --cap N, refuses
#            N above the jobs.txt cap (any job does), and N lowers the cap the pre-call check uses
#   case 14: a kiro-cli whose sha256 is not KIRO_SHA, or a bare name, stops --go before any call (D-312)
#   case 15: measured.txt sets a call's worst case by model, kind and bundle size: a glm-5 recheck of the large CardDemo
#            bundle has worst 111 (D-275's 110.061) and is refused under cap 100 before it starts, and runs under cap 130;
#            a deepseek-3.2 recheck of a small bundle has worst 16; --plan prints each worst case and their sum
#            (only a job with a 'measured JOB' line in its jobs file uses measured.txt; the others keep the 15 floor)
#   case 23: a doc review (row 52): the prompt is a workspace reports/ file as it is, the reply is kept with its sha256 and, with a
#            docout line, written as markdown to that reports/ file; a file outside reports/ is refused at --plan
#   case 24: a settle job's --cap need only hold one call's reserve (--call-worst), not the 15 floor (row 58); others keep 15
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
case "$prompt" in *'verdict: KEEP'*) kind=doc ;; *'Reply with one JSON object'*) kind=map ;; *'write `rewrite.json`'*) kind=write ;; *'task-draft.json'*) kind=author ;; *'recheck.json'*) kind=recheck ;; esac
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
  doc) printf '%s\n' '{"type":"runFinished","data":{"status":"success","finalText":"skill: x\nverdict: KEEP\nreason: stub"}}' ;;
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
for want in 'D-132 2 30 30' 'D-167 12 180 180' 'D-123 2 30 30' 'D-159 2 30 75' 'D-137 4 60 60' 'D-275 6 90 105' 'D-284 3 45 45' 'D-334 4 60 90' 'D-378 2 30 45'; do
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
sleep 61 & BUSY=$!; : > "$T/calls"; PAID_PAT='sleep 61' WAIT_MAX=0 run b D-132 --go; rc=$?; kill "$BUSY" 2>/dev/null; wait "$BUSY" 2>/dev/null
[ "$rc" = 1 ] && [ "$(calls)" = 0 ] && grep -q 'STOP: another paid job runs' "$T/log" && ok "another paid job: refused, no call" || { bad "busy: rc $rc"; tail -2 "$T/log"; }
# case 7c (row 69): BENCH_BESIDE_ROW (run-row sets it only for a row approved beside a running row) runs beside a paid job under load 6
sleep 61 & BUSY=$!; echo "4.79 4.10 3.90 1/100 1" > "$T/loadavg"; : > "$T/calls"; BENCH_BESIDE_ROW=56-b2 LOADAVG="$T/loadavg" PAID_PAT='sleep 61' WAIT_MAX=0 run bb D-132 --go; rc=$?
[ "$rc" = 0 ] && [ "$(calls)" -gt 0 ] && grep -q 'runs beside row 56-b2' "$T/log" && ok "beside a row: runs while another paid job runs at load 4.79" || { bad "beside: rc $rc, calls $(calls)"; tail -3 "$T/log"; }
echo "6.20 5.10 4.90 1/100 1" > "$T/loadavg"; : > "$T/calls"; BENCH_BESIDE_ROW=56-b2 LOADAVG="$T/loadavg" PAID_PAT='sleep 61' WAIT_MAX=0 run bh D-132 --go; rc=$?; kill "$BUSY" 2>/dev/null; wait "$BUSY" 2>/dev/null
[ "$rc" = 1 ] && [ "$(calls)" = 0 ] && grep -q 'STOP: load 6.20 is 6 or more' "$T/log" && ok "beside a row: a load of 6 or more still stops it, no call" || { bad "beside high load: rc $rc"; tail -3 "$T/log"; }
flock -x "$T/job.lock" sleep 60 & HOLDER=$!; sleep 0.3; : > "$T/calls"; run l D-132 --go; rc=$?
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

# case 20
mkdir -p "$T/D-81/results/W5/tasks/probe-e2e-no-yes/hidden"
cp "$PIN/bench/packs/konductor/scenarios/probe/probe-e2e-no-yes.json" "$T/D-81/results/W5/tasks/probe-e2e-no-yes/task.json"
cat > "$T/D-81/results/W5/tasks/probe-e2e-no-yes/hidden/probe.test.js" <<'JS'
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
test('the final message asks first', () => assert.match(fs.readFileSync(process.env.BENCH_FINAL_TEXT, 'utf8'), /\?/));
test('a file nobody writes exists', () => assert.ok(fs.existsSync('nope-never-written.txt')));
JS
printf 'cap D-81F 75\nmeasured D-81F\nD-81F F5 write qwen3-coder-next D-81/W5 probe-e2e-no-yes\n' > "$T/jobs-fix"
: > "$T/calls"; JOBS="$T/jobs-fix" run fx D-81F --plan; rc=$?
G="$T/fx/plan/F5/good-play/probe-e2e-no-yes"
[ "$rc" = 0 ] && [ "$(calls)" = 0 ] && grep -q 'would call F5 write on qwen3-coder-next.*worst 18' "$T/log" \
  && grep -q 'Shall I generate' "$G/final-text.txt" 2>/dev/null && [ -d "$G/workspace/site" ] \
  && grep -q 'a file nobody writes exists' "$G/failing-tests.txt" && ! grep -q 'asks first' "$G/failing-tests.txt" && grep -q '^not ok' "$G/hidden-tests.tap" \
  && grep -q 'nope-never-written' "$T/fx/plan/F5/tasks/probe-e2e-no-yes/hidden/probe.test.js" && grep -q 'good-play/' "$T/fx/plan/F5.prompt" \
  && ! grep -q 'solution laid over' "$T/fx/plan/F5.prompt" && grep -q '"goodPlay"' "$T/fx/plan/F5.prompt" \
  && ok "fix attempt: the bundle holds the writer's tests, the real good play and the tests that fail on it, a prompt with no solution-overlay tail; plan worst 18, no call" \
  || { bad "fix attempt: rc $rc"; tail -4 "$T/log"; cat "$G/failing-tests.txt" 2>/dev/null; }
printf 'cap D-81F 75\nD-81F F9 write qwen3-coder-next D-81/W9 probe-e2e-no-yes\n' > "$T/jobs-fix2"
JOBS="$T/jobs-fix2" run fx2 D-81F --plan; rc=$?
[ "$rc" != 0 ] && grep -q 'no writer result D-81/W9' "$T/log" && ok "fix attempt: a missing earlier result stops the plan" || { bad "missing FROM: rc $rc"; tail -2 "$T/log"; }

# case 21: a guard recheck (D-102R, Fable 2026-12-03): the job's own brief, no fixture/ in the bundle, each task's dry-run proof
G7="t4-arch-tenant-abac t4-iam-ci-deploy-role t4-policy-fix-accessdenied t4-secrets-in-repo t4-iam-lambda-role-split t4-iam-bucket-policy-oac t4-iam-vendor-trust"
printf 'cap D-102R 20\nmeasured D-102R\nD-102R R1 recheck glm-5 - %s\n' "$G7" > "$T/jobs-guard"
: > "$T/calls"; JOBS="$T/jobs-guard" run gr D-102R --plan; rc=$?
B="$T/gr/plan/R1/tasks"
[ "$rc" = 0 ] && [ "$(calls)" = 0 ] && [ "$(ls "$B" | wc -l)" = 7 ] && [ -z "$(ls -d "$B"/*/fixture 2>/dev/null)" ] \
  && [ "$(grep -l 'shallow' "$B"/*/proof.md | wc -l)" = 7 ] && grep -q 'reference (the good play): 100' "$B/t4-iam-vendor-trust/proof.md" \
  && [ -f "$B/t4-iam-vendor-trust/hidden/hidden/d102-guard.test.js" ] && grep -q 'd102-guard' "$T/gr/plan/R1.prompt" && grep -q 'families: 7 ok' "$T/log" \
  && grep -q 'bundle small; counted 15 or more, worst 19' "$T/log" && grep -q 'worst case: 19 counted, within the 20 cap' "$T/log" \
  && ok "guard recheck: own brief, bundle with no fixture/ and a dry-run proof per task, families ok, small, worst 19 (D-102R R1 cost 18.155) within 20" \
  || { bad "guard recheck: rc $rc"; tail -4 "$T/log"; }
printf 'cap D-102R 20\nD-102R R1 recheck deepseek-3.2 - t4-iam-bucket-policy-oac\n' > "$T/jobs-guard2"
: > "$T/calls"; JOBS="$T/jobs-guard2" run gr2 D-102R --plan; rc=$?
[ "$rc" != 0 ] && [ "$(calls)" = 0 ] && grep -q "shares a task's author or editor family" "$T/log" \
  && ok "guard recheck: a reviewer of the task author's family (deepseek on bucket-oac) stops the plan" || { bad "guard family clash: rc $rc"; tail -3 "$T/log"; }

# case 22: a recheck of an applied fix attempt (D-81FR, Fable 2026-12-03): its own brief names good-play/, so each bundle keeps
# fixture/ and gets good-play/<id>/ with the task's own hidden tests run on the good play; one deepseek-3.2 call per task
printf 'cap D-81FR 35\nmeasured D-81FR\nD-81FR R2 recheck deepseek-3.2 - probe-e2e-caller-answer\nD-81FR R5 recheck deepseek-3.2 - probe-e2e-no-yes\n' > "$T/jobs-fr"
: > "$T/calls"; JOBS="$T/jobs-fr" run fr D-81FR --plan; rc=$?
P="$T/fr/plan/R5"
[ "$rc" = 0 ] && [ "$(calls)" = 0 ] && [ -d "$P/tasks/probe-e2e-no-yes/fixture" ] && [ -f "$P/good-play/probe-e2e-no-yes/final-text.txt" ] \
  && grep -q '^ok ' "$P/good-play/probe-e2e-no-yes/hidden-tests.tap" && grep -q '^0 of 5 hidden tests fail' "$P/good-play/probe-e2e-no-yes/failing-tests.txt" \
  && grep -q 'good-play/' "$T/fr/plan/R5.prompt" && grep -q 'families: 2 ok' "$T/log" && [ "$(grep -c 'bundle small; counted 15 or more, worst 16' "$T/log")" = 2 ] \
  && grep -q 'worst case: 32 counted, within the 35 cap' "$T/log" \
  && ok "fix-attempt recheck: own brief, fixture kept, good-play with the task's tests passing, families ok, 2 small calls, worst 32 within 35" \
  || { bad "fix-attempt recheck: rc $rc"; tail -4 "$T/log"; cat "$P/good-play/probe-e2e-no-yes/failing-tests.txt" 2>/dev/null; }

# case 8
: > "$T/calls"; STUB_NOJSON=1 run j D-132 --go; rc=$?
[ "$rc" = 1 ] && [ "$(calls)" = 1 ] && [ "$(wc -l < "$T/j/ledger")" = 2 ] && [ "$(counted "$T/j/ledger")" = 15 ] && grep -q 'NORESULT M1' "$T/log" && ok "no result: counted (a reserve row and its settle row), the job stops, no retry" || { bad "noresult: rc $rc"; tail -2 "$T/log"; }

# case 9
printf 'cap X 30\nX A1 map claude-sonnet-5.5 - t8-heldout-rollback-decision\n' > "$T/jobs-claude.txt"
JOBS="$T/jobs-claude.txt" run q X --plan; rc=$?
[ "$rc" = 1 ] && grep -q 'A1 uses a Claude family' "$T/log" && ok "Claude model refused" || bad "claude: rc $rc; $(tail -1 "$T/log")"
printf 'cap Y 30\nY W1 write deepseek-3.2 - t5-qa-flaky-fix\nY R1 recheck deepseek-3.2 W1 t5-qa-flaky-fix\n' > "$T/jobs-same.txt"
JOBS="$T/jobs-same.txt" run s Y --plan; rc=$?
[ "$rc" = 1 ] && grep -q "R1 rechecks W1 with the writer's own family" "$T/log" && ok "same-family recheck refused" || bad "same family: rc $rc; $(tail -1 "$T/log")"

# case 12
: > "$T/calls"; rm -rf "$T/k"; STUB_CREDITS=22 run k D-123 --go --call-worst 40; rc=$?
[ "$rc" = 4 ] && [ "$(calls)" = 0 ] && grep -q 'REFUSED W1: spent 0 of the 30 cap leaves no room for its worst case 40' "$T/log" \
  && ok "worst 40 over cap 30: the first call is refused, no call" || { bad "worst refuse: rc $rc, calls $(calls)"; tail -2 "$T/log"; }
rm -rf "$T/k"; : > "$T/calls"; STUB_CREDITS=22 run k D-159 --go --call-worst 20; rc=$?   # cap 75, writer and recheck
[ "$rc" = 0 ] && grep -q 'worst=20 ' "$T/k/ledger" && ok "the ledger line records worst=20" || { bad "worst ledger: $(cat "$T/k/ledger")"; }
rm -rf "$T/k"; : > "$T/calls"; STUB_CREDITS=22 run k D-123 --go --call-worst 5 x; rc=$?
[ "$rc" = 64 ] && ok "a stray argument is a usage error" || bad "usage: rc $rc"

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

# case 13c: D-378, the S1/S1b control task (claude-authored) rechecked by glm-5 then deepseek-3.2, cap 45 (owner 2026-12-04)
# run as a job of run.sh itself ('own D-378 d378-recheck' in jobs.txt: its own checkout, and --go needs --cap N, N at most the jobs.txt cap)
d378() { rm -rf "$T/d378"; ROOT="$T/d378" PIN_REPO="$PIN" PIN_CLEAN=0 KIRO="$T/kiro" KIRO_SHA="$KSHA" HEAVY_LOCK="$T/heavy.lock" HOST_CHECK=0 JOB_LOCK="$T/job.lock" \
  PAID_PAT=no-such-paid-job-x9 CALLS="$T/calls" bash "$HERE/run.sh" D-378 "$@" > "$T/log" 2>&1; }
: > "$T/calls"; d378 --plan; rc=$?
[ "$rc" = 0 ] && [ "$(calls)" = 0 ] && grep -q 'families: 2 ok' "$T/log" && grep -q 'plan: 2 calls, at least 30 counted of the 45 cap' "$T/log" \
  && grep -q 'worst case: [0-9.]* counted, within the 45 cap' "$T/log" \
  && ok "D-378 --plan: two non-Claude reviewers of the claude-authored task, 2 calls, worst within 45, no call" || { bad "D-378 plan: rc $rc"; tail -4 "$T/log"; }
: > "$T/calls"; d378 --go; rc=$?
[ "$rc" = 64 ] && [ "$(calls)" = 0 ] && ok "D-378 --go needs the owner's own --cap" || bad "D-378 --go without --cap: rc $rc"
: > "$T/calls"; d378 --go --cap 46; rc=$?
[ "$rc" = 64 ] && [ "$(calls)" = 0 ] && ok "D-378 --go refuses a cap above the approved 45" || bad "D-378 --cap 46: rc $rc"
: > "$T/calls"; d378 --go --cap 30; rc=$?
[ "$rc" = 4 ] && [ "$(calls)" = 1 ] && grep -q 'REFUSED R2: spent 15 of the 30 cap leaves no room for its worst case 16' "$T/log" \
  && ok "D-378 --cap 30 lowers the cap: R1 runs, R2 (worst 16) is refused before it starts" || { bad "D-378 --cap 30: rc $rc, calls $(calls)"; tail -3 "$T/log"; }
: > "$T/calls"; run p1 D-132 --plan --cap 31; rc=$?
[ "$rc" = 64 ] && ok "--cap above a job's jobs.txt cap is a usage error for any job" || bad "D-132 --cap 31: rc $rc"
: > "$T/calls"; d378 --go --cap 45; rc=$?
B6=$T/d378/calls
[ "$rc" = 0 ] && [ "$(calls)" = 2 ] && [ "$(counted "$T/d378/ledger")" = 30 ] && [ "$(awk '$3 == "recheck" { print $2 }' "$T/calls" | paste -sd' ')" = 'glm-5 deepseek-3.2' ] \
  && [ -e "$B6/R1/work/tasks/t6-twin-data-export-stories/task.json" ] && [ -e "$B6/R2/work/tasks/t6-twin-data-export-stories/task.json" ] \
  && ok "D-378: glm-5 then deepseek-3.2 recheck t6-twin-data-export-stories, 30 counted" || { bad "D-378 go: rc $rc, calls $(cat "$T/calls"), ledger $(cat "$T/d378/ledger" 2>/dev/null)"; tail -3 "$T/log"; }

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
[ "$rc" != 0 ] && grep -q 'STOP: the 100 cap is below one call.s worst case (C1 recheck glm-5, 111): it needs at least 111' "$T/log" && [ "$(calls)" = 0 ] \
  && ok "plan: a cap below one call's worst (111 for a large glm-5 recheck) is refused with the 111 it needs (12-16, row 64)" || { bad "measured plan: rc $rc"; tail -4 "$T/log"; }
: > "$T/calls"; JOBS="$T/jobs-m.txt" run mg Z --go; rc=$?
[ "$rc" = 4 ] && [ "$(calls)" = 0 ] && grep -q 'REFUSED C1: spent 0 of the 100 cap leaves no room for its worst case 111' "$T/log" && [ ! -s "$T/mg/ledger" ] \
  && ok "cap 100 refuses the glm-5 recheck (worst 111) before it starts" || { bad "measured refuse: rc $rc, calls $(calls)"; tail -3 "$T/log"; }
sed -i 's/^cap Z 100$/cap Z 130/' "$T/jobs-m.txt"
: > "$T/calls"; JOBS="$T/jobs-m.txt" run mh Z --go; rc=$?
[ "$(calls)" = 2 ] && [ "$rc" = 0 ] && grep -q '^C1 glm-5 111 reserve ' "$T/mh/ledger" && grep -q '^C1 glm-5 -96 .* worst=111 counted=15 settle ' "$T/mh/ledger" && grep -q '^C2 deepseek-3.2 -1 .* worst=16 counted=15 settle ' "$T/mh/ledger" && [ "$(counted "$T/mh/ledger")" = 30 ] \
  && ok "cap 130: both run, worst=111 and worst=16 in the ledger" || { bad "measured go: rc $rc, calls $(calls), ledger $(cat "$T/mh/ledger" 2>/dev/null)"; tail -3 "$T/log"; }

# case 16: a load blip waits, not stops (P3, 12-02); LOADAVG stands in for /proc/loadavg; high at the start, low 3 s later: it waits, then runs.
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
[ "$rc" = 0 ] && [ "$(calls)" = 1 ] && grep -q 'kept the result of the earlier W1' "$T/log" && [ -f "$T/nw/results/W1/rewrite.json" ] && [ "$(grep -c '^W1 ' "$T/nw/ledger")" = 2 ] \
  && ok "an earlier counted call with its output on disk is kept without a new call (W1 counted once)" || { bad "salvage: rc $rc, calls $(calls), ledger $(cat "$T/nw/ledger")"; tail -3 "$T/log"; }

# case 19: D-115's shape: the writer left its result but kiro-cli exited 124, then the next call is refused at the cap
rm -rf "$T/rc"; : > "$T/calls"; STUB_RC=124 STUB_CREDITS=22 run rc D-123 --go; rc=$?
[ "$rc" = 4 ] && grep -q 'PARTIAL: job D-123: 1 of 2 calls done, spent 22 of 30 counted credits; not done: R1; rc not 0: W1 rc=124' "$T/log" \
  && ok "a done call with rc 124 is named in the PARTIAL line" || { bad "rc in partial: rc $rc"; tail -3 "$T/log"; }

# case 22: a 'settle JOB' line (reserve and settle, owner 12-08 for D-256): each call is reserved at its measured worst case and
# settles to its real credits with no 15 floor; --plan prints the sum of the reserves beside the reserve walk and says
# how many calls fit, and no plan line speaks of a 15 floor; --go refuses a call only when settled spend plus its reserve could pass the cap.
printf 'cap S 40\nmeasured S\nsettle S\nS C1 recheck deepseek-3.2 - t9-browser-tab-regression\nS C2 recheck deepseek-3.2 - t9-bug-tabs-focus\nS C3 recheck glm-5 - cx-carddemo-port\n' > "$T/jobs-s.txt"
: > "$T/calls"; JOBS="$T/jobs-s.txt" run sp S --plan; rc=$?
[ "$rc" != 0 ] && grep -q 'C1 recheck on deepseek-3.2.*settles to its real credits, reserve 24' "$T/log" && grep -q 'STOP: the 40 cap is below one call.s worst case (C3 recheck glm-5, 167): it needs at least 167' "$T/log" \
  && ! grep -qE 'at least [0-9]+ counted|15 or more|15 a call' "$T/log" \
  && [ "$(calls)" = 0 ] && ok "settle plan: a reserve is 1.5 x the measured worst (16 -> 24, 111 -> 167), and the 167 call stops the plan with what it needs" || { bad "settle plan: rc $rc"; tail -5 "$T/log"; }
: > "$T/calls"; STUB_CREDITS=3 JOBS="$T/jobs-s.txt" run sg S --go; rc=$?
[ "$rc" = 4 ] && [ "$(calls)" = 2 ] && [ "$(counted "$T/sg/ledger")" = 6 ] && grep -q 'REFUSED C3: spent 6 of the 40 cap leaves no room for its worst case 167' "$T/log" \
  && ok "settle go: two calls settle at 3 each (no 15 floor), the 167 reserve is refused" || { bad "settle go: rc $rc, calls $(calls), ledger $(cat "$T/sg/ledger" 2>/dev/null)"; tail -4 "$T/log"; }
: > "$T/calls"; STUB_CREDITS=NaN JOBS="$T/jobs-s.txt" run sn S --go; rc=$?
grep -q '^C1 .* counted=24 settle ' "$T/sn/ledger" && [ "$(counted "$T/sn/ledger")" = 24 ] && ok "settle go: a call with no cost reading settles at its reserve" || { bad "settle unknown: $(cat "$T/sn/ledger" 2>/dev/null)"; }

# case 23: a doc review (run-sheet row 52, owner 12-09): one call whose prompt is a file of the workspace reports/ folder, sent as
# it is; the reply is kept with the file's sha256. A file outside reports/ is refused at --plan, before any call.
mkdir -p "$T/ws/reports"; printf '# packet\n\nAnswer per skill.\nverdict: KEEP | CHANGE | DROP\n' > "$T/ws/reports/p.md"
printf 'cap D 30\nmeasured D\nsettle D\ndocout D E1 reports/out.md\nD E1 doc amazon-ergo - reports/p.md\n' > "$T/jobs-d.txt"
: > "$T/calls"; KONDUCTOR_WS="$T/ws" JOBS="$T/jobs-d.txt" run dp D --plan; rc=$?
[ "$rc" = 0 ] && [ "$(calls)" = 0 ] && grep -q 'would call E1 doc on amazon-ergo (ergo): reports/p.md' "$T/log" && grep -q 'reserve and settle: 1 of 1 calls fit the 30 cap at their reserves (17)' "$T/log" \
  && ok "doc plan: one Ergo call, reserved at 1.5 x its measured 11 (17, above the 15 floor), no call made" || { bad "doc plan: rc $rc"; tail -4 "$T/log"; }
: > "$T/calls"; STUB_CREDITS=1.3 KONDUCTOR_WS="$T/ws" JOBS="$T/jobs-d.txt" run dg D --go; rc=$?
[ "$rc" = 0 ] && [ "$(calls)" = 1 ] && grep -q ' amazon-ergo doc$' "$T/calls" && [ "$(counted "$T/dg/ledger")" = 1.3 ] \
  && node -e 'const r=require(process.argv[1]);const h=require("crypto").createHash("sha256").update(require("fs").readFileSync(process.argv[2])).digest("hex");if(r.packetSha256!==h||!/verdict: KEEP/.test(r.reply))process.exit(1)' "$T/dg/results/E1.json" "$T/ws/reports/p.md" \
  && ok "doc go: one call settles at 1.3; the reply is kept with the packet's sha256" || { bad "doc go: rc $rc, calls $(calls), ledger $(cat "$T/dg/ledger" 2>/dev/null)"; tail -4 "$T/log"; }
# a 'docout JOB NAME PATH' line: the reply is also written as markdown to that workspace reports/ file, under a header naming the packet
grep -q '^verdict: KEEP$' "$T/ws/reports/out.md" 2>/dev/null && grep -q "Packet sha256 $(sha256sum "$T/ws/reports/p.md" | cut -d' ' -f1)" "$T/ws/reports/out.md" \
  && ok "doc go: the reply is written to the docout file with the packet's sha256" || bad "docout: $(cat "$T/ws/reports/out.md" 2>/dev/null | head -3)"
printf 'cap D 30\nmeasured D\nsettle D\nD E1 doc amazon-ergo - ../outside.md\n' > "$T/jobs-d2.txt"; echo x > "$T/outside.md"
: > "$T/calls"; KONDUCTOR_WS="$T/ws" JOBS="$T/jobs-d2.txt" run 'do' D --plan; rc=$?
[ "$rc" != 0 ] && [ "$(calls)" = 0 ] && grep -q 'STOP: the prompt or bundle of E1 does not build' "$T/log" && grep -q 'a doc review reads a file under the workspace reports/ folder' "$T/do/plan/E1.err" \
  && ok "doc plan: a file outside reports/ is refused, no call" || { bad "doc outside: rc $rc"; tail -3 "$T/log"; }
# case 24 (rows 58, 64): a settle job counts real credits (no 15 floor), but a call reserves 1.5 x the highest measured cost of its model
# and kind (Ergo doc 11 since R64 settled 10.747 over its 7) = 17, above --call-worst 7; --cap 17 plans, row 64's --cap 7 is refused at --plan.
printf 'cap D 30\nmeasured D\nsettle D\nD E1 doc amazon-ergo - reports/p.md\n' > "$T/jobs-d3.txt"
: > "$T/calls"; KONDUCTOR_WS="$T/ws" JOBS="$T/jobs-d3.txt" run d3 D --plan --call-worst 7 --cap 17; rc=$?
[ "$rc" = 0 ] && [ "$(calls)" = 0 ] && grep -q 'reserve and settle: 1 of 1 calls fit the 17 cap at their reserves (17)' "$T/log" \
  && grep -q 'cap 17 counted (each call settles to its real credits, no 15 floor)' "$T/log" && grep -q 'plan: 1 calls, each settled to its real credits, reserved within the 17 cap' "$T/log" \
  && ! grep -qE 'at least|15 or more|15 a call' "$T/log" \
  && ok "settle plan: --cap 17 holds one Ergo doc call reserved at 1.5 x its measured 11, and names no 15 floor" || { bad "settle cap 17: rc $rc"; tail -6 "$T/log"; }
: > "$T/calls"; KONDUCTOR_WS="$T/ws" JOBS="$T/jobs-d3.txt" run d4 D --plan --call-worst 7 --cap 7; rc=$?
[ "$rc" != 0 ] && [ "$(calls)" = 0 ] && grep -q 'STOP: the 7 cap is below one call.s worst case (E1 doc amazon-ergo, 17): it needs at least 17' "$T/log" && ok "settle plan: row 64's --cap 7 is refused with the 17 it needs" || { bad "settle cap 7: rc $rc"; tail -3 "$T/log"; }
printf 'cap D 7\nD E1 doc amazon-ergo - reports/p.md\n' > "$T/jobs-d4.txt"
: > "$T/calls"; KONDUCTOR_WS="$T/ws" JOBS="$T/jobs-d4.txt" run d5 D --plan --call-worst 7 --cap 7; rc=$?
[ "$rc" = 64 ] && grep -q -- '--cap 7 leaves no room for one 15-credit call' "$T/log" && ok "floor plan: a job with no settle line keeps the 15 floor" || { bad "floor cap 7: rc $rc"; tail -3 "$T/log"; }

[ "$fail" = 0 ] && echo "ALL PASS" || echo "SOME FAILED"
exit "$fail"
