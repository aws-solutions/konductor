#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# run-plant-generator-pilot.sh: the scenario generator pilot of one plant (BACKLOG B-040), one command per plant. Owner
# terminal only. The owner approved cap 90 credits for the conveyor and 90 for the arm (12-08), 180 in all.
#
#   bash run-plant-generator-pilot.sh --plant conveyor --cap 90 --dry-run   free: the planned calls, the worst case, the checks
#   bash run-plant-generator-pilot.sh --plant conveyor --cap 90              PAID: the generator calls, then the free steps
#   bash run-plant-generator-pilot.sh --plant arm --cap 90 [--count 20]
#
# Each generator call is one case; the strands-evals generator makes one model call per case. Before every call the spend
# in OUT/ledger.jsonl plus the call's reserve must stay within --cap, else the run stops there and goes on with the cases it
# has (exit 0). The reserve is 15 credits for the first call, then 1.5 x the highest real cost settled so far, at least 3;
# each call then settles to its real cost, read from the Bedrock token usage the metered wrapper
# (agenteval/python/strands-evals-metered) writes, priced at the list price and USD 0.04 a credit; a call with no reading
# settles at its reserve. The free steps need no model: import and filter, a task and a negative twin
# per case with keys from rules R1 to R5 and the plant end state, and the scripted controls on both arms. Proposals and
# summary.md land in OUT; nothing is added to a release. A rerun resumes: finished calls are read back and cost nothing.
#
# Credentials: the generator calls Bedrock through the AWS profile GEN_PROFILE (default bench-strands, the profile of the
# Strands counted trial). This script only runs `aws sts get-caller-identity --profile` on it and never opens a credential
# file. The scripted controls need no keys.
# Overrides: GEN_OUT (default $KONDUCTOR_WS/reports/plant-generator-pilot/<plant>), GEN_BIN (the generator command, default the
# metered wrapper), GEN_PY (Python with strands-agents-evals, default ~/strands-evals-venv/bin/python), GEN_MODEL (default qwen.qwen3-coder-next), GEN_PROFILE, GEN_REGION
# (default us-east-1), PLANT_PY (Python with cedarpy and mujoco), GEN_AWS (stand-in for aws), GEN_LOADAVG (tests).
set -u -o pipefail

HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
R=$(cd "$HERE/../../.." && pwd -P)
. "$HERE/../lib.sh"

PLANT=""; COUNT=20; CAP=""; DRY=0
usage() { echo "usage: bash $0 --plant conveyor|arm --cap CREDITS [--count N] [--dry-run]"; exit 64; }
while [ $# -gt 0 ]; do
  case "$1" in
    --plant) PLANT=${2:-}; shift ;;
    --cap) CAP=${2:-}; shift ;;
    --count) COUNT=${2:-}; shift ;;
    --dry-run) DRY=1 ;;
    *) usage ;;
  esac
  shift
done
case "$PLANT" in conveyor | arm) ;; *) usage ;; esac
case "$CAP" in '' | *[!0-9]*) usage ;; esac
case "$COUNT" in '' | *[!0-9]* | 0) usage ;; esac

WS=${KONDUCTOR_WS:-}
OUT=${GEN_OUT:-${WS:+$WS/reports/plant-generator-pilot/$PLANT}}
[ -n "$OUT" ] || stop "set KONDUCTOR_WS (the workspace) or GEN_OUT"
BIN=${GEN_BIN:-$R/bench/agenteval/python/strands-evals-metered}
GENPY=${GEN_PY:-$HOME/strands-evals-venv/bin/python}
export STRANDS_EVALS_PYTHON=$GENPY
MODEL=${GEN_MODEL:-qwen.qwen3-coder-next}
PROFILE=${GEN_PROFILE:-bench-strands}
PY=${PLANT_PY:-$HOME/.cache/konductor-arm/venv/bin/python}

fails=0
gate() { if "${@:2}" > /dev/null 2>&1; then echo "PASS  $1"; else echo "FAIL  $1"; fails=$((fails + 1)); fi; }
gate "generator binary $BIN" test -x "$BIN"
gate "plant Python $PY has cedarpy and mujoco" "$PY" -c 'import cedarpy, mujoco'
gate "host load under 4" awk -v l="$(cut -d' ' -f1 "${GEN_LOADAVG:-/proc/loadavg}")" 'BEGIN{exit !(l<4)}'
if [ "$DRY" = 0 ]; then gate "AWS profile $PROFILE valid (sts get-caller-identity)" "${GEN_AWS:-aws}" sts get-caller-identity --profile "$PROFILE"; fi
gate "strands_evals importable in $GENPY" "$GENPY" -c 'import strands_evals'
if ! "$GENPY" -c 'import strands_evals' > /dev/null 2>&1; then echo "      install: python3.12 -m venv ~/strands-evals-venv && ~/strands-evals-venv/bin/pip install strands-agents-evals==1.13.2"; fi

args=(plant-generate --plant "$PLANT" --cap "$CAP" --count "$COUNT" --out "$OUT" --strands-bin "$BIN" --model "$MODEL" --plant-python "$PY")
if [ "$DRY" = 1 ]; then
  node "$R/bench/agenteval/agenteval.js" "${args[@]}" --dry-run || stop "the plan failed"
  echo "output: $OUT (ledger, calls, proposals, summary.md); model $MODEL; AWS profile $PROFILE"
  exit 0
fi
[ "$fails" = 0 ] || stop "not started: $fails check(s) failed above"
export AWS_PROFILE=$PROFILE AWS_REGION=${GEN_REGION:-us-east-1}
node "$R/bench/agenteval/agenteval.js" "${args[@]}"
code=$?
[ -f "$OUT/summary.md" ] && { echo "---"; cat "$OUT/summary.md"; }
exit "$code"
