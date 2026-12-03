#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
#
# run-skill-keep-prune.sh -- skill keep-or-prune stage 1, step B (PAID, the owner approves each cap first). One skill at
# a time; every paid call is counted at 15 credits and the ledger is read before each call, so a call that could pass
# the cap is refused (cap/paidcall.js). It calls only the pinned kiro-cli (sha256 checked), judged by three families
# never the agent's own, on the signed frozen baselines. Saved replies are reused, so a rerun resumes and the skill
# stage after the controls pays only the skill's own calls.
#
#   bash run-skill-keep-prune.sh controls [--cap-credits N] [--plan]        # stage 1: the two controls, 240 calls, default cap 3600
#   bash run-skill-keep-prune.sh skill NAME [--cap-credits N] [--plan]      # stage 2: one skill, controls already paid, default cap 3600
#   bash run-skill-keep-prune.sh first [--cap-credits N] [--plan]           # both for adversarial-design-review, default cap 7200
#   bash run-skill-keep-prune.sh stages [--plan | --foreground]            # stages 2 to 4: batch KP, see below (caps 960 + 360, no cap flag)
#
# --plan is free: it prints the calls, the worst case counted, the typical real spend, the cap and whether it fits, and
# makes no call. A paid run stops at once while another bench step holds the lock OWN_LOCK.
# Env: KP_WORK (default /var/tmp/konductor-skill-kp), KP_RUN (run id, default skill-pilot-1), OWN_LOCK (default
# /var/tmp/konductor-prompt-fix.lock), BENCH_JS, KBIN and KBIN_PIN (default: the pin in bench/ops/lib.sh).
#
# stages: paid batch KP, keep-or-prune stages 2 to 4 (DEBT D-172), the two first paid steps the owner approved on
# 2026-12-02 (reports/stages-2-4-free-build-2026-12-01.md): A, the frozen baselines of the 8 agent units (cap 960 counted),
# and D1, one agent's delegation run (cap 360 counted). Owner terminal only; a debt batch (debt-batch/lib.sh): it waits,
# holding no lock, for the owner queue, studies R and T and batch CA to be over (batches.json 'after'), then holds the queue and prompt-fix locks.
#
#   bash run-skill-keep-prune.sh stages --plan         free, writes nothing: each step, its worst case against its cap, the waits, every check
#   bash run-skill-keep-prune.sh stages                PAID (Kiro credits): detaches (setsid nohup) and logs to /var/tmp/konductor-debt/KP/run.log
#   bash run-skill-keep-prune.sh stages --foreground   the same in this terminal
#
# Step author (A): cap unit-author for each agent unit in bench/cap/unit-baselines (glm-5 writes, deepseek-3.2 reviews, one fix,
# then a still failing task is dropped and recorded; at most 8 calls a unit), one ledger for all 8. Every call goes through
# cap/paidcall.js: the pinned kiro-cli (sha256), the ledger read before the call. Its worst case is the reserve: the highest
# measured glm-5 or deepseek-3.2 unit-author call (unit_author_reserve: measured.txt or this ledger, at least 15), and paidcall
# gets the step cap less (reserve - 15), so a call starts only while spent + reserve fits 960. A refused call ends the step
# partial. The baselines are written under $DB/baselines, never into the checkout; a person who did not write them signs off
# (cap unit-author --sign-off, then cap unit-baselines --sign). A unit whose calls fail on a service error (a throttle, a 5xx,
# a dropped connection) is run once more after WAIT_STEP seconds; its saved calls are free, so the retry pays only what failed.
# Step deleg (D1): cap trigger live on agent:DELEG_AGENT with its draft request set (8 requests x 3 reps, hard limit 15 a run,
# stopped at the first delegation, engine v3), then cap delegation --from-run reads the run into the delegation result. The run
# starts only while spent + the next run counted at 1.1 x max(15, the largest run charge seen in this step) fits 360 (Fable: a v3
# run is metered at turn ends and may overshoot its limit); --budget-credits is the rest after that 10% margin, so one overshoot
# cannot push the total past 360. The runner checks charged + the largest run before every launch and reruns a throttled run
# once. The result is labelled 'cost only, draft request set': the request set is not reviewed, so it is no keep-or-prune verdict.
# Before each step: db_quiet (no other bench run, a free heavy lock, load under 4) and the batch checks. R must stay at the
# commit of the first start. The caps are fixed here and in batches.json (960 + 360 = 1320); there is no cap flag.
if [ "${1:-}" = stages ]; then
  shift
  set +e
  # The debt-batch lib wants these at the start of a line (debt-batch.test.js).
BATCH=KP
NEEDS=kiro
  HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
  . "$HERE/debt-batch/lib.sh"
  CAP_AUTHOR=960
  CAP_DELEG=360
  DELEG_AGENT=k-architect
  DELEG_REPS=3
  RUN_LIMIT=15
  AU=$DB/author
  AU_LEDGER=$AU/author-ledger.jsonl
  DL=$DB/deleg
  SERVICE_RE='throttl|too many requests|serviceunavailable|internalserver|overloaded|econnreset|socket hang up|(^|[^0-9])5[0-9][0-9]([^0-9]|$)'

  # kp_units: the agent units with a baseline folder, one name a line, sorted.
  kp_units() { find "$R/bench/cap/unit-baselines" -mindepth 1 -maxdepth 1 -type d -name 'agent-*' -printf '%f\n' | sed 's/^agent-//' | sort; }
  kp_author_spent() { paidcall_spent "$AU_LEDGER"; }
  kp_deleg_spent() { [ -d "$DL" ] && bj spent "$DL" "$(since)" | cut -d' ' -f1 || echo 0; }
  # The batch spend (lib.sh spent_of): the run ledgers under $DB (step deleg) and step author's paidcall ledger.
  DB_PAIDCALL_LEDGERS=$AU_LEDGER
  # kp_run_worst: one delegation run's base: the hard limit, or the largest run charge in this step if larger. kp_run_counted
  # adds Fable's 10% overshoot margin; kp_deleg_budget is the cap left after that margin.
  kp_run_worst() { node -e "let m = $RUN_LIMIT; const fs = require('fs'), p = require('path'); const walk = (d) => { let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch {} for (const e of es) { const f = p.join(d, e.name); if (e.isDirectory()) walk(f); else if (e.name === 'credit-ledger.jsonl') for (const l of fs.readFileSync(f, 'utf8').split('\n')) { try { const x = JSON.parse(l); const v = [x.charged, x.credits].find(Number.isFinite); if (v > m) m = v; } catch {} } } }; walk(process.argv[1]); console.log(Math.ceil(m));" "$DL"; }
  kp_run_counted() { calc "1.1 * $(kp_run_worst)"; }
  kp_deleg_budget() { calc "$CAP_DELEG - $(kp_deleg_spent) - ($(kp_run_counted) - $(kp_run_worst))"; }
  DELEG_LABEL='cost only, draft request set: no keep-or-prune verdict'
  kp_author_cap() { echo $((CAP_AUTHOR - ($(unit_author_reserve "$AU_LEDGER") - 15))); }

  # kp_r_pinned: R stays at the commit of the batch's first start.
  kp_r_pinned() {
    [ "$GIT_CHECK" = 0 ] && return 0
    [ -s "$DB/bench-sha" ] || git -C "$R" rev-parse HEAD > "$DB/bench-sha"
    [ "$(git -C "$R" rev-parse HEAD)" = "$(cat "$DB/bench-sha")" ] || stop "$R moved off $(cut -c1-9 "$DB/bench-sha"), the commit of the first start; check it out again"
  }

  # kp_author_unit NAME CAP: one unit-author run, its output appended to the step log; returns its exit code.
  kp_author_unit() {
    nice -n 10 node "$BENCH_JS" cap unit-author --kind agent --unit "$1" --work "$AU/work/$1" --ledger "$AU_LEDGER" \
      --cap "$2" --out "$DB/baselines/agent-$1/baseline.json" --kiro-bin "$KBIN" --kiro-sha "$KBIN_PIN" --repo-root "$R" < /dev/null > "$AU/$1.out" 2>&1
  }

  # kp_author: step A (a subshell, so a stop ends the step and db_step reports it).
  kp_author() (
    local u rc reserve n=0 total
    mkdir -p "$AU"
    total=$(kp_units | wc -l)
    for u in $(kp_units); do
      [ -e "$AU/$u.done" ] && { n=$((n + 1)); continue; }
      reserve=$(unit_author_reserve "$AU_LEDGER")
      if ! node -e "process.exit($(kp_author_spent) + $reserve <= $CAP_AUTHOR ? 0 : 1)"; then
        echo "PARTIAL: author stopped at its cap $CAP_AUTHOR: $n of $total units done, spent $(kp_author_spent), under the $reserve one call may cost"; return "$CAP_PARTIAL_EXIT"
      fi
      db_quiet; db_checks; kp_r_pinned
      echo "$u: start (spent $(kp_author_spent) of $CAP_AUTHOR, reserve $reserve, paidcall cap $(kp_author_cap))"
      rc=0; kp_author_unit "$u" "$(kp_author_cap)" || rc=$?
      if [ "$rc" != 0 ] && [ "$rc" != 2 ] && grep -qiE "$SERVICE_RE" "$AU/$u.out" && ! grep -q 'would pass the cap' "$AU/$u.out"; then
        echo "$u: a service error; one retry after ${WAIT_STEP}s (its saved calls are free)"; cat "$AU/$u.out"
        sleep "$WAIT_STEP"; db_quiet; db_checks
        rc=0; kp_author_unit "$u" "$(kp_author_cap)" || rc=$?
      fi
      cat "$AU/$u.out"
      if grep -q 'would pass the cap' "$AU/$u.out"; then
        echo "PARTIAL: author stopped at its cap $CAP_AUTHOR: $n of $total units done, spent $(kp_author_spent); $u was refused by its spend check"; return "$CAP_PARTIAL_EXIT"
      fi
      case "$rc" in
        0) echo "$u: baseline written (a person signs it off)" ;;
        2) echo "$u: a task was dropped and recorded in its draft (the owner decides what replaces it)" ;;
        *) stop "$u: unit-author exit $rc (see $AU/$u.out); rerun to resume" ;;
      esac
      touch "$AU/$u.done"; n=$((n + 1))
    done
    echo "author: $n of $total units, spent $(kp_author_spent) of $CAP_AUTHOR; baselines in $DB/baselines"
  )

  # kp_deleg: step D1 (a subshell, as kp_author).
  kp_deleg() (
    local spent worst left out
    mkdir -p "$DL"
    spent=$(kp_deleg_spent); worst=$(kp_run_counted)
    if ! node -e "process.exit($spent + $worst <= $CAP_DELEG ? 0 : 1)"; then
      echo "PARTIAL: deleg stopped at its cap $CAP_DELEG: $spent spent, under the $worst one run may cost"; return "$CAP_PARTIAL_EXIT"
    fi
    db_quiet; db_checks; kp_r_pinned
    left=$(kp_deleg_budget)
    node "$BENCH_JS" cap delegation --agent "$DELEG_AGENT" --write-queries "$DL/queries.json" --repo-root "$R" || stop "writing the request set failed"
    echo "deleg: $DELEG_AGENT, budget $left of $CAP_DELEG (each run counted at $worst, 1.1 x $(kp_run_worst))"
    nice -n 10 node "$BENCH_JS" cap trigger --cap "agent:$DELEG_AGENT" --mode live --queries "$DL/queries.json" --reps "$DELEG_REPS" \
      --budget-credits "$left" --run-credit-limit "$RUN_LIMIT" --run-credit-limit-mode hard --stop-on first-load --max-tool-calls 4 --agent-engine v3 \
      --kiro-bin "$KBIN" --repo-root "$R" --out "$DL/out" < /dev/null || stop "cap trigger exit $? (see this log); a rerun starts a new run folder, counted against the same cap"
    out=$(find "$DL/out/runs" -mindepth 1 -maxdepth 1 -type d | sort | tail -n 1)
    [ -n "$out" ] || stop "no run folder under $DL/out/runs"
    node "$BENCH_JS" cap delegation --agent "$DELEG_AGENT" --from-run "$out" --out "$DL/result" --repo-root "$R" || stop "reading the run back failed"
    echo "$DELEG_LABEL" > "$DL/result/LABEL"
    echo "deleg: spent $(kp_deleg_spent) of $CAP_DELEG; result in $DL/result ($DELEG_LABEL)"
  )

  batch_plan() {
    local units n reserve worst caps
    units=$(kp_units | paste -sd, - | sed 's/,/, /g'); n=$(kp_units | wc -l)
    reserve=$(unit_author_reserve "$AU_LEDGER"); worst=$((n * 8 * reserve))
    echo "step author: $n agent units ($units), at most $((n * 8)) calls; worst case $worst counted at 15 a call (reserve $reserve, the highest measured glm-5 or deepseek-3.2 unit-author call); step cap $CAP_AUTHOR: $(node -e "process.exit($(kp_author_spent) + $worst <= $CAP_AUTHOR ? 0 : 1)" && echo fits || echo 'does not fit: the step ends partial at its cap')"
    echo "  spent $(kp_author_spent); baselines go to $DB/baselines (not the checkout); typical real spend about 10 credits, at most about 50 (the pilot's 0.18 to 1.40 a call)"
    local runs=$((8 * DELEG_REPS)) per sure
    per=$(kp_run_counted); sure=$(node -p "Math.min($runs, Math.floor(($CAP_DELEG - $(kp_deleg_spent)) / $per))")
    echo "step deleg: $DELEG_AGENT, 8 requests x $DELEG_REPS reps = $runs runs, hard limit $RUN_LIMIT a run; each run counted at $per (1.1 x $(kp_run_worst), the overshoot margin); worst case $(calc "$runs * $per") counted; step cap $CAP_DELEG: $sure of $runs runs are sure to start (--budget-credits $(kp_deleg_budget)), the rest only while the real charges leave room"
    echo "  spent $(kp_deleg_spent); result labelled '$DELEG_LABEL' (the request set is not reviewed); real cost per early-stopped run not measured yet (this run measures it)"
    node "$BENCH_JS" cap delegation --plan --agent "$DELEG_AGENT" --repo-root "$R" 2> /dev/null | sed 's/^/  /' | head -n 3
    caps=$((CAP_AUTHOR + CAP_DELEG))
    if [ "$caps" = "$(bj cap "$BATCH" credits)" ]; then echo "step caps $CAP_AUTHOR + $CAP_DELEG = $caps, the batch cap: ok"; else echo "step caps $CAP_AUTHOR + $CAP_DELEG = $caps, NOT the batch cap $(bj cap "$BATCH" credits)"; fi
    echo "next (free, a person): sign off each unit (cap unit-author --sign-off NAME --out <baseline>, then cap unit-baselines --sign) and review the 8 request sets"
  }

  batch_run() {
    [ "$((CAP_AUTHOR + CAP_DELEG))" = "$(bj cap "$BATCH" credits)" ] || stop "the step caps do not add up to the batch cap $(bj cap "$BATCH" credits); nothing started"
    kp_r_pinned
    db_step author kp_author
    db_step deleg kp_deleg
  }
  DB_CMD=stages
  db_main "$@"
  exit $?
fi

set -euo pipefail

main() {
  local here repo stage name="" cap="" plan=0 work run lock bjs kbin ksha default_cap ledger out left
  local -a flags
  here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
  # shellcheck source=../lib.sh
  . "$here/../lib.sh"
  repo=$(cd "$here/../../.." && pwd)
  work=${KP_WORK:-/var/tmp/konductor-skill-kp}
  run=${KP_RUN:-skill-pilot-1}
  lock=${OWN_LOCK:-/var/tmp/konductor-prompt-fix.lock}
  bjs=${BENCH_JS:-$repo/bench/runner/bench.js}
  kbin=${KBIN:-$KIRO_PIN_BIN}
  ksha=${KBIN_PIN:-$KIRO_PIN_SHA}
  out=$work/runs
  stage=${1:-}
  [ -n "$stage" ] || { sed -n 2,17p "$0"; return 64; }
  shift
  case "$stage" in
    controls) default_cap=3600 ;;
    skill) name=${1:-}; [ -n "$name" ] || { echo "skill needs a NAME" >&2; return 64; }; shift; default_cap=3600 ;;
    first) name=adversarial-design-review; default_cap=7200 ;;
    -h|--help) sed -n 2,17p "$0"; return 0 ;;
    *) echo "unknown stage: $stage (controls, skill NAME, first)" >&2; return 64 ;;
  esac
  [[ "${name:-x}" =~ ^[a-z0-9-]+$ ]] || { echo "bad skill name" >&2; return 64; }
  cap=$default_cap
  while [ $# -gt 0 ]; do
    case "$1" in
      --plan) plan=1 ;;
      --cap-credits) cap=${2:?--cap-credits needs a number}; shift ;;
      *) echo "unknown argument: $1" >&2; return 64 ;;
    esac
    shift
  done
  [[ "$cap" =~ ^[1-9][0-9]*$ ]] || { echo "--cap-credits takes a whole number of credits" >&2; return 64; }
  # The controls need a signed baseline to run on; any pilot skill serves, the first one is used.
  [ "$stage" = controls ] && name=adversarial-design-review
  ledger=$work/ledger-$stage-$name.jsonl
  [ "$stage" = first ] && ledger=$work/ledger-first.jsonl
  flags=(--skill "$name" --provider kiro --run "$run" --out "$out" --cap "$cap" --ledger "$ledger" --work "$work/scratch"
    --kiro-bin "$kbin" --kiro-sha "$ksha" --repo-root "$repo")

  if [ "$plan" = 1 ]; then
    print_plan "$stage" "$cap" "$bjs" "${flags[@]}"
    return 0
  fi
  kiro_pinned "$kbin" "$ksha"
  if [ "$stage" = skill ]; then
    left=$(controls_left "$bjs" "${flags[@]}")
    [ "$left" = 0 ] || stop "the controls are not all paid ($left calls left in run $run): run the controls stage first; nothing started"
  fi
  mkdir -p -m 700 "$work"
  exec 9>"$lock"
  flock -n 9 || stop "another bench step holds $lock; nothing started"
  say "PAID: stage $stage, skill $name, cap $cap counted credits (15 per call), run $run"
  case "$stage" in
    controls) node "$bjs" cap keep-prune "${flags[@]}" --controls-only < /dev/null ;;
    skill) node "$bjs" cap keep-prune "${flags[@]}" < /dev/null ;;
    first)
      node "$bjs" cap keep-prune "${flags[@]}" --controls-only < /dev/null
      node "$bjs" cap keep-prune "${flags[@]}" < /dev/null ;;
  esac
  say "ledger: $ledger; records: $out/$run/records"
}

# controls_left BENCH_JS FLAGS...: how many control calls (convention and ladder) the run folder has not saved yet.
controls_left() {
  local bjs=$1 n left=0
  shift
  for n in $(node "$bjs" cap keep-prune "$@" --dry-run | grep -E 'convention control|dose ladder' | grep -oE '[0-9]+ new' | cut -d' ' -f1); do left=$((left + n)); done
  echo "$left"
}

# print_plan STAGE CAP BENCH_JS FLAGS...: the free dry run(s), then the totals: calls, worst case, typical, cap.
print_plan() {
  local stage=$1 cap=$2 bjs=$3 text="" part calls=0 n worst typical
  shift 3
  # The skill's own plan after the controls is the dry run with the controls cached, so for `skill` the run folder decides.
  case "$stage" in
    controls) text=$(node "$bjs" cap keep-prune "$@" --dry-run --controls-only) ;;
    skill) text=$(node "$bjs" cap keep-prune "$@" --dry-run) ;;
    first) text=$(node "$bjs" cap keep-prune "$@" --dry-run) ;;
  esac
  printf '%s\n' "$text"
  for n in $(printf '%s\n' "$text" | grep -oE '[0-9]+ new' | cut -d' ' -f1); do calls=$((calls + n)); done
  worst=$((calls * 15))
  typical=$(awk -v c="$calls" 'BEGIN { printf "%d", c * 0.94 + 0.5 }')
  part=$([ "$worst" -le "$cap" ] && echo "fits" || echo "DOES NOT FIT: the run stops at the cap and the same command resumes with a larger one")
  if [ "$stage" = skill ] && [ "$(controls_left "$bjs" "$@")" != 0 ]; then
    echo "NOTE: the controls are not all paid yet, so these numbers include them; a paid skill stage stops until the controls stage has run"
  fi
  echo "PLAN stage $stage: $calls calls; worst case $worst counted credits at 15 per call; typical real spend about $typical credits (0.94 a call, B-029); cap $cap: $part"
}

main "$@"
