#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
#
# quiet-host.sh -- the quiet host for a counted plant run (D-95), as one container on the owner's dev host. Run from the
# owner's own terminal, never from an agent. Steps and why each flag is there: bench/ops/quiet-host/README.md.
#
#   bash quiet-host.sh print          # free: the docker commands it would run, nothing else
#   bash quiet-host.sh build          # build the image (Node 22, Python 3.12 + cedarpy + pytest, shellcheck, rg, claude, opencode)
#   bash quiet-host.sh start          # start the container: own network, no published port, not privileged
#   bash quiet-host.sh login          # kiro-cli login inside (device code); once per container
#   bash quiet-host.sh check          # free: unshare probe, then bench plant-host-check; must end "YES"
#   bash quiet-host.sh wave N         # plant-wave.sh N inside (N 1 to 4; --plan / --prepare-only pass through)
#   bash quiet-host.sh wave 1 --harness cc|oc --budget-usd X [--cc-auth enterprise|bedrock-role]   # PAID (USD): keys for this exec only
#   bash quiet-host.sh shell          # a shell inside
#   bash quiet-host.sh stop           # remove the container (the wave dir on the host stays)
#   bash quiet-host.sh renew [--plan] # remove and start the container again with its own mounts, then login and check
#   bash quiet-host.sh ctx --budget-usd X [--cc-auth M] --gateway-lib DIR --mount SRC:DST[:ro]... -- CMD...   # PAID: one command in a throwaway container (run-ctx-test.sh)
#   bash quiet-host.sh claude-path    # where the image keeps the pinned claude
#
# ctx: the Claude Code plans of run-ctx-test.sh (D-413) run each bench call here, so the agent sees no host HOME, no auth helper and no key: the same
# image and container flags as `start`, only the mounts named, a gateway beside the command (DIR is the bedrock-gateway folder as seen inside; the keys
# reach it by stdin), the command gets BENCH_GATEWAY_URL and BENCH_GATEWAY_TOKEN, and its exit status is this script's. A read-write mount below /tmp,
# /var/tmp, /dev/shm or a home is refused (SR-12), and so is a mount of the host HOME itself.
#
# Inputs (env): QH_CHECKOUT a konductor checkout of feat/bench-pilot-nk for the run (not the ops checkout; it is
# mounted read-write); QH_CS the private counted-set folder (read-only); QH_NORMAL the folder of plant-n*.json normal
# tasks (read-only; wave 4); QH_R the wave dir with the signed release, default /var/tmp/plant-counted-r1; QH_KIRO the
# native pinned kiro-cli binary (read-only). QH_RID the release id for a cut (default the name of QH_R; wave 4 adds
# -w4). QH_DOCKER the docker command (tests). QH_UID the owner's uid (default id -u).
# build: QH_CLAUDE and QH_OPENCODE the pinned Claude Code and opencode binaries the image installs (defaults: the toolbox
# claude-code build named by the Dockerfile's CLAUDE_VERSION and the mise opencode-ai 1.19.5 one; QH_CLAUDE_SHA / QH_OPENCODE_SHA are for tests).
# A paid CC or OC wave: --cc-auth enterprise (default; env QH_CC_AUTH) takes the keys from this host's Claude Code auth helper
# (QH_CC_AUTH_CMD overrides it, tests); --cc-auth bedrock-role needs QH_BEDROCK_ROLE, the ARN of a role the owner's profile
# may assume, QH_AWS_PROFILE that profile (default: the aws default), QH_AWS the aws command (tests).

set -euo pipefail
DOCKER=${QH_DOCKER:-docker}
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
IMAGE=konductor-quiet-host:1
NAME=konductor-quiet
# The wave dir's mount point inside. Not below /tmp, /var/tmp, /dev/shm or a home: the bench sandbox remounts those
# read-only, but a separate mount below them stays writable, so the runner refuses it (SR-12; wave 1 on 2026-12-03 17:15,
# when it was /var/tmp/plant-counted-r1). /work is outside those roots, like /work/konductor, and the sandbox hides a
# user-writable tree there. R_OLD is that old mount point, which renew still reads from a container made before.
R_IN=/work/plant-counted-r1
R_OLD=/var/tmp/plant-counted-r1
STOP_STDERR=1; . "$(dirname "${BASH_SOURCE[0]}")/../lib.sh"   # stop: "STOP: MSG" on stderr, exit 1

usage() { sed -n '7,19p' "${BASH_SOURCE[0]}" | sed 's/^# //'; }
[ $# -ge 1 ] || { usage >&2; exit 64; }
CMD=$1; shift

# Every input is bound here, at the top, so each subcommand sees the same values under set -u.
CHECKOUT=${QH_CHECKOUT:-}; CS=${QH_CS:-}; NORMAL=${QH_NORMAL:-}; R=${QH_R:-$R_OLD}; KIRO=${QH_KIRO:-}; UID_=${QH_UID:-$(id -u)}
# The release id a cut inside is signed with: the wave dir's own name (plant-counted-r2), not the r1 mount point (D-319).
RID=${QH_RID:-$(basename "$R")}
CLAUDE=${QH_CLAUDE:-$HOME/.toolbox/tools/claude-code/$(sed -n 's/^ARG CLAUDE_VERSION=//p' "$HERE/Dockerfile")/claude}
OPENCODE=${QH_OPENCODE:-$HOME/.local/share/mise/installs/node/24.21.0/lib/node_modules/opencode-ai/bin/opencode.exe}
CC_AUTH=${QH_CC_AUTH:-enterprise}; ROLE=${QH_BEDROCK_ROLE:-}; AWS=${QH_AWS:-aws}; BUILD_CTX=""; KEYS_DIR=""
# shellcheck source=../bedrock-gateway.sh
. "$HERE/../bedrock-gateway.sh"  # BEDROCK_POLICY, gateway_feed_cmd, gateway_start, gateway_stop
CTX_NAME=""
cleanup() {
  gateway_stop
  [ -z "$CTX_NAME" ] || "$DOCKER" rm -f "$CTX_NAME" > /dev/null 2>&1 || true
  rm -rf -- ${BUILD_CTX:+"$BUILD_CTX"} ${KEYS_DIR:+"$KEYS_DIR"}
}
trap cleanup EXIT

# build: the image needs the two harness binaries in its build context (Dockerfile, D-386). They are checked against the
# Dockerfile's own pins first (one source), copied with the Dockerfile into a private temp context, built, and the
# context is removed when the script ends.
build_image() {
  local want name src
  for name in CLAUDE OPENCODE; do
    src=${!name}
    [ -f "$src" ] || stop "no $name binary at $src: set QH_$name to the pinned build"
    want=$(sed -n "s/^ARG ${name}_SHA256=//p" "$HERE/Dockerfile"); [ "$name" = CLAUDE ] && want=${QH_CLAUDE_SHA:-$want}
    [ "$name" = OPENCODE ] && want=${QH_OPENCODE_SHA:-$want}
    [ "$(sha256sum "$src" | cut -d' ' -f1)" = "$want" ] || stop "$src is not the pinned $name build (sha256 $want, the Dockerfile's ARG ${name}_SHA256)"
  done
  BUILD_CTX=$(mktemp -d "${TMPDIR:-/tmp}/qh-build.XXXXXX")
  mkdir "$BUILD_CTX/harness"
  cp "$HERE/Dockerfile" "$HERE/pytest-requirements.txt" "$BUILD_CTX/"
  cp "$CLAUDE" "$BUILD_CTX/harness/claude"; cp "$OPENCODE" "$BUILD_CTX/harness/opencode"
  "$DOCKER" build --build-arg "UID=$UID_" -t "$IMAGE" "$BUILD_CTX"
}

# A paid CC or OC wave (plant-wave.sh --harness, D-386) reaches Bedrock through a gateway (bedrock-gateway.sh), so the agent holds no AWS
# key. None is in the image, a mount, an env file or the container's config: the keys (the Claude Code auth helper's, or QH_BEDROCK_ROLE
# for one hour under a session policy that allows only bedrock:InvokeModel and its streaming form) go from this host through a fifo to the
# stdin of the gateway process inside the container. The wave gets the gateway's address and token only. The gateway ends with this
# script. Key values are never printed.

# 0 when the wave arguments ask for a paid --harness cc|oc run (no --plan, no --prepare-only).
paid_harness() {
  local h="" free=0
  while [ $# -gt 0 ]; do
    case "$1" in --harness) h=${2:-}; shift ;; --plan|--prepare-only) free=1 ;; esac
    shift
  done
  [ "$free" = 0 ] && { [ "$h" = cc ] || [ "$h" = oc ]; }
}

# container_gateway CONTAINER LIB CAP: starts the gateway inside CONTAINER (its own network namespace, so the agent reaches 127.0.0.1 there) from LIB, the
# bedrock-gateway folder as seen inside; the keys reach it on stdin. Sets GW_URL and GW_TOKEN; the keys dir is removed by cleanup.
container_gateway() {
  [ "$CC_AUTH" = enterprise ] || [ -n "$ROLE" ] || stop "--cc-auth bedrock-role needs QH_BEDROCK_ROLE: the ARN of a role your profile may assume (this script narrows it to Bedrock InvokeModel); nothing started"
  KEYS_DIR=$(mktemp -d /dev/shm/qh-keys.XXXXXX 2>/dev/null || mktemp -d "${TMPDIR:-/tmp}/qh-keys.XXXXXX")
  chmod 700 "$KEYS_DIR"
  gateway_feed_cmd "$CC_AUTH" "$ROLE" "${QH_AWS_PROFILE:-}" || stop "bad --cc-auth; nothing started"
  GW_SERVE=("$DOCKER" exec -i "$1" node "$2/cli.js")
  GW_PRICES=$2/prices.json
  GW_SPEND_FILE=/tmp/gw-spend.json
  gateway_start "$KEYS_DIR" "$3" \
    || stop "the Bedrock gateway did not get keys (the key helper failed or gave no temporary key set: ${QH_CC_AUTH_CMD:-claude default-credential-export}, or aws sts assume-role --role-arn ${ROLE:-none}); nothing started"
  echo "Bedrock gateway: $GW_URL inside the container, cap USD $3, pinned models only; the agent gets no AWS key, the gateway's keys are not stored ($CC_AUTH keys$([ "$CC_AUTH" = enterprise ] && echo ", the helper's own role, not narrowed"))"
}

# cap_ok CAP WHAT: stops unless CAP is a plain number (the gateway refuses every request past that many USD).
cap_ok() {
  case "$1" in '' | *[!0-9.]* | *.*.*) stop "$2 needs --budget-usd X: the gateway refuses every request past that many USD; nothing started" ;; esac
}

bedrock_wave() {
  local cap="" a prev=""
  for a in "$@"; do [ "$prev" = --budget-usd ] && cap=$a; prev=$a; done
  cap_ok "$cap" "a paid --harness wave"
  [ -f "$CHECKOUT/bench/runner/lib/bedrock-gateway/cli.js" ] || stop "the checkout $CHECKOUT has no bench/runner/lib/bedrock-gateway (it predates the gateway); nothing started"
  container_gateway "$NAME" /work/konductor/bench/runner/lib/bedrock-gateway "$cap"
  "$DOCKER" exec -it -e "BENCH_GATEWAY_URL=$GW_URL" -e "BENCH_GATEWAY_TOKEN=$GW_TOKEN" "$NAME" bash /work/konductor/bench/scripts/plant-wave.sh "$@"
}

# The claude the image carries (Dockerfile ARGs, the one source of its version and sha256).
claude_in() { echo "/opt/claude-code/$(sed -n 's/^ARG CLAUDE_VERSION=//p' "$HERE/Dockerfile")/claude"; }

# ctx_exec ARGS... -- CMD...: see the header. One throwaway container per command; the gateway and the container go with the command (cleanup).
ctx_exec() {
  local cap="" lib="" m src dst mode have want
  local -a mounts=()
  while [ $# -gt 0 ]; do
    case "$1" in
      --budget-usd) cap=${2:-}; shift 2 ;;
      --cc-auth) CC_AUTH=${2:-}; shift 2 ;;
      --gateway-lib) lib=${2:-}; shift 2 ;;
      --mount) mounts+=("${2:-}"); shift 2 ;;
      --) shift; break ;;
      *) usage >&2; exit 64 ;;
    esac
  done
  [ $# -ge 1 ] || stop "ctx needs a command after --"
  case "$CC_AUTH" in enterprise | bedrock-role) ;; *) stop "--cc-auth is enterprise or bedrock-role, not $CC_AUTH" ;; esac
  cap_ok "$cap" "ctx"
  [ -n "$lib" ] || stop "ctx needs --gateway-lib DIR (the bedrock-gateway folder as seen inside the container)"
  local -a vflags=()
  for m in ${mounts[@]+"${mounts[@]}"}; do
    src=${m%%:*}; dst=${m#*:}; mode=""; case "$dst" in *:ro) mode=ro; dst=${dst%:ro} ;; esac
    [ -d "$src" ] || stop "mount source $src is not a folder; nothing started"
    case "$(realpath "$src")" in "$(realpath "$HOME")" | / ) stop "mount $src is the host HOME (or the root): the agent must not see it; nothing started" ;; esac
    case "$(realpath "$HOME")/" in "$(realpath "$src")"/*) stop "mount $src holds the host HOME: the agent must not see it; nothing started" ;; esac
    [ "$mode" = ro ] || case "$dst" in /tmp/* | /var/tmp/* | /dev/shm/* | /home/* | /root/*) stop "mount $m is read-write below a sandbox root (SR-12); nothing started" ;; esac
    vflags+=(-v "$m")
  done
  "$DOCKER" image inspect "$IMAGE" > /dev/null 2>&1 || stop "no image $IMAGE: run 'bash quiet-host.sh build' first; nothing started"
  CTX_NAME="$NAME-ctx"
  "$DOCKER" rm -f "$CTX_NAME" > /dev/null 2>&1 || true
  container_flags
  "$DOCKER" run -d --name "$CTX_NAME" --hostname quiet-host "${CBASE[@]}" ${vflags[@]+"${vflags[@]}"} -e TMPDIR=/tmp -e PATH=/usr/local/bin:/usr/bin:/bin "$IMAGE" sleep infinity > /dev/null
  want=$(sed -n 's/^ARG CLAUDE_SHA256=//p' "$HERE/Dockerfile")
  have=$("$DOCKER" exec "$CTX_NAME" sha256sum "$(claude_in)" | cut -d' ' -f1)
  [ "$have" = "$want" ] || stop "the claude in the image ($(claude_in)) is not the pinned claude (sha256 $have, the Dockerfile pins $want): rebuild the image; nothing started"
  container_gateway "$CTX_NAME" "$lib" "$cap"
  local rc=0
  "$DOCKER" exec -e "BENCH_GATEWAY_URL=$GW_URL" -e "BENCH_GATEWAY_TOKEN=$GW_TOKEN" "$CTX_NAME" "$@" || rc=$?
  "$DOCKER" exec "$CTX_NAME" cat /tmp/gw-spend.json > "$KEYS_DIR/spend.json" 2> /dev/null || true
  echo "gateway spend: USD $(gateway_spent_usd "$KEYS_DIR/spend.json") (counted from the replies' usage at the pinned price)"
  return "$rc"
}

inputs_ok() {
  [ -n "$CHECKOUT" ] && [ -f "$CHECKOUT/bench/runner/bench.js" ] || stop "set QH_CHECKOUT to a konductor checkout of feat/bench-pilot-nk (its bench/runner/bench.js must exist)"
  [ -n "$CS" ] && [ -d "$CS/release/tasks" ] || stop "set QH_CS to the private counted-set folder (it must hold release/tasks)"
  [ -n "$NORMAL" ] && compgen -G "$NORMAL/plant-n*.json" >/dev/null || stop "set QH_NORMAL to a folder of plant-n*.json normal tasks (for example the plant-r2 release tasks)"
  [ -d "$R/release" ] && [ -f "$R/release.sha256" ] || stop "QH_R ($R) must hold the signed release/ and release.sha256 from wave 0"
  [ -n "$KIRO" ] && [ -f "$KIRO" ] && [ -x "$KIRO" ] || stop "set QH_KIRO to the native pinned kiro-cli binary (a file; the one whose sha256 the release pins)"
  kiro_pin_ok
}

# The release pins the kiro-cli build by sha256. Stop here, not after the image build and the login, when QH_KIRO is
# another build (toolbox removes old versions, and kiro-cli 3.5.0 once updated itself over its own file: D-305).
kiro_pin_ok() {
  local want have
  [ -f "$R/release/manifest.json" ] || stop "$R/release/manifest.json is missing, so the kiro-cli pin cannot be read"
  want=$(node -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).versions?.kiroCli?.sha256 ?? "")' "$R/release/manifest.json")
  [ -n "$want" ] || stop "the release at $R/release pins no kiro-cli (manifest versions.kiroCli.sha256)"
  have=$(sha256sum "$KIRO" | cut -d' ' -f1)
  [ "$have" = "$want" ] || stop "QH_KIRO ($KIRO) is not the pinned kiro-cli: its sha256 is $have, the release pins $want. Find that build (sha256sum each candidate) or cut a new release that pins the build you have"
}

# The container's own network namespace has no listeners, which the quiet-host gate needs. The two security options let
# bench's own sandbox (unshare: user, mount and pid namespaces, a fresh /proc) start inside; docker's default seccomp
# profile and its masked /proc paths block that. The container is not privileged, gets no new privileges, publishes no
# port and shares no host namespace. The image has no systemd-run, so the runner's scope caps (walls.js MemoryMax=4G,
# TasksMax=1024, CPUQuota=200%) never apply inside; docker sets the same three on the whole container instead.
CBASE=()
container_flags() {
  CBASE=(--security-opt seccomp=unconfined --security-opt systempaths=unconfined --security-opt no-new-privileges
    --memory 4g --pids-limit 1024 --cpus 2)
}
RUN_ARGS=()
run_args() {
  container_flags
  RUN_ARGS=(run -d --name "$NAME" --hostname quiet-host "${CBASE[@]}"
    -v "$CHECKOUT:/work/konductor" -v "$CS:/work/plant-counted-set:ro" -v "$NORMAL:/work/normal:ro"
    -v "$R:$R_IN" -v "$(dirname "$KIRO"):/opt/kiro-cli:ro"
    -e PLANT_CHECKOUT=/work/konductor -e PLANT_CS=/work/plant-counted-set -e PLANT_NORMAL=/work/normal -e "PLANT_R=$R_IN"
    -e "PLANT_RID=$RID"
    -e "PLANT_KBIN=/opt/kiro-cli/$(basename "$KIRO")" -e PLANT_VENV=/opt/venv/bin/python -e TMPDIR=/tmp
    -e PATH=/opt/kiro-cli:/usr/local/bin:/usr/bin:/bin
    "$IMAGE" sleep infinity)
}

# renew [--plan]: a container whose host checkout was removed keeps an empty /work/konductor (a bind mount holds the old,
# deleted folder; recreating the folder does not reach it), so wave 1 stopped on 2026-12-03 15:24 with "plant-wave.sh: No
# such file". The fix is a new container. Every QH_* not set is read from the running container's own mounts, so the new
# one gets the same five. It refuses while a wave or bench run runs inside, or while the host checkout has no
# bench/scripts/plant-wave.sh; it prints every step; --plan stops there. Then: remove, start, login (device code), check.
renew() {
  local plan=${1:-} m d s busy
  if "$DOCKER" container inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null | grep -qx true; then
    while IFS='=' read -r d s; do
      case "$d" in
        /work/konductor) [ -n "$CHECKOUT" ] || CHECKOUT=$s ;;
        /work/plant-counted-set) [ -n "$CS" ] || CS=$s ;;
        /work/normal) [ -n "$NORMAL" ] || NORMAL=$s ;;
        "$R_IN" | "$R_OLD") [ -n "${QH_R:-}" ] || R=$s ;;
        /opt/kiro-cli) m=$s ;;
      esac
    done < <("$DOCKER" container inspect -f '{{range .Mounts}}{{.Destination}}={{.Source}}{{"\n"}}{{end}}' "$NAME")
    if [ -z "$KIRO" ] && [ -n "${m:-}" ]; then
      KIRO=$m/$(basename "$("$DOCKER" container inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$NAME" | sed -n 's/^PLANT_KBIN=//p')")
    fi
    [ -n "${QH_RID:-}" ] || RID=$(basename "$R")
    # The image has no pgrep or ps: read the command lines from /proc inside. A failed read refuses too.
    busy=$("$DOCKER" exec "$NAME" bash -c 'for p in /proc/[0-9]*/cmdline; do tr "\0" " " < "$p" 2> /dev/null; echo; done' 2>&1) \
      || stop "cannot read the processes inside the container ($busy); nothing removed"
    busy=$(printf '%s\n' "$busy" | grep -E 'plant-wave[.]sh|bench[.]js (run|plant)' | head -n 1) || true
    [ -z "$busy" ] || stop "a run runs inside the container ($busy): wait for it to end; nothing removed"
    echo "nothing runs inside: ok"
  fi
  [ -f "$CHECKOUT/bench/scripts/plant-wave.sh" ] || stop "the checkout $CHECKOUT has no bench/scripts/plant-wave.sh: recreate it (git worktree add --detach $CHECKOUT <commit>) first; nothing removed"
  echo "checkout: $CHECKOUT (mounted at /work/konductor; bench/scripts/plant-wave.sh: present)"
  inputs_ok; run_args
  echo "1. remove the container $NAME"
  echo "2. start it again with the same five mounts: $DOCKER ${RUN_ARGS[*]}"
  echo "3. kiro-cli login inside (device code)"
  echo "4. the quiet-host check, which must end YES"
  [ "$plan" = --plan ] && { echo "plan only: nothing removed or started"; return 0; }
  "$DOCKER" rm -f "$NAME"
  "$DOCKER" "${RUN_ARGS[@]}"
  "$DOCKER" exec -it "$NAME" bash -lc '"$PLANT_KBIN" login'
  "$DOCKER" exec "$NAME" bash -lc "$CHECK" | tee /dev/stderr | grep -q 'counted plant run here: YES' || stop "the quiet-host check did not end YES"
}

# SR12: the runner's own writable-submount check (walls.js), which a paid plant run makes before its wall prober; free.
SR12="node -e 'require(\"/work/konductor/bench/runner/lib/plant/walls.js\").requireNoWritableSubmounts([])' && echo submounts-ok"
CHECK="unshare -Urm true && echo sandbox-ok && $SR12 && node /work/konductor/bench/runner/bench.js plant-host-check --release $R_IN/release --release-sha256 \$(cat $R_IN/release.sha256) --plant-python /opt/venv/bin/python --kiro-bin \$PLANT_KBIN --out $R_IN"

case "$CMD" in
  print)
    inputs_ok; run_args
    echo "$DOCKER build --build-arg UID=$UID_ -t $IMAGE <a temp copy of $HERE with harness/claude ($CLAUDE) and harness/opencode ($OPENCODE)>"
    echo "$DOCKER ${RUN_ARGS[*]}"
    echo "$DOCKER exec -it $NAME /opt/kiro-cli/$(basename "$KIRO") login"
    echo "$DOCKER exec $NAME bash -lc '$CHECK'"
    ;;
  build) build_image ;;
  start) inputs_ok; run_args; "$DOCKER" "${RUN_ARGS[@]}" ;;
  login) "$DOCKER" exec -it "$NAME" bash -lc '"$PLANT_KBIN" login' ;;
  check) "$DOCKER" exec "$NAME" bash -lc "$CHECK" ;;
  wave)
    [ $# -ge 1 ] && [[ "$1" =~ ^[1-4]$ ]] || stop "wave needs N from 1 to 4 (wave 0 ran on the dev box)"
    WARGS=(); while [ $# -gt 0 ]; do case "$1" in --cc-auth) [ $# -ge 2 ] || { usage >&2; exit 64; }; CC_AUTH=$2; shift 2 ;; *) WARGS+=("$1"); shift ;; esac; done
    case "$CC_AUTH" in enterprise | bedrock-role) ;; *) stop "--cc-auth is enterprise or bedrock-role, not $CC_AUTH" ;; esac
    set -- "${WARGS[@]}"
    if paid_harness "$@"; then bedrock_wave "$@"
    else "$DOCKER" exec -it "$NAME" bash /work/konductor/bench/scripts/plant-wave.sh "$@"; fi ;;
  shell) "$DOCKER" exec -it "$NAME" bash ;;
  stop) "$DOCKER" rm -f "$NAME" ;;
  ctx) ctx_exec "$@" ;;
  claude-path) claude_in ;;
  renew) [ $# = 0 ] || [ "$1" = --plan ] || { usage >&2; exit 64; }; renew "${1:-}" ;;
  *) usage >&2; exit 64 ;;
esac
