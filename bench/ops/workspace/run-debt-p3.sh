#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-debt-p3.sh: paid debt batch P3, the second writers (DEBT D-81, D-102, D-115), signed by the owner on 2026-12-01 with cap
# 575 counted credits (reports/debt-signoff-pack-2026-12-01.md). Owner terminal only; it starts after batch P2 is done.
#
#   bash run-debt-p3.sh --plan         free, writes nothing: the jobs, their calls and caps, what it waits for and every check
#   bash run-debt-p3.sh                PAID (Kiro credits): detaches (setsid nohup) and logs to /var/tmp/konductor-debt/P3/run.log
#   bash run-debt-p3.sh --foreground   the same in this terminal
#
# Three jobs of the debt-paid engine (debt-paid/run.sh; calls and caps in debt-paid/jobs.txt, briefs in debt-paid/prompts/JOB.md),
# one after the other, each with --go and its own checkout ($KONDUCTOR_WS/worktrees/p3-<job>). Each call's worst case is the highest
# measured cost of its model, kind and bundle size (debt-paid/measured.txt; a 'measured JOB' line per job), and the engine starts a
# call only when the job's spend plus that worst case fits the job cap. The engine plans show 205, 213 and 90 at worst:
#   D-81   225: a hidden tests check for each of the 5 probe tasks (qwen3-coder-next writes), then a deepseek-3.2 recheck of each
#   D-102  230: one plausible but wrong fix (shallow/) for each of the 10 T4 code and policy calls (the twin shares its base's call)
#   D-115  120: 15 more mutants for each of 5 T5 kits
# The job caps add up to the batch cap, and the engine stops a job before a call that could pass its own cap; this script also
# starts a job only while 15 credits are left under 575. Results: $KONDUCTOR_WS/reports/debt-paid/<job>/results; a worker applies
# them (free) after: D-81 into probe/build-tasks.js and the lint baseline, D-102 into t4/answers/<id>/shallow and the pilot table,
# D-115 into the kits and the T5 dry run.
#
# Two more batches are modes of this script (DEBT D-352, D-447): the first argument names the mode, the old launcher names stay
# (make-launchers.sh FOLDED). Each mode sets its own BATCH and keeps its own plan, run and cap in batches.json.
#
#   bash run-debt-p3.sh p7 [--plan | --foreground]   paid batch P7, the FW-30 rewrite of the keep-prune pilot tasks (DEBT D-224),
#       signed 2026-12-01, cap 120 counted credits (FW-30 only); starts after batch P6. One step, run-fw30-rewrite.sh: deepseek-3.2
#       writes the 12 rewrites and 4 new tasks of briefs-fw30.json, glm-5 reviews, at most 8 calls; its own checkout, lock, heavy
#       lock and ledger (/var/tmp/konductor-fw30/author-ledger.jsonl, counted here). The reserve (Fable, 2026-12-01): the rewrite
#       refuses a call when its ledger spend + 15 passes FW30_CAP, so this mode sets FW30_CAP = 120 - (M - 15), M the highest
#       measured cost of this call kind for either family (the 'unit-author' lines of debt-paid/measured.txt, or the highest real
#       cost in the rewrite's ledger). When 120 cannot hold one call with that reserve it stops; the cap is never raised. Exit 2
#       (a task dropped, a draft baseline written) ends the step too: dropped tasks are recorded, never fixed by hand. Not in this
#       batch: D-172 (its 8,760 pilot ran on 2026-11-23 and waits for a person's sign-off; stage 2 needs a new plan and cap).
#
#   bash run-debt-p3.sh p5 [--plan | --foreground]   paid batch P5, the T13 authoring batch (DEBT D-255), signed 2026-12-01, cap 360
#       counted credits; starts after batch CA (P4 -> CC -> OC -> CA -> P5). Two debt-paid engine jobs, as P3 (worst case per call
#       from measured.txt): D-255 240 (a write call and a recheck by another family for each of 6 new T13 tasks, from the briefs in
#       bench/packs/konductor/scenarios/t13/briefs/) and D-255-map 120 (the map call of each task, glm-5, after a worker assembles
#       the drafts into scenarios/t13). Between the two jobs the batch stops for that free assembly; the same command resumes at
#       the map job. 18 calls, about 270 counted. PREP (free): the 6 briefs and the two jobs in debt-paid/jobs.txt, each with its
#       'measured' line; until they exist --plan says so and a start stops before any call.
set -u -o pipefail

if [ "${1:-}" = p5 ]; then
  shift
  # The debt-batch test wants BATCH at the start of a line (debt-batch.test.js).
BATCH=P5
NEEDS=kiro
  HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
  . "$HERE/debt-batch/lib.sh"
  DB_JOBS="D-255 D-255-map"
  DB_WORST=15
  T13_DIR=${T13_DIR:-$R/bench/packs/konductor/scenarios/t13}
  new_ids() { job_calls D-255 | awk '$3 == "write"' | grep -o 'new:[^ ]*' | sed 's/^new://'; }
  unassembled() { local id; for id in $(new_ids); do [ -s "$T13_DIR/$id.json" ] || printf '%s ' "$id"; done; }
  prep_missing() {
    [ -n "$(job_calls D-255)" ] || { echo "no D-255 job in $JOBS_FILE (the free prep: 6 new T13 briefs, then the D-255 and D-255-map jobs)"; return 0; }
    [ -n "$(job_calls D-255-map)" ] || { echo "no D-255-map job in $JOBS_FILE"; return 0; }
    local j; for j in $DB_JOBS; do job_measured "$j" || { echo "no 'measured $j' line in $JOBS_FILE (P3's worst-case rule)"; return 0; }; done
    return 1
  }
  batch_plan() {
    local why
    if why=$(prep_missing); then echo "prep missing: $why"; return 0; fi
    engine_plan_job D-255
    echo "between the jobs (free, a worker): assemble the drafts into $T13_DIR, count the key edits, push; not assembled now: $(unassembled)"
    engine_plan_job D-255-map
    echo "forecast: $(for j in $DB_JOBS; do job_calls "$j"; done | wc -l) calls at 15 counted at least; each call's worst case from measured.txt (the engine plan of each job sums them)"
    engine_plan_checks
  }
  batch_run() {
    local why left
    if why=$(prep_missing); then stop "prep missing: $why; nothing started"; fi
    engine_start
    engine_step D-255
    left=$(unassembled)
    [ -z "$left" ] || stop "the new tasks are not assembled yet: $left(a worker assembles them into $T13_DIR and pushes; then rerun: it resumes at the map job)"
    engine_step D-255-map
  }
  DB_CMD=p5
  db_main "$@"
  exit $?
fi

if [ "${1:-}" = p7 ]; then
  shift
  # The debt-batch test wants BATCH at the start of a line (debt-batch.test.js).
BATCH=P7
NEEDS=kiro
  HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
  . "$HERE/debt-batch/lib.sh"
  FW30_SH=${FW30_SH:-$HERE/run-fw30-rewrite.sh}
  FW30_WORK=${FW30_WORK:-/var/tmp/konductor-fw30}
  WORST=15
  # The spend is the FW-30 ledger: one JSON line per reservation and settle, field counted (lib.sh spent_of reads it).
  DB_PAIDCALL_LEDGERS=$FW30_WORK/author-ledger.jsonl
  # reserve: M, the worst case of one FW-30 call by either family (see the header).
  reserve() { unit_author_reserve "$FW30_WORK/author-ledger.jsonl"; }
  fw30_cap() { echo $(($(bj cap "$BATCH" credits) - ($(reserve) - 15))); }
  fw30() {
    local rc=0
    FW30_CAP=$(fw30_cap) KP_PILOT_WORK=$FW30_WORK bash "$FW30_SH" || rc=$?
    [ "$rc" = 2 ] && { echo "some tasks were dropped (exit 2): the draft baseline records them; the step is done"; return 0; }
    return "$rc"
  }
  batch_plan() {
    echo "step fw30: the FW-30 rewrite (D-224), deepseek-3.2 writes and glm-5 reviews, at most 8 calls"
    echo "reserve: $(reserve) (the highest measured glm-5 or deepseek-3.2 cost of this call kind); FW30_CAP $(fw30_cap), so a call starts only while spend + $(reserve) fits $(bj cap "$BATCH" credits)"
    echo "forecast: 8 calls at 15 counted at least, at most 120; ledger $FW30_WORK/author-ledger.jsonl (spent $(spent_of credits) now)"
    echo "the rewrite's own free dry run: KONDUCTOR_WS=<workspace> bash $FW30_SH --dry-run"
    echo "not in this batch: D-172 (its 8,760 pilot ran on 2026-11-23 and waits for a person's sign-off; stage 2 needs a new plan and cap)"
  }
  batch_run() {
    : "${KONDUCTOR_WS:?set KONDUCTOR_WS to the owner workspace (the launcher in <workspace>/scripts sets it)}"
    export KONDUCTOR_WS
    if [ ! -e "$DB/steps/fw30.done" ]; then
      [ "$(fw30_cap)" -ge 15 ] || stop "the cap $(bj cap "$BATCH" credits) cannot hold one call with the reserve $(reserve); nothing started (the cap is not raised)"
      need_left credits "$WORST" "one FW-30 call"; db_quiet
    fi
    db_step fw30 fw30
  }
  DB_CMD=p7
  db_main "$@"
  exit $?
fi

BATCH=P3
NEEDS=kiro
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
. "$HERE/debt-batch/lib.sh"
DB_JOBS="D-81 D-102 D-115"
DB_WORST=15

batch_plan() {
  local j
  for j in $DB_JOBS; do engine_plan_job "$j"; done
  echo "forecast: 25 calls, at least 375 counted (15 a call), about 270 real; worst case 205 + 213 + 90 = 508 by measured.txt, under the cap"
  engine_plan_checks
}

batch_run() {
  local j
  engine_start
  for j in $DB_JOBS; do engine_step "$j"; done
}

db_main "$@"
