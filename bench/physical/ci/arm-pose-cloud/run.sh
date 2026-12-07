#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
#
# One command for the owner: deploys the arm-pose stack, waits for the c6a.large (AMD EPYC) to log its fingerprint,
# compares it with this host's, destroys the stack and checks it is gone. Run it from your own terminal.
#
#   bash bench/physical/ci/arm-pose-cloud/run.sh --region us-east-2 [--profile NAME] [--keep]
#
# Without --profile the default AWS credential chain is used. --keep leaves the stack up (you destroy it later with
# `cdk destroy ArmPoseCloud --force`). Output: /var/tmp/arm-pose-check/<UTC stamp>/ (baseline.json, cloud.log,
# cloud-fingerprint.json). Exit 0 = MATCH; 1 = DIFF or a failed step; 3 = no fingerprint in the log.
#
# Env (tests and odd hosts): PLANT_VENV (python venv with mujoco, default ~/.cache/konductor-arm/venv),
# ARM_POSE_BASELINE_FILE (use this baseline instead of running one), ARM_POSE_OUT_ROOT, ARM_POSE_WAIT_SECS,
# ARM_POSE_POLL_SECS, ARM_POSE_SKIP_PAYLOAD_CHECK=1 (skip the pre-deploy payload run), CDK_CMD (default "npx --no-install cdk"), ARM_POSE_SKIP_PREP=1 (no npm install / wheel download).
set -euo pipefail

ACCOUNT=145494715079
STACK=ArmPoseCloud
STREAM=amd-epyc-c6a
HERE=$(cd "$(dirname "$0")" && pwd)
REGION=us-east-2
PROFILE_ARGS=()
KEEP=0
STARTED=0
RC=0
WAIT_SECS=${ARM_POSE_WAIT_SECS:-1800}
POLL_SECS=${ARM_POSE_POLL_SECS:-15}
OUT_ROOT=${ARM_POSE_OUT_ROOT:-/var/tmp/arm-pose-check}
PY=${PLANT_VENV:-$HOME/.cache/konductor-arm/venv}/bin/python
read -r -a CDK <<< "${CDK_CMD:-npx --no-install cdk}"
OUT="$OUT_ROOT/$(date -u +%Y%m%dT%H%M%SZ)"
GROUP=""
INSTANCE=""
PREFIX_LIST=""

usage() { sed -n '4,13p' "$0"; exit 64; }
die() { echo "STOP: $*" >&2; exit 1; }
aws_() { aws "${PROFILE_ARGS[@]+"${PROFILE_ARGS[@]}"}" --region "$REGION" "$@"; }
cdk_() { "${CDK[@]}" "$@" "${PROFILE_ARGS[@]+"${PROFILE_ARGS[@]}"}"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --region) REGION=${2:?--region needs a value}; shift 2 ;;
    --profile) PROFILE_ARGS=(--profile "${2:?--profile needs a value}"); shift 2 ;;
    --keep) KEEP=1; shift ;;
    *) usage ;;
  esac
done

stack_gone() { ! aws_ cloudformation describe-stacks --stack-name "$STACK" >/dev/null 2>&1; }

# Runs on every exit, success or error: destroys the stack unless --keep, then confirms it is gone.
cleanup() {
  local code=$?
  trap - EXIT
  if [ "$STARTED" = 1 ] && [ "$KEEP" = 0 ]; then
    echo "destroying $STACK"
    cdk_ destroy "$STACK" --force || { echo "DESTROY FAILED: run 'cdk destroy $STACK --force' in $HERE" >&2; code=1; }
    if stack_gone; then echo "stack $STACK is gone"; else echo "STACK STILL EXISTS: check CloudFormation in $REGION" >&2; code=1; fi
  elif [ "$STARTED" = 1 ]; then
    echo "--keep: stack left up. Destroy with: cdk destroy $STACK --force (account $ACCOUNT, $REGION)"
  fi
  exit "$code"
}
trap cleanup EXIT

# 1. Right account, with credentials.
got=$(aws_ sts get-caller-identity --query Account --output text 2>/dev/null) \
  || die "No AWS credentials. Run aws login (or your usual credential command) for account $ACCOUNT, then rerun."
[ "$got" = "$ACCOUNT" ] || die "signed in to account $got, this check runs only in $ACCOUNT"

mkdir -p "$OUT"
cd "$HERE"
if [ "${ARM_POSE_SKIP_PREP:-0}" != 1 ]; then
  [ -d node_modules ] || npm install --no-audit --no-fund
  bash fetch-wheels.sh
fi

# Local baseline first: it needs no AWS, so a broken venv stops the run before anything is created.
if [ -n "${ARM_POSE_BASELINE_FILE:-}" ]; then
  cp "$ARM_POSE_BASELINE_FILE" "$OUT/baseline.json"
else
  [ -x "$PY" ] || die "no python with mujoco at $PY (set PLANT_VENV)"
  "$PY" "$HERE/../arm_pose_fingerprint.py" --out "$OUT/baseline.json"
fi

# The upload must hold every file the fingerprint reads: run it from the built payload alone, before any deploy.
if [ -x "$PY" ] && [ "${ARM_POSE_SKIP_PAYLOAD_CHECK:-0}" != 1 ]; then
  npx --no-install ts-node lib/check.ts "$PY" || die "the payload cannot run the fingerprint (see above); nothing was deployed"
fi

# 2. CDK bootstrap, only when missing and only after a yes.
if ! aws_ cloudformation describe-stacks --stack-name CDKToolkit >/dev/null 2>&1; then
  echo "CDKToolkit is not in $ACCOUNT/$REGION. It creates an S3 bucket, an ECR repo and IAM roles (stays after destroy)."
  printf "Run cdk bootstrap aws://%s/%s now? [y/N] " "$ACCOUNT" "$REGION"
  read -r yn || yn=n
  [ "$yn" = y ] || [ "$yn" = Y ] || die "bootstrap declined"
  "${CDK[@]}" bootstrap "aws://$ACCOUNT/$REGION" "${PROFILE_ARGS[@]+"${PROFILE_ARGS[@]}"}"
else
  # Present but maybe old: this stack's assets need bootstrap version 21 or newer. Ask once; never bootstrap unasked.
  ver=$(aws_ ssm get-parameter --name /cdk-bootstrap/hnb659fds/version --query Parameter.Value --output text 2>/dev/null || echo "")
  case "$ver" in
    ''|*[!0-9]*) ;;
    *) if [ "$ver" -lt 21 ]; then
         echo "NOTICE: the CDK bootstrap stack in $REGION is version $ver, older than 21. To update it (adds or updates the bootstrap roles and bucket):"
         echo "  cdk bootstrap aws://$ACCOUNT/$REGION"
         printf "Run it now? [y/N] "
         read -r yn || yn=n
         if [ "$yn" = y ] || [ "$yn" = Y ]; then
           "${CDK[@]}" bootstrap "aws://$ACCOUNT/$REGION" "${PROFILE_ARGS[@]+"${PROFILE_ARGS[@]}"}"
         else
           echo "continuing without updating bootstrap"
         fi
       fi ;;
  esac
fi

# 3. Deploy the one stack, pinned to the account and region.
PREFIX_LIST=$(aws_ ec2 describe-prefix-lists --filters "Name=prefix-list-name,Values=com.amazonaws.$REGION.s3" --query 'PrefixLists[0].PrefixListId' --output text)
case "$PREFIX_LIST" in pl-*) ;; *) die "no S3 prefix list found in $REGION" ;; esac
export ARM_POSE_ACCOUNT=$ACCOUNT ARM_POSE_REGION=$REGION AWS_REGION=$REGION AWS_DEFAULT_REGION=$REGION
STARTED=1
cdk_ deploy "$STACK" --require-approval never -c "s3PrefixListId=$PREFIX_LIST"
out_value() { aws_ cloudformation describe-stacks --stack-name "$STACK" --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text; }
GROUP=$(out_value LogGroupName)
INSTANCE=$(out_value InstanceId)
echo "instance $INSTANCE, log group $GROUP"

# 4. Wait for the fingerprint line, or for the instance to stop or terminate (it shuts itself down after shipping logs).
deadline=$(( $(date +%s) + WAIT_SECS ))
done_logging=0
while [ "$(date +%s)" -lt "$deadline" ]; do
  hits=$(aws_ logs filter-log-events --log-group-name "$GROUP" --log-stream-names "$STREAM" \
    --filter-pattern '?FINGERPRINT_END ?"FAILED exit"' --query 'length(events)' --output text 2>/dev/null || echo 0)
  state=$(aws_ ec2 describe-instances --instance-ids "$INSTANCE" --query 'Reservations[0].Instances[0].State.Name' --output text 2>/dev/null || echo unknown)
  if [ "$hits" != 0 ] && [ "$hits" != None ]; then done_logging=1; break; fi
  if [ "$state" = terminated ] || [ "$state" = stopped ]; then done_logging=1; break; fi
  sleep "$POLL_SECS"
done
[ "$done_logging" = 1 ] || echo "TIMEOUT after $WAIT_SECS s: fetching whatever the log holds" >&2

# 5 and 6. Fetch the log, rebuild the fingerprint, compare with the baseline.
python3 "$HERE/compare_logs.py" --group "$GROUP" --stream "$STREAM" --region "$REGION" \
  ${PROFILE_ARGS[@]+"${PROFILE_ARGS[@]}"} --baseline "$OUT/baseline.json" --python "$PY" --out-dir "$OUT" || RC=$?
echo "files: $OUT"
# 7 and 8 happen in cleanup (also on any error above).
exit "$RC"
