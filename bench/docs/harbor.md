# Harbor

[Harbor](https://github.com/harbor-framework/harbor) runs agents on task directories in containers and grades them with a
verifier. The bench can hand its own tasks to Harbor. The pinned version is Harbor 0.28.0 (task schema 1.4).

## Export tasks as Harbor task directories

```bash
node bench/runner/bench.js tasks export --format harbor --out /tmp/harbor-tasks
node bench/runner/bench.js tasks export --format harbor --out /tmp/harbor-tasks --tasks hard-quota-service --image node:22.12.0-bookworm-slim@sha256:<digest>
```

`tasks export` writes one directory per task under `--out`:

| Path | What it holds |
| --- | --- |
| `instruction.md` | The task prompt. |
| `task.toml` | A separate verifier with no network, `/app` as the one artifact the verifier reads, the agent as the image's non-root user `node`, and the task's own agent timeout. |
| `environment/` | A Dockerfile and `app/`, the task's fixture, copied to `/app`. The agent image holds no hidden test. |
| `tests/` | The grading image's Dockerfile, `overlay/` (the hidden tests with their shared helpers) and `test.sh`. |
| `solution/` | `solve.sh` and `files/`, the reference solution laid over `/app`, when the task has one. |

`test.sh` copies `/app` to a fresh directory, lays `overlay/` over it as the `tests` check does, and runs every `tests`
check of the task there. A check passes when its command exits 0 and at least its `min` tests passed. The reward in
`/logs/verifier/reward.txt` is 1 when every check passes, else 0. The full test output goes to `/logs/verifier/tests.log`.
`HARBOR_APP`, `HARBOR_TESTS` and `HARBOR_LOGS` move the three paths, so the grader also runs outside a container.

Without `--tasks`, every task with a fixture and a hidden `tests` check exports. A real-repository task (its tree needs a
fetch) or a task with no hidden `tests` check exits 2. The other check types (contains, cmd, rubric) have no Harbor
reward yet, so the Harbor reward covers the hidden tests only.

`--image` is the base image of both containers (default `node:22.12.0-bookworm-slim`). Check an export offline with
`HARBOR_TELEMETRY=off harbor lint DIR --select ALL --json`. The default rules find nothing; with every rule selected,
an image without a digest is reported as `unpinned-image`, so give `IMAGE@sha256:...` for a task clean under all rules. `bench/runner/test/harbor-export.test.js` runs that lint when the pinned
binary is on the host (set `BENCH_HARBOR` for another path) and runs `test.sh` on the fixture (reward 0) and on the
reference solution (reward 1).

## Import Harbor tasks

`tasks import` turns Harbor tasks into bench tasks. You need docker and Python 3.11 or later, not Harbor. Give it one
task directory, or a dataset directory with one task per folder:

```bash
node bench/runner/bench.js tasks import --format harbor ~/.cache/harbor/tasks/GnJ7H6gHMQoMdLKCfjuPVB/hello-world --out /tmp/hb
node bench/runner/bench.js run --suite pilot --arms vanilla --tasks hello-world --extra-tasks /tmp/hb --grader container --budget-credits 5
```

`--out` (default `./harbor-tasks`) gets `<id>.json`, `fixtures/<id>/` and `hidden/<id>/`. A run reads it with
`--extra-tasks`. How each part maps:

| Harbor | Bench task |
| --- | --- |
| `instruction.md` | The prompt. |
| `[agent] timeout_sec` | `timeoutSec` (1200 when unset). |
| `[metadata] difficulty` | `class`: `simple` for easy, else `hard`. |
| `environment/Dockerfile`, or `[environment] docker_image` | The image. The import builds the Dockerfile as `konductor-harbor-<id>:<hash>`, or uses the local `docker_image` (it never pulls). It copies the image's WORKDIR out as the fixture. |
| `tests/` | `hidden/<id>/tests`, with `environment/` beside it. |
| The verifier | One `harbor` check. It needs `--grader container`. It builds the image when it is missing, puts a copy of the workspace in WORKDIR, and runs `tests/test.sh` as Harbor does. |
| `reward.json` or `reward.txt` | The check's `reward`, the score. The check passes when the reward is 1 or more. |
| `[verifier] timeout_sec`, `env`, `network_mode` | The verifier's limit, variables and network (`no-network` runs it with `--network none`). |
| `[environment] cpus`, `memory_mb`, `build_timeout_sec` | Docker limits and the build limit. |
| `network_mode`, `allowed_hosts` | The agent's `egress` and the verifier's network, an allow-list included (see Network policy per task). |
| `[verifier] user`, `[agent] user` | The users that run `test.sh` and the agent. The verifier's setup still runs as root. |
| `[verifier] environment_mode = "separate"` | A separate verifier. Its image is `[verifier.environment] docker_image`, else `tests/Dockerfile`, else the task image. It gets only the task's `artifacts`, each at its own path. |

A field with no bench form stops the import before it writes anything. The message names each field, and the exit
code is 2. Refused: multi-step tasks (`steps`), compose environments, `os` other than linux, GPUs and TPUs,
`mcp_servers`, `skills_dir`, `healthcheck`, `environment.env`, an `allowed_hosts` entry that is not a host,
`agent.network_mode = "no-network"`, `verifier.collect`, an artifact outside WORKDIR or with `service` or `exclude`,
any `[verifier.environment]` field but `docker_image`, `os`, `cpus`, `memory` and `build_timeout_sec`, and any field
Harbor 0.28.0 does not have. Ignored: `[task]` details, the rest of `[metadata]`, `storage_mb` and `solution/` (a
script, not files).

By default the agent works on the host in a copy of the fixture. Then only WORKDIR reaches the verifier, the agent
user is not used, and the agent lacks tools the image has. `run --isolate container` (below) runs the agent in the
task's own image instead. A task the bench exported comes back whole: its own task file, fixture, hidden tests and
solution. `harbor-import.test.js` checks the mapping with a fake docker and checks hello-world and fix-git against a
golden when the Harbor cache is on the host.

## Run the agent in its own container

`run --isolate container` gives each trial's agent a fresh container, as Harbor does. It is opt-in: the default
isolation is unchanged, so no frozen row moves.

```bash
node bench/runner/bench.js run --suite pilot --arms vanilla --tasks fix-git --extra-tasks /tmp/hb --isolate container --grader container --budget-credits 5
```

| Part | What happens |
| --- | --- |
| Image | A bench task uses `--agent-image` (default `node:22.12.0-bookworm-slim`). An imported Harbor task uses its own image, with the workspace at its WORKDIR. The bench never pulls. |
| Mounts | Only the trial's work folder. |
| Copied in | The run's scratch HOME (the arm and the sign-in copy), the pinned kiro-cli, and a konductor arm's MCP binary. |
| Checks | Row 70's `pin_check` checks kiro-cli's SHA-256 inside (`--kiro-sha`, default the bench pin). The MCP binary is checked against the arm's build record. |
| Variables | Only the ones the bench sets for the agent, with HOME and TMPDIR. No host variable. |
| User | A bench task runs as your user with no capabilities. A Harbor task runs as its agent user, or the image's default. |
| After | The sign-in copy is deleted inside. HOME is copied back for the transcripts. The work folder is given back to your user. The container is removed. |

Check commands after the agent run in a fresh container of the agent image, with no network. Only kiro-cli arms run
this way; real-repository and plant tasks keep their own isolation. Until a run ends, the session files stay inside
the container, so a per-run credit limit is read from the stream alone. `agent-container.test.js` checks the wiring
with a fake docker.

## Network policy per task

Under `run --isolate container`, a task says which hosts its agent may reach, as Harbor's `allowed_hosts` does:

```json
"egress": { "mode": "allowlist", "hosts": ["pypi.org", "*.pythonhosted.org"] }
```

| Task says | The trial container gets |
| --- | --- |
| nothing, or `none` (a bench task) | The model service only: the six Kiro hosts in `egress.js` `AGENT_HOSTS`. |
| `allowlist` | The model service plus the listed hosts. |
| `public` (an imported Harbor task's default) | Docker's default network, as in Harbor. |

An allow-list puts the container on its own internal docker network, which has no route out. Its only way out is a
small proxy in a second container. The proxy admits the listed hosts and answers 403 for any other. Hosts are written
as Harbor writes them: a name, `*.name` for subdomains only, an IPv4 address or range. A tool that ignores
`HTTP_PROXY` and `HTTPS_PROXY` gets no network at all. The Harbor verifier follows its task the same way:
`no-network`, `public`, or an allow-list behind its own proxy. The default isolation is unchanged, and so is
`--grader container` for bench tasks (no network).

`egress.test.js` checks it offline: the proxy runs on loopback before a local stub server, an allowed host answers and
any other host is refused. A free docker check showed the same with real containers, and a direct connection that
skipped the proxy could not leave the internal network.

## Regrade saved runs

`regrade` scores a finished run again with a new or changed grader. The agent does not run again. It reads each
run's saved workspace, as `recheck` does.

```bash
node bench/runner/bench.js regrade out/run-1 --grader container --extra-tasks /tmp/hb
```

Each `result.json` gets the new checks and one more `regrades` entry. The entry keeps the old checks and both
graders, each with a grader hash. The hash covers the check definitions, the hidden tests and the grader (mode,
image and image id), never the results. A run records its grader in `run-config.json`; an older run's old grader is
`unrecorded`.

A run with no saved workspace (or an archived one) refuses the command with exit 2, and nothing is written. A
budget-skipped or infra-error run is only skipped. The saved workspace leaves out `.git` and `node_modules`. So a
task whose fixture is a git repository needs `--allow-no-git`, and its entry then says `snapshotOmits: [".git"]`.
Harbor's own saved jobs (row 70) keep only logs, not the workspace, so they cannot be regraded here.
`regrade.test.js` covers both graders and an imported Harbor task.

## Grade in a separate container

By default a `tests` check runs the hidden tests on the host, in a scratch copy of the agent's workspace with the hidden
files laid over it, under the run's check isolation. `run --grader container` runs that same copy in a fresh container
instead, the way Harbor's separate verifier grades:

```bash
docker pull node:22.12.0-bookworm-slim
node bench/runner/bench.js run --suite hard --arms vanilla --tasks hard-quota-service --grader container --budget-credits 20
```

The container mounts only the graded copy (at `/grade`), runs as your user with `--network none`, `--cap-drop ALL` and
`no-new-privileges`, and gets no host variable except the two bench input files a hidden test may read
(`BENCH_CONVERSATION`, `BENCH_FINAL_TEXT`), mounted read-only. `--grader-image IMAGE` picks the image (default
`node:22.12.0-bookworm-slim`; pin it by digest, for example
`node@sha256:35531c52ce27b6575d69755c73e65d4468dba93a25644eed56dc12879cae9213`, that tag's digest on 2026-12-18). The bench never pulls it: without docker, or without the image on the host, the run stops
before any agent starts. Each check's detail then ends `(graded in a fresh IMAGE container)`. `grader.test.js` checks
the wiring with a fake docker; set `BENCH_GRADER_IMAGE` to a local node image to grade a real task in a real container
too (the fixture fails, the reference solution passes 36 of 36).

Two kinds of task are unchanged. A real-repository task's tests keep their own runner and isolation. A plant task is
graded from the gateway's and the simulator's logs, which the gateway writes outside the agent's workspace, so its
grading was already separate from what the agent ran.

## Transcripts in ATIF

Each run of a harness that `trace` reads (Kiro CLI, Claude Code) also saves `trajectory.json` beside `stream.jsonl`: the
same timeline in Harbor's [Agent Trajectory Interchange Format](https://docs.harborframework.com/agents/atif), schema
`ATIF-v1.8`. For a run saved before this, print it with `trace --format atif`:

```bash
node bench/runner/bench.js trace --run DIR --arm A --task T --rep N --format atif > trajectory.json
```

| Timeline entry | ATIF step |
| --- | --- |
| The prompt | A `user` step with the prompt as its message. |
| A thought | An `agent` step with `reasoning_content`. |
| An assistant message | An `agent` step with the message. |
| A tool call, skill load or find, or a sub-agent spawn | An `agent` step with one tool call and, once the call ended, an observation that names it. A failed call has `extra.status` `failed`; a call made in a sub-agent has `extra.agent`. |

`agent` names the harness, its version and the model, with the arm, task and replicate in `extra`. `final_metrics`
has the step count, the cost in USD when the run has one, and the credits, wall time and status in `extra`. The
timeline has no time per entry and no token counts, so steps carry no timestamp and the token totals are absent.
Writing the file never fails a run; a problem is printed on stderr. `bench/runner/test/atif.test.js` checks the ATIF
rules (sequential step ids, agent-only fields on agent steps only, each observation naming a tool call of its step) and,
when the pinned Harbor venv is on the host, validates both files with Harbor's own `Trajectory` model.
