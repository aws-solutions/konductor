#!/bin/bash
# SPDX-License-Identifier: Apache-2.0
#
# Runs the Playwright tests against the real server, `konductor flow view`, on the temporary project that
# scripts/real-server.sh makes.
#
# Usage: scripts/e2e-real.sh <path to the konductor binary> [playwright arguments]
#
# The launch code of the server works once and for 60 seconds, so Playwright starts as soon as the server prints its
# address, and gets the code from WC_LAUNCH_CODE. The project is thrown away, so WC_SCRATCH_PROJECT=1 lets the
# `editing` project save to it, after `functional`, as it does to the stub.
set -euo pipefail

bin=$(realpath "${1:?usage: scripts/e2e-real.sh <path to the konductor binary> [playwright arguments]}")
shift
here=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=SCRIPTDIR/real-server.sh
. "$here/scripts/real-server.sh"

cd "$here"
npm run build >/dev/null
make_project
start_server

# A case that the real server cannot run is left out here, one whole title per entry, checked against the sources
# below: a half title split over two shell lines once went on skipping a test that had been renamed, and nothing said
# so. The list goes to Playwright in WC_E2E_SKIP, one title per line, and playwright.shared.ts turns it into the
# config's grepInvert: --grep-invert would not reach `functional` when it runs as the dependency of `editing`.
# The loop cases need a server that reads slice 4, which the binary of this job is not built for; 4f takes them out of
# this list when the build moves to slice 4. The expansions of `skips` are guarded so that the empty list also works
# in a shell older than bash 4.4.
skips=(
  'draws the back edge of the loop with its passes'
  'shows the pass of a stage, its earlier pass, and reads each pass of its output'
  'offers no pass choice on a server that does not list stageOutputIteration'
  'shows two blocked stages after a loop exhausted with continue, and the sentence for it'
  'sets the three loop keys, saves them, and takes them all out with on_fail'
  'writes only on_fail for a loop whose other controls are left alone'
)
for title in ${skips[@]+"${skips[@]}"}; do
  if ! grep -rqF "test('$title'" e2e; then
    echo "scripts/e2e-real.sh skips a test that no spec declares: $title" >&2
    exit 1
  fi
done
WC_API_TARGET="$origin" WC_LAUNCH_CODE="$code" WC_SCRATCH_PROJECT=1 WC_E2E_SKIP="$(printf '%s\n' ${skips[@]+"${skips[@]}"})" \
  npx playwright test "$@"
