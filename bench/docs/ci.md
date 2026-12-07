# CI for the bench tests

The workflow `.github/workflows/bench-tests.yml` runs `bash bench/scripts/test.sh --tap` on every push and pull request
that touches `bench/**`, on the branch `feat/bench-pilot-nk` only. It has a read-only token, no secret, no
`pull_request_target`, a 120-minute limit, one run per ref at a time, and the Node version from the repo's
`package.json` (`engines.node`). Actions are pinned by commit SHA. It makes no model call.

## What CI skips

| Skipped | Why | How |
|---|---|---|
| Arm tests (robot arm plant) | no venv with mujoco and cedarpy on the runner | the tests skip themselves; `test.sh` prints `# no arm Python` |
| Strands tests | no Strands venv | skip themselves; `# strands skips N` |
| Tests that need user namespaces | the runner may block them | skip themselves with `unshare namespace unavailable` |
| Live plant-wave case | needs the private counted set | skips itself |
| Files in `bench/ci-skip.txt` | need the owner's host (real docker, the pinned kiro-cli) and do not skip themselves | `BENCH_CI=1` leaves them out; the file gives each reason. It is empty until a CI run shows one |

Run the same thing on your host with `BENCH_CI=1 bash bench/scripts/test.sh`. A test that fails only on the runner goes into
`bench/ci-skip.txt` with its reason and a DEBT row, or is fixed. The harness-only run (`make bench-harness-test`, list
`bench/runner/test/needs-corpus.txt`) is a different check: it removes the konductor corpus, CI does not.
