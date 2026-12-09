#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# install.sh: the one pinned CDK install every arm of the e2e suite shares (Fable's ruling 7, 2026-12-06). Free (npm, no
# model call). It installs package.json and package-lock.json beside this script with `npm ci` into
# $E2E_CDK_ROOT/<aws-cdk-lib version>/node_modules (default /var/tmp/konductor-e2e-cdk), outside home and every workspace.
# The fixture's infra/node_modules is a link to that folder, so every agent sees the same read-only copy, and the hidden
# infra check links the same folder again before it synths, so no arm can swap in another version.
#
#   bash bench/packs/konductor/e2e/cdk/install.sh           install (or check) the pinned copy; prints the folder
#   bash bench/packs/konductor/e2e/cdk/install.sh --check   free and offline: exit 0 when the pinned copy is there with the pinned versions
set -u -o pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
VER=$(node -p "require('$HERE/package.json').dependencies['aws-cdk-lib']")
ROOT=${E2E_CDK_ROOT:-/var/tmp/konductor-e2e-cdk}
DIR=$ROOT/$VER

check() {
  node -e '
const [dir, pkg] = process.argv.slice(1);
const want = require(pkg).dependencies;
for (const [name, v] of Object.entries(want)) {
  let got = null;
  try { got = require(`${dir}/node_modules/${name}/package.json`).version; } catch { /* missing */ }
  if (got !== v) { console.error(`${name}: want ${v}, found ${got ?? "none"} in ${dir}/node_modules`); process.exit(1); }
}' "$DIR" "$HERE/package.json"
}

if [ "${1:-}" = --check ]; then check && echo "pinned CDK ok: $DIR/node_modules"; exit $?; fi
[ $# -eq 0 ] || { echo "usage: bash $0 [--check]"; exit 64; }
if check 2> /dev/null; then echo "pinned CDK already installed: $DIR/node_modules"; exit 0; fi
mkdir -p "$DIR"
cp "$HERE/package.json" "$HERE/package-lock.json" "$DIR/"
(cd "$DIR" && nice -n 19 npm ci --ignore-scripts --no-audit --no-fund) || { echo "npm ci failed in $DIR"; exit 1; }
check || exit 1
echo "pinned CDK installed: $DIR/node_modules"
