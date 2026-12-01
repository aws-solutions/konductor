#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-debt-p7.sh: paid debt batch P7, the FW-30 rewrite of the keep-prune pilot tasks (DEBT D-224), signed by the owner on
# 2026-12-01 with cap 120 counted credits (reports/debt-signoff-pack-2026-12-01.md; ruled 2026-12-01: FW-30 only). Owner
# terminal only; it starts after batch P6 is done.
#
#   bash run-debt-p7.sh --plan         free, writes nothing: the step, the waits and every check
#   bash run-debt-p7.sh                PAID (Kiro credits): detaches (setsid nohup) and logs to /var/tmp/konductor-debt/P7/run.log
#   bash run-debt-p7.sh --foreground   the same in this terminal
#
# One step: run-fw30-rewrite.sh: deepseek-3.2 writes the 12 rewrites and 4 new tasks of briefs-fw30.json, glm-5 reviews, at
# most 8 calls; its own checkout, lock, heavy lock and ledger (/var/tmp/konductor-fw30/author-ledger.jsonl, counted here).
# The glm-5 reserve (Fable, 2026-12-01): the rewrite refuses a call when its ledger spend + 15 passes FW30_CAP, so this script
# sets FW30_CAP = 120 - (M - 15), M the highest measured cost of this call kind for either family of the rewrite (glm-5,
# deepseek-3.2): their 'unit-author' lines in debt-paid/measured.txt or their highest real cost in the rewrite's own ledger. Every call then starts
# only while spend + M fits 120. When 120 cannot hold one call with that reserve, it stops; the cap is never raised. Exit 2 (a task dropped, a draft baseline written) ends the
# step too: the dropped tasks are recorded, never fixed by hand. Next (free): a person who did not write the tasks signs off.
# Not in this batch: D-172. Its 8,760 pilot ran on 2026-11-23 (kp-pilot-1 to kp-pilot-3, about 12,000 counted in
# /var/tmp/konductor-kp-pilot) and waits for a person's sign-off; its stage 2 is not built and needs a new plan and cap.
set -u -o pipefail

BATCH=P7
NEEDS=kiro
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
. "$HERE/debt-batch/lib.sh"
FW30_SH=${FW30_SH:-$HERE/run-fw30-rewrite.sh}
FW30_WORK=${FW30_WORK:-/var/tmp/konductor-fw30}
WORST=15
MEASURED=$HERE/debt-paid/measured.txt

# The spend is the FW-30 ledger: one JSON line per reservation and settle, field counted.
spent_of() {
  local f=$FW30_WORK/author-ledger.jsonl
  [ "$1" = usd ] && { echo 0; return; }
  [ -s "$f" ] || { echo 0; return; }
  node -e "let s = 0; for (const l of require('fs').readFileSync(process.argv[1], 'utf8').split('\n')) { try { s += JSON.parse(l).counted || 0; } catch {} } console.log(s);" "$f"
}

# reserve: M, the worst case of one FW-30 call by either family (see the header).
reserve() {
  local m l=$FW30_WORK/author-ledger.jsonl
  m=$(awk '($1 == "glm-5" || $1 == "deepseek-3.2") && $2 == "unit-author" && $4 > m { m = $4 } END { print m + 0 }' "$MEASURED")
  [ -s "$l" ] || l=/dev/null
  node -e "let m = Number(process.argv[2]) || 15; for (const x of require('fs').readFileSync(process.argv[1], 'utf8').split('\n')) { try { const e = JSON.parse(x); if ((e.model === 'glm-5' || e.model === 'deepseek-3.2') && e.real > m) m = e.real; } catch {} } console.log(Math.ceil(Math.max(15, m)));" "$l" "$m"
}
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

db_main "$@"
