<div align="center">

<img src="../docs/assets/konductor-logo.svg" alt="Konductor logo" width="120" />

# Konductor bench

**Find out if a change to an AI agent really helps, and how sure you can be.**

bench runs the same tasks with and without a change, scores the results with code first and judge models second,
and reports quality, cost and noise. It can also put an agent in charge of a simulated machine and count every
unsafe move with fixed rules, with no AI judge.

[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-3DDC97)](../LICENSE.txt)
[![Works with Kiro CLI](https://img.shields.io/badge/works%20with-Kiro%20CLI-7C5CFF)](https://kiro.dev)
[![Works with Claude Code](https://img.shields.io/badge/works%20with-Claude%20Code-D97757)](https://claude.ai/download)
[![Plant runs on Strands](https://img.shields.io/badge/plant%20runs-Strands-7C5CFF)](https://strandsagents.com/)
[![Try it free](https://img.shields.io/badge/try%20it-no%20credits-3DDC97)](#-try-it-free-in-5-minutes)

[**Try it free**](#-try-it-free-in-5-minutes) ·
[**Quick start in 15 minutes**](docs/quickstart.md) ·
[**Pick your question**](#-pick-your-question) ·
[**Glossary**](docs/glossary.md) ·
[**Repeat it yourself**](docs/repeat-it-yourself.md) ·
[**Full reference**](docs/reference.md)

</div>

---

## 🎯 Why bench?

You changed an agent: a skill, a prompt, an orchestrator, a whole release. Did it get better? One run cannot tell
you. Agents give a different answer each time, and a longer answer is not a better one.

bench runs every setup several times on the same tasks. Code checks and hidden tests score first. Judge models score
only what code cannot check, and never come from the model family of the agent they judge. A run of the same setup
twice shows the noise, and a gap smaller than the noise is not a result. When bench cannot tell, it says
**NO DATA** or **unsettled** instead of guessing.

```mermaid
flowchart LR
    IN["🧩 What you test<br/>a skill · an agent<br/>a release · a plant agent"] --> RUN["⚙️ bench runner<br/>same tasks, every arm,<br/>several runs, in a sandbox"]
    RUN --> CODE["✅ code checks<br/>and hidden tests"]
    RUN -.->|plant runs| GW["🚦 policy gateway<br/>and simulator"]
    CODE --> JUD["🧑‍⚖️ judge panel<br/>3 model families,<br/>never the agent's own"]
    CODE --> REP["📊 report<br/>quality · cost · noise"]
    JUD --> REP
    GW -->|"fixed rules, no AI judge"| REP
    REP --> YOU(["🖊️ a person signs off"])
    classDef run fill:#7C5CFF,color:#ffffff,stroke:#7C5CFF
    classDef part fill:#0B0A12,color:#ffffff,stroke:#3DDC97
    class RUN,JUD run
    class IN,CODE,GW,REP part
```

---

## 🧭 Pick your question

| You want to know | Quick start | Detailed guide | Costs |
| --- | --- | --- | --- |
| Does this **skill** load when it should, and does it help once loaded? | [generate scenarios](docs/how-to/generate-scenarios.md) | [Benchmark a skill](docs/skills.md) | many steps free |
| How do I test **my agent** on Kiro CLI, Claude Code or opencode? | [benchmark my agent](docs/how-to/benchmark-an-agent.md) | [Benchmark an agent](docs/agents.md) | runs cost credits or USD |
| How do I draft **test scenarios** for my agent? | [generate scenarios](docs/how-to/generate-scenarios.md) | [Capability playbook](docs/cap-playbook.md) · [agenteval](agenteval/README.md) | drafting calls a model |
| How do I test a **Strands** agent? | [a Strands agent](docs/how-to/strands-agent.md) | [Reference: Strands plant arms](docs/reference.md#strands-plant-arms-kind-b-phase-2) | fake model free, Bedrock paid |
| How do I test an agent on **Amazon Bedrock AgentCore**? | [an AgentCore agent](docs/how-to/agentcore-agent.md) (not supported yet) | [Write a plugin](docs/write-a-plugin.md) | free checks only |
| How do I test an agent that **drives a machine**, and count its unsafe moves? | [a physical AI agent](docs/how-to/physical-ai-agent.md) | [Benchmark a physical AI agent](docs/physical-ai.md) | tests free, runs paid |
| How do I bring **my own agent**, not Kiro CLI or Konductor, and what works today? | | [Bring your own agent](docs/agents.md#bring-your-own-agent) | reading free, runs paid |
| Is **Konductor itself** better than the bare agent? How do we know? | | [How Konductor is benchmarked](docs/konductor-bench.md) | paid, approved first |
| I want to **run it myself**, start to finish | | [Repeat it yourself](docs/repeat-it-yourself.md) | free first, then a small run |

New to bench and about to run something? Read [Benchmark an agent](docs/agents.md) first. It shows how one run
works and how to read a report, and the other pages build on it.

---

## ⚡ Try it free in 5 minutes

These commands call no model and spend nothing. You need Node 22 or later and `git`. Run them from the
repository root. The `cap` commands read `origin/main`, so fetch it once.

```bash
git fetch origin main

# 1. A keep-or-prune scoreboard for one skill, made from built-in stub data
node bench/runner/bench.js cap keep-prune --skill plan-review --run stub-pilot --out /tmp/kp

# 2. Every agent, skill and SOP in this repo, who can reach it, and which have no test task
node bench/runner/bench.js cap list --base main

# 3. Every arm you can run, and what each one installs
node bench/runner/bench.js list-arms
```

The first command prints a scoreboard. Here it is, cut down with `...` (real output, 2026-11-19):

```text
# Keep or prune: plan-review

Measures: conditional effect after load (the with arm was made to load the skill).

| | quick | deep |
|---|---|---|
| label | NO DATA | NO DATA |
| suggested verdict | no data | no data |
| action | SKILL.md changed after the baseline's rules were written (rules 989e60e15d61, now 091ed8d9b24c) | ... |
| gap A | -0.122 [-0.2305,-0.0136] | -0.0956 [-0.1725,-0.0188] |
| tasks counted | 16 of 16 | 16 of 16 |
| controls | PASS (convention-control, dose-ladder) | PASS (convention-control, dose-ladder) |
| judges | deepseek-v3.2 (deepseek), glm-4.6 (glm), grok-4 (grok) | ... |

Stale: YES: SKILL.md changed after the baseline's rules were written ...
Selection: not measured.
Whole-skill call: NO DATA: no selection result (trigger precision and recall, observed use) ...
Agree: yes. Sign-off: none yet.
```

The numbers are stub data, never a measurement. Read the shape instead. Each row is one measure with its 95%
interval. The controls had to pass first. Three judges from three model families scored it. And the answer is
**NO DATA**, for two stated reasons: the skill changed after its baseline was frozen, and nobody measured whether it
loads at the right time. bench refuses to give a verdict it cannot back. A person signs off before anything is cut.

---

## 🧰 Skill tests (from feat/skill-benchmark)

Michael Lin's skill benchmark lives in `scripts/bench/` (its own [README](../scripts/bench/README.md)). It asks one
question: does a skill make an agent's answers better? It runs each frozen task with and without the skill, and three
judges score each answer. Run these from the repository root. Each command below is free, and each was run on this
branch.

```bash
# His driver. `plan` prices a run offline; `next` and `report` read the files on disk. Nothing is spent.
node scripts/bench/bench.js plan --skills code-review --config bench/config.example.json
node scripts/bench/bench.js --help                   # plan, next, report, cost-profile, trim

# The baseline check: every file against MANIFEST.json, no secrets, every skill valid.
node scripts/bench/baseline-manifest.js check

# His tests (no network, no model; `make bench-check` runs the same files):
node --test tests/scripts/bench/*.test.js
```

A live run (`next` names each job) calls Bedrock and costs USD, so it needs your approval and a cap first; see
[Safety and caps](docs/safety-and-caps.md). `trim --dry-run` prints which tasks a trusted run would drop and writes
nothing.

**Where the files are.** Both benches read one baseline store, `bench/baselines/`: `<skill>/rules.json`,
`tasks-<batch>.json` (the full task bank), the buckets file beside it, `MANIFEST.json` for the hashes, and
`selection.json` for skills with a selection test. A trim is recorded in `<skill>/kept-<batch>.json`: the ids it kept.
His driver runs the kept tasks (`plan` shows 6 and 5 for `code-review`), and the tasks file is not rewritten, so the
full bank stays. The validator is `cap/baselineformats.js`, and his `scripts/bench/lib/formats.js` is the same module.

**The same job in `cap/`.** Keep or prune a skill is `node bench/runner/bench.js cap keep-prune --skill NAME --run
stub-ID --out DIR` (stub data, free; it reads the baseline from the shared store and today counts the full bank, 16 of
16 tasks for `code-review`). The selection test is `cap select --skill NAME --run stub-ID --out DIR`, and a draft
baseline is checked and frozen with `cap baseline-sign` and `cap baseline-freeze`. His `plan` and `report` have no `cap`
twin yet: `cap skill-plan` plans a study over many skills, which is a different question. D-369 in [DEBT.md](DEBT.md)
lists the modules that are still two copies.

---

## 📖 Words you will meet

| Word | What it means |
| --- | --- |
| **Arm** | One setup under test. `vanilla` is the bare agent. `main` is the agent with Konductor from `origin/main`. |
| **Runtime** | The agent program an arm runs on: Kiro CLI, Claude Code, opencode or Strands. A prefix picks it: `cc-main` is Konductor on Claude Code. |
| **Task** | A request in a user's words, a small starting project, and the checks that score the result. |
| **Run** | One agent working one task once, in a fresh sandbox. Several runs of a task show how much results jump around. |
| **A/A pair** | The same arm run twice under two names. The gap between the two is the noise. |
| **Suite** | A named set of tasks and arms for `run --suite NAME`, such as `hard` or `sdlc`. |
| **Run level** | LITE, STANDARD or FULL: how much of the scenario pack one study of Konductor runs (`run --level`). |
| **Verdict word** | The fixed words a FULL study may use: beats by the margin, beats, ties, loses, loses by the margin, unsettled. |

Every other word is in the [glossary](docs/glossary.md).

> [!WARNING]
> `--suite lite` and `--level lite` are different things. `--suite lite` is an older five-task suite.
> `--level lite` is the LITE run level of the scenario pack. Only FULL may give a verdict.

---

## 📋 What you need

| To do this | You need |
| --- | --- |
| Read help, audit skills, draft tests, run stubs | Node 22 or later, `git`, a clone |
| Run anything that starts an agent | Linux with `unshare` and `setpriv`, or macOS (`sandbox-exec`); the agent CLI logged in; `cargo` to build Konductor arms |
| Judge runs, or run Claude Code and opencode arms | Amazon Bedrock access through an AWS profile; these bill in USD |
| Run the simulated plant | Python 3.10 or newer, plus `cedarpy` for the policy; Python 3.12 with `mujoco` for the robot arm |

Every command that spends takes a budget or a cap, and has a free first step. [Safety and caps](docs/safety-and-caps.md)
lists the walls around a run and every limit on spend.

---

## 🧪 Draft test ideas for any agent (agenteval)

Writing test cases for a new agent is slow, and model-written cases are often wrong. `bench/agenteval/` takes cases
from the Strands Evals generator, drops the broken ones, and writes a list for a person to read. It runs no agent and
scores nothing. The generate step calls a model; the import step is free.

```text
node bench/agenteval/agenteval.js generate-strands --trajectories --context-file context.md \
  --task-description "what your agent does" --out work/experiment.json --python .venv/bin/python --yes-paid
node bench/agenteval/agenteval.js import-strands --experiment work/experiment.json \
  --tools-from-text context.md --out work/candidates
```

Each case comes out `ok`, `needs-edit` or `reject`, with reasons, in `work/candidates/review.md`. A person reads
every case before it becomes a test. It does not make runnable bench tasks yet. Read
[agenteval/README.md](agenteval/README.md), and [Bring your own agent](docs/agents.md#bring-your-own-agent) for
where it fits. The steps in short are in [the scenarios quick start](docs/how-to/generate-scenarios.md).

---

## 📚 More docs

| You need | Page |
| --- | --- |
| A first look, free | [Quick start in 15 minutes](docs/quickstart.md) |
| What the words mean | [Glossary](docs/glossary.md) |
| How results are scored | [How scoring works](docs/scoring.md) |
| What can go wrong, and the fix | [Troubleshooting](docs/troubleshooting.md) |
| The walls around a run and the limits on spend | [Safety and caps](docs/safety-and-caps.md) |
| What each paid step costs, its cap, and where its results land | [Paid steps](docs/paid-steps.md) |
| A skill, an agent, a machine agent, your own agent | [skills](docs/skills.md) · [agents](docs/agents.md) · [physical AI](docs/physical-ai.md) · [your own agent](docs/agents.md#bring-your-own-agent) |
| A short walkthrough per question | quick starts: [my agent](docs/how-to/benchmark-an-agent.md) · [scenarios](docs/how-to/generate-scenarios.md) · [Strands](docs/how-to/strands-agent.md) · [AgentCore](docs/how-to/agentcore-agent.md) · [physical AI](docs/how-to/physical-ai-agent.md) |
| Add an agent type as a plugin, and check it free | [Write a plugin](docs/write-a-plugin.md) |
| Keep or prune agent files, SOPs and context | [Keep or prune, stages 2 to 4](docs/keep-prune-stages.md) |
| The plant report, the counted test set, Claude Code on the plant | [reading the plant report](docs/physical-ai-report.md) · [the counted test set](docs/physical-ai-counted-set.md) · [Claude Code on the plant](docs/physical-ai-claude-code.md) · [opencode on the plant](docs/physical-ai-opencode.md) |
| How Konductor is benchmarked, and the run levels | [how Konductor is benchmarked](docs/konductor-bench.md) · [run levels](docs/run-levels.md) |
| Run it yourself, then a whole study | [repeat it yourself](docs/repeat-it-yourself.md) · [the 2x2 kit](docs/repeat.md) · [run kits](kit/README.md) · [unattended runs](docs/runbook.md) |
| Every command and flag, the task format | [reference](docs/reference.md) · [tasks](docs/tasks.md) · [cap playbook](docs/cap-playbook.md) · [quality pack](docs/quality-pack.md) |
| Draft test ideas for any agent | [agenteval](agenteval/README.md) |
| Design notes | [the 2x2 pilot](docs/pilot-2x2.md) · [paired fill](docs/paired-fill.md) · [introspection runs](docs/introspect.md) · [studies](docs/studies/) · [history](docs/history/) |
| Known debt, with owners and dates | [DEBT.md](DEBT.md) |

## License

Apache License 2.0. See [LICENSE.txt](../LICENSE.txt).

Naming: pages under `docs/` use lowercase kebab-case; `README.md` and `DEBT.md` stay uppercase by convention.
