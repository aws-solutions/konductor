#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-debt-p5.sh: paid debt batch P5, the T13 authoring batch (DEBT D-255), signed by the owner on 2026-12-01 with cap 360 counted
# credits (reports/debt-signoff-pack-2026-12-01.md). Owner terminal only; it starts after batch CA is done (batches.json: P4 -> CC -> OC -> CA -> P5).
#
#   bash run-debt-p5.sh --plan         free, writes nothing: the jobs, their calls and caps, the prep state, the waits and checks
#   bash run-debt-p5.sh                PAID (Kiro credits): detaches (setsid nohup) and logs to /var/tmp/konductor-debt/P5/run.log
#   bash run-debt-p5.sh --foreground   the same in this terminal
#
# D-255 asks for a second T13 batch written with the T13 prompt (prompts/kind-doc.md), to count its key edits. Two jobs of the
# debt-paid engine (debt-paid/run.sh), each --go on its own checkout, each call's worst case from measured.txt (as P3):
#   D-255      240: for each of 6 new T13 tasks, a write call (new:<id>, from its brief in bench/packs/konductor/scenarios/t13/briefs/) and a
#              recheck by another family
#   D-255-map  120: the map call of each task (glm-5), after a worker assembles the drafts into bench/packs/konductor/scenarios/t13 (free)
# Between the two the batch stops: a worker assembles the drafts, counts the key edits (the D-255 measure) and pushes; then
# the same command resumes at the map job. 18 calls, about 270 counted at 15 a call.
# PREP (free, not done yet): the 6 new briefs in bench/packs/konductor/scenarios/t13/briefs/ and the two jobs in debt-paid/jobs.txt, each with its
# 'measured' line. Until
# they exist, --plan says so and a start stops before any call.
set -u -o pipefail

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

db_main "$@"
