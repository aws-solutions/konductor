#!/bin/bash
# SPDX-License-Identifier: Apache-2.0
#
# `npm run dev:real <path to the konductor binary>`. Starts the real server, `konductor flow view`, on the temporary
# project that scripts/real-server.sh makes, and the Vite dev server with `/api` going to it, so the page reloads on
# each change and talks to the real server. Ctrl+C stops both, and the project is removed.
#
# Usage: scripts/dev-real.sh <path to the konductor binary>
set -euo pipefail

bin=$(realpath "${1:?usage: scripts/dev-real.sh <path to the konductor binary>}")
here=$(cd "$(dirname "$0")/.." && pwd)
# shellcheck source=SCRIPTDIR/real-server.sh
. "$here/scripts/real-server.sh"

cd "$here"
# `flow view` will not start without a built page in dist/. Vite serves the page you work on, so dist/ is built only
# when it is missing.
if [ ! -f dist/index.html ]; then
  echo "Building dist/ once, because flow view needs it to start."
  npm run build >/dev/null
fi
make_project
start_server

port=$(node -e "import('./stub-api/address.ts').then((m) => process.stdout.write(String(m.DEV_PAGE_PORT)))")
echo "Real server: $origin, on the project $work/project"
echo "Open http://127.0.0.1:$port/#$code within 60 seconds. The launch code works once."
# In the background, so a signal to this script reaches the page server as well as Ctrl+C does. `<&0` keeps the
# terminal as its input for Vite's keys: a job in the background reads /dev/null by default.
WC_API_TARGET="$origin" npm run dev <&0 &
page=$!
trap 'kill -TERM "$page" 2>/dev/null || true' INT TERM HUP
wait "$page"
