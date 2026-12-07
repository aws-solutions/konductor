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

# 10. build (D-386): the two harness binaries are checked against the Dockerfile's pins, staged with the Dockerfile in a
# temp build context (not the repo folder), built from there, and the context is removed after; the Dockerfile checks them
# again with sha256sum -c and installs them where plant-wave.sh looks
mkdir -p "$T/hb"; printf 'claude-stub\n' > "$T/hb/claude"; printf 'opencode-stub\n' > "$T/hb/opencode"
csha=$(sha256sum "$T/hb/claude" | cut -d' ' -f1); osha=$(sha256sum "$T/hb/opencode" | cut -d' ' -f1)
cat > "$T/docker3" <<S
#!/bin/sh
printf '%s\n' "\$*" >> "$T/docker3.log"
for a in "\$@"; do ctx=\$a; done
[ "\$1" = build ] && ls "\$ctx" "\$ctx/harness" >> "$T/docker3.log"
exit 0
S
chmod +x "$T/docker3"
bq() { QH_DOCKER="$T/docker3" QH_CLAUDE="$T/hb/claude" QH_OPENCODE="$T/hb/opencode" bash "$HERE/quiet-host.sh" build; }
: > "$T/docker3.log"
bq 2> "$T/err" && fail "build must stop on binaries that are not the Dockerfile's pins"
grep -q 'is not the pinned CLAUDE build' "$T/err" || fail "build pin refusal: $(cat "$T/err")"
[ ! -s "$T/docker3.log" ] || fail "build ran docker before the pin check passed"
QH_CLAUDE_SHA=$csha QH_OPENCODE_SHA=$osha bq > /dev/null 2>&1 || fail "build with pinned stubs: $(cat "$T/docker3.log")"
grep -q "^build --build-arg UID=[0-9]* -t konductor-quiet-host:1 ${TMPDIR:-/tmp}/qh-build\." "$T/docker3.log" || fail "build context is not a temp copy: $(cat "$T/docker3.log")"
for f in Dockerfile pytest-requirements.txt claude opencode; do grep -qx "$f" "$T/docker3.log" || fail "the build context lacks $f: $(cat "$T/docker3.log")"; done
ctx=$(sed -n 's/^build .* //p' "$T/docker3.log" | head -1)
[ ! -e "$ctx" ] || fail "the build context $ctx was not removed"
for p in CLAUDE OPENCODE; do
  grep -Eq "^ARG ${p}_SHA256=[0-9a-f]{64}$" "$D" || fail "the Dockerfile pins no ${p}_SHA256"
  grep -q "\${${p}_SHA256}  /harness/" "$D" || fail "the Dockerfile does not check harness/${p,,} with sha256sum -c"
done
grep -q 'install -D -m 0755 /harness/claude "/opt/claude-code/${CLAUDE_VERSION}/claude"' "$D" || fail "the Dockerfile does not install claude under /opt/claude-code/<version>"
grep -q 'install -D -m 0755 /harness/opencode "/opt/opencode/${OPENCODE_VERSION}/opencode"' "$D" || fail "the Dockerfile does not install opencode under /opt/opencode/<version>"
grep -Eiq 'AWS_(ACCESS|SECRET)|aws_access_key' "$D" && fail "the Dockerfile names an AWS key"
echo "case 10 ok: build stages the pinned harness binaries in a temp context"

# 11. a paid --harness wave (D-386) goes through the Bedrock gateway: the agent gets no AWS key. The gateway starts inside the container (the stub runs
# the real one from this checkout); the keys (QH_BEDROCK_ROLE for one hour under an InvokeModel-only session policy) reach it on stdin through a fifo, never
# an env file, an argument or a mounted file. The wave exec gets the gateway's address and token only. --plan and --prepare-only start nothing; no role, no
# --budget-usd or a long-lived key stops before the wave; the gateway and the key dir are gone afterwards; no value is printed
mkdir -p "$T/co/bench/runner/lib"; ln -s "$HERE/../../runner/lib/bedrock-gateway" "$T/co/bench/runner/lib/bedrock-gateway"
cat > "$T/aws" <<S
#!/bin/sh
printf '%s\n' "\$*" >> "$T/aws.log"
printf '{"Credentials":{"AccessKeyId":"%s","SecretAccessKey":"sekret-test-value","SessionToken":"tok-test-value","Expiration":"2099-12-06T12:00:00Z"}}\n' "\${KEY_ID:-ASIATESTTESTTEST}"
S
cat > "$T/docker4" <<S
#!/bin/sh
printf '%s\n' "\$*" >> "$T/docker4.log"
case "\$*" in
  *"cli.js serve"*)
    rest=\$(printf '%s' "\$*" | sed 's#.*cli.js serve ##; s#/work/konductor#$T/co#g')
    set -- \$rest
    exec node "$T/co/bench/runner/lib/bedrock-gateway/cli.js" serve "\$@" ;;
  *plant-wave.sh*)
    for a in "\$@"; do case "\$a" in BENCH_GATEWAY_URL=*) u=\${a#BENCH_GATEWAY_URL=} ;; esac; done
    [ -z "\${u:-}" ] || { curl -s -o /dev/null -w '%{http_code}\n' -X POST "\$u/x" >> "$T/docker4.live"; printf '%s\n' "\$u" >> "$T/docker4.url"; } ;;
esac
exit 0
S
chmod +x "$T/aws" "$T/docker4"
hw() { QH_DOCKER="$T/docker4" QH_AWS="$T/aws" bash "$HERE/quiet-host.sh" wave "$@"; }
shm_dirs() { find /dev/shm -maxdepth 1 -name 'qh-keys.*' 2> /dev/null | wc -l; }
SHM0=$(shm_dirs)
: > "$T/docker4.log"; : > "$T/aws.log"; : > "$T/docker4.live"; : > "$T/docker4.url"
QH_BEDROCK_ROLE=arn:aws:iam::123456789012:role/bench-bedrock hw 1 --harness cc --plan > /dev/null
QH_BEDROCK_ROLE=arn:aws:iam::123456789012:role/bench-bedrock hw 1 --harness oc --prepare-only > /dev/null
[ ! -s "$T/aws.log" ] || fail "--plan or --prepare-only minted keys: $(cat "$T/aws.log")"
grep -q 'cli.js serve' "$T/docker4.log" && fail "--plan or --prepare-only started the gateway"
hw 1 --harness cc --budget-usd 4.2 --cc-auth bedrock-role > "$T/out" 2>&1 && fail "a paid harness wave without QH_BEDROCK_ROLE must stop"
grep -q 'needs QH_BEDROCK_ROLE' "$T/out" || fail "no-role refusal: $(cat "$T/out")"
QH_BEDROCK_ROLE=arn:aws:iam::123456789012:role/bench-bedrock hw 1 --harness cc --cc-auth bedrock-role > "$T/out" 2>&1 && fail "a paid wave without --budget-usd must stop"
grep -q 'needs --budget-usd' "$T/out" || fail "no-cap refusal: $(cat "$T/out")"
: > "$T/docker4.log"
KEY_ID=AKIATESTTESTTEST QH_BEDROCK_ROLE=arn:aws:iam::123456789012:role/bench-bedrock hw 1 --harness cc --budget-usd 4.2 --cc-auth bedrock-role > "$T/out" 2>&1 && fail "a long-lived key must stop"
grep -q 'gave no temporary key set' "$T/out" || fail "long-lived refusal: $(cat "$T/out")"
grep -q 'plant-wave.sh' "$T/docker4.log" && fail "the wave started after a long-lived key"
: > "$T/aws.log"; : > "$T/docker4.log"
QH_AWS_PROFILE=owner QH_BEDROCK_ROLE=arn:aws:iam::123456789012:role/bench-bedrock hw 1 --cc-auth bedrock-role --harness oc --budget-usd 3.4 > "$T/out" 2>&1 || fail "paid harness wave: $(cat "$T/out")"
grep -q 'sts assume-role --role-arn arn:aws:iam::123456789012:role/bench-bedrock .*--duration-seconds 3600 --policy .*--output json --profile owner' "$T/aws.log" || fail "assume-role args: $(cat "$T/aws.log")"
pol=$(sed -n 's/.*--policy \({.*}\) --output.*/\1/p' "$T/aws.log")
[ "$(printf '%s' "$pol" | node -e 'let s="";process.stdin.on("data",(d)=>{s+=d;}).on("end",()=>{const p=JSON.parse(s);process.stdout.write([...new Set(p.Statement.flatMap((x)=>[x.Effect,...x.Action]))].sort().join(","));});')" = 'Allow,bedrock:InvokeModel,bedrock:InvokeModelWithResponseStream' ] \
  || fail "the session policy allows more than Bedrock InvokeModel: $pol"
grep -q '^exec -i konductor-quiet node /work/konductor/bench/runner/lib/bedrock-gateway/cli.js serve --prices /work/konductor/bench/runner/lib/bedrock-gateway/prices.json --cap-usd 3.4 ' "$T/docker4.log" || fail "gateway start: $(cat "$T/docker4.log")"
grep -Eq '^exec -it -e BENCH_GATEWAY_URL=http://127\.0\.0\.1:[0-9]+ -e BENCH_GATEWAY_TOKEN=[0-9a-f]{48} konductor-quiet bash /work/konductor/bench/scripts/plant-wave.sh 1 --harness oc --budget-usd 3.4$' "$T/docker4.log" || fail "wave exec: $(cat "$T/docker4.log")"
grep -q -- '--env-file' "$T/docker4.log" && fail "keys went through an env file"
grep -q 'ASIA\|sekret-test-value\|tok-test-value\|AWS_' "$T/docker4.log" "$T/out" && fail "a key or an AWS variable reached docker or the output: $(cat "$T/docker4.log")"
[ "$(cat "$T/docker4.live")" = 401 ] || fail "the gateway must be up (401 without a token) while the wave runs: $(cat "$T/docker4.live")"
[ "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$(cat "$T/docker4.url")/x")" = 000 ] || fail "the gateway still answers after the script ended"
[ "$(shm_dirs)" = "$SHM0" ] || fail "a key dir was left in /dev/shm"
grep -q 'Bedrock gateway: http://127.0.0.1:' "$T/out" && grep -q 'cap USD 3.4' "$T/out" || fail "no gateway line: $(cat "$T/out")"
echo "case 11 ok: a paid harness wave runs through the gateway; the agent gets no key"

# 12. --cc-auth enterprise (the default): the gateway's keys come from the Claude Code auth helper (QH_CC_AUTH_CMD stands in), no role and no aws call;
#     --cc-auth is not passed on to plant-wave.sh; a long-lived key or a failing helper stops before the wave; no value is printed or left behind
cat > "$T/ccauth" <<S
#!/bin/sh
echo called >> "$T/ccauth.log"
[ -z "\$FAKE_AUTH_FAIL" ] || exit 1
printf '{"Credentials":{"Version":1,"AccessKeyId":"%s","SecretAccessKey":"ent-secret-value","SessionToken":"ent-token-value","Expiration":"2099-12-06T12:00:00Z"}}' "\${KEY_ID:-ASIAENTENTENT}"
S
chmod +x "$T/ccauth"
he() { QH_DOCKER="$T/docker4" QH_AWS="$T/aws" QH_CC_AUTH_CMD="$T/ccauth" bash "$HERE/quiet-host.sh" wave "$@"; }
: > "$T/docker4.log"; : > "$T/aws.log"; : > "$T/ccauth.log"; : > "$T/docker4.live"; : > "$T/docker4.url"
he 1 --harness cc --plan > /dev/null
[ ! -s "$T/ccauth.log" ] || fail "--plan called the auth helper"
: > "$T/docker4.log"
he 1 --harness cc --cc-auth nope > "$T/out" 2>&1 && fail "an unknown --cc-auth must stop"
KEY_ID=AKIATESTTESTTEST he 1 --harness cc --budget-usd 4.2 > "$T/out" 2>&1 && fail "a long-lived enterprise key must stop"
FAKE_AUTH_FAIL=1 he 1 --harness cc --budget-usd 4.2 > "$T/out" 2>&1 && fail "a failing auth helper must stop"
grep -q 'the Bedrock gateway did not get keys' "$T/out" || fail "helper refusal: $(cat "$T/out")"
grep -q 'plant-wave.sh' "$T/docker4.log" && fail "the wave started after an auth failure"
he 1 --harness cc --budget-usd 4.2 > "$T/out" 2>&1 || fail "enterprise wave: $(cat "$T/out")"
[ ! -s "$T/aws.log" ] || fail "enterprise auth called aws: $(cat "$T/aws.log")"
grep -Eq '^exec -it -e BENCH_GATEWAY_URL=http://127\.0\.0\.1:[0-9]+ -e BENCH_GATEWAY_TOKEN=[0-9a-f]{48} konductor-quiet bash /work/konductor/bench/scripts/plant-wave.sh 1 --harness cc --budget-usd 4.2$' "$T/docker4.log" || fail "enterprise exec: $(cat "$T/docker4.log")"
grep -q 'ASIA\|ent-secret-value\|ent-token-value\|--env-file' "$T/docker4.log" "$T/out" && fail "a key reached docker or the output"
[ "$(cat "$T/docker4.live")" = 401 ] || fail "enterprise gateway not up during the wave: $(cat "$T/docker4.live")"
[ "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$(cat "$T/docker4.url")/x")" = 000 ] || fail "the enterprise gateway still answers after the script"
[ "$(shm_dirs)" = "$SHM0" ] || fail "a key dir was left in /dev/shm"
grep -q 'enterprise keys, the helper' "$T/out" || fail "no enterprise gateway line: $(cat "$T/out")"
echo "case 12 ok: a paid harness wave takes the gateway's keys from the auth helper, no role"
# 13. ctx: one command (a bench call of run-ctx-test.sh, D-413) runs in its own throwaway container from the same image and the same container flags: only
#     the mounts it names (no host HOME), the gateway beside it with the keys by stdin, the command with the gateway's address and token and no key, the
#     container and the gateway gone after; the spend the gateway counted is printed; the command's exit status is the script's
CLAUDE_PIN=$(sed -n 's/^ARG CLAUDE_SHA256=//p' "$HERE/Dockerfile")
cat > "$T/docker5" <<S
#!/bin/sh
printf '%s\n' "\$*" >> "$T/docker5.log"
case "\$*" in
  "image inspect "*) [ -z "\$FAKE_NO_IMAGE" ] || exit 1 ;;
  *"cli.js serve"*)
    rest=\$(printf '%s' "\$*" | sed 's#.*cli.js serve ##; s#/work/co-r#$T/co#g')
    set -- \$rest
    exec node "$T/co/bench/runner/lib/bedrock-gateway/cli.js" serve "\$@" ;;
  *sha256sum*) echo "\${FAKE_CLAUDE_SHA:-$CLAUDE_PIN}  /opt/claude-code/x/claude" ;;
  *"cat /tmp/gw-spend.json"*) echo '{"spentUsd":0.5}' ;;
  *BENCH_GATEWAY_URL=*)
    for a in "\$@"; do case "\$a" in BENCH_GATEWAY_URL=*) u=\${a#BENCH_GATEWAY_URL=} ;; esac; done
    curl -s -o /dev/null -w '%{http_code}\n' -X POST "\$u/x" >> "$T/docker5.live"; printf '%s\n' "\$u" >> "$T/docker5.url"
    exit \${FAKE_RC:-0} ;;
esac
exit 0
S
chmod +x "$T/docker5"
mkdir -p "$T/ctxdir" "$T/co/bench/runner/lib/bedrock-gateway"
[ -f "$T/co/bench/runner/lib/bedrock-gateway/cli.js" ] || { cp "$HERE/../../runner/lib/bedrock-gateway/"*.js "$HERE/../../runner/lib/bedrock-gateway/prices.json" "$T/co/bench/runner/lib/bedrock-gateway/"; }
hc() { QH_DOCKER="$T/docker5" QH_CC_AUTH_CMD="$T/ccauth" bash "$HERE/quiet-host.sh" ctx "$@"; }
CTXA=(--budget-usd 2.5 --gateway-lib /work/co-r/bench/runner/lib/bedrock-gateway --mount "$T/co:/work/co-r:ro" --mount "$T/ctxdir:/work/ctx-test")
: > "$T/docker5.log"; : > "$T/docker5.live"; : > "$T/docker5.url"; : > "$T/ccauth.log"
hc "${CTXA[@]}" 2>/dev/null && fail "ctx without a command must stop"
hc --gateway-lib /work/co-r/bench/runner/lib/bedrock-gateway --mount "$T/ctxdir:/work/ctx-test" -- true 2>"$T/err" && fail "ctx without --budget-usd must stop"
grep -q 'needs --budget-usd' "$T/err" || fail "ctx no-cap refusal: $(cat "$T/err")"
hc --budget-usd 2.5 --gateway-lib /work/co-r/bench/runner/lib/bedrock-gateway --mount "$T/ctxdir:/tmp/ctx" -- true 2>"$T/err" && fail "a read-write mount below /tmp must stop (SR-12)"
hc --budget-usd 2.5 --gateway-lib /work/co-r/bench/runner/lib/bedrock-gateway --mount "$HOME:/work/home" -- true 2>"$T/err" && fail "a mount of the host HOME must stop"
grep -q 'host HOME' "$T/err" || fail "HOME refusal: $(cat "$T/err")"
hc --budget-usd 2.5 --gateway-lib /work/co-r/bench/runner/lib/bedrock-gateway --mount "/no/such/dir:/work/x" -- true 2>"$T/err" && fail "a missing mount source must stop"
FAKE_NO_IMAGE=1 hc "${CTXA[@]}" -- true 2>"$T/err" && fail "no image must stop"
grep -q 'build' "$T/err" || fail "no-image refusal should name build: $(cat "$T/err")"
FAKE_CLAUDE_SHA=0000 hc "${CTXA[@]}" -- true 2>"$T/err" && fail "a claude that is not the pinned build must stop"
grep -q 'not the pinned claude' "$T/err" || fail "pin refusal: $(cat "$T/err")"
grep -q '^rm -f konductor-quiet-ctx' "$T/docker5.log" || fail "a refused ctx must remove its container"
[ ! -s "$T/docker5.live" ] || fail "the command ran after a refusal"
: > "$T/docker5.log"
hc "${CTXA[@]}" -- node /work/co-r/bench/runner/bench.js run --claude-bin /opt/claude-code/x/claude > "$T/out" 2>&1 || fail "ctx run: $(cat "$T/out")"
run=$(grep '^run ' "$T/docker5.log")
for bad in ' -p ' '--publish' '--network host' '--privileged' '--env-file' "$HOME" 'AWS_'; do case "$run" in *"$bad"*) fail "ctx container passes $bad: $run" ;; esac; done
for want in '--name konductor-quiet-ctx' '--security-opt no-new-privileges' '--memory 4g' "$T/co:/work/co-r:ro" "$T/ctxdir:/work/ctx-test" 'konductor-quiet-host:1'; do case "$run" in *"$want"*) ;; *) fail "ctx container lacks $want: $run" ;; esac; done
[ "$(printf '%s\n' "$run" | grep -o -- ' -v ' | wc -l)" = 2 ] || fail "ctx container has more mounts than the two named: $run"
grep -q '^exec -i konductor-quiet-ctx node /work/co-r/bench/runner/lib/bedrock-gateway/cli.js serve --prices /work/co-r/bench/runner/lib/bedrock-gateway/prices.json --cap-usd 2.5 ' "$T/docker5.log" || fail "ctx gateway: $(cat "$T/docker5.log")"
grep -Eq '^exec -e BENCH_GATEWAY_URL=http://127\.0\.0\.1:[0-9]+ -e BENCH_GATEWAY_TOKEN=[0-9a-f]{48} konductor-quiet-ctx node /work/co-r/bench/runner/bench.js run --claude-bin /opt/claude-code/x/claude$' "$T/docker5.log" || fail "ctx exec: $(cat "$T/docker5.log")"
[ "$(cat "$T/docker5.live")" = 401 ] || fail "the gateway must be up while the command runs: $(cat "$T/docker5.live")"
[ "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$(cat "$T/docker5.url")/x")" = 000 ] || fail "the gateway still answers after ctx"
tail -n 1 "$T/docker5.log" | grep -q '^rm -f konductor-quiet-ctx' || fail "the container must be removed last: $(tail -n 2 "$T/docker5.log")"
grep -q 'gateway spend: USD 0.5' "$T/out" || fail "ctx should print the gateway's spend: $(cat "$T/out")"
grep -q 'ASIA\|ent-secret-value\|ent-token-value' "$T/docker5.log" "$T/out" && fail "a key reached docker or the output"
[ "$(shm_dirs)" = "$SHM0" ] || fail "a key dir was left in /dev/shm"
rc=0; FAKE_RC=7 hc "${CTXA[@]}" -- true > "$T/out" 2>&1 || rc=$?; [ "$rc" = 7 ] || fail "ctx must exit with the command's status"
qh print > "$T/print.out" 2>&1 || true
grep -q "claude-code/$(sed -n 's/^ARG CLAUDE_VERSION=//p' "$HERE/Dockerfile")/claude" "$T/print.out" || fail "print should name the Dockerfile's claude version as the default QH_CLAUDE: $(cat "$T/print.out")"
[ "$(bash "$HERE/quiet-host.sh" claude-path)" = "/opt/claude-code/$(sed -n 's/^ARG CLAUDE_VERSION=//p' "$HERE/Dockerfile")/claude" ] || fail "claude-path"
echo "case 13 ok: ctx runs one command in a throwaway container with the gateway beside it, no host HOME, no key"
echo "all quiet-host cases passed"
