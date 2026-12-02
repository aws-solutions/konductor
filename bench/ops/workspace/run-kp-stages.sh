#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-kp-stages.sh: paid batch KP, keep-or-prune stages 2 to 4 (DEBT D-172), the two first paid steps the owner approved on
# 2026-12-02 (reports/stages-2-4-free-build-2026-12-01.md): A, the frozen baselines of the 8 agent units (cap 960 counted),
# and D1, one agent's delegation run (cap 360 counted). Owner terminal only; a debt batch (debt-batch/lib.sh): it waits,
# holding no lock, for the owner queue, studies R and T and batch P7 to be over, then holds the queue and prompt-fix locks.
#
#   bash run-kp-stages.sh --plan         free, writes nothing: each step, its worst case against its cap, the waits, every check
#   bash run-kp-stages.sh                PAID (Kiro credits): detaches (setsid nohup) and logs to /var/tmp/konductor-debt/KP/run.log
#   bash run-kp-stages.sh --foreground   the same in this terminal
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
# starts only while spent + the worst case of one run (15, or the largest run charge seen in this step) fits 360, with
# --budget-credits the rest; the runner checks charged + the largest run before every launch and reruns a throttled run once.
# Before each step: db_quiet (no other bench run, a free heavy lock, load under 4) and the batch checks. R must stay at the
# commit of the first start. The caps are fixed here and in batches.json (960 + 360 = 1320); there is no cap flag.
set -u -o pipefail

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
# kp_run_worst: one delegation run's worst case: the hard limit, or the largest run charge in this step if larger.
kp_run_worst() { node -e "let m = $RUN_LIMIT; const fs = require('fs'), p = require('path'); const walk = (d) => { let es = []; try { es = fs.readdirSync(d, { withFileTypes: true }); } catch {} for (const e of es) { const f = p.join(d, e.name); if (e.isDirectory()) walk(f); else if (e.name === 'credit-ledger.jsonl') for (const l of fs.readFileSync(f, 'utf8').split('\n')) { try { const x = JSON.parse(l); const v = [x.charged, x.credits].find(Number.isFinite); if (v > m) m = v; } catch {} } } }; walk(process.argv[1]); console.log(Math.ceil(m));" "$DL"; }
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
  spent=$(kp_deleg_spent); worst=$(kp_run_worst)
  if ! node -e "process.exit($spent + $worst <= $CAP_DELEG ? 0 : 1)"; then
    echo "PARTIAL: deleg stopped at its cap $CAP_DELEG: $spent spent, under the $worst one run may cost"; return "$CAP_PARTIAL_EXIT"
  fi
  db_quiet; db_checks; kp_r_pinned
  left=$(calc "$CAP_DELEG - $spent")
  node "$BENCH_JS" cap delegation --agent "$DELEG_AGENT" --write-queries "$DL/queries.json" --repo-root "$R" || stop "writing the request set failed"
  echo "deleg: $DELEG_AGENT, budget $left of $CAP_DELEG (worst $worst a run)"
  nice -n 10 node "$BENCH_JS" cap trigger --cap "agent:$DELEG_AGENT" --mode live --queries "$DL/queries.json" --reps "$DELEG_REPS" \
    --budget-credits "$left" --run-credit-limit "$RUN_LIMIT" --run-credit-limit-mode hard --stop-on first-load --max-tool-calls 4 --agent-engine v3 \
    --kiro-bin "$KBIN" --repo-root "$R" --out "$DL/out" < /dev/null || stop "cap trigger exit $? (see this log); a rerun starts a new run folder, counted against the same cap"
  out=$(find "$DL/out/runs" -mindepth 1 -maxdepth 1 -type d | sort | tail -n 1)
  [ -n "$out" ] || stop "no run folder under $DL/out/runs"
  node "$BENCH_JS" cap delegation --agent "$DELEG_AGENT" --from-run "$out" --out "$DL/result" --repo-root "$R" || stop "reading the run back failed"
  echo "deleg: spent $(kp_deleg_spent) of $CAP_DELEG; result in $DL/result"
)

batch_plan() {
  local units n reserve worst caps
  units=$(kp_units | paste -sd, - | sed 's/,/, /g'); n=$(kp_units | wc -l)
  reserve=$(unit_author_reserve "$AU_LEDGER"); worst=$((n * 8 * reserve))
  echo "step author: $n agent units ($units), at most $((n * 8)) calls; worst case $worst counted at 15 a call (reserve $reserve, the highest measured glm-5 or deepseek-3.2 unit-author call); step cap $CAP_AUTHOR: $(node -e "process.exit($(kp_author_spent) + $worst <= $CAP_AUTHOR ? 0 : 1)" && echo fits || echo 'does not fit: the step ends partial at its cap')"
  echo "  spent $(kp_author_spent); baselines go to $DB/baselines (not the checkout); typical real spend about 10 credits, at most about 50 (the pilot's 0.18 to 1.40 a call)"
  echo "step deleg: $DELEG_AGENT, 8 requests x $DELEG_REPS reps = $((8 * DELEG_REPS)) runs, hard limit $RUN_LIMIT a run; worst case $((8 * DELEG_REPS * $(kp_run_worst))) ($RUN_LIMIT a run, or the largest charge seen if larger); step cap $CAP_DELEG: $(node -e "process.exit($(kp_deleg_spent) + $((8 * DELEG_REPS * $(kp_run_worst))) <= $CAP_DELEG ? 0 : 1)" && echo fits || echo 'does not fit: the runner stops launching at its budget')"
  echo "  spent $(kp_deleg_spent); the request set is a draft (reviewedBy null), so the result says frozen: false; real cost per early-stopped run not measured yet (this run measures it)"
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

db_main "$@"
