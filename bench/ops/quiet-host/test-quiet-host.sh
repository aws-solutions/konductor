#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
#
# test-quiet-host.sh -- free test of quiet-host.sh with a stub docker (QH_DOCKER) that records its arguments. No
# container starts, no image builds, no network. Checks the refusals, that `start` publishes no port, uses no host
# network and no privileged mode, gives the two sandbox security options and the five mounts, and that `check` and
# `wave N` run the right commands inside.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
T=$(mktemp -d "${TMPDIR:-/tmp}/qh-test.XXXXXX")
trap 'rm -rf -- "$T"' EXIT
fail() { echo "FAIL: $*" >&2; exit 1; }

mkdir -p "$T/co/bench/runner" "$T/cs/release/tasks" "$T/normal" "$T/r/release" "$T/kiro"
touch "$T/co/bench/runner/bench.js" "$T/normal/plant-n1-target-speed.v01.json" "$T/r/release.sha256"
printf '#!/bin/sh\necho kiro-cli 3.5.0\n' > "$T/kiro/kiro-cli"; chmod +x "$T/kiro/kiro-cli"
printf '#!/bin/sh\nprintf "%%s\\n" "$*" >> "%s"\n' "$T/docker.log" > "$T/docker"; chmod +x "$T/docker"
# The release pins the kiro-cli build by sha256 (manifest versions.kiroCli.sha256); the stub kiro-cli is that build.
kiro_sha=$(sha256sum "$T/kiro/kiro-cli" | cut -d' ' -f1)
printf '{"versions":{"kiroCli":{"version":"kiro-cli 3.5.0","sha256":"%s"}}}\n' "$kiro_sha" > "$T/r/release/manifest.json"
export QH_DOCKER="$T/docker" QH_CHECKOUT="$T/co" QH_CS="$T/cs" QH_NORMAL="$T/normal" QH_R="$T/r" QH_KIRO="$T/kiro/kiro-cli"
qh() { bash "$HERE/quiet-host.sh" "$@"; }

# 1. usage and refusals stop before docker runs
qh 2>/dev/null && fail "no subcommand should exit non-zero"
QH_CS=/no/such qh start 2>"$T/err" && fail "a missing counted set should stop"
grep -q 'QH_CS' "$T/err" || fail "the stop should name QH_CS"
QH_KIRO="$T/kiro" qh start 2>"$T/err" && fail "a kiro-cli that is not a file should stop"
# a kiro-cli that is not the pinned build stops start and print before any docker command (the pin drifted once: D-305)
printf '#!/bin/sh\necho kiro-cli 3.7.1\n' > "$T/kiro/other"; chmod +x "$T/kiro/other"
QH_KIRO="$T/kiro/other" qh start 2>"$T/err" && fail "a kiro-cli that is not the pinned build should stop start"
grep -q 'not the pinned kiro-cli' "$T/err" || fail "the stop should say the build is not the pinned one: $(cat "$T/err")"
QH_KIRO="$T/kiro/other" qh print 2>/dev/null && fail "print should stop on a wrong kiro-cli too"
printf '{"versions":{}}\n' > "$T/r/release/manifest.json"
qh start 2>"$T/err" && fail "a release with no kiroCli pin should stop start"
grep -q 'pins no kiro-cli' "$T/err" || fail "the stop should say the release pins no kiro-cli: $(cat "$T/err")"
printf '{"versions":{"kiroCli":{"sha256":"%s"}}}\n' "$kiro_sha" > "$T/r/release/manifest.json"
[ ! -e "$T/docker.log" ] || fail "docker ran before the refusals passed"
echo "case 1 ok: refusals"

# 2. start: no published port, no host network, not privileged, the sandbox options, the mounts
qh start >/dev/null
run=$(grep '^run ' "$T/docker.log")
for bad in ' -p ' '--publish' '--network host' '--net=host' '--network=host' '--privileged' '--pid host' '--ipc host'; do
  case "$run" in *"$bad"*) fail "start passes $bad: $run" ;; esac
done
for want in '--security-opt seccomp=unconfined' '--security-opt systempaths=unconfined' '--security-opt no-new-privileges' \
  "$T/co:/work/konductor" "$T/cs:/work/plant-counted-set:ro" "$T/normal:/work/normal:ro" "$T/r:/work/plant-counted-r1" \
  "$T/kiro:/opt/kiro-cli:ro" 'PLANT_KBIN=/opt/kiro-cli/kiro-cli' 'PLANT_VENV=/opt/venv/bin/python' 'PATH=/opt/kiro-cli:' '--name konductor-quiet'; do
  case "$run" in *"$want"*) ;; *) fail "start lacks $want: $run" ;; esac
done
# SR-12 (2026-12-03 17:15: wave 1 refused): no read-write mount lies below /tmp, /var/tmp, /dev/shm or a home, where the
# sandbox's read-only remount does not reach a submount
for m in $(printf '%s\n' "$run" | grep -o -- '-v [^ ]*' | cut -d' ' -f2); do
  case "$m" in *:ro) continue ;; esac
  case "${m#*:}" in /tmp/* | /var/tmp/* | /dev/shm/* | /home/* | /root/*) fail "start mounts $m read-write below a sandbox root (SR-12)" ;; esac
done
echo "case 2 ok: start is unpublished, unprivileged, own network"

# 3. check runs the sandbox probe and plant-host-check inside; wave N runs plant-wave.sh N inside
: > "$T/docker.log"
qh check >/dev/null
grep -q 'exec konductor-quiet bash -lc .*unshare -Urm true.*requireNoWritableSubmounts.*submounts-ok.*plant-host-check .*--out /work/plant-counted-r1' "$T/docker.log" || fail "check: $(cat "$T/docker.log")"
: > "$T/docker.log"
qh wave 2 >/dev/null
grep -q 'exec -it konductor-quiet bash /work/konductor/bench/scripts/plant-wave.sh 2' "$T/docker.log" || fail "wave: $(cat "$T/docker.log")"
qh wave 9 2>/dev/null && fail "wave 9 should be refused"
echo "case 3 ok: check and wave"

# 4. print shows the commands and runs nothing
: > "$T/docker.log"
qh print > "$T/print.txt"
grep -q 'docker run' "$T/print.txt" || fail "print shows no docker run line"
[ ! -s "$T/docker.log" ] || fail "print ran docker"
echo "case 4 ok: print"

# 5. the image user is made with useradd -l: the owner's uid is large (10361404 on the dev host), and without -l useradd
# writes a sparse lastlog of uid x 292 bytes (about 3 GB), which docker stores in full in the image layer
grep -Eq '^RUN useradd (-l|--no-log-init) ' "$HERE/Dockerfile" || fail "the Dockerfile useradd lacks -l: $(grep useradd "$HERE/Dockerfile")"
echo "case 5 ok: no lastlog in the image"
# 8. the check's SR-12 step is the runner's own (walls.js requireNoWritableSubmounts): with a stub findmnt it fails on the old
# layout (the wave dir read-write at /var/tmp/plant-counted-r1, below /var/tmp) and passes on the new one (/work/plant-counted-r1)
BENCH=$(cd "$HERE/../.." && pwd)
SNIP=$(sed -n 's/^SR12=//p' "$HERE/quiet-host.sh"); eval "SNIP=$SNIP"
[ -n "$SNIP" ] || fail "quiet-host.sh has no SR12= step"
mkdir -p "$T/fm"
sr12() { printf '#!/bin/sh\nprintf "%%s\\n" "/ rw,relatime" "/work/konductor rw,noatime" %s\n' "$1" > "$T/fm/findmnt"; chmod +x "$T/fm/findmnt"
  PATH="$T/fm:$PATH" bash -c "${SNIP//\/work\/konductor\/bench/$BENCH}"; }
sr12 '"/var/tmp/plant-counted-r1 rw,noatime"' > "$T/sr12.txt" 2>&1 && fail "the SR-12 step passed a writable mount below /var/tmp"
grep -q 'writable submounts stay writable inside the sandbox: /var/tmp/plant-counted-r1' "$T/sr12.txt" || fail "SR-12 refusal text: $(cat "$T/sr12.txt")"
sr12 '"/work/plant-counted-r1 rw,noatime"' > "$T/sr12.txt" 2>&1 || fail "the SR-12 step refused the new layout: $(cat "$T/sr12.txt")"
grep -qx 'submounts-ok' "$T/sr12.txt" || fail "SR-12 pass line: $(cat "$T/sr12.txt")"
echo "case 8 ok: the check refuses a writable submount below a sandbox root (SR-12)"
echo "all quiet-host cases passed"
