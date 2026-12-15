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
#   bash run-skill-keep-prune.sh block A|B [--cap-credits N] [--plan]       # Fable's rerun of the agent baselines, see below (A at most 300, B at most 225)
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
# Step author (A): cap unit-author for each agent unit in bench/cap/unit-baselines (the default families of cap/unitauthor.js:
# glm-5 and deepseek-3.2 on the 2026-12-04 run, Ergo and luna since 2026-12-05; one fix,
# then a still failing task is dropped and recorded; at most 8 calls a unit), one ledger for all 8. Every call goes through
# cap/paidcall.js: the pinned kiro-cli (sha256), the ledger read before the call. Its worst case is the reserve: the highest
# measured unit-author call of those models (unit_author_reserve: measured.txt or this ledger, at least 15), and paidcall
# gets the step cap less (reserve - 15), so a call starts only while spent + reserve fits 960. A refused call ends the step
# partial. The baselines are written under $DB/baselines, never into the checkout; a person who did not write them signs off
# (cap unit-author --sign-off, a copy into bench/cap/unit-baselines/agent-NAME/, then cap unit-baselines --sign). A unit whose calls fail on a service error (a throttle, a 5xx,
# a dropped connection) is run once more after WAIT_STEP seconds; its saved calls are free, so the retry pays only what failed.
# Step deleg (D1): cap trigger live on agent:DELEG_AGENT with its draft request set (8 requests x 3 reps, hard limit 15 a run,
# stopped at the first delegation, engine v3), then cap delegation --from-run reads the run into the delegation result. The run
# starts only while spent + the next run counted at 1.1 x max(15, the largest run charge seen in this step) fits 360 (Fable: a v3
# run is metered at turn ends and may overshoot its limit); --budget-credits is the rest after that 10% margin, so one overshoot
# cannot push the total past 360. The runner checks charged + the largest run before every launch and reruns a throttled run
# once. The result is labelled 'cost only, draft request set': the request set is not reviewed, so it is no keep-or-prune verdict.
# Before each step: db_quiet (no other bench run, a free heavy lock, load under 4) and the batch checks. R must stay at the
# commit of the first start. The caps are fixed here and in batches.json (960 + 360 = 1320); there is no cap flag.
#
# block A|B: Fable's rerun of the agent baselines (reports/agent-baselines-fitness-fable-2026-12-05.md), PAID, owner terminal,
# after the prompt fix (D4) and with Ergo writing and luna reviewing (the cap/unitauthor.js defaults). Nothing is fixed by hand.
#   A  rewrites the noise tasks of k-architect, k-developer, k-product-manager and k-researcher (their rewrite-block-a.json,
#      from the batch KP baseline to $KP_DB/baselines-v2), and resumes k-quality-assurance (its saved steps are free).
#      Then Fable's 12-06 CHANGEs (reports/kp-block-a-fable-2026-12-06.md): a redo of k-researcher t04, t13, t15
#      (rewrite-block-a-redo.json; the unsigned v2 is moved aside to baseline.before-redo-block-a.json on the paid run and
#      rewritten from there, keeping version 2) and a rewrite of k-quality-assurance t10, t16 (rewrite-block-a.json, its
#      batch KP v1 to baselines-v2). Each item has its own .done mark, so the first five stay done.
#   B  writes k-media-analyzer fresh (its own work dir, to baselines-v2) and resumes k-browser and k-tpm
# Each block has its own ledger ($KP_DB/blocks/ledger-<block>.jsonl). Every call is counted at 15 (more when it really cost more),
# the ledger is read before each call, and paidcall gets the cap less (reserve - 15), the reserve being the highest real call
# in the ledger (at least 15). Cap: A at most 300, all that is left of batch KP's 1320 (owner: 270 on 2026-12-02, 300 on 12-06); B at most 225
# (owner 2026-12-07, outside batch KP's 1320: its worst case is exactly 225, 15 calls at 15). A paid block waits while the 1-min load is 4 or more (wait_free), stops
# at once while another bench step holds OWN_LOCK, and resumes on a rerun (a unit with a .done mark is skipped).
#   bash run-skill-keep-prune.sh block A --plan                   free: each unit's dry run, the calls left, the worst case
#   bash run-skill-keep-prune.sh block A --cap-credits 300        PAID
# Env: KP_DB (default /var/tmp/konductor-debt/KP), OWN_LOCK, BENCH_JS, KBIN, KBIN_PIN.
kp_block_items() {
  case "$1" in
    A) printf '%s\n' 'rewrite k-architect' 'rewrite k-developer' 'rewrite k-product-manager' 'rewrite k-researcher' 'resume k-quality-assurance' \
      'redo k-researcher k-researcher.redo' 'rewrite k-quality-assurance k-quality-assurance.rewrite' ;;
    B) printf '%s\n' 'fresh k-media-analyzer' 'resume k-browser' 'resume k-tpm' ;;
  esac
}

# kp_redo_before UNIT: where a redo moves the unsigned v2 aside before it rewrites from there.
kp_redo_before() { echo "$db/baselines-v2/agent-$1/baseline.before-redo-block-a.json"; }

# kp_redo_move UNIT: before a paid redo, moves the unsigned v2 aside once (a rerun finds it moved); a signed v2 stops it.
kp_redo_move() {
  local v2=$db/baselines-v2/agent-$1/baseline.json before
  before=$(kp_redo_before "$1")
  [ -e "$before" ] && return 0
  [ -f "$v2" ] || stop "$1: no v2 at $v2 to redo"
  node -e 'process.exit(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).source?.signedOffBy ? 1 : 0)' "$v2" || stop "$1: $v2 is signed off; a redo needs a new version instead"
  mv "$v2" "$before"
  say "$1: moved v2 aside to $before"
}

# kp_block_args HOW UNIT: the cap unit-author flags of one item, one a line (paths have no spaces). A redo reads v2 in
# place until the paid run has moved it aside (a plan moves nothing).
kp_block_args() {
  local v2=$db/baselines-v2/agent-$2/baseline.json before
  case "$1" in
    redo) before=$(kp_redo_before "$2"); [ -e "$before" ] || before=$v2
      printf '%s\n' --rewrite "$repo/bench/cap/unit-baselines/agent-$2/rewrite-block-a-redo.json" --from "$before" --out "$v2" --work "$db/author/work/$2" ;;
    rewrite) printf '%s\n' --rewrite "$repo/bench/cap/unit-baselines/agent-$2/rewrite-block-a.json" --from "$db/baselines/agent-$2/baseline.json" \
      --out "$db/baselines-v2/agent-$2/baseline.json" --work "$db/author/work/$2" ;;
    resume) printf '%s\n' --out "$db/baselines/agent-$2/baseline.json" --work "$db/author/work/$2" ;;
    fresh) printf '%s\n' --out "$db/baselines-v2/agent-$2/baseline.json" --work "$db/author/work-b/$2" ;;
  esac
}

# kp_block_out HOW UNIT: the baseline file one item writes (its --out).
kp_block_out() { kp_block_args "$1" "$2" | awk 'p { print; exit } $0 == "--out" { p = 1 }'; }

# kp_block_load_why: why the host is busy for a paid block (wait_free check), nothing when the 1-min load is under 4.
kp_block_load_why() { awk '$1 >= 4 { print "the 1-min load is " $1 " (4 or more)" }' "${LOADAVG_FILE:-/proc/loadavg}"; }

# kp_ledger FIELD LEDGER: "spent", the sum of the counted credits, or "reserve", the highest real call rounded up, at least
# 15; 0 and 15 when the ledger does not exist yet.
kp_ledger() {
  node -e "const [f, file] = process.argv.slice(1); let s = 0, m = 15; try { for (const l of require('fs').readFileSync(file, 'utf8').split('\n')) { try { const e = JSON.parse(l); s += e.counted || 0; if (e.real > m) m = e.real; } catch {} } } catch {} console.log(f === 'spent' ? s : Math.ceil(m));" "$1" "$2"
}

kp_block_main() {
  local here repo db blk max cap="" plan=0 bjs kbin ksha ledger how u mark rc spent reserve pcap calls worst total=0 tw=0 unread="" out draft line
  local -a a
  here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
  # shellcheck source=../lib.sh
  . "$here/../lib.sh"
  repo=$(cd "$here/../../.." && pwd)
  db=${KP_DB:-/var/tmp/konductor-debt/KP}
  bjs=${BENCH_JS:-$repo/bench/runner/bench.js}
  kbin=${KBIN:-$KIRO_PIN_BIN}
  ksha=${KBIN_PIN:-$KIRO_PIN_SHA}
  blk=${1:-}
  case "$blk" in A) max=300 ;; B) max=225 ;; *) echo "block takes A or B" >&2; return 64 ;; esac
  shift
  while [ $# -gt 0 ]; do
    case "$1" in
      --plan) plan=1 ;;
      --cap-credits) cap=${2:?--cap-credits needs a number}; shift ;;
      *) echo "unknown argument: $1" >&2; return 64 ;;
    esac
    shift
  done
  cap=${cap:-$max}
  [[ "$cap" =~ ^[0-9]+$ ]] || { echo "--cap-credits takes a whole number of credits" >&2; return 64; }
  [ "$cap" -le "$max" ] || [ "$plan" = 1 ] || { echo "block $blk: cap $cap is more than the $max approved; nothing started" >&2; return 64; }
  ledger=$db/blocks/ledger-$blk.jsonl
  spent=$(kp_ledger spent "$ledger")

  if [ "$plan" = 1 ]; then
    while read -r how u mark; do
      mark=${mark:-$u}
      mapfile -t a < <(kp_block_args "$how" "$u")
      out=$(node "$bjs" cap unit-author --kind agent --unit "$u" "${a[@]}" --ledger "$ledger" --cap "$cap" --repo-root "$repo" --dry-run < /dev/null 2>&1) || { echo "$how $u: the dry run failed: $out"; return 1; }
      line=$(printf '%s\n' "$out" | grep -o 'at most [0-9]* calls, worst case [0-9]* credits')
      calls=$(printf '%s\n' "$line" | awk '{ print $3 }'); worst=$(printf '%s\n' "$line" | awk '{ print $7 }')
      [ -e "$db/blocks/$blk/$mark.done" ] && { calls=0; worst=0; }
      echo "$how $u: $calls calls left, worst case $worst counted$([ -e "$db/blocks/$blk/$mark.done" ] && echo ' (done before)')"
      printf '%s\n' "$out" | sed 's/^/  /'
      total=$((total + calls)); tw=$((tw + worst))
    done < <(kp_block_items "$blk")
    echo "PLAN block $blk: $total calls at most; worst case $tw counted credits at 15 a call; ledger $ledger spent $spent; cap $cap (at most $max approved): $([ $((spent + tw)) -le "$cap" ] && echo fits || echo 'DOES NOT FIT')"
    [ "$max" -gt 0 ] || echo "block $blk has no approved cap yet: its paid run refuses until the owner approves one"
    return 0
  fi
  [ "$cap" -gt 0 ] || { echo "block $blk has no approved cap; nothing started" >&2; return 64; }
  kiro_pinned "$kbin" "$ksha"
  mkdir -p "$db/blocks/$blk"
  exec 9>"${OWN_LOCK:-/var/tmp/konductor-prompt-fix.lock}"
  flock -n 9 || stop "another bench step holds ${OWN_LOCK:-/var/tmp/konductor-prompt-fix.lock}; nothing started"
  say "PAID: block $blk, cap $cap counted credits (15 per call), ledger $ledger"
  while read -r how u mark; do
    mark=${mark:-$u}
    [ -e "$db/blocks/$blk/$mark.done" ] && { say "$how $u: done before, skipped"; continue; }
    wait_free kp_block_load_why
    reserve=$(kp_ledger reserve "$ledger")
    spent=$(kp_ledger spent "$ledger")
    [ $((spent + reserve)) -le "$cap" ] || { say "PARTIAL: block $blk stopped at its cap $cap: spent $spent, under the $reserve one call may cost; $u not started"; return "$CAP_PARTIAL_EXIT"; }
    pcap=$((cap - (reserve - 15)))
    [ "$how" = redo ] && kp_redo_move "$u"
    mapfile -t a < <(kp_block_args "$how" "$u")
    say "$how $u: start (spent $spent of $cap, reserve $reserve, paidcall cap $pcap)"
    rc=0
    nice -n 10 node "$bjs" cap unit-author --kind agent --unit "$u" "${a[@]}" --ledger "$ledger" --cap "$pcap" --kiro-bin "$kbin" --kiro-sha "$ksha" --repo-root "$repo" < /dev/null > "$db/blocks/$blk/$mark.out" 2>&1 || rc=$?
    cat "$db/blocks/$blk/$mark.out"
    grep -q 'would pass the cap' "$db/blocks/$blk/$mark.out" && { say "PARTIAL: block $blk stopped at its cap $cap: $u was refused by its spend check; rerun with a larger approved cap"; return "$CAP_PARTIAL_EXIT"; }
    draft=$(kp_block_out "$how" "$u"); draft=${draft%.json}.draft.json
    case "$rc" in
      0) say "$u: baseline written (a person signs it off)" ;;
      2) [ -e "$draft" ] || stop "$u: unit-author exit 2 and no draft (see $db/blocks/$blk/$mark.out); rerun to resume"
         say "$u: a task was dropped and recorded in $draft (the owner decides what replaces it)" ;;
      3) say "$u: stopped on an unreadable reply; rerun to resume (its saved calls are free)"; unread="$unread $u"; continue ;;
      *) stop "$u: unit-author exit $rc (see $db/blocks/$blk/$mark.out); rerun to resume" ;;
    esac
    touch "$db/blocks/$blk/$mark.done"
  done < <(kp_block_items "$blk")
  [ -z "$unread" ] || stop "block $blk:$unread stopped on an unreadable reply; rerun this command to resume"
  say "block $blk: done, spent $(kp_ledger spent "$ledger") of $cap; next (free, a person), per unit: read the file, sign it off (D3), copy it into the checkout's unit folder (cap unit-baselines --sign pins that folder), then pin it"
  # One entry per unit, from its last item (a redo or a later rewrite writes the file that is signed).
  while read -r how u; do
    out=$(kp_block_out "$how" "$u")
    printf '  %s:\n    cap unit-author --kind agent --unit %s --sign-off YOU --out %s\n    cp %s %s\n    cap unit-baselines --sign --kind agent --unit %s --by YOU --yes\n' \
      "$u" "$u" "$out" "$out" "$repo/bench/cap/unit-baselines/agent-$u/baseline.json" "$u"
  done < <(kp_block_items "$blk" | awk '!($2 in how) { order[++n] = $2 } { how[$2] = $1 } END { for (i = 1; i <= n; i++) print how[order[i]], order[i] }')
}
if [ "${1:-}" = block ]; then
  shift
  kp_block_main "$@"
  exit $?
fi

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
    local u rc reserve n=0 total unread=""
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
      # Exit 2 is a dropped task only when its draft exists; exit 3 is a reply that could not be read (D1: both were 2,
      # so three units that wrote no draft were logged as done).
      case "$rc" in
        0) echo "$u: baseline written (a person signs it off)" ;;
        2) [ -e "$DB/baselines/agent-$u/baseline.draft.json" ] || stop "$u: unit-author exit 2 and no draft (see $AU/$u.out); rerun to resume"
           echo "$u: a task was dropped and recorded in its draft (the owner decides what replaces it)" ;;
        3) echo "$u: stopped on an unreadable reply; rerun to resume (its saved calls are free)"; unread="$unread $u"; continue ;;
        *) stop "$u: unit-author exit $rc (see $AU/$u.out); rerun to resume" ;;
      esac
      touch "$AU/$u.done"; n=$((n + 1))
    done
    [ -z "$unread" ] || stop "author: $n of $total units done;$unread stopped on an unreadable reply; rerun to resume"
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
    echo "next (free, a person): sign off each unit (cap unit-author --sign-off NAME --out <baseline>, cp <baseline> bench/cap/unit-baselines/agent-<unit>/baseline.json, then cap unit-baselines --sign) and review the 8 request sets"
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
  [ -n "$stage" ] || { sed -n 2,19p "$0"; return 64; }
  shift
  case "$stage" in
    controls) default_cap=3600 ;;
    skill) name=${1:-}; [ -n "$name" ] || { echo "skill needs a NAME" >&2; return 64; }; shift; default_cap=3600 ;;
    first) name=adversarial-design-review; default_cap=7200 ;;
    -h|--help) sed -n 2,19p "$0"; return 0 ;;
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
  (umask 077; mkdir -p "$work")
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
