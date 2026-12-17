#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
#
# Downloads the pinned x86_64 CPython 3.12 wheels into wheels/ and checks them against wheels.sha256.
# The instance has no internet, so these wheels ship inside the S3 asset and pip installs them with --no-index.
# Run once before `cdk synth` / `cdk deploy`. Needs internet and python3 with pip on THIS machine only.
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p wheels
python3 -m pip download mujoco==3.13.0 numpy==2.5.5 cedarpy==4.12.2 \
  --only-binary=:all: --implementation cp --python-version 3.12 \
  --platform manylinux2014_x86_64 --platform manylinux_2_17_x86_64 --platform manylinux_2_28_x86_64 \
  -d wheels
(cd wheels && sha256sum -c ../wheels.sha256)
extra=$(cd wheels && printf '%s\n' *.whl | grep -vxFf <(awk '{print $2}' ../wheels.sha256) || true)
[ -z "$extra" ] || { echo "STOP: wheels not in wheels.sha256: $extra" >&2; exit 1; }
echo "wheels ok"
