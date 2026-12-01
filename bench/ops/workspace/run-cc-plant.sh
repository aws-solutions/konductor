#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-cc-plant.sh: paid batch CC, the first real Claude Code plant check (DEBT D-340, docs/physical-ai-claude-code.md
# "Still open"), cap USD 2 fixed in debt-batch/batches.json. Owner terminal only; it starts after debt batch P4 is done.
#
#   bash run-cc-plant.sh --plan         free, writes nothing: the run, the cap, what it waits for and every check
#   bash run-cc-plant.sh                PAID (USD): detaches (setsid nohup) and logs to /var/tmp/konductor-debt/CC/run.log
#   bash run-cc-plant.sh --foreground   the same in this terminal
#
# One step: run-cc-plant-check-v2.sh on this checkout with the pinned claude (lib.sh's pin, the one P2 uses): one
# cc-plant-allowall and one cc-plant-policy trial on one arm task of the arm release (sha pinned), USD 1 a trial
# (--run-budget-usd 1) and USD 2 in all (--budget-usd 2), and its verdict from the trial files (plant server connected,
# mcp__plant__<tool> names, no spawn tool, zero mismatches, cost within the cap). The check takes the heavy lock itself.
# Its logs and trial files go under /var/tmp/konductor-debt/CC/reports, so the batch counts their ledger.
# Free dry run of the same command first (the scripted Claude Code control, no model): bash run-cc-plant-check-v2.sh --dry-run
# The check starts with a clean environment (db_clean_run) and only the values below; a check variable set in this shell
# is refused (db_refuse_env), so nothing in the shell can move the release, its pin, the task or the claude binary.
set -u -o pipefail

BATCH=CC
NEEDS=aws
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
. "$HERE/debt-batch/lib.sh"
db_refuse_env PLANT_VENV PLANT_FFI ARM_RELEASE ARM_SHA CC_TASK CC_HEAVY_LOCK CC_OUT_ROOT CC_WORKSPACE PLANT_CHECKOUT CC_CLAUDE_BIN CC_AWS_PROFILE
CHECK_SH=${CC_CHECK_SH:-$HERE/run-cc-plant-check-v2.sh}
# The arm release the check runs on, pinned by its manifest sha256 (the check stops on another; bench verifies the signature).
RELEASE=/var/tmp/plant-arm-release/release
RELEASE_SHA=bcaa554d17e2f31ae382a79f6aa8b325f04b867a2899b5d0ca6f59dd412a79a8

cc_check() {
  db_clean_run KONDUCTOR_WS="${KONDUCTOR_WS:-$DB}" CC_WORKSPACE="$DB" PLANT_CHECKOUT="$R" CC_CLAUDE_BIN="$CLAUDE_BIN" CC_MODEL="$CC_MODEL" \
    CC_AWS_PROFILE="$PROFILE" ARM_RELEASE="$RELEASE" ARM_SHA="$RELEASE_SHA" bash "$CHECK_SH"
}

batch_plan() {
  echo "step check: run-cc-plant-check-v2.sh with $CLAUDE_BIN, model $CC_MODEL, AWS profile $PROFILE: 2 trials (cc-plant-allowall, cc-plant-policy), USD 1 a trial, USD 2 in all"
  echo "free dry run first (scripted control, no model, no keys): KONDUCTOR_WS=<workspace> PLANT_CHECKOUT=$R bash $CHECK_SH --dry-run"
  echo "release $RELEASE: sha pinned ${RELEASE_SHA:0:12} (manifest sha256; the check stops on another)"
  bin_pin_line claude "$CLAUDE_BIN" "$CLAUDE_SHA"
}

batch_run() {
  bin_pin_ok claude "$CLAUDE_BIN" "$CLAUDE_SHA"
  [ -e "$DB/steps/check.done" ] || { need_left usd 2 "the two trials"; db_quiet; }
  db_step check cc_check
}

db_main "$@"
