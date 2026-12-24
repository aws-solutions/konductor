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
# No case is left out. The expansions of `skips` are guarded so that the empty list also works in a shell older than
# bash 4.4.
skips=(
)
for title in ${skips[@]+"${skips[@]}"}; do
  if ! grep -rqF "test('$title'" e2e; then
    echo "scripts/e2e-real.sh skips a test that no spec declares: $title" >&2
    exit 1
  fi
done
# The gate cases are left out when the server does not take the gates workflow. A job that expects them says so with
# WC_REQUIRE_GATES=1, and then that is an error, not a silent gap.
if [ "$gates_ready" != 1 ]; then
  if [ "${WC_REQUIRE_GATES:-}" = 1 ]; then
    echo "scripts/e2e-real.sh: WC_REQUIRE_GATES is 1, but \`flow check gates\` did not take e2e/real/gates.yml" >&2
    (cd "$work/project" && env HOME="$work/home" PATH="$work/fake-bin:$PATH" "$bin" flow check gates) >&2 || true
    exit 1
  fi
  echo "scripts/e2e-real.sh: the gate cases are left out, because the server does not take e2e/real/gates.yml" >&2
fi
# WC_REAL_GATES is 1 when the server reads the gate keys, and WC_REAL_PROJECT is the folder the cases read the files of the gates from.
WC_REAL_GATES="$gates_ready" WC_REAL_PROJECT="$work/project" \
  WC_API_TARGET="$origin" WC_LAUNCH_CODE="$code" WC_SCRATCH_PROJECT=1 WC_E2E_SKIP="$(printf '%s\n' ${skips[@]+"${skips[@]}"})" \
  npx playwright test "$@"
