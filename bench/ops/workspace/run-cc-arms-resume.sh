#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-cc-arms-resume.sh: batch CA, the STANDARD Claude Code arms resumed where they stopped (DEBT D-346). On 2026-12-01 at
# 13:29 UTC the kit (kit/claude-standard.sh in /var/tmp/konductor-standard-v2, step 3 of the old run-study-rest.sh chain)
# stopped at r2 t5: bench refused t5-qa-scheduler-gaps for want of Python 3.12, because the owner's terminal still had
# the removed Kiro Crew runtime 0.13.1.2 on PATH. Owner terminal only; paid (USD, Bedrock keys of the AWS profile).
#
#   bash run-cc-arms-resume.sh --plan         free, writes nothing: the stage spend, the Python it pins, what it waits for, the checks
#   bash run-cc-arms-resume.sh                PAID (USD): detaches (setsid nohup), logs to /var/tmp/konductor-debt/CA/run.log
#   bash run-cc-arms-resume.sh --foreground   the same in this terminal
#
# One step: the kit itself, rerun, so it resumes at the first batch with no done mark (r2 t5) and keeps its own checks.
# The approved caps are fixed here: CC_STAGE_CAP_USD 180 and RUN_CAP_USD 8 (run-study-rest.sh). The kit reads what the
# stage has spent from its runs (result.json costUsd; USD 105.10 of stage 2 at the stop) and before each batch gives
# bench the stage cap minus that spend minus one run as --budget-usd, so stage 2 never passes USD 180. This script
# checks the same before it starts. BENCH_PYTHON is a Python 3.12 that this checkout's python-pin.js finds without
# PATH (the newest mise install first: it survives a Kiro Crew update), checked for its version. The kit gets a clean
# environment with only these values; a kit variable set in the shell is refused.
# The old chain's step 4, its three paid debt batches (rechecks 150, writers 195, maps 210), is not run: batches P1 to P7
# replace them. It waits, holding no lock, for the owner queue, studies R and T and batch OC (lib.sh), the one before it in
# the line P4 -> CC -> OC -> CA -> P5 (batches.json), so P1 to P4 and the plant checks are over first.
set -u -o pipefail

BATCH=CA
NEEDS=aws
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
. "$HERE/debt-batch/lib.sh"
db_refuse_env BENCH_PYTHON CC_STAGE_CAP_USD RUN_CAP_USD CC_ARMS CC_STAGES STAGES CC_ISOLATE CC_CLAUDE_BIN CC_AWS_PROFILE HELPER S
CC_DIR=${CC_DIR:-/var/tmp/konductor-standard-v2}
CC_KIT=${CC_KIT:-$CC_DIR/kit/claude-standard.sh}
CC_R=${CC_R:-${KONDUCTOR_WS:+$KONDUCTOR_WS/worktrees/standard}}
STAGE_CAP=180
RUN_CAP=8
STAGE=2   # the stage the kit stopped in; stage 1 is done (USD 164.84 of 180)
PY=""

# stage_spent: USD the stage's runs cost, read by the kit's own helper.
stage_spent() { node "$(dirname "$CC_KIT")/helper.js" usd-spent "$CC_R" "$CC_DIR/claude/runs/r$STAGE"; }

# py_pick: "<executable>\t<version>\t<source>" of a Python 3.12 (python-pin.js resolvePython, PATH left out so the stable
# installs under HOME come before a runtime that an update removes), or "none\t<what was tried>". CC_PYTHON (tests) is --python.
py_pick() {
  node -e "
    const p = require('$R/bench/runner/lib/python-pin.js');
    const r = p.resolvePython({ flag: process.env.CC_PYTHON || null, env: { HOME: process.env.HOME, PATH: '/usr/bin:/bin' }, want: p.wantedVersion('$R/bench') });
    console.log(r.executable ? [r.executable, r.version, r.source].join('\t') : ['none', r.tried.join('; ')].join('\t'));"
}

kit_run() (
  cd "$CC_DIR" && db_clean_run S="$CC_DIR" R="$CC_R" CC_AWS_PROFILE="$PROFILE" CC_STAGE_CAP_USD="$STAGE_CAP" RUN_CAP_USD="$RUN_CAP" \
    BENCH_PYTHON="$PY" CC_CLAUDE_BIN="$CLAUDE_BIN" bash "$CC_KIT"
)

batch_plan() {
  local spent py
  echo "step kit: $CC_KIT (S=$CC_DIR R=${CC_R:-<set KONDUCTOR_WS>}), AWS profile $PROFILE, CC_STAGE_CAP_USD $STAGE_CAP, RUN_CAP_USD $RUN_CAP: resumes at the first batch with no done mark"
  if [ -f "$CC_KIT" ] && [ -n "$CC_R" ]; then
    spent=$(stage_spent)
    echo "stage $STAGE spent USD $spent of $STAGE_CAP; USD $(calc "$STAGE_CAP - $spent") left, so batches start while USD $RUN_CAP (one run) fits"
  else
    echo "check: no kit at $CC_KIT or no R (set KONDUCTOR_WS) (a paid start would stop)"
  fi
  IFS=$'\t' read -r -a py < <(py_pick)
  if [ "${py[0]}" = none ]; then echo "check: no Python 3.12 found (${py[1]}) (a paid start would stop)"; else echo "check: Python 3.12: ${py[0]} (${py[1]}, from ${py[2]})"; fi
  bin_pin_line claude "$CLAUDE_BIN" "$CLAUDE_SHA"
  echo "the old chain's three paid debt batches (rechecks, writers, maps) are not run: P1 to P7 replace them"
}

batch_run() {
  local spent py
  bin_pin_ok claude "$CLAUDE_BIN" "$CLAUDE_SHA"
  [ -n "$CC_R" ] || stop "set KONDUCTOR_WS (R is <workspace>/worktrees/standard); nothing started"
  [ -f "$CC_KIT" ] || stop "no kit at $CC_KIT; nothing started"
  IFS=$'\t' read -r -a py < <(py_pick)
  [ "${py[0]}" != none ] || stop "no Python 3.12 found (${py[1]}); nothing started"
  PY=${py[0]}
  say "python: $PY (${py[1]}, from ${py[2]})"
  if [ ! -e "$DB/steps/kit.done" ]; then
    spent=$(stage_spent)
    node -e "process.exit($spent + $RUN_CAP <= $STAGE_CAP ? 0 : 1)" || stop "stage $STAGE spent USD $spent of $STAGE_CAP: one more run may cost USD $RUN_CAP; nothing started"
    db_quiet
  fi
  db_step kit kit_run
}

db_main "$@"
