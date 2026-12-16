#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
#
# check-packed-canvas-page.sh <konductor> <built index.html>
#
# Checks that a konductor binary serves the canvas page packed into it, as an
# installed copy would: the binary is copied to a folder with no dist/ beside
# it, HOME is empty and KONDUCTOR_CANVAS_DIR is unset. `flow view` must print
# its address, and GET / must return the same index.html the page build made.
# release.yml runs it on every build leg.

set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "usage: $0 <konductor> <built index.html>" >&2
  exit 64
fi
BIN="$1"
EXPECTED_INDEX="$2"

WORK="$(mktemp -d)"
VIEW_PID=""
cleanup() {
  if [[ -n "${VIEW_PID}" ]]; then
    kill "${VIEW_PID}" 2>/dev/null || true
    wait "${VIEW_PID}" 2>/dev/null || true
  fi
  rm -rf "${WORK}"
}
trap cleanup EXIT

mkdir "${WORK}/bin" "${WORK}/home" "${WORK}/project"
cp "${BIN}" "${WORK}/bin/konductor"

# `--harness claude` only names the harness a Run would use; nothing runs here.
(cd "${WORK}/project" && exec env -u KONDUCTOR_CANVAS_DIR HOME="${WORK}/home" \
  "${WORK}/bin/konductor" flow view --harness claude \
  </dev/null >"${WORK}/out" 2>"${WORK}/err") &
VIEW_PID=$!

PORT=""
for _ in $(seq 1 100); do
  PORT="$(sed -nE 's#^http://127\.0\.0\.1:([0-9]+)/.*#\1#p' "${WORK}/out")"
  [[ -n "${PORT}" ]] && break
  if ! kill -0 "${VIEW_PID}" 2>/dev/null; then
    break
  fi
  sleep 0.2
done
if [[ -z "${PORT}" ]]; then
  echo "FATAL: flow view printed no address. Its error output:" >&2
  cat "${WORK}/err" >&2
  exit 1
fi

curl -fsS "http://127.0.0.1:${PORT}/" -o "${WORK}/index.html"
if ! cmp -s "${WORK}/index.html" "${EXPECTED_INDEX}"; then
  echo "FATAL: GET / did not return ${EXPECTED_INDEX}." >&2
  exit 1
fi
echo "ok: flow view served the packed page on port ${PORT} from $(find "${WORK}/home/.konductor/canvas" -name index.html)"
