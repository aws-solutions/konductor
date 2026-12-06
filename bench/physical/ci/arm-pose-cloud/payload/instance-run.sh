#!/bin/bash
# SPDX-License-Identifier: Apache-2.0
#
# Runs on the instance (as root, from user data) with the S3 asset unpacked in $1: installs Python 3.12 from the
# AL2023 repositories (reached through the S3 gateway endpoint), installs the vendored wheels with no index, logs
# lscpu and then the fingerprint, ships the log to CloudWatch Logs. The caller shuts the instance down after this.
# Usage: instance-run.sh WORKDIR LOG_GROUP LOG_STREAM
set -u
W=$1; GROUP=$2; STREAM=$3
LOG=/var/log/arm-pose-run.log
: > "$LOG"
say() { echo "$(date -u +%FT%TZ) $*" >> "$LOG"; }

say "LSCPU_BEGIN"
lscpu | grep -E '^(Architecture|Vendor ID|Model name|CPU\(s\)|Flags)' | cut -c1-300 >> "$LOG"
say "LSCPU_END"

cd "$W" || { say "FAILED no workdir"; python3 "$W/logship.py" ship "$LOG" "$GROUP" "$STREAM"; exit 1; }
rc=0
{
  dnf -y install python3.12 && python3.12 -m venv venv &&
  venv/bin/pip install --no-index --find-links wheels mujoco==3.13.0 numpy==2.5.5 cedarpy==4.12.2 &&
  venv/bin/python bench/physical/ci/arm_pose_fingerprint.py --out fp.json
} >> "$LOG" 2>&1 || rc=$?
if [ "$rc" -eq 0 ]; then
  say "FINGERPRINT_BEGIN"
  python3 logship.py chunks fp.json >> "$LOG"
  say "FINGERPRINT_END"
else
  say "FAILED exit $rc"
fi
python3 logship.py ship "$LOG" "$GROUP" "$STREAM"
exit "$rc"
