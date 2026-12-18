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
