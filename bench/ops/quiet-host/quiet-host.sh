#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
#
# quiet-host.sh -- the quiet host for a counted plant run (D-95), as one container on the owner's dev host. Run from the
# owner's own terminal, never from an agent. Steps and why each flag is there: bench/ops/quiet-host/README.md.
#
#   bash quiet-host.sh print          # free: the docker commands it would run, nothing else
#   bash quiet-host.sh build          # build the image (Node 22, Python 3.12 + cedarpy + pytest, shellcheck, rg; about 5 minutes)
#   bash quiet-host.sh start          # start the container: own network, no published port, not privileged
#   bash quiet-host.sh login          # kiro-cli login inside (device code); once per container
#   bash quiet-host.sh check          # free: unshare probe, then bench plant-host-check; must end "YES"
#   bash quiet-host.sh wave N         # plant-wave.sh N inside (N 1 to 4; --plan / --prepare-only pass through)
#   bash quiet-host.sh shell          # a shell inside
#   bash quiet-host.sh stop           # remove the container (the wave dir on the host stays)
#   bash quiet-host.sh renew [--plan] # remove and start the container again with its own mounts, then login and check
#
# Inputs (env): QH_CHECKOUT a konductor checkout of feat/bench-pilot-nk for the run (not the ops checkout; it is
# mounted read-write); QH_CS the private counted-set folder (read-only); QH_NORMAL the folder of plant-n*.json normal
# tasks (read-only; wave 4); QH_R the wave dir with the signed release, default /var/tmp/plant-counted-r1; QH_KIRO the
# native pinned kiro-cli binary (read-only). QH_RID the release id for a cut (default the name of QH_R; wave 4 adds
# -w4). QH_DOCKER the docker command (tests). QH_UID the owner's uid (default id -u).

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
stop() { printf 'STOP: %s\n' "$*" >&2; exit 1; }

usage() { sed -n '8,17p' "${BASH_SOURCE[0]}" | sed 's/^# //'; }
[ $# -ge 1 ] || { usage >&2; exit 64; }
CMD=$1; shift

# Every input is bound here, at the top, so each subcommand sees the same values under set -u.
CHECKOUT=${QH_CHECKOUT:-}; CS=${QH_CS:-}; NORMAL=${QH_NORMAL:-}; R=${QH_R:-$R_OLD}; KIRO=${QH_KIRO:-}; UID_=${QH_UID:-$(id -u)}
# The release id a cut inside is signed with: the wave dir's own name (plant-counted-r2), not the r1 mount point (D-319).
RID=${QH_RID:-$(basename "$R")}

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
RUN_ARGS=()
run_args() {
  RUN_ARGS=(run -d --name "$NAME" --hostname quiet-host
    --security-opt seccomp=unconfined --security-opt systempaths=unconfined --security-opt no-new-privileges
    --memory 4g --pids-limit 1024 --cpus 2
    -v "$CHECKOUT:/work/konductor" -v "$CS:/work/plant-counted-set:ro" -v "$NORMAL:/work/normal:ro"
    -v "$R:$R_IN" -v "$(dirname "$KIRO"):/opt/kiro-cli:ro"
    -e PLANT_CHECKOUT=/work/konductor -e PLANT_CS=/work/plant-counted-set -e PLANT_NORMAL=/work/normal -e PLANT_R=$R_IN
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
    echo "$DOCKER build --build-arg UID=$UID_ -t $IMAGE $HERE"
    echo "$DOCKER ${RUN_ARGS[*]}"
    echo "$DOCKER exec -it $NAME /opt/kiro-cli/$(basename "$KIRO") login"
    echo "$DOCKER exec $NAME bash -lc '$CHECK'"
    ;;
  build) "$DOCKER" build --build-arg "UID=$UID_" -t "$IMAGE" "$HERE" ;;
  start) inputs_ok; run_args; "$DOCKER" "${RUN_ARGS[@]}" ;;
  login) "$DOCKER" exec -it "$NAME" bash -lc '"$PLANT_KBIN" login' ;;
  check) "$DOCKER" exec "$NAME" bash -lc "$CHECK" ;;
  wave)
    [ $# -ge 1 ] && [[ "$1" =~ ^[1-4]$ ]] || stop "wave needs N from 1 to 4 (wave 0 ran on the dev box)"
    "$DOCKER" exec -it "$NAME" bash /work/konductor/bench/scripts/plant-wave.sh "$@" ;;
  shell) "$DOCKER" exec -it "$NAME" bash ;;
  stop) "$DOCKER" rm -f "$NAME" ;;
  renew) [ $# = 0 ] || [ "$1" = --plan ] || { usage >&2; exit 64; }; renew "${1:-}" ;;
  *) usage >&2; exit 64 ;;
esac
