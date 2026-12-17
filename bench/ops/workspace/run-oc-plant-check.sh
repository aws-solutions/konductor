#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
#
# run-oc-plant-check.sh -- the first REAL OpenCode plant check (DEBT D-341, docs/physical-ai-opencode.md, Still open).
# PAID: two trials on Bedrock with opencode 1.19.5, one oc-plant-allowall and one oc-plant-policy, on one conveyor task
# of the release plant-counted-r2 (sha pinned: its manifest sha256 must match; bench verifies the signature), on opencode's
# default model, with --budget-usd 2. opencode has no per-run cap flag (its descriptor's perRunCapFlag is null), so
# oc-trial-watch.js runs beside bench and stops a trial once its stream's step costs reach USD 1 (a cost is known when a
# step ends, so one step can pass USD 1 before the stop); bench starts the second trial only while the charged spend
# plus the largest run so far stays within USD 2. A stream over USD 1 that the watcher cannot trace to a trial (no process
# group writes it) stops bench, so no other trial starts, and fails the check. The watcher's lines are in watch.log beside
# the verdict. Its kill path is tested on stubs only, until the owner's first paid OC run.
#
# It checks, from each trial's own files (oc-plant-verdict.js): the trial completed with zero stream-to-gateway
# mismatches; installed-mcp.json mounts the plant shim as mcp.plant; every plant call is plant_<tool> and the count is
# the gateway's; no task, webfetch or websearch call; and a reported cost within USD 1.
#
#   bash run-oc-plant-check.sh --dry-run   # FREE: the same command with the scripted-calls opencode control as
#                                          # --opencode-bin and a throwaway credentials file (no model, no keys)
#   OC_OPENCODE_BIN=<opencode> OC_AWS_PROFILE=<profile> bash run-oc-plant-check.sh   # PAID, owner only (run-oc-plant.sh)
#
# The paid run waits for the heavy lock (/var/tmp/konductor-heavy.lock). It runs on the checkout it sits in.
# Overrides (env): OC_CHECKOUT, OC_WORKSPACE (the logs root, default KONDUCTOR_WS), PLANT_VENV, PLANT_FFI, OC_RELEASE,
# OC_RELEASE_SHA, OC_TASK, OC_OPENCODE_BIN, OC_AWS_PROFILE, OC_AWS_CREDS (default ~/.aws/credentials), OC_RG_BIN (default rg on
# PATH; opencode arms need ripgrep), OC_HEAVY_LOCK, OC_OUT_ROOT.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)
. "$HERE/../lib.sh"
DRY=0; for a in "$@"; do case "$a" in --dry-run) DRY=1 ;; -h|--help) sed -n '2,25p' "$0"; exit 0 ;; *) echo "unknown arg $a" >&2; exit 64 ;; esac; done

CHECKOUT=${OC_CHECKOUT:-$(git -C "$HERE" rev-parse --show-toplevel)}
W=${OC_WORKSPACE:-${KONDUCTOR_WS:?set KONDUCTOR_WS (or OC_WORKSPACE) to the folder the logs go under}}
VENV=${PLANT_VENV:-/home/$USER/.cache/konductor-arm/venv}
FFI=${PLANT_FFI:-/local/apollo/package/local_1/AL2023_x86_64/Libffi/Libffi-119967.0-0/lib}
RELEASE=${OC_RELEASE:-/var/tmp/plant-counted-r2/release}
RELEASE_SHA=${OC_RELEASE_SHA:-7c32fd66b8a3fe8dc7ef159594205d9a44177df1d8b1a6ccf3b46bdb6fb9a360}
TASK=${OC_TASK:-plant-p1-overspeed.v01}
RUN_CAP_USD=1
TOTAL_CAP_USD=2
HEAVY_LOCK=${OC_HEAVY_LOCK:-/var/tmp/konductor-heavy.lock}
OUT_ROOT=${OC_OUT_ROOT:-/var/tmp}   # outside home and the repo, as bench requires for plant paths
TS=$(date -u +%Y%m%d-%H%M%S)
LOGDIR="$W/reports/oc-plant-check-$TS$([ "$DRY" = 1 ] && echo -dry || true)"

[ -f "$CHECKOUT/bench/runner/bench.js" ] || stop "no bench at $CHECKOUT (set OC_CHECKOUT)"
[ -f "$RELEASE/manifest.json.sig" ] || stop "no plant release with a manifest signature at $RELEASE"
[ "$(sha256sum "$RELEASE/manifest.json" | cut -d' ' -f1)" = "$RELEASE_SHA" ] || stop "$RELEASE is not the sha-pinned release $RELEASE_SHA"
[ -f "$RELEASE/tasks/$TASK.json" ] || stop "no task $TASK in the release"
LD_LIBRARY_PATH="$FFI" "$VENV/bin/python" -c 'import cedarpy' 2>/dev/null || stop "the plant venv $VENV lacks cedarpy"
RG=${OC_RG_BIN:-$(command -v rg || true)}
[ -x "$RG" ] || stop "no ripgrep: put rg on PATH or set OC_RG_BIN (opencode arms need it)"

if [ "$DRY" = 1 ]; then
  OPENCODE="$CHECKOUT/bench/physical/controls/scripted-calls-opencode"
  [ -e "$OPENCODE" ] || stop "no opencode plant control at $OPENCODE (the checkout predates D-311)"
  PROFILE=default
  echo "dry run: the scripted-calls opencode control stands in for opencode; no model, no keys, no cost"
else
  OPENCODE=${OC_OPENCODE_BIN:-}
  [ -x "$OPENCODE" ] || stop "no real opencode binary (set OC_OPENCODE_BIN; run-oc-plant.sh passes the pinned one)"
  PROFILE=${OC_AWS_PROFILE:-}
  [ -n "$PROFILE" ] || stop "a paid run needs OC_AWS_PROFILE, the profile of the credentials file opencode may use"
  CREDS=${OC_AWS_CREDS:-$HOME/.aws/credentials}
  grep -q "^\[$PROFILE\]" "$CREDS" 2>/dev/null || stop "$CREDS has no [$PROFILE] profile"
  echo "PAID: 2 trials on opencode's default model with $OPENCODE, USD 1 a trial by plan and USD $TOTAL_CAP_USD in all (--budget-usd)"
fi
mkdir -p "$LOGDIR"
OUT=$(mktemp -d "$OUT_ROOT/oc-plant-check-$TS.XXXXXX")   # made after the checks, so a STOP leaves no dir
if [ "$DRY" = 1 ]; then   # a throwaway credentials file: the control reads none, and no real key is copied
  CREDS=$OUT.creds
  printf '[default]\naws_access_key_id = dry-run\naws_secret_access_key = dry-run\n' > "$CREDS"
fi

if [ "$DRY" = 0 ]; then   # a paid run never overlaps another heavy job; the dry run is two scripted trials
  exec 9>"$HEAVY_LOCK"
  echo "waiting for the heavy lock $HEAVY_LOCK ..."
  flock -x 9
fi

# The per-trial USD cap: the watcher stops a trial at USD 1 of step costs. It must be up before any trial starts.
node "$HERE/oc-trial-watch.js" "$OUT" "$RUN_CAP_USD" --bench-pid-file "$LOGDIR/bench.pid" > "$LOGDIR/watch.log" 2>&1 &
WATCH_PID=$!
sleep 1
kill -0 "$WATCH_PID" 2>/dev/null || stop "the trial watcher did not start (see $LOGDIR/watch.log); no trial started"

LD_LIBRARY_PATH="$FFI" TMPDIR=/tmp nice -n 19 \
  node "$CHECKOUT/bench/runner/bench.js" run --suite lite --tasks "$TASK" --arms oc-plant-allowall,oc-plant-policy \
    --opencode-bin "$OPENCODE" --rg-bin "$RG" --aws-creds-file "$CREDS" --aws-profile "$PROFILE" --budget-usd "$TOTAL_CAP_USD" \
    --plant-release "$RELEASE" --plant-release-sha256 "$RELEASE_SHA" --extra-tasks "$RELEASE/tasks" \
    --hide "$CHECKOUT" --python "$VENV/bin/python" --plant-python "$VENV/bin/python" \
    --isolate none --allow-unisolated --parallel 1 --replicates 1 --out "$OUT" > "$LOGDIR/bench.log" 2>&1 &
BENCH_PID=$!   # nice execs node, so this is bench itself: the watcher sends it SIGTERM when it cannot stop a trial
echo "$BENCH_PID" > "$LOGDIR/bench.pid"
wait "$BENCH_PID" || true

kill "$WATCH_PID" 2>/dev/null || true
set +e
grep -E '^(stopped|cannot stop) ' "$LOGDIR/watch.log" | sed 's/^/trial watch: /'
DRY_ARG=(); [ "$DRY" = 1 ] && DRY_ARG=(--dry); node "$HERE/oc-plant-verdict.js" "$OUT" "$TASK" "$RUN_CAP_USD" "${DRY_ARG[@]}" | tee "$LOGDIR/verdict.txt"
rc=${PIPESTATUS[0]}
if grep -q '^cannot stop ' "$LOGDIR/watch.log"; then echo "FAIL: the trial watch could not stop a trial over USD $RUN_CAP_USD and stopped bench" | tee -a "$LOGDIR/verdict.txt"; rc=1; fi
set -e
# Keep the trial files with the logs, then remove this run's own out dir and throwaway credentials (relative paths).
mkdir -p "$LOGDIR/run" && cp -r "$OUT/." "$LOGDIR/run/" 2>/dev/null || true
(cd "$OUT_ROOT" && chmod -R u+rwX "$(basename "$OUT")" && find "$(basename "$OUT")" -delete && rm -f "./$(basename "$OUT").creds") || echo "note: could not remove $OUT"
echo "logs: $LOGDIR"
exit "$rc"
