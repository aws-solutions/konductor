#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-debt-p1.sh: paid debt batch P1, small judge checks (DEBT D-141, D-277), signed by the owner on 2026-12-01 with cap USD 1
# (reports/debt-signoff-pack-2026-12-01.md). Owner terminal only.
#
#   bash run-debt-p1.sh --plan         free, writes nothing: the steps, the calls, the cap, what it waits for and every check
#   bash run-debt-p1.sh                PAID (USD): detaches (setsid nohup) and logs to /var/tmp/konductor-debt/P1/run.log
#   bash run-debt-p1.sh --foreground   the same in this terminal
#
# Steps, after the waits and checks of debt-batch/lib.sh (owner queue, studies R and T over; no cap flag):
#   refs-build  free: one reference run per D-141 task (the task's fixture plus its reference solution; debt-batch/ref-runs.js)
#   refs-judge  27 calls: the three judges score the 9 references against their reconciled expert keys (rubric mode, bundle view)
#   read-build  free: the D-277 read probe, a reference run with a second changed file of 2,400 lines
#   read-judge  1 call: deepseek-3.2 in the read view under --isolate unshare (user namespaces), so its read tool_use events
#               show offset, limit and the 50 KB stop; a worker compares them with linesOfRead afterwards (free)
# Each judge call gets the cap left as its own --budget-usd. Results stay under /var/tmp/konductor-debt/P1 for a worker to record.
set -u -o pipefail

BATCH=P1
NEEDS=aws
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
. "$HERE/debt-batch/lib.sh"
REFS_JS=$R/bench/ops/workspace/debt-batch/ref-runs.js
REFS=$DB/refs
READ=$DB/read
REF_WORST=0.2
READ_WORST=0.05

extra() { node -p "require('$R/bench/packs/konductor/suites/pack.json').extraTasks.map((d) => '$R/bench/packs/konductor/' + d).join(',')"; }
judge_refs() {
  nice -n 10 node "$BENCH_JS" judge --run "$REFS" --extra-tasks "$(extra)" --judges "$PANEL" --mode rubric --judge-view bundle \
    --judge-backend opencode --aws-export-profile "$PROFILE" --budget-usd "$(left_of usd)" --concurrency 1
}
judge_read() {
  nice -n 10 node "$BENCH_JS" judge --run "$READ" --extra-tasks "$(extra)" --judges deepseek-3.2 --allow-small-panel --mode rubric \
    --judge-view read --isolate unshare --judge-backend opencode --aws-export-profile "$PROFILE" --budget-usd "$(left_of usd)" --concurrency 1
}

batch_plan() {
  local t
  echo "step refs-build (free): reference runs of $(node "$REFS_JS" tasks | wc -w) tasks: $(node "$REFS_JS" tasks)"
  echo "step refs-judge (D-141): 27 calls, panel $PANEL, rubric mode, bundle view; about USD 0.07 to 0.09 (bench judge --plan on the built runs); reserve USD $REF_WORST"
  echo "step read-build (free): one reference run of $(node -p "require('$REFS_JS').READ_TASK") plus $(node -p "require('$REFS_JS').BIG_FILE") (2,400 lines)"
  echo "step read-judge (D-277): 1 call, deepseek-3.2, read view, --isolate unshare; about USD 0.004; reserve USD $READ_WORST"
  if unshare_ok; then echo "check: user namespaces (unshare) for read-judge: ok"; else echo "check: user namespaces: NO in this shell (read-judge would stop here; an agent shell refuses them, your own terminal may not: try unshare --user --map-root-user true, else the quiet-host container)"; fi
  t=$(mktemp -d "${TMPDIR:-/tmp}/p1-plan.XXXX")
  node "$REFS_JS" refs "$t/refs" > /dev/null && node "$BENCH_JS" judge --run "$t/refs" --extra-tasks "$(extra)" --judges "$PANEL" --mode rubric \
    --judge-view bundle --judge-backend opencode --aws-export-profile "$PROFILE" --concurrency 1 --plan 2>&1 | grep -E '^(calls|already cached|estimated spend)' | sed 's/^/  refs-judge plan: /'
  rm -rf "${t:?}"
}

batch_run() {
  db_step refs-build node "$REFS_JS" refs "$REFS"
  need_left usd "$REF_WORST" "the 27 reference judge calls"
  db_step refs-judge judge_refs
  if [ ! -e "$DB/steps/read-judge.done" ]; then unshare_ok || stop "read-judge (D-277) needs user namespaces and this host refuses them: rerun this command on a host or the quiet-host container that allows unshare (refs-judge is done and is skipped)"; fi
  db_step read-build node "$REFS_JS" readprobe "$READ"
  need_left usd "$READ_WORST" "the read-view call"
  db_step read-judge judge_read
}

db_main "$@"
