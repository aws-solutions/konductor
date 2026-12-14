# CI for the bench tests

The workflow `.github/workflows/bench-tests.yml` runs `bash bench/scripts/test.sh --tap`, then the skill bench tests
(`make bench-check`, `tests/scripts/bench/`), on every push and pull request that touches `bench/**`, `scripts/bench/**`,
`tests/scripts/bench/**`, `tests/scripts/stats.js` or the `Makefile`, on the branch `feat/bench-pilot-nk` only. The bench
requires modules of `scripts/bench/` and `tests/scripts/stats.js`, so a change there is a bench change;
`bench/runner/test/bench-ci-paths.test.js` fails when the filter misses a path the bench requires (D-454). It has a read-only token, no secret, no
`pull_request_target`, a 120-minute limit, one run per ref at a time, and the Node version from the repo's
`package.json` (`engines.node`). Actions are pinned by commit SHA. It makes no model call.

## What CI skips

| Skipped | Why | How |
|---|---|---|
| Arm tests (robot arm plant) | no venv with mujoco and cedarpy on the runner | the tests skip themselves; `test.sh` prints `# no arm Python` |
| Strands tests | no Strands venv | skip themselves; `# strands skips N` |
| Tests that need user namespaces | the runner may block them | skip themselves with `unshare namespace unavailable` |
| Live plant-wave case | needs the private counted set | skips itself |
| Start of P1 to P7 batches (`debt-batch-scripts.test.js`) and the version-manager shim case (`plant-wave.test.js`) | the pinned kiro-cli `/var/tmp/k2x2/bin/kiro-cli-3.7.0` is not on the runner | the cases skip themselves with that reason |
| `debt-paid/run.sh` stub cases (`ops-suite-script.test.js`) | the job HOME copies the kiro-cli login database, which the runner has not | skips itself |
| Three hang cases: `hidden-tests.test.js` (2), `sandbox-hang.test.js` (1) | they need `timeout -s KILL` to end a command and its child at once; the first CI runs showed it does not hold on the runner | each probes this once (`timeoutEndsTheGroup` in `helpers.js`) and skips with the reason |
| Pack manifest hash (`pack.test.js`) | `e2e/fixtures/coffee-shop/infra/node_modules` is a link to a host path, so the folder hash differs where it is missing | skips itself, naming the link |
| Shellcheck on the kit scripts | the kit has 44 warnings (D-426) | the test checks errors only until D-426 is done |
| Files in `bench/ci-skip.txt` | need the owner's host (real docker, the pinned kiro-cli) and do not skip themselves | `BENCH_CI=1` leaves them out; the file gives each reason. It is empty: every case above skips itself |

**The progress log (D-449).** The run step sets `BENCH_TEST_PROGRESS`, and `test.sh` then also writes one line per started test
(time, file, test name) to that file with `bench/scripts/test-progress-reporter.js`. The workflow uploads it as the artifact
`bench-test-progress` with `if: always()`. When a runner is lost in the middle of a run (the log of the step is then never
stored), the last line of the artifact names the test it was in. Locally: `BENCH_TEST_PROGRESS=/var/tmp/progress.log bash bench/scripts/test.sh`.

The checkout has the full git history (`fetch-depth: 0`): some tests read `HEAD~1` and a frozen study's commits.

Run the same thing on your host with `BENCH_CI=1 bash bench/scripts/test.sh`. A test that fails only on the runner goes into
`bench/ci-skip.txt` with its reason and a DEBT row, or is fixed. The harness-only run (`make bench-harness-test`, list
`bench/runner/test/needs-corpus.txt`) is a different check: it removes the konductor corpus, CI does not.
