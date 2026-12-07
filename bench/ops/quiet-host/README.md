# The quiet host for a counted plant run

A counted plant run needs a host where `bench plant-host-check` says `counted plant run here: YES` (D-95). The dev host
fails three gates: the sandbox (`unshare`) is refused in the agent's shell, 40 local services listen, and `/var/tmp`
sits on the same disk as home. This folder gives two ways to get such a host. Both are for the owner's own terminal.
No agent starts a container or a cloud machine.

## A. A container on the dev host (recommended)

| Need | How the container meets it |
| --- | --- |
| no listeners | its own network namespace (docker's default bridge); nothing runs in it but the wave |
| the sandbox | `--security-opt seccomp=unconfined` and `systempaths=unconfined`, so `unshare` can make its namespaces and a fresh `/proc` |
| an out dir on its own filesystem | the wave dir (`QH_R`, now `/var/tmp/plant-counted-r2`) is bind-mounted at `/work/plant-counted-r1`; home and `/tmp` are on the container's own layer, a different device. Not below `/var/tmp`: the bench sandbox remounts `/tmp`, `/var/tmp`, `/dev/shm` and the home read-only, but a mount below them stays writable, so the runner refuses it (SR-12; wave 1 stopped on that on 2026-12-03 17:15 with the old mount point `/var/tmp/plant-counted-r1`). `check` runs the runner's own SR-12 step first (`submounts-ok`), then must end YES. The image has no systemd-run, so the runner's scope caps never apply (its log says cgroup missing): `start` and `renew` give docker the same caps instead, `--memory 4g --pids-limit 1024 --cpus 2` (walls.js MemoryMax=4G, TasksMax=1024, CPUQuota=200%), on the whole container. Limit: the mount is still the host's root disk, so the check passes on device numbers, not on a separate disk |
| the same release and seeds as wave 0 | the same wave dir is mounted, so `plant-wave.sh` reuses the signed release |
| the pinned Kiro CLI | the pinned native kiro-cli 3.7.0 (`/var/tmp/k2x2/bin/kiro-cli-3.7.0/kiro-cli`, the pin of `plant-counted-r2`) is mounted read-only, so its SHA-256 is the pin |

What it does not do: it publishes no port, uses no host network, PID or IPC namespace, is not privileged, and sets
`no-new-privileges`. Risk line: the two security options loosen the container's own guard so that bench's sandbox can
start inside it. The agent still runs inside bench's sandbox. Privileged mode is not needed; if `check` still fails at
the sandbox gate, use B rather than adding `--privileged`.

The image (`Dockerfile`) holds Node 22, Python 3.12 with `cedarpy==4.12.2`, pytest 8.4.2 with pytest-timeout 2.4.0
(`pytest-requirements.txt`, installed with `--require-hashes`), util-linux, git, ShellCheck 0.11.0 and ripgrep 16.0.0,
and the pinned Claude Code and opencode binaries of the CC and OC waves (below).
The two binaries come from their GitHub releases, each checked against a pinned sha256 at build time; a changed
download stops the build.

Steps (about 1 to 2 hours, most of it the image build and the login):

```bash
export QH_CHECKOUT=<a konductor worktree of feat/bench-pilot-nk for the run>     # not the ops checkout
export QH_CS=<workspace>/plant-counted-set
export QH_NORMAL=<workspace>/plant-release-r2/tasks
export QH_R=/var/tmp/plant-counted-r2                                    # the wave dir with the signed release (default r1)
export QH_KIRO=<the native kiro-cli binary whose sha256 the release pins>  # `print` and `start` stop when it is another build
bash $QH_CHECKOUT/bench/ops/quiet-host/quiet-host.sh print     # free: shows every docker command
bash $QH_CHECKOUT/bench/ops/quiet-host/quiet-host.sh build     # about 5 minutes
bash $QH_CHECKOUT/bench/ops/quiet-host/quiet-host.sh start
bash $QH_CHECKOUT/bench/ops/quiet-host/quiet-host.sh login     # kiro-cli device-code sign-in, once
bash $QH_CHECKOUT/bench/ops/quiet-host/quiet-host.sh check     # free: must print sandbox-ok and end with YES
```

The release pins the kiro-cli build by sha256 (`versions.kiroCli.sha256` in `$QH_R/release/manifest.json`). Toolbox
removes old versions, so keep a copy of the pinned binary outside it, and check it with `sha256sum`. The container mounts
its folder read-only, so the binary cannot update itself (D-305). If no copy is left, cut a new release that pins the build
you have, with your key and the wave dir's `fields.json`, which keeps the seeds.

Wave 4 cuts and signs its own release, named after the wave dir (`plant-counted-r2-w4` for `QH_R=/var/tmp/plant-counted-r2`;
set `QH_RID` for another id; `start` passes it, so restart the container after you change it), and the container does
not hold your signing key. When `wave 4` stops at
the signing step, sign the release yourself (the script prints the exact command) and run it again.

Then the waves, in order (section "The counted run" below). `quiet-host.sh stop` removes the container; the wave dir
and its results stay on the host. Stop Kiro Crew's own heavy jobs first: the load gate reads the host's load.

The free test of the script runs with a stub docker and starts nothing: `bash bench/ops/quiet-host/test-quiet-host.sh`.

### Counted Claude Code and OpenCode waves (D-386)

`plant-wave.sh 1 --harness cc|oc` runs wave 1's p1 set on Claude Code or OpenCode: the 28 variants wave 1 filled on both
Kiro arms, both plant arms, wave 1's signed release, `--isolate unshare`, a USD cap (`--budget-usd`, default 4.2 for CC
and 3.4 for OC) and USD 1 a trial. The image carries the two pinned binaries: `build` copies Claude Code 2.1.337.1887 (the Dockerfile's `CLAUDE_VERSION`, the one place of the pin)
(`QH_CLAUDE`, default the toolbox build) and opencode 1.19.5 (`QH_OPENCODE`, default the mise build) into a temp build
context, checks each against the Dockerfile's sha256, and builds from there. Rebuild after a pin moves.

No AWS key is in the image, a mount or the container's config. A paid `quiet-host.sh wave 1 --harness cc|oc` takes its keys
by `--cc-auth` (env `QH_CC_AUTH`). `enterprise` (the default) runs this host's Claude Code auth helper, the command of
`awsCredentialExport` in `~/.claude/settings.json` (`claude default-credential-export`; `QH_CC_AUTH_CMD` overrides it); the keys
carry that helper's own role and cannot be narrowed. `bedrock-role` has your profile (`QH_AWS_PROFILE`, or the default)
assume `QH_BEDROCK_ROLE` for one hour, with a session policy that allows only
`bedrock:InvokeModel` and `bedrock:InvokeModelWithResponseStream` whatever the role allows. The agent under test never
holds a key (security fix of 2026-12-07): the keys go from this host through a fifo to the stdin of a Bedrock gateway
process inside the container (`bench/runner/lib/bedrock-gateway`: 127.0.0.1 only, random port, per-run token, the pinned
models and the InvokeModel and Converse paths only, a request size cap, spend counted from each reply's usage at the
pinned price, every request refused past the cap). The keys are refreshed every 20 minutes, so a wave may run past an
hour. The wave's `docker exec` gets `BENCH_GATEWAY_URL` and `BENCH_GATEWAY_TOKEN` and no AWS variable; Claude Code gets
`ANTHROPIC_BEDROCK_BASE_URL` with `CLAUDE_CODE_SKIP_BEDROCK_AUTH`, OpenCode gets the gateway as its provider endpoint.
A paid wave needs `--budget-usd X`, which is the gateway's cap. The checkout mounted at `/work/konductor` must hold the
gateway (commit `feat/bench-pilot-nk` from 2026-12-07). `plant-wave.sh` stops when an AWS key is in its environment.

`quiet-host.sh ctx --budget-usd X --gateway-lib DIR --mount SRC:DST[:ro]... -- CMD...` runs one command in a throwaway
container (`konductor-quiet-ctx`) from the same image and with the same container flags as `start`, with only the mounts it
names, the gateway beside it and the same key handling as a wave. `run-ctx-test.sh` uses it for each bench call of a Claude Code
plan (D-413), so the agent sees no host HOME and cannot run the host's auth helper. Build the image first (`build`); the claude in it is checked against the
Dockerfile's sha256 at every call. `run-ctx-test.sh --cc-host-sandbox` keeps the host sandbox instead and prints a risk line.
`--plan` and `--prepare-only` need no keys: `--prepare-only` runs the do-nothing control as the harness binary on one
task, both arms. Risk line: the gateway signs for anything the keys allow on the pinned models, within the cap; with
`enterprise` keys (not narrowed) a process that can read the gateway's memory, or run the auth helper itself, could still
get the owner's role, which is why the wave isolates the agent (`--isolate unshare`, its own pid namespace).

## B. A fresh EC2 instance (fallback)

| Step | What |
| --- | --- |
| 1 | Launch Amazon Linux 2023, t3.large, 30 GB root plus a 20 GB second volume, in the owner's own account. No inbound rule; reach it with SSM Session Manager only |
| 2 | Mount the second volume at a path outside `/tmp`, `/var/tmp`, `/dev/shm` and home, for example `/work/plant-counted-r1` (the out dir must not share a disk with home, and SR-12 refuses a writable mount below those roots) |
| 3 | `sudo systemctl stop sshd chronyd` for the run (sshd on `0.0.0.0:22` and chronyd on `127.0.0.1:323` count as listeners) |
| 4 | Install Node 22, Python 3.12 and a venv with `cedarpy==4.12.2` (add `pip install --require-hashes -r pytest-requirements.txt` and the ShellCheck and ripgrep binaries the Dockerfile pins, for the test tools); copy the pinned kiro-cli 3.7.0 binary, the checkout, the counted set, the plant-r2 tasks and the wave dir (`release/`, `release.sha256`, `fields.json`) |
| 5 | `kiro-cli login`, then `unshare -Urm true && echo sandbox-ok` and `plant-host-check` until YES |
| 6 | Run the waves as below with the `PLANT_*` variables pointing at those copies; copy the out dirs back; terminate the instance |

Time about 2 hours; cost about USD 1 for a day.

## The counted run

Inside the quiet host (`quiet-host.sh wave N` runs `plant-wave.sh N` in the container; every flag passes through).
Soft cap 365 credits for the whole set; wave 0 spent 40.89. The price is measured: wave 1 cost 0.729 credits a trial
and wave 2 0.804, so waves 3 and 4 are priced at 0.804 (D-385). Each cap is the owner's approval at the wave's start,
passed as `--budget-credits X`; a cap of expected / 0.9 runs every trial, because new launches stop at 90% of it.

| Step | Command | Cap | Credits |
| --- | --- | --- | --- |
| 1 | `quiet-host.sh check` | free | - |
| 2 | `quiet-host.sh wave 1 --plan`, then `wave 1 --prepare-only` | free | - |
| 3 | `quiet-host.sh wave 1` | 45 | done: 40.80 for 56 trials |
| 4 | `quiet-host.sh wave 2` (guard 140), finished by hand with `bench.js run --resume` (today: `wave 2 --resume --budget-credits 180`) | 180 | done: 176.87 for 220 trials |
| 5 | `quiet-host.sh wave 3 --budget-credits X` | approved at start (about 120 runs all 134) | about 108 |
| 6 | `quiet-host.sh wave 4` (reads `held-back.sha256` in the counted set; table ceiling 52) | approved at start (about 72 runs all 80) | about 64 |

A wave its guard stops partway is finished with `quiet-host.sh wave N --resume --budget-credits X` (`--plan` first
shows the cells left, the spend and the guard; D-389). Wave 4 has two parts sharing one ceiling, and the script does
not resume it or take `--budget-credits` for it yet. Each wave prints its plant-report command and the files to paste
back. Stop and ask when a wave spends more than twice its expected figure. Before wave 1: the owner's blind sample
review (`sheets/sample-10`, D-91).
