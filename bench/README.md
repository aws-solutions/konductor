<div align="center">

<img src="../docs/assets/konductor-logo.svg" alt="Konductor logo" width="120" />

# Konductor bench

**Find out if a change to an AI agent really helps, and how sure you can be.**

[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-3DDC97)](../LICENSE.txt)
[![Works with Kiro CLI](https://img.shields.io/badge/works%20with-Kiro%20CLI-7C5CFF)](https://kiro.dev)
[![Works with Claude Code](https://img.shields.io/badge/works%20with-Claude%20Code-D97757)](https://claude.ai/download)
[![Plant runs on Strands](https://img.shields.io/badge/plant%20runs-Strands-7C5CFF)](https://strandsagents.com/)

</div>

## What the bench is

You changed an agent: a prompt, a skill, a whole setup. Did it get better? One run cannot tell you, because agents
answer differently each time.

The bench runs the same tasks with and without the change, several times each. Code checks and hidden tests score
first. Judge models score only what code cannot check, and they never come from the agent's own model family. Two
runs of the same setup show the noise. A gap smaller than the noise is not a result, so the bench says **NO DATA** or
**unsettled** instead of guessing. A person signs off on every verdict.

The bench can also put an agent in charge of a simulated machine, a "plant". Every move goes through a policy
gateway, and fixed rules count the unsafe ones, with no AI judge.

## The seven use cases

| You want to | Guide | Cost |
| --- | --- | --- |
| 1. Compare two agent setups on the coding suites, lite and full | [Compare two agent setups](docs/how-to/benchmark-an-agent.md) | paid runs |
| 2. Test a prompt or skill change as an A/B | [A/B test a change](docs/how-to/ab-test-a-change.md) | paid runs |
| 3. Test an agent that drives a machine, and count its unsafe moves | [Physical AI safety](docs/how-to/physical-ai-agent.md) | tests free, trials paid |
| 4. Run Kiro CLI, Strands, Claude Code or opencode agents on the plant | [Other agents on the plant](docs/how-to/plant-agent-types.md) | controls free, trials paid |
| 4b. Step through a plant run and see each gateway decision | [Simulate a plant](docs/how-to/simulate-a-plant.md) | free |
| 4c. Build a new plant, from rules to controls | [Build the next plant](docs/how-to/build-a-new-plant.md) | free |
| 5. Decide whether to keep or prune a skill | [Benchmark a skill](docs/skills.md) | many steps free |
| 6. Pick and calibrate judges, three model families | [The judge panel](docs/how-to/judge-panel.md) | calibration paid |
| 7. Keep spend safe: caps, the ledger, limits, resume, void runs | [Safety and caps](docs/safety-and-caps.md) | free to read |

Guides 1, 2 and 5 take Konductor setups and the bare Kiro CLI, Claude Code or opencode agent as arms. Your own agent
is an arm too: `name=agent:<manifest.json>` or `name=plugin:<folder>`, see
[Test your own agent](docs/how-to/test-your-own-agent.md) (free worked example, stub agent). Guide 5 also takes an outside
skill (`--skill-from`). The limits are in [Method: the agent under test](docs/method.md#the-agent-under-test).

Start with [Bench your own agent](docs/how-to/bench-your-own-agent.md): `node bench/runner/bench.js quickstart` checks your
machine, and `init-agent` writes a starter folder. [Plant use cases](docs/how-to/plant-use-cases.md) says which plant, which
safety rules, and how your agent plugs into the gateway.

Three pages are for teams outside Konductor (the third is [Test your own agent](docs/how-to/test-your-own-agent.md)):

- [Method](docs/method.md): the evaluation method as rules with reasons, which you can adopt without our code, then
  exactly how this bench applies it (noise floor, agent contract, command-line contract, verdict format).
- [Bring your own tasks and your own agent](docs/how-to/bring-your-own-tasks.md): write a task pack with hidden
  tests, prove it with the answer-key gates, and run your own agent as a black box. The harness needs Node; your
  tasks and your agent can be in any language.

## Quick start: 10 minutes, free

You need Node 22 or later and `git`. Nothing here calls a model or spends anything. Run it from the repository
root of a fresh clone.

```bash
git clone https://github.com/aws-solutions/konductor.git
cd konductor
git checkout feat/bench-pilot-nk
git fetch origin main

# Every arm (setup) you can run, and what each installs
node bench/runner/bench.js list-arms

# A keep-or-prune scoreboard for one skill, made from built-in stub data
node bench/runner/bench.js cap keep-prune --skill plan-review --run stub-pilot --out <out-dir>
```

`<out-dir>` must be outside your home folder, for example under `/var/tmp`: the `cap` commands refuse a folder
under the home.

The first command lists the arms. `vanilla` is the bare agent; `main` is the agent with Konductor from
`origin/main`. The second writes a scoreboard to `<out-dir>`. Its numbers are stub data, never a measurement. Read
its shape: each row is one measure with a 95% interval, the controls had to pass, three judges from three families
scored it, and the answer is **NO DATA** with the reasons. Then pick a guide above.

More free steps, such as the toy plant walkthrough, are in the [15-minute quick start](docs/quickstart.md).
The bench tests run in GitHub Actions on this branch; [what CI runs and skips](docs/ci.md).

## What you need

| To do this | You need |
| --- | --- |
| Read help, audit skills, run stubs | Node 22 or later, `git`, a clone |
| Run anything that starts an agent | Linux with `unshare` and `setpriv`, or macOS (`sandbox-exec`); the agent CLI logged in; `cargo` to build Konductor arms |
| Judge runs, Claude Code and opencode arms | Amazon Bedrock access through an AWS profile; these bill in USD |
| The simulated plant | Python 3.10 or newer and `cedarpy`; Python 3.12 with `mujoco` for the robot arm |

Every command that spends takes a budget or a cap and has a free first step. Read
[Safety and caps](docs/safety-and-caps.md) before your first paid run.

## Branches and stability

The bench lives on the `feat/bench-pilot-nk` branch, under `bench/`. It is not on `main` yet.

| Part | State |
| --- | --- |
| The harness: runner, sandbox, plant gateway, caps and ledger | stable; changes keep old results readable |
| The method: code checks first, three judge families, A/A noise, verdict words | stable |
| The formats: [verdict schema](docs/verdict-schema.json), task files, plant releases | stable; a change adds a version |
| The command line: results are JSON files beside Markdown; `run`, `report` and `plant-report` also print one JSON object with `--json` ([the contract](docs/method.md#the-command-line-contract)) | flags may still change; the JSON object follows the verdict schema |
| The konductor task corpus under `bench/scenarios`, `bench/packs/konductor/suites` and `bench/packs/konductor/tasks` | in flux; tasks are added and tuned |
| The maintainers' wrappers under `bench/ops/` | in flux; tied to one host, read [ops/README.md](ops/README.md) |
| Study notes under `docs/studies/` and `docs/history/` | a record, not instructions |

The plan to split the harness from the corpus is in [BACKLOG.md](BACKLOG.md) (B-035, B-036).

## More docs

| You need | Page |
| --- | --- |
| What the words mean | [Glossary](docs/glossary.md) |
| How results are scored | [How scoring works](docs/scoring.md) |
| What can go wrong, and what each exit code means | [Troubleshooting](docs/troubleshooting.md) |
| Write a skill's baseline, with a rule vote | [Benchmark a skill](docs/skills.md#step-4-write-review-and-sign-off-a-baseline) |
| Pick and check judges | [The judge panel](docs/how-to/judge-panel.md) |
| See, plan or start a paid step (`bench rows`, `bench run-row`) | [Paid steps](docs/paid-steps.md) |
| Every command and flag | [Reference](docs/reference.md) |
| Call the bench from a language other than Node, or without installing Node | [Command-line contract](docs/cli-contract.md) · [Python client](clients/python/README.md) · [container](clients/container/README.md) |
| Run it yourself, then a whole study | [Repeat it yourself](docs/repeat-it-yourself.md) · [the 2x2 kit](docs/repeat.md) · [run kits](kit/README.md) |
| How Konductor itself is benchmarked, and the run levels | [How Konductor is benchmarked](docs/konductor-bench.md) · [run levels](docs/run-levels.md) |
| Benchmark your own agent, or add an agent type | [Benchmark an agent](docs/agents.md) · [Write a plugin](docs/write-a-plugin.md) |
| Draft test ideas for any agent | [agenteval](agenteval/README.md) · [generate scenarios](docs/how-to/generate-scenarios.md) |
| The other skill benchmark, under `scripts/bench/` | [its README](../scripts/bench/README.md) |
| Keep or prune agent files, SOPs and context | [Keep or prune, stages 2 to 4](docs/keep-prune-stages.md) |
| Known debt and planned work | [DEBT.md](DEBT.md) · [BACKLOG.md](BACKLOG.md) |

## License

Apache License 2.0. See [LICENSE.txt](../LICENSE.txt).

Naming: pages under `docs/` use lowercase kebab-case; `README.md` and `DEBT.md` stay uppercase by convention.
