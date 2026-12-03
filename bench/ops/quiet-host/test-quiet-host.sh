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
# the release id a cut is signed with is the wave dir's own name (QH_R), not the r1 mount point inside (D-319)
case "$run" in *'PLANT_RID=r '*) ;; *) fail "start does not pass PLANT_RID from the wave dir's name: $run" ;; esac
: > "$T/docker.log"
QH_RID=plant-counted-r2 qh start >/dev/null
grep -q 'PLANT_RID=plant-counted-r2 ' "$T/docker.log" || fail "start does not pass QH_RID as PLANT_RID: $(cat "$T/docker.log")"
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

# 6. the image carries shellcheck, ripgrep and pytest with pytest-timeout (D-50, D-157, D-322, D-39), each download
# checked: the two release binaries by a pinned sha256 (sha256sum -c), the Python wheels by pip --require-hashes from a
# file where every line has a hash, so a changed or swapped download fails the build
D="$HERE/Dockerfile" REQ="$HERE/pytest-requirements.txt"
for tool in SHELLCHECK RG; do
  grep -Eq "^ARG ${tool}_SHA256=[0-9a-f]{64}$" "$D" || fail "the Dockerfile pins no ${tool}_SHA256"
  grep -q "\${${tool}_SHA256}  " "$D" || fail "the Dockerfile does not check the ${tool} download with sha256sum -c"
done
grep -q 'sha256sum -c' "$D" || fail "the Dockerfile has no sha256sum -c"
grep -q 'shellcheck --version' "$D" || fail "the build does not run shellcheck --version"
grep -q 'rg --version' "$D" || fail "the build does not run rg --version"
grep -q 'pip install --no-cache-dir --require-hashes --only-binary :all: -r /tmp/pytest-requirements.txt' "$D" \
  || fail "pytest is not installed with --require-hashes from pytest-requirements.txt"
grep -q 'import pytest, pytest_timeout' "$D" || fail "the build does not import pytest and pytest_timeout"
[ -f "$REQ" ] || fail "no pytest-requirements.txt"
for pkg in pytest pytest-timeout pluggy iniconfig packaging pygments; do
  grep -Eq "^${pkg}==[0-9.]+ --hash=sha256:[0-9a-f]{64}$" "$REQ" || fail "pytest-requirements.txt has no hashed pin for $pkg"
done
[ "$(grep -cv -e '^#' -e '^$' "$REQ")" = 6 ] || fail "pytest-requirements.txt holds lines other than the six hashed pins"
echo "case 6 ok: shellcheck, ripgrep and pytest are pinned by sha256"

# 7. renew (2026-12-03: the host checkout the container mounts was removed, so /work/konductor went empty and wave 1
# stopped): it reads the running container's mounts for any QH_* not set, refuses while a wave or bench run runs inside or
# while the host checkout has no plant-wave.sh, prints every step; --plan runs nothing more; then rm, run, login, check.
mkdir -p "$T/co/bench/scripts"; touch "$T/co/bench/scripts/plant-wave.sh"
cat > "$T/docker2" <<S
#!/bin/sh
printf '%s\n' "\$*" >> "$T/docker2.log"
case "\$*" in
  *"container inspect"*Mounts*) printf '%s\n' "/work/konductor=$T/co" "/work/plant-counted-set=$T/cs" "/work/normal=$T/normal" "/var/tmp/plant-counted-r1=$T/r" "/opt/kiro-cli=$T/kiro" ;;
  *"container inspect"*Running*) echo true ;;
  *"container inspect"*Env*) echo "PLANT_KBIN=/opt/kiro-cli/kiro-cli" ;;
  *"exec konductor-quiet bash -c for p in /proc/"*) echo "sleep infinity"; [ -n "\${BUSY:-}" ] && echo "node /work/konductor/bench/runner/bench.js plant-run" ;;
  *"plant-host-check"*) echo "counted plant run here: YES" ;;
esac
exit 0
S
chmod +x "$T/docker2"
rn() { env -u QH_CHECKOUT -u QH_CS -u QH_NORMAL -u QH_R -u QH_KIRO QH_DOCKER="$T/docker2" bash "$HERE/quiet-host.sh" renew "$@"; }
: > "$T/docker2.log"
rn --plan > "$T/renew.txt" 2>&1 || fail "renew --plan: $(cat "$T/renew.txt")"
for want in "checkout: $T/co (mounted at /work/konductor; bench/scripts/plant-wave.sh: present)" 'nothing runs inside: ok' \
  '1. remove the container konductor-quiet' '2. start it again with the same five mounts' '3. kiro-cli login inside' '4. the quiet-host check, which must end YES'; do
  grep -qF -- "$want" "$T/renew.txt" || fail "renew --plan lacks '$want': $(cat "$T/renew.txt")"
done
grep -q '^rm \|^run \|login' "$T/docker2.log" && fail "renew --plan removed, started or logged in: $(cat "$T/docker2.log")"
BUSY=1 rn --plan > "$T/renew.txt" 2>&1 && fail "renew must refuse while a bench run runs inside"
grep -q 'runs inside the container' "$T/renew.txt" || fail "busy refusal: $(cat "$T/renew.txt")"
rm "$T/co/bench/scripts/plant-wave.sh"
rn --plan > "$T/renew.txt" 2>&1 && fail "renew must refuse a checkout without plant-wave.sh"
grep -q 'has no bench/scripts/plant-wave.sh' "$T/renew.txt" || fail "missing-checkout refusal: $(cat "$T/renew.txt")"
touch "$T/co/bench/scripts/plant-wave.sh"
: > "$T/docker2.log"
rn > "$T/renew.txt" 2>&1 || fail "renew: $(cat "$T/renew.txt")"
[ "$(grep -o '^rm -f konductor-quiet\|^run -d --name konductor-quiet\|^exec -it konductor-quiet bash -lc\|^exec konductor-quiet bash -lc' "$T/docker2.log" | paste -sd'|' -)" = 'rm -f konductor-quiet|run -d --name konductor-quiet|exec -it konductor-quiet bash -lc|exec konductor-quiet bash -lc' ] \
  || fail "renew order (rm, run, login, check): $(cat "$T/docker2.log")"
grep -q "^run .*$T/co:/work/konductor .*$T/r:/work/plant-counted-r1" "$T/docker2.log" || fail "renew run lacks the mounts read from the old container: $(cat "$T/docker2.log")"
echo "case 7 ok: renew"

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

# 9. resource caps (Fable, 2026-12-03): the container has no systemd-run, so the runner's scope caps (walls.js MemoryMax=4G,
# TasksMax=1024, CPUQuota=200%) never apply; start and renew give docker the same three, and walls.js still holds those values
WALLS="$HERE/../../runner/lib/plant/walls.js"
for p in MemoryMax=4G TasksMax=1024 CPUQuota=200%; do grep -q "'$p'" "$WALLS" || fail "walls.js no longer holds $p: change the docker caps with it"; done
: > "$T/docker.log"; qh start >/dev/null
grep -q '^run .* --memory 4g --pids-limit 1024 --cpus 2 ' "$T/docker.log" || fail "start lacks the three caps: $(cat "$T/docker.log")"
grep -q '^run .* --memory 4g --pids-limit 1024 --cpus 2 ' "$T/docker2.log" || fail "renew lacks the three caps: $(cat "$T/docker2.log")"
rn --plan > "$T/renew.txt" 2>&1 && grep -q -- '--memory 4g --pids-limit 1024 --cpus 2 .*/work/plant-counted-r1' "$T/renew.txt" || fail "renew --plan does not show the caps and the mount: $(cat "$T/renew.txt")"
echo "case 9 ok: docker caps the container as the runner's scope would"
echo "all quiet-host cases passed"
