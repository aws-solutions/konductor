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
