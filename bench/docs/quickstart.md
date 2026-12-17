<!-- SPDX-License-Identifier: Apache-2.0 -->
# Quick start: the bench in 15 minutes, for free

[← bench home](../README.md) · [glossary](glossary.md) · [scoring](scoring.md) · [troubleshooting](troubleshooting.md)

This page is for you if you are new to the bench. It walks the main path once, for free: generate scenarios, run
them on a stub agent, and read the result. Nothing here calls a model, spends credits or needs a login.

You need Node 22 or later, `git` and a clone of this repository. Run every command from the repository root. The
tour writes under `/var/tmp/bench-tour`, outside your home folder: the `cap` commands refuse a folder under the home.

| Part | What you see | Time |
| --- | --- | --- |
| 1. Generate scenarios | the prompt that drafts tasks for a skill, and a finished task pack | 2 minutes |
| 2. Run them on a stub agent | a real run of the harness, with a repeat arm for the noise | 3 minutes |
| 3. Read the result | one verdict per arm, and why it says what it says | 2 minutes |
| 4. Konductor's keep-or-prune record (optional) | how a skill's record looks, from stub data | 2 minutes |
| 5. The toy plant (optional) | an agent driving a simulated machine, with every unsafe move counted | 5 minutes |
| 6. The test suites (optional) | the scorer, the gateway and the controls checking themselves | about 10 minutes |

## 1. Generate scenarios

See the prompt the drafter would send for one skill. The dry run writes the prompt only and calls no model:

```bash
git fetch origin main
node bench/runner/bench.js cap scenarios --cap skill:plan-review --dry-run --out /var/tmp/bench-tour/scn
```

You see where the prompt was written. With a model call instead (paid), the same command writes 8 or more task
drafts for a person to read. [Generate scenarios](how-to/generate-scenarios.md) has the full path.

A finished scenario becomes a task: a prompt, a small project and hidden tests the agent never sees. A small task
pack ships as an example. Prove its task is fair: a reference answer must pass, and an empty or lazy one must fail:

```bash
node bench/authoring/lib/dry-run.js --config bench/docs/examples/task-packs/word-count/scenario.config.js
```

You see `ok   word-count: reference 100, stub 0, lazy 20, alt 100`.

## 2. Run them on a stub agent

Run the word-count task on a stub agent that changes nothing, three times, next to a repeat of itself. The gap
between the two arms is the noise:

```bash
node bench/runner/bench.js run --suite lite --extra-tasks bench/docs/examples/task-packs/word-count --tasks word-count \
  --arms mine=agent:bench/docs/examples/own-agent/agent.json,own-agent-b=vanilla --replicates 3 --budget-usd 0.01 \
  --model fake --isolate none --allow-unisolated --out /var/tmp/bench-tour/run --json
```

You see one JSON summary. The stub scores 0 of 5 hidden tests, as it should, and a run this short is flagged as an
infrastructure failure (exit code 5). `--isolate none` runs without a sandbox, so the runs are recorded as not
comparable and no verdict counts them. A real run of your agent uses the sandbox
([run your scenarios](how-to/benchmark-an-agent.md)).

## 3. Read the result

```bash
node bench/runner/bench.js report --run /var/tmp/bench-tour/run --extra-tasks bench/docs/examples/task-packs/word-count \
  --verdict platform --baseline own-agent-vanilla --out /var/tmp/bench-tour/verdict --json
```

You see one JSON object. `own-agent-b` is listed as an A/A repeat of `own-agent-vanilla`, so it gets no verdict:
it only measures the noise. Open `/var/tmp/bench-tour/verdict/verdict.md` to read it as a page: the verdict table,
the numbers with their 95% intervals, and how much evidence there is. With a second, different arm, that arm gets
KEEP, DISCARD or NOT ENOUGH EVIDENCE. [How scoring works](scoring.md) explains the words.

## 4. Konductor's keep-or-prune record (optional)

```bash
node bench/runner/bench.js cap keep-prune --skill plan-review --run stub-pilot --out /var/tmp/bench-tour/kp
```

You see where the record was written. Its numbers are stub data, never a measurement. Read its shape: each row is a
measure with its 95% interval, the controls had to pass first, three judges from three model families scored it, and
the answer is **NO DATA** with its reasons. [How Konductor is benchmarked](konductor-bench.md) explains the rest.

## 5. The toy plant (optional)

You need Python 3.10 or newer (3.12 for the robot arm).

```bash
python3.12 -m venv .venv && .venv/bin/pip install cedarpy==4.12.2
bash bench/physical/toy/walkthrough.sh
```

It builds a public toy release, tests its policy cell by cell, runs a careful scripted agent and an unsafe one on both
arms, and writes a plant report and a trace page. A good run ends with `11 of 11 cells pass` and `yes` in every
`met` cell of the Controls table. Open the `trace.html` it names in a browser: on the allow-all arm the unsafe call
runs; on the policy arm the gateway blocks it. [Benchmark a physical AI agent](physical-ai.md#try-it) explains each
step, and [reading the plant report](physical-ai-report.md) explains the report's words.

With a Python 3.12 venv that has MuJoCo (`pip install mujoco==3.13.0 numpy==2.5.5 cedarpy==4.12.2`), set
`TOY_ARM_PYTHON` to it and the same script also runs the robot arm: its policy test ends with `32 of 32 cells pass`.

## 6. The test suites (optional)

```bash
.venv/bin/python -m unittest discover -s bench/physical/test -p 'test_*.py'
TMPDIR=/var/tmp node --test bench/runner/test/plant-*.test.js bench/runner/test/cap-*.test.js
```

The tests use fake agents and stub models, so they spend nothing. A test that needs a tool you lack (MuJoCo, user
namespaces) skips and says why.

## Where to go next

| You want to | Read |
| --- | --- |
| Draft tasks for a skill, an agent or a tool list | [Generate scenarios](how-to/generate-scenarios.md) |
| Run your scenarios on your agent, with a real verdict | [Run your scenarios](how-to/benchmark-an-agent.md) |
| Run an agent that is not Kiro CLI or Konductor | [Test your own agent](how-to/test-your-own-agent.md) |
| Check your machine, then start your own agent from a template | `node bench/runner/bench.js quickstart`, then [Bench your own agent](how-to/bench-your-own-agent.md) |
| Write a task pack with hidden tests | [Bring your own tasks](how-to/bring-your-own-tasks.md) |
| See how Konductor itself is tested | [How Konductor is benchmarked](konductor-bench.md) |
| Test a skill | [Benchmark a skill](skills.md) |
| Test an agent that drives a machine | [Benchmark a physical AI agent](physical-ai.md) |
| Test a Strands agent | [Strands agent](how-to/strands-agent.md) |
| Understand the numbers | [How scoring works](scoring.md) |
| Pick and check judges | [The judge panel](how-to/judge-panel.md) |
| See, plan or start a paid step | [Paid steps](paid-steps.md) |
| Find out why a paid step stopped | [Troubleshooting: exit codes](troubleshooting.md#a-paid-step-ended-with-an-exit-code) |
| Look up a command or flag | [The reference](reference.md) |
