#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
#
# quiet-host-check.sh -- D-95: build and start the quiet-host container, sign in to Kiro CLI inside once, and run
# bench plant-host-check inside it. Free: no model call, no wave. Run from the owner's own terminal.
#
#   bash quiet-host-check.sh --plan   # free: checks every input and the kiro-cli pin, prints the docker commands, runs none
#   bash quiet-host-check.sh          # build (cached after the first), start + login when no container exists, then check
#
# It runs bench/ops/quiet-host/quiet-host.sh from worktrees/quiet-host (feat/bench-pilot-nk), which is also the checkout
# the container mounts. `quiet-host.sh stop` (same env) removes the container; the wave dir stays.
# Env: KONDUCTOR_WS (the owner workspace), QH_CHECKOUT, QH_CS, QH_NORMAL, QH_R, QH_KIRO (as quiet-host.sh reads them),
# QH_DOCKER the docker command (tests).
set -euo pipefail
: "${KONDUCTOR_WS:?set KONDUCTOR_WS to the owner workspace (the launcher in <workspace>/scripts sets it)}"
W=$KONDUCTOR_WS
export QH_CHECKOUT=${QH_CHECKOUT:-$W/worktrees/quiet-host}
export QH_CS=${QH_CS:-$W/plant-counted-set}
export QH_NORMAL=${QH_NORMAL:-$W/plant-release-r2/tasks}
export QH_R=${QH_R:-/var/tmp/plant-counted-r2}
export QH_KIRO=${QH_KIRO:-/var/tmp/k2x2/bin/kiro-cli-3.7.0/kiro-cli}
DOCKER=${QH_DOCKER:-docker}
qh() { bash "$QH_CHECKOUT/bench/ops/quiet-host/quiet-host.sh" "$@"; }

case "${1:-}" in
  --plan) qh print; exit 0 ;;
  "") ;;
  *) echo "usage: $0 [--plan]" >&2; exit 64 ;;
esac

qh print >/dev/null   # stops here, before any docker command, on a missing input or a kiro-cli that is not the pin
qh build
if "$DOCKER" container inspect konductor-quiet >/dev/null 2>&1; then
  echo "container konductor-quiet exists: skipping start and login"
  "$DOCKER" start konductor-quiet >/dev/null   # no-op when it runs; restarts it after a host reboot
else
  qh start
  qh login
fi
qh check
