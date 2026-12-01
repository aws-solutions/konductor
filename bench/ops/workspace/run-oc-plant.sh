#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-oc-plant.sh: paid batch OC, the first real OpenCode plant check (DEBT D-341, docs/physical-ai-opencode.md
# "Still open"), cap USD 2 fixed in debt-batch/batches.json. Owner terminal only; it starts after batch CC is done.
#
#   bash run-oc-plant.sh --plan         free, writes nothing: the run, the cap, what it waits for and every check
#   bash run-oc-plant.sh                PAID (USD): detaches (setsid nohup) and logs to /var/tmp/konductor-debt/OC/run.log
#   bash run-oc-plant.sh --foreground   the same in this terminal
#
# One step: run-oc-plant-check.sh on this checkout with the pinned opencode 1.19.5 (sha256 checked before the run): one
# oc-plant-allowall and one oc-plant-policy trial on one conveyor task of plant-counted-r2, opencode's default model,
# --budget-usd 2, the AWS profile's keys from ~/.aws/credentials. opencode has no per-run cap flag: USD 1 a trial is the
# plan, and bench starts the second trial only while the first left room under USD 2. The check takes the heavy lock.
# Its logs and trial files go under /var/tmp/konductor-debt/OC/reports, so the batch counts their ledger.
# Free dry run of the same command first (the scripted opencode control, no model): bash run-oc-plant-check.sh --dry-run
set -u -o pipefail

BATCH=OC
NEEDS=aws
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
. "$HERE/debt-batch/lib.sh"
CHECK_SH=${OC_CHECK_SH:-$HERE/run-oc-plant-check.sh}
# The pinned opencode build (the version harness.js pins, 1.19.5); an update stops the batch until the pin moves here.
OPENCODE_BIN=${OPENCODE_BIN:-$HOME/.local/share/mise/installs/node/24.21.0/lib/node_modules/opencode-ai/bin/opencode.exe}
OPENCODE_SHA=${OPENCODE_SHA:-7df4e4136301f16589b0f30bf91a61380fca5f8ef22dd36570f5ebe1d4ec802c}
CREDS=$HOME/.aws/credentials
# ripgrep, which opencode arms need: rg on PATH, or the file OC_RG_BIN names (owner config, not a test override).
RG_BIN=${OC_RG_BIN:-$(command -v rg || true)}

oc_check() {
  KONDUCTOR_WS=${KONDUCTOR_WS:-$DB} OC_WORKSPACE=$DB OC_CHECKOUT=$R OC_OPENCODE_BIN=$OPENCODE_BIN OC_AWS_PROFILE=$PROFILE OC_AWS_CREDS=$CREDS OC_RG_BIN=$RG_BIN \
    bash "$CHECK_SH"
}

batch_plan() {
  echo "step check: run-oc-plant-check.sh with $OPENCODE_BIN, opencode's default model, AWS profile $PROFILE ($CREDS): 2 trials (oc-plant-allowall, oc-plant-policy), USD 1 a trial, USD 2 in all (no per-trial cap flag on opencode: the second trial starts only while the first left room)"
  echo "free dry run first (scripted control, no model, no keys): KONDUCTOR_WS=<workspace> bash $HERE/run-oc-plant-check.sh --dry-run"
  bin_pin_line opencode "$OPENCODE_BIN" "$OPENCODE_SHA"
  if [ -x "$RG_BIN" ]; then echo "check: ripgrep $RG_BIN: ok"; else echo "check: no ripgrep (put rg on PATH or set OC_RG_BIN; a paid start would stop)"; fi
  if grep -q "^\[$PROFILE\]" "$CREDS" 2> /dev/null; then echo "check: $CREDS has [$PROFILE]: ok"; else echo "check: $CREDS has no [$PROFILE] (a paid start would stop)"; fi
}

batch_run() {
  bin_pin_ok opencode "$OPENCODE_BIN" "$OPENCODE_SHA"
  [ -x "$RG_BIN" ] || stop "no ripgrep: put rg on PATH or set OC_RG_BIN (opencode arms need it); nothing started"
  [ -e "$DB/steps/check.done" ] || { need_left usd 2 "the two trials"; db_quiet; }
  db_step check oc_check
}

db_main "$@"
