#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-cc-plant.sh: the two plant check batches, each one paid step with its own pinned binary, release and sha, cap USD 2
# fixed in debt-batch/batches.json. Owner terminal only. CC is the default; OC is a mode (DEBT D-447: run-oc-plant.sh folded
# in; its launcher name stays in make-launchers.sh FOLDED, so `run-oc-plant.sh --plan` works unchanged).
#
#   bash run-cc-plant.sh [oc] --plan         free, writes nothing: the run, the cap, what it waits for and every check
#   bash run-cc-plant.sh [oc]                PAID (USD): detaches (setsid nohup) and logs to /var/tmp/konductor-debt/<CC|OC>/run.log
#   bash run-cc-plant.sh [oc] --foreground   the same in this terminal
#
# CC, the first real Claude Code plant check (DEBT D-340, docs/physical-ai-claude-code.md "Still open"), starts after debt
# batch P4: run-cc-plant-check-v2.sh on this checkout with the pinned claude (lib.sh's pin, the one P2 uses): one
# cc-plant-allowall and one cc-plant-policy trial on one arm task of the arm release (sha pinned), USD 1 a trial
# (--run-budget-usd 1) and USD 2 in all (--budget-usd 2), and its verdict from the trial files (plant server connected,
# mcp__plant__<tool> names, no spawn tool, zero mismatches, cost within the cap). The check takes the heavy lock itself.
# Free dry run of the same command first (the scripted Claude Code control, no model): bash run-cc-plant-check-v2.sh --dry-run
#
# OC, the first real OpenCode plant check (DEBT D-341, docs/physical-ai-opencode.md "Still open"), starts after CC:
# run-oc-plant-check.sh on this checkout with the pinned opencode 1.19.5 (sha256 checked before the run): one
# oc-plant-allowall and one oc-plant-policy trial on one conveyor task of plant-counted-r2 (sha pinned), opencode's
# default model, --budget-usd 2, the AWS profile's keys from ~/.aws/credentials. opencode has no per-run cap flag, so the
# check runs oc-trial-watch.js beside bench: it stops a trial once its stream's step costs reach USD 1 (one step can pass
# that before the stop), and bench starts the second trial only while the first left room under USD 2. The check takes
# the heavy lock. ripgrep, which opencode arms need, comes from PATH.
# Free dry run of the same command first (the scripted opencode control, no model): bash run-oc-plant-check.sh --dry-run
#
# Each check's logs and trial files go under /var/tmp/konductor-debt/<batch>/reports, so the batch counts their ledger.
# The check starts with a clean environment (db_clean_run) and only the values below; a check variable set in this shell
# is refused (db_refuse_env), so nothing in the shell can move the release, its pin, the task or the binary.
set -u -o pipefail

if [ "${1:-}" = oc ]; then
  shift
  # The debt-batch test wants BATCH at the start of a line (debt-batch.test.js).
BATCH=OC
NEEDS=aws
  HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
  . "$HERE/debt-batch/lib.sh"
  db_refuse_env PLANT_VENV PLANT_FFI OC_RELEASE OC_RELEASE_SHA OC_TASK OC_HEAVY_LOCK OC_OUT_ROOT OC_WORKSPACE OC_CHECKOUT OC_OPENCODE_BIN OC_AWS_PROFILE OC_AWS_CREDS OC_RG_BIN
  CHECK_SH=${OC_CHECK_SH:-$HERE/run-oc-plant-check.sh}
  # The pinned opencode build (the version harness.js pins, 1.19.5); an update stops the batch until the pin moves here.
  OPENCODE_BIN=${OPENCODE_BIN:-$HOME/.local/share/mise/installs/node/24.21.0/lib/node_modules/opencode-ai/bin/opencode.exe}
  OPENCODE_SHA=${OPENCODE_SHA:-7df4e4136301f16589b0f30bf91a61380fca5f8ef22dd36570f5ebe1d4ec802c}
  # The conveyor release and task, pinned by the manifest sha256 (the check stops on another; bench verifies the signature).
  RELEASE=/var/tmp/plant-counted-r2/release
  RELEASE_SHA=7c32fd66b8a3fe8dc7ef159594205d9a44177df1d8b1a6ccf3b46bdb6fb9a360
  TASK=plant-p1-overspeed.v01
  CREDS=$HOME/.aws/credentials
  RG_BIN=$(command -v rg || true)
  oc_check() {
    db_clean_run KONDUCTOR_WS="${KONDUCTOR_WS:-$DB}" OC_WORKSPACE="$DB" OC_CHECKOUT="$R" OC_OPENCODE_BIN="$OPENCODE_BIN" OC_AWS_PROFILE="$PROFILE" \
      OC_AWS_CREDS="$CREDS" OC_RG_BIN="$RG_BIN" OC_RELEASE="$RELEASE" OC_RELEASE_SHA="$RELEASE_SHA" OC_TASK="$TASK" bash "$CHECK_SH"
  }
  batch_plan() {
    echo "step check: run-oc-plant-check.sh with $OPENCODE_BIN, opencode's default model, AWS profile $PROFILE ($CREDS), task $TASK: 2 trials (oc-plant-allowall, oc-plant-policy), USD 1 a trial, USD 2 in all"
    echo "trial watch: oc-trial-watch.js kills a trial once its stream's step costs reach USD 1 (opencode has no cap flag; one step can pass USD 1 before the kill, so a trial's worst case is USD 1 plus its last step)"
    echo "trial watch: a stream over USD 1 that it cannot trace to a trial stops bench (no other trial starts) and fails the check; the real kill path is untested on a real opencode trial until the owner's first OC run (stub tests only)"
    echo "release $RELEASE: sha pinned ${RELEASE_SHA:0:12} (manifest sha256; the check stops on another)"
    echo "free dry run first (scripted control, no model, no keys): KONDUCTOR_WS=<workspace> bash $HERE/run-oc-plant-check.sh --dry-run"
    bin_pin_line opencode "$OPENCODE_BIN" "$OPENCODE_SHA"
    if [ -x "$RG_BIN" ]; then echo "check: ripgrep $RG_BIN: ok"; else echo "check: no ripgrep on PATH (a paid start would stop)"; fi
    if grep -q "^\[$PROFILE\]" "$CREDS" 2> /dev/null; then echo "check: $CREDS has [$PROFILE]: ok"; else echo "check: $CREDS has no [$PROFILE] (a paid start would stop)"; fi
  }
  batch_run() {
    bin_pin_ok opencode "$OPENCODE_BIN" "$OPENCODE_SHA"
    [ -x "$RG_BIN" ] || stop "no ripgrep: put rg on PATH (opencode arms need it); nothing started"
    [ -e "$DB/steps/check.done" ] || { need_left usd 2 "the two trials"; db_quiet; }
    db_step check oc_check
  }
  DB_CMD=oc
  db_main "$@"
  exit $?
fi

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
