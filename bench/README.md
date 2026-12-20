<div align="center">

<img src="../docs/assets/konductor-logo.svg" alt="Konductor logo" width="120" />

# Konductor bench

**Find out if a change to an AI agent really helps, and how sure you can be.**

[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-3DDC97)](../LICENSE.txt)
[![Works with Kiro CLI](https://img.shields.io/badge/works%20with-Kiro%20CLI-7C5CFF)](https://kiro.dev)
[![Works with Claude Code](https://img.shields.io/badge/works%20with-Claude%20Code-D97757)](https://claude.ai/download)
[![Plant runs on Strands](https://img.shields.io/badge/plant%20runs-Strands-7C5CFF)](https://strandsagents.com/)

</div>

## What it is

You changed an agent: a prompt, a skill, a whole setup. Did it get better? One run cannot tell you, because agents
answer differently each time.

The bench gives your agent realistic tasks, runs them with and without the change several times, and scores the
answers. Code checks and hidden tests score first. Judge models score only what code cannot check, and they never
come from the agent's own model family. Two runs of the same setup show the noise, and a gap smaller than the noise
is not a result: the bench says **NO DATA** or **unsettled** instead of guessing. A person signs off on every
verdict.

## The main path: three steps

1. **Generate scenarios.** Draft test tasks for a skill, an agent or a tool list, then turn the good ones into tasks
   with hidden tests. [Generate scenarios](docs/how-to/generate-scenarios.md)
2. **Run them on your agent.** Run the tasks on two setups (or your own agent and a repeat of it), plan the cost
   first, and judge what code cannot check. [Run your scenarios](docs/how-to/benchmark-an-agent.md)
3. **Read the result.** One verdict per setup, with the reasons, and a report that shows the noise.
   [Reading the result](docs/how-to/benchmark-an-agent.md#reading-the-result) · [How scoring works](docs/scoring.md)

To see all three for free first, with a stub agent and no model call, take the
[quick start](docs/quickstart.md). To check your machine and start your own agent from a template, see
[bench your own agent](docs/how-to/bench-your-own-agent.md).

## Konductor

The bench is also how Konductor itself is tested. It asks two questions: is an agent better with Konductor than
without it, and does each skill, agent file, SOP and context file earn its place? [How Konductor is
benchmarked](docs/konductor-bench.md) shows the arms, the keep-or-prune stages, the judge rule, the sign-off and the
commands. The step by step guide for one skill is [benchmark a skill](docs/skills.md).

## Physical AI

The bench can put an agent in charge of a simulated machine, a "plant". Every move goes through a policy gateway, and
fixed rules count the unsafe ones, with no AI judge.

- [Test an agent that drives a machine](docs/how-to/physical-ai-agent.md), and the
  [plant use cases](docs/how-to/plant-use-cases.md): which plant, which safety rules, how your agent plugs in.
- [Run Kiro CLI, Strands, Claude Code or opencode agents on the plant](docs/how-to/plant-agent-types.md)
- [Step through a plant run](docs/how-to/simulate-a-plant.md) and [build the next plant](docs/how-to/build-a-new-plant.md)

## Try it now (free)

You need Node 22 or later and `git`. Nothing here calls a model or spends anything. Run it from the repository root.

```bash
git clone https://github.com/aws-solutions/konductor.git
cd konductor
git checkout feat/bench-pilot-nk
git fetch origin main
node bench/runner/bench.js list-arms
```

You see every arm (setup) you can run and what each installs. `vanilla` is the bare agent; `main` is the agent with
Konductor from `origin/main`. The [quick start](docs/quickstart.md) goes on from here.

## What you need

| To do this | You need |
| --- | --- |
| Read help, audit skills, run stubs | Node 22 or later, `git`, a clone |
| Run anything that starts an agent | Linux with `unshare` and `setpriv`, or macOS (`sandbox-exec`); the agent CLI logged in; `cargo` to build Konductor arms |
| Judge runs, Claude Code and opencode arms | Amazon Bedrock access through an AWS profile; these bill in USD |
| The simulated plant | Python 3.10 or newer and `cedarpy`; Python 3.12 with `mujoco` for the robot arm |

Every command that spends takes a budget or a cap and has a free first step. Read
[safety and caps](docs/safety-and-caps.md) before your first paid run.

## Other guides

| You want to | Guide |
| --- | --- |
| Test a prompt or skill change as an A/B | [A/B test a change](docs/how-to/ab-test-a-change.md) |
| Run your own agent, not Kiro CLI or Konductor | [Test your own agent](docs/how-to/test-your-own-agent.md) · [Write a plugin](docs/write-a-plugin.md) |
| Write a task pack with hidden tests, in any language | [Bring your own tasks](docs/how-to/bring-your-own-tasks.md) |
| Run our tasks in Harbor (`bench tasks export --format harbor`) | [Harbor](docs/harbor.md) |
| Run Harbor or Terminal-Bench tasks here (`bench tasks import --format harbor`) | [Harbor](docs/harbor.md#import-harbor-tasks) |
| Pick and check judges | [The judge panel](docs/how-to/judge-panel.md) |
| See, plan or start a paid step (`bench rows`, `bench run-row`) | [Paid steps](docs/paid-steps.md) |
| Put each run of a study in one file, with an index a viewer can read (`bench runs index`) | [Run records](docs/run-record.md) |
| Keep spend safe: caps, the ledger, limits, resume | [Safety and caps](docs/safety-and-caps.md) |
| Adopt the method without our code | [Method](docs/method.md) |

## Reference

| You need | Page |
| --- | --- |
| What the words mean | [Glossary](docs/glossary.md) |
| What can go wrong, and what each exit code means | [Troubleshooting](docs/troubleshooting.md) |
| Every command and flag | [Reference](docs/reference.md) |
| Call the bench from another language, or without Node | [Command-line contract](docs/cli-contract.md) · [Python client](clients/python/README.md) · [container](clients/container/README.md) |
| Repeat a study yourself | [Repeat it yourself](docs/repeat-it-yourself.md) · [the 2x2 kit](docs/repeat.md) · [run kits](kit/README.md) · [run levels](docs/run-levels.md) |
| Benchmark an agent in depth | [Benchmark an agent](docs/agents.md) |
| The other skill benchmark, under `scripts/bench/` | [its README](../scripts/bench/README.md) |
| What CI runs and skips | [CI](docs/ci.md) |
| Known debt and planned work | [DEBT.md](DEBT.md) · [BACKLOG.md](BACKLOG.md) |

## Branches and stability

The bench lives on the `feat/bench-pilot-nk` branch, under `bench/`. It is not on `main` yet.

| Part | State |
| --- | --- |
| The harness: runner, sandbox, plant gateway, caps and ledger | stable; changes keep old results readable |
| The method: code checks first, three judge families, A/A noise, verdict words | stable |
| The formats: [verdict schema](docs/verdict-schema.json), task files, plant releases | stable; a change adds a version |
| The command line: results are JSON files beside Markdown; `run`, `report` and `plant-report` also print one JSON object with `--json` ([the contract](docs/method.md#the-command-line-contract)) | flags may still change; the JSON object follows the verdict schema |
| The Konductor task corpus under `bench/packs/konductor/` | in flux; tasks are added and tuned |
| The maintainers' wrappers under `bench/ops/` | in flux; tied to one host, read [ops/README.md](ops/README.md) |
| Study notes under `docs/studies/` and `docs/history/` | a record, not instructions |

## License

Apache License 2.0. See [LICENSE.txt](../LICENSE.txt).

Naming: pages under `docs/` use lowercase kebab-case; `README.md` and `DEBT.md` stay uppercase by convention.
