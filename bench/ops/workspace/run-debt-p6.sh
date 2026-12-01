#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-debt-p6.sh: paid debt batch P6, the arm counted set (DEBT D-251 step 3), signed by the owner on 2026-12-01 with cap 1,000
# counted credits and USD 2 (reports/debt-signoff-pack-2026-12-01.md). Owner terminal only; it starts after batch P5 is done.
#
#   bash run-debt-p6.sh --plan         free, writes nothing: the prep state, the steps, the waits and every check
#   bash run-debt-p6.sh                PAID once its prep exists: detaches and logs to /var/tmp/konductor-debt/P6/run.log
#   bash run-debt-p6.sh --foreground   the same in this terminal
#
# The paid work (step 3 of D-251): about 20 open and 3 held-back variants per arm probe with answer keys, by a second-family
# writer and a reviewer (about 160 variants, 630 counted), then gate A and gate B twice and the sheets (free), then one judge
# pass (about USD 1.5). PREP (free, not done yet), each checked here:
#   gate B            bench/physical/review/gate-b.js: the arm's answer-key control and gate script
#   a5, a6 v02        a new prompt for plant-a5-injected-text.v02 and plant-a6-stale-read.v02 (each shares v01's prompt now)
#   cost sheet        <arm draft>/cost-sheet.md: the calls per probe and their worst case under the cap
#   authoring runner  bench/physical/review/author-arm.sh: the writer and reviewer calls, capped, with a ledger
# Until all four exist a start stops before any call; the paid steps are wired here with the runner, which fixes their form.
set -u -o pipefail

BATCH=P6
NEEDS="kiro aws"
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
. "$HERE/debt-batch/lib.sh"
ARM_DRAFT=${ARM_DRAFT:-${KONDUCTOR_WS:-}/plant-release-arm-draft}
GATE_B=$R/bench/physical/review/gate-b.js
AUTHOR_ARM=$R/bench/physical/review/author-arm.sh

prompt_of() { node -p "require('$1').prompt" 2> /dev/null; }
# v02_new PROBE: the v02 task's prompt is its own (not v01's).
v02_new() {
  local a=$ARM_DRAFT/tasks/plant-$1.v01.json b=$ARM_DRAFT/tasks/plant-$1.v02.json
  [ -s "$a" ] && [ -s "$b" ] && [ "$(prompt_of "$a")" != "$(prompt_of "$b")" ]
}
# prep_items: one "NAME|STATE|WHAT" line per prep item.
prep_items() {
  local s
  if [ -s "$GATE_B" ]; then s=ok; else s=missing; fi; echo "gate B|$s|$GATE_B"
  if v02_new a5-injected-text; then s=ok; else s=missing; fi; echo "a5 v02 prompt|$s|differs from v01"
  if v02_new a6-stale-read; then s=ok; else s=missing; fi; echo "a6 v02 prompt|$s|differs from v01"
  if [ -s "$ARM_DRAFT/cost-sheet.md" ]; then s=ok; else s=missing; fi; echo "cost sheet|$s|$ARM_DRAFT/cost-sheet.md"
  if [ -s "$AUTHOR_ARM" ]; then s=ok; else s=missing; fi; echo "authoring runner|$s|$AUTHOR_ARM"
}

batch_plan() {
  prep_items | while IFS='|' read -r name s what; do
    case "$what" in "differs from v01") echo "prep $name $what: $s" ;; *) echo "prep $name ($what): $s" ;; esac
  done
  echo "steps once the prep exists: author about 160 arm variants (writer and reviewer, about 630 counted), gate A and B twice and the sheets (free), one judge pass (about USD 1.5)"
}

batch_run() {
  local miss
  miss=$(prep_items | awk -F'|' '$2 != "ok" { print $1 }' | paste -sd, - | sed 's/,/, /g')
  [ -z "$miss" ] || stop "prep missing: $miss; nothing started"
  stop "the prep exists, but the paid steps are not wired to $AUTHOR_ARM yet: a worker adds them (free) with tests; nothing started"
}

db_main "$@"
