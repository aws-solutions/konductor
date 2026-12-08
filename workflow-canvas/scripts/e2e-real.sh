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

# The cases below are left out, each for a feature the real server does not have yet. One whole title per entry,
# checked against the sources below: a half title split over two shell lines once went on skipping a test that had
# been renamed, and nothing said so. The list goes to Playwright in WC_E2E_SKIP, one title per line, and
# playwright.shared.ts turns it into the config's grepInvert: --grep-invert would not reach `functional` when it runs
# as the dependency of `editing`.
# The text and the greyed controls a person reads in place of the library are asserted here by
# e2e/tests/capabilities.spec.ts, axe in both themes included, which answers POST /api/session with fewer operations
# than the run's own session, so it reads the same against either server. The accessibility of a served library is not
# covered against the real server and cannot be until it serves one.
skips=(
  # functional (e2e/tests)
  'lists and opens a ready library workflow read-only' # library: not served yet
  'keeps a planned workflow unavailable with its reason' # library: not served yet
  'keeps Start from unavailable while a run is active' # library: not served yet
  'shows a copy refusal when a run starts after the dialog opens' # library: not served yet
  'reports a workflow name clash without closing the dialog' # library: not served yet
  'has no accessibility violations in the Library in both themes' # library: not served yet
  'keeps the tray on a read-only preview, greyed, with the way on' # library: not served yet
  # editing (e2e/editing)
  'copies a library workflow, edits it, and saves the copy' # library: not served yet
)
for title in "${skips[@]}"; do
  if ! grep -rqF "test('$title'" e2e; then
    echo "scripts/e2e-real.sh skips a test that no spec declares: $title" >&2
    exit 1
  fi
done
WC_API_TARGET="$origin" WC_LAUNCH_CODE="$code" WC_SCRATCH_PROJECT=1 WC_E2E_SKIP="$(printf '%s\n' "${skips[@]}")" \
  npx playwright test "$@"
