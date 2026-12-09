# A/B test a prompt or skill change

[← bench home](../../README.md) · first read: [Compare two agent setups](benchmark-an-agent.md) ·
detailed guide: [Benchmark an agent](../agents.md)

## The problem

You changed one part of Konductor: a skill, a context file, an agent prompt or an SOP. You want to know whether
the change makes the agent's work better or worse on the tasks it should affect, and you want the answer to hold
up. The fair test changes nothing else: the same tasks, the same model, the same order, and the old and new setup
built from the same base commit. It also runs the new setup twice, so you can see how much results move by chance.

## Before you start

You need everything in [Compare two agent setups](benchmark-an-agent.md#before-you-start): a Linux host with
`unshare` (or macOS), Node 22 or later, `git`, `cargo`, and `kiro-cli` logged in. You also need:

| You need | Detail |
| --- | --- |
| The base commit | the Konductor commit your change starts from, as a git ref in your clone (`<base-ref>`) |
| The change | a commit or branch on top of the base (`<your-ref>`), or the changed file or skill folder |
| Tasks | at least 5 tasks where the change should matter, by id. Task ids are the file names in `bench/packs/konductor/tasks/` and `bench/scenarios/<batch>/`, and `bench/packs/konductor/suites/pack.json` lists every scenario task |
| A cap | an approved number of credits. Steps 5 and 7 are **paid** |

Steps 1 to 4 and 8 are free: they call no model. Run every command from the repository root.

## Steps

1. **Build the new setup as an arm (free).** Pick the way that fits your change.

   - The change is a commit or branch. Use it directly: the old arm is `old=<base-ref>`, the new arm is
     `new=<your-ref>`. Keep the change to the one part you test, so the gap has one cause.
   - The change is one file or one skill folder. `cap variant` builds the base commit with only that part swapped,
     trial-installs it, and prints the arm string `name=dir:<folder>`:

     ```bash
     node bench/runner/bench.js cap variant --scratch <variant-dir> --base <base-ref> --replace skill:<skill-name>=<new-SKILL.md> --verify
     node bench/runner/bench.js cap variant --scratch <variant-dir> --base <base-ref> --overlay skill:<skill-name>=<new-skill-folder> --verify
     ```

     `--replace` takes `kind:name=FILE`, where kind is `skill`, `agent`, `sop` or `context`. `--overlay` replaces a
     skill's `SKILL.md` and adds its `references/` and `scripts/`, and never overwrites a file the base has.
     `--verify` checks that the installed skill, SOP and context lists match what you asked for. Give the printed
     folder your own arm name: `new=dir:<built-folder>`.

2. **Plan the test (free).** For a skill change, `cap plan --mode improve` prints the variant, run, judge and report
   commands with an estimate, and runs nothing:

   ```bash
   node bench/runner/bench.js cap plan --mode improve --cap skill:<skill-name> --candidate <new-SKILL.md> --base <base-ref> --tasks <task-ids> --reps 3 --budget-credits <cap>
   ```

   For any change, size the cap yourself. The worst case is the number of runs times the per-run limit you set in
   step 5: 3 arms x 5 tasks x 3 runs x a 40-credit limit is 1,800 credits. The expected cost is far lower; a typical
   Konductor run on a coding task costs about 6 credits. Ask for a cap that covers the runs you plan at a realistic
   price, and let the per-run limit protect you from the tail.

3. **Lay out the arms (free).** Three arms, in one `run` command, so every task runs on every arm in the same seeded
   order:

   | Arm | What it is | Why |
   | --- | --- | --- |
   | `old=<base-ref>` | the setup before the change | the baseline |
   | `new=dir:<built-folder>` (or `new=<your-ref>`) | the setup with the change | what you test |
   | `new-aa=dir:<built-folder>` (or `new-aa=<your-ref>`) | the same new setup under a second name | the A/A pair: its gap to `new` is the noise |

   The A/A arm repeats the new setup, not the baseline: the verdict step leaves the baseline out when it looks for
   repeats. See [why the repeat is of setup b](benchmark-an-agent.md#why-the-repeat-is-of-setup-b).

4. **Build and install every arm, start no agent (free):**

   ```bash
   node bench/runner/bench.js run --suite pack --tasks <task-ids> --arms old=<base-ref>,new=dir:<built-folder>,new-aa=dir:<built-folder> --replicates 3 --seed <seed> --budget-credits <cap> --run-credit-limit <per-run-limit> --out <out-dir> --prepare-only
   ```

   `--suite pack` holds every scenario task; use `--suite full` or `--suite lite` for the older coding tasks. The
   preflight table lists each arm with the skills it installs; check that `new` shows your change. `<out-dir>` must
   not be under your home folder.

5. **Run the paired runs (paid, needs an approved cap).** The same command without `--prepare-only`:

   ```bash
   node bench/runner/bench.js run --suite pack --tasks <task-ids> --arms old=<base-ref>,new=dir:<built-folder>,new-aa=dir:<built-folder> --replicates 3 --seed <seed> --budget-credits <cap> --run-credit-limit <per-run-limit> --out <out-dir>
   ```

   `--run-credit-limit` stops one run that passes the limit, and the run is charged at least the limit.
   `--budget-credits` stops new runs as the total nears the cap; a run that carries it past the cap ends the command
   with exit 3.

6. **Resume after a stop (paid).** A cap, an expired login (exit 6) or a crash leaves some cells without a result.
   Run the same command again with `--resume --resume-errors` and a cap for what is left. It reruns only the
   missing and errored cells, and keeps the old attempt beside the new one:

   ```bash
   node bench/runner/bench.js run --suite pack --tasks <task-ids> --arms old=<base-ref>,new=dir:<built-folder>,new-aa=dir:<built-folder> --replicates 3 --seed <seed> --budget-credits <remaining-cap> --run-credit-limit <per-run-limit> --out <out-dir> --resume --resume-errors
   ```

   To add runs later, keep the seed and set `--replicate-offset 3 --replicates 2` for runs 4 and 5.

7. **Judge (the second command is paid).** Hidden tests and checks already scored each run, and a quick read can
   stop there. Judges score what code cannot check, and the verdict uses their score when every arm has it:

   ```bash
   node bench/runner/bench.js judge --run <out-dir> --baseline old --plan
   node bench/runner/bench.js judge --run <out-dir> --baseline old --budget-credits <judge-cap>
   ```

8. **Report (free):**

   ```bash
   node bench/runner/bench.js report --run <out-dir> --baseline old --verdict platform --out <verdict-dir>
   node bench/runner/bench.js contrast --run <out-dir> --base old
   node bench/runner/bench.js report --run <out-dir> --baseline old
   ```

## Reading the result

`<verdict-dir>/verdict.md` gives `new` one word against `old`:

| Word | Meaning for your change |
| --- | --- |
| **KEEP** | the change raised quality by more than the A/A noise, the paired 95% interval is above 0, reliability did not clearly drop, and the cost is at most 2.0x per successful run |
| **DISCARD** | the change lowered quality by the same tests |
| **NOT ENOUGH EVIDENCE** | this test cannot tell. The reasons are printed, for example a gap inside the noise or fewer than 5 task cells. Add tasks or runs, or accept that the change makes no gap this test can see |
| "A/A repeat of new" | the `new-aa` line: the noise, with no verdict. If this line is missing, the two names did not build the same code |

`<out-dir>/contrast.md` shows `new` against `old` per task class: cost, wall clock, tool and subagent calls, hidden
tests, checks and rubric, each with n and a verdict from the noise rule. `<out-dir>/report.md` opens with a
scorecard that rates the whole study `supported`, `indicative` or `anecdotal`; read it before any number.

A change can also cost more or call more tools without a quality gain. Read quality, reliability and cost together:
cheaper with lower quality is not an improvement.

## Appendix

### Stop early when the change clearly hurts

The plain path has no automatic stop rule. To save credits, run one replicate first (`--replicates 1`), read
`contrast`, then add runs with `--replicate-offset`. Stop a task when `new` sits far under `old` and outside the
spread of `new` against `new-aa`. Decide the rule before you look, and write it down.

### The maintainers' wrapper: run-ctx-test.sh

`bench/ops/workspace/run-ctx-test.sh` is the maintainers' wrapper for this test. It runs on one maintainer host and
not on a fresh clone: it needs `KONDUCTOR_WS` (the maintainers' workspace), a frozen baseline arm and its earlier
runs under `/var/tmp`, a pinned `kiro-cli` build checked by sha256, an AWS profile, the paid-queue locks of that
host, and an approved cap written into the script for each test name. Its `--plan` mode is free of model calls but
builds and freezes arms, so it writes state. It is listed with its options in [the ops README](../../ops/README.md).

What it adds over the plain path, and the plain equivalent:

| The wrapper | Plain bench.js |
| --- | --- |
| A plan file `bench/packs/konductor/suites/<test>.manifest.json`: arms, cells (task, arm, runs), cap, per-run limit, stop rule | the flags of step 5 |
| Builds each arm from a base edit set plus a draft commit (`bench/ops/arm-build.sh`, then `cap variant --verify`) and freezes its tree hash | step 1, `cap variant --verify` |
| The A/A cell is the frozen baseline arm, read against that arm's earlier runs | a repeat arm in the same run (step 3) |
| One `bench.js run` per run, with `--run-credit-limit <limit> --run-credit-limit-mode hard`, the same seed and model | one `run` for all cells |
| Before each run, checks the spend so far against the cap and refuses a run the credits left cannot cover | `--budget-credits` |
| A rerun resumes: `--resume --resume-errors` on a cell that left a folder | step 6 |
| A stop rule: a cell stops after a few runs when it is clearly under the baseline; the test stops when the A/A cell drifts | read `contrast` between chunks (above) |
| Its own report of hidden tests, scope tests, overhead and credits | `report --verdict platform` and `contrast` |

### Flags

`--suite`, `--tasks`, `--arms`, `--replicates`, `--replicate-offset`, `--seed`, `--budget-credits`,
`--run-credit-limit`, `--run-credit-limit-mode hard|soft`, `--resume`, `--resume-errors` and `--prepare-only` are
described in [the reference](../reference.md#platform-benchmark). `cap variant` and `cap plan` are in
[capability benchmarking](../reference.md#capability-benchmarking-cap). On engine v3 a run's credits arrive at the
end of a turn, so a run can be charged past its limit before the stop takes effect; leave room for one large run
in the cap.

### Same base, same bench

Build both arms from the same base commit and run them from one bench checkout. Do not move that checkout, update
`kiro-cli` or switch branches while the test runs. `run-config.json` records each arm's ref, commit and content hash;
compare them before you read a gap. To check a new run against a stored earlier one, `compare --base <old-out-dir>
--head <out-dir>` reports regressions and refuses runs that differ in model, tasks, judges or engine; see
[how to read results](../reference.md#how-to-read-results).
