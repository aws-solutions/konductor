<!-- SPDX-License-Identifier: Apache-2.0 -->
# Safety and caps

[← bench home](../README.md) · [glossary](glossary.md) · [troubleshooting](troubleshooting.md) · [reference](reference.md#isolation-environment-safety)

**The problem.** A benchmark starts agents that can write files and run commands, and every run spends money. A run
must not touch your real home, leak a private test set, or spend more than you approved. When a run stops early, you
also need to know whether it is a result, or a void run that measured nothing and should be run again. This page
explains the walls, the spend limits, how to resume after a stop, and how to spot a void run.

## Before you start

- Node.js and a clone of the bench branch. Run every command from the repository root.
- A Linux host with `unshare` and `setpriv`, or macOS (`sandbox-exec`), for the sandbox.
- For paid Kiro CLI runs: `kiro-cli` signed in (`kiro-cli login`). For Claude Code or opencode arms: Amazon Bedrock
  access through an AWS profile; those bill in USD.
- An approved cap. Every step marked **(paid)** below spends Kiro credits or USD. Do not run it until the person who
  owns the budget has approved a number.

Everything else on this page is free: plans, dry runs, reading the ledger, and finding void runs.

## Steps

1. **Build the arms and check the plan (free).** `--prepare-only` builds and installs every arm and starts no agent.
   It also prints the plan and the worst-case wall clock.

   ```bash
   node bench/runner/bench.js run --suite lite --arms vanilla,main --replicates 1 --budget-credits <cap> --out <out-dir> --prepare-only
   ```

2. **Run with a command cap and a per-run limit (paid).** `--budget-credits` bounds the whole command.
   `--run-credit-limit` stops one run that grows too large. Use `--budget-usd` and `--run-budget-usd` instead on
   Claude Code and opencode arms.

   ```bash
   node bench/runner/bench.js run --suite lite --arms vanilla,main --replicates 1 --budget-credits <cap> --run-credit-limit <per-run-limit> --out <out-dir>
   ```

   Before each run starts, bench checks the rules in [When a new run may start](#when-a-new-run-may-start). A run
   that does not fit is written as `budget_skipped` and spends nothing.

3. **Read the spend (free).** Every run and judge call is one line in `<out-dir>/credit-ledger.jsonl`. `run` prints
   the running total after each run; `report` prints the ledger total.

   ```bash
   node bench/runner/bench.js report --run <out-dir>
   ```

4. **Find void runs (free).** A void run has a non-empty `infraError` in its `result.json`
   ([what a void run is](#void-runs)). This lists them:

   ```bash
   grep -l '"infraError": "' <out-dir>/*/*/*/result.json
   ```

5. **Resume after a stop (paid).** Give the same command again with `--resume`. It runs only the cells with no
   `result.json` or a `budget_skipped` one. Add `--resume-errors` to also rerun cells that ended in an error, which
   includes void runs. The resume has its own `--budget-credits`: the spend of the cells it keeps is not counted
   against it.

   ```bash
   node bench/runner/bench.js run --suite lite --arms vanilla,main --replicates 1 --budget-credits <cap> --run-credit-limit <per-run-limit> --out <out-dir> --resume --resume-errors
   ```

   To fill skipped cells in the same command instead, pass `--fill-skipped <fill-cap>` (at least `--budget-credits`):
   before the command ends, every `budget_skipped` cell runs once more while spend stays under it. See
   [paired fill](paired-fill.md).

6. **Judge, plan first.** `judge --plan` is free and prints the calls. The judge run itself is paid.

   ```bash
   node bench/runner/bench.js judge --run <out-dir> --plan --budget-credits <cap>
   ```

7. **Keep-or-prune paid calls.** The one-turn model calls of keep-or-prune (`cap unit-author`, and
   `cap unit-stage --provider kiro`) use a separate ledger file and a hard `--cap`. Run `--dry-run` first (free), then
   the same command without it (paid).

   ```bash
   node bench/runner/bench.js cap unit-author --kind agent --unit <unit-name> --work <work-dir> --ledger <ledger-file> --cap <cap> --dry-run
   ```

   `<work-dir>` must be an absolute path outside your home folder, for example under `/var/tmp`.

## Reading the result

| Where | What to look at | What it means |
| --- | --- | --- |
| `run` exit code | 0 ok, 1 error, 2 bad arguments, 3 credit guard hard stop, 4 isolation failure, 5 infrastructure failure, 6 login or launch failure stop | 3 means the command passed its cap; 5 means every run errored or ended in under a second, so the study measured nothing; 6 means several runs in a row could not sign in or start the agent |
| `result.json` `status` | `success`, `error`, `limit`, `budget_skipped` | `limit`: the run was stopped at its own `--run-credit-limit`; it is a result, charged at the kill. `budget_skipped`: it never started. `error` with `infraError`: a void run |
| `result.json` `creditsCensored`, `creditsLowerBound`, `creditsCharged` | a run killed or timed out before its spend was reported | the real spend is unknown; `creditsCharged` is what the guard counted ([how a censored run is charged](#how-a-stopped-run-is-charged)) |
| `credit-ledger.jsonl` | one JSON line per run or judge call: `kind`, arm, task, replicate, `credits`, `charged`, `cached`; `infra` on a run that never started a turn; `backfill` lines that correct earlier runs | earlier lines are never edited; the total is the sum of the lines |
| `runner.log` | a `cell` line per finished run (status, spent, charged) and any `warning` line | a soft per-run limit writes its warning here |
| `summary.json` | `infraFailure`, `authStop`, `fill` | why the command stopped, and what a fill pass filled |

## The walls around a run

| Wall | What it does | Where |
| --- | --- | --- |
| Sandbox | each run gets its own home and scratch dir; your real home, other runs and the answer keys are hidden or read-only (`--isolate unshare` on Linux, `sandbox-exec` on macOS) | `bench/runner/lib/isolate.js` |
| No sandbox, by request | `--isolate none --allow-unisolated` runs anyway, but every result is recorded as not comparable (NOT COUNTED in a plant report) and never feeds a verdict | `comparable: false` in the run config, and the report's flags |
| Hidden checks | hidden tests, answer keys and judge rubrics never reach the agent's work dir | the task loader |
| Private plant releases | a counted plant release lives outside the repo, signed; the runner checks the signature and every file hash on a private copy, and CI refuses release files in git history | [the plant docs](physical-ai.md#the-release-stays-private) |
| Your credentials | bench passes only the named profile's keys to a run that needs them, and scrubs them from logs. Before the agent starts, core drops any credential-like variable the harness did not list in its `credentialEnv`, and flags the run `envDropped` | the harnesses, then `agentEnv` in `bench/runner/lib/env.js` |
| A pinned agent CLI for paid calls | keep-or-prune paid calls run only the kiro-cli build pinned in `bench/ops/lib.sh` (`KIRO_PIN_BIN`, `KIRO_PIN_SHA`), and refuse a bare name on `PATH` or any file with another sha256; `--kiro-bin` and `--kiro-sha` point at another build | `kiroPin` and `assertPinned` in `bench/cap/paidcall.js` |
| One heavy job at a time | the maintainers' wrapper scripts take a host-wide lock file before they run many agents, so two never overlap. A plain `bench.js` command takes no such lock | `bench/ops/lib.sh` |

## The limits on spend

| Limit | What it stops | Flag or rule |
| --- | --- | --- |
| Command budget | new runs stop before the budget could be passed ([the exact rule](#when-a-new-run-may-start)); a run already started finishes | `--budget-credits N`, `--budget-usd N` |
| Per-run limit | one run's credits (Kiro CLI) or dollars (Claude Code) | `--run-credit-limit N` with `--run-credit-limit-mode hard` (default) or `soft`; `--run-budget-usd N` |
| Judge budget | judging stops new calls at 90% of the budget | `judge --budget-credits N` or `judge --budget-usd N` |
| Strands spend cap | before every model call, bench reserves the call's worst case and refuses it if the cap could pass | `--budget-usd N` on `st-` arms |
| Counted credits | paid keep-or-prune calls: each call counts as at least 15 credits; the ledger reserves 15 before the call and settles after; a call that could pass the cap is refused | `--cap N` on `cap unit-author` and `cap unit-stage --provider kiro` |
| Approval first | no paid run starts without an approved cap | every maintainers' script prints its cap and has a free `--dry-run`, `--plan` or `--prepare-only` |

Each paid step waiting on the maintainers, with its cost and cap, is in [paid steps](paid-steps.md).

A cap can be passed by the overshoot of the runs or calls already in flight, never by a new launch. A Kiro CLI run on
engine v3 reports its spend late, so it can end above its per-run limit by about one model call. Plan for that with
a margin (see the appendix).

### When a new run may start

`bench run` checks two ledgers before it launches each run (`shouldSkip` in `bench/runner/lib/orchestrate.js:396-400`).
A run is skipped, and written as `budget_skipped`, when any of these holds:

1. This command's spend in `credit-ledger.jsonl` has reached 90% of `--budget-credits`
   (`SOFT_STOP` and `guardState` in `bench/runner/lib/credit-ledger.js:16-27`). A line of unknown cost counts at the
   larger of 15 and the highest cost seen.
2. The charged credits so far have reached the budget (`orchestrate.js:180`).
3. The charged credits so far plus the largest single run charged so far would pass the budget (`orchestrate.js:182`).
4. From the second replicate on: the charged credits plus the projected cost of the next whole replicate (the mean run
   so far times the runs in a replicate) would pass the budget. This is decided once per replicate
   (`orchestrate.js:186-189`).

So "stops at 90%" and "stops when charged plus the largest run would pass" are both true; each is one of the four
rules, and the first one to trip stops new launches. A command whose spend ends past 100% exits with code 3.

### How a stopped run is charged

A run that times out or is killed before it reports its spend is **censored**: `creditsCensored` is true and the
real spend is unknown. The guard still charges it (`ledger.add` in `orchestrate.js:156-174`):

| Run | Charged |
| --- | --- |
| killed at its `--run-credit-limit` | the larger of the limit and the measured or estimated spend at the kill |
| stopped early on purpose (`--stop-on`, `--max-tool-calls`) | the larger of the measured spend at the stop and `--censored-floor` |
| any other censored run (a timeout) | the median finished run of the same arm in this command, else `--censored-floor` (default 1.0), and at least the reading at the timeout |
| a void run that never started a turn (sign-in or launch failure) | 0 |

### Void runs

A void run is a run that tells you nothing about the agent: something outside the agent's own work broke it. A void
run is never judged, is left out of quality as a gap (not scored as a failure), and should be run again. Rerunning a
void run is a replacement, not new spend beyond the plan.

bench marks a void run with a non-empty `infraError` in `result.json`, and its `status` becomes `error`
(`bench/runner/lib/result.js:103`). The causes it records, from `bench/runner/lib/run-one.js`:

| Cause | Flag or field | Charged |
| --- | --- | --- |
| the sign-in had expired, no turn ran | `authFailure` | 0, ledger line `infra` |
| the agent binary could not be started (missing or replaced) | `launchFailure` | 0, ledger line `infra: "launch"` |
| a command in the session deleted the run's own home | flag `runHomeDeleted`, `lostHomePaths` | its credits |
| the run changed the real konductor installs folder | flag `installsChanged` | its credits |
| the agent replaced a live output file | `tamperedFiles` | its credits |
| the service cancelled the turn | flag `serviceCancelled` | its credits |
| bench could not create the run folders, or its post-processing failed | the message in `infraError` | its credits |

Runs flagged `modelMismatch` (the session ran on another model) also end as `error` and are left out of quality.
Runs with `credsUnscrubbed`, `stdioTampered` or `usageDbTampered` are kept out of judging too
([judging](reference.md#judging)).

These are **not** void, because the agent did run: a run stopped at its per-run limit (`status: "limit"`), a run
the bench stopped on purpose (flag `earlyStopped`), and a run whose agent killed its own runtime (`agentSelfKill`).
Each is a result.

When every run of a command errored or ended in under a second, the whole command is void: `run` logs
`INFRA FAILURE`, writes `infraFailure` to `summary.json` and exits 5 (`bench/runner/lib/infra-check.js`).

## Free first, always

Every paid script and command has a free first step. Run it, read the call count and the worst case, then decide.

| Paid step | Free first step |
| --- | --- |
| `bench run` | `--prepare-only` (builds and installs every arm, starts no agent) |
| `bench judge` | `judge --plan` |
| `cap unit-author`, `cap unit-stage --provider kiro` | `--dry-run` |
| the maintainers' wrapper scripts in `bench/ops/` | each one's `--plan`, `--dry-run` or `--prepare-only` |
| the plant | the toy walkthrough and the control suites, which use scripted agents |

## Appendix

### Per-run limit, hard or soft

`--run-credit-limit X` needs a Kiro CLI arm. On engine v2 the run is killed once its metered credits pass X. On
engine v3 credits arrive only at the end of a turn, so bench reads the session's mid-turn `creditSplit` lines
(`creditMeasured`), or before the first one an estimate from its context use (`creditEstimate`). A killed run gets
flag `creditLimit` and `status: "limit"`. `--run-credit-limit-mode soft` never stops a run: one that ends over X
gets flag `creditLimitExceeded`, a `warning` line in `runner.log` and `creditLimitWarning` in `result.json`. Full
detail: [Capability benchmarking (cap)](reference.md#capability-benchmarking-cap) and
[Metrics notes](reference.md#metrics-notes).

### Planning a margin for overshoot

Because a run can end above its per-run limit, a careful plan counts each next run at 1.1 x the larger of the per-run
limit and the largest charge seen so far, and passes `--budget-credits` as the approved cap minus that margin. One
overshooting run then cannot carry the counted total past the cap. The maintainers' wrapper
`bench/ops/workspace/run-skill-keep-prune.sh` does this (`kp_run_counted`).

### Keep-or-prune paid calls in detail

`bench/cap/paidcall.js` makes one tool-less `kiro-cli chat` call in a scratch home that holds only a copy of the
sign-in. Under a lock on the ledger file it reads the spend, refuses the call when spend plus 15 would pass `--cap`,
and writes a 15-credit reservation line before calling. After the call a settle line adds the real credits above 15.
A line cut short by a kill counts as another 15, so the ledger never under-counts. A finished call is saved by its
output name, so a rerun reads it back for free.

A call killed mid-flight keeps its reservation but loses its reply, so the rerun makes it again and it is counted
twice. A resume after a kill therefore needs the cap raised by 15 per killed call, with approval. A reply that is not
the JSON asked for is moved aside as `<out>.bad-N.json`; a rerun asks again and counts again.

The maintainers' `bench/ops/workspace/debt-paid/run.sh` counts a call's worst case from the highest real cost its ledger
holds for that model and the measured worst case in `bench/ops/workspace/debt-paid/measured.txt` (by model, call kind
and bundle size), whichever is higher. A reserve-and-settle job (a `settle` line) reserves 1.5 times that, rounded up,
because its cap holds real credits with no 15 floor. `--call-worst` (default 15) is only a floor under that figure:
row 64 (12-16) set it to 7 as the whole worst case and one Ergo call settled at 10.747. `--plan` stops a job whose cap is
below one call's worst case and prints the cap it needs. It needs `KONDUCTOR_WS`, the maintainers' workspace.

### The ledger

`credit-ledger.jsonl` is append only. `run` prints
`credits: this command X (guard N), study total Y (runs R, judge J)` after each run. The guard counts this command's
spend only, not earlier commands on the same `--out`. A USD line (the opencode judge) never counts toward a credit
guard. More: [Profiles, credit ledger and platform verdict](reference.md#profiles-credit-ledger-and-platform-verdict).

### Sign-in and launch stops

`run` checks the kiro-cli sign-in before it builds any arm and again every 5 minutes at most. After
`--max-auth-failures N` sign-in or launch failures in a row (default 3), the rest of the cells are written as
`budget_skipped`, `summary.json` gets `authStop`, and the command exits 6. Sign in again, then resume.
