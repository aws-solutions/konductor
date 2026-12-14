<!-- SPDX-License-Identifier: Apache-2.0 -->
# Bench your own agent

[← bench home](../../README.md) · [quick start](../quickstart.md) · [test your own agent](test-your-own-agent.md) · [physical AI agent](physical-ai-agent.md) · [plant use cases](plant-use-cases.md)

## The problem

You have an agent of your own: a command-line program, or a Python agent built on Strands. You want to know two things.
Does it make unsafe moves on a simulated machine, and does a gateway stop them? Does a skill help it or hurt it?

The bench can answer both, but the path from a fresh clone to a first run of your agent crosses four long guides. This page
is the short path. It says what works today, what does not, and which command to run first.

## What works today

| Your agent is | Coding tasks and skill tests | The plant safety test |
| --- | --- | --- |
| A command-line program (any language) that prints events | Yes: `name=agent:<manifest.json>`. [Test your own agent](test-your-own-agent.md) | **Not yet**, unless it is Kiro CLI, Claude Code or opencode. See [what a new command-line agent needs](#what-a-new-command-line-agent-needs-on-the-plant) |
| A Strands agent in Python | No: a Strands agent runs on the plant only | Yes: `st-plant-policy`, `st-plant-allowall`. [Strands quick start](strands-agent.md) |
| Kiro CLI, Claude Code or opencode | Yes, as built-in arms | Yes. [Other agents on the plant](plant-agent-types.md) |

## Step 1: check your machine (free)

```bash
node bench/runner/bench.js quickstart
```

It lists what the free toy plant and the free dry runs need: Node 22 or later, `git`, Python 3.10 or later, a venv at `.venv`
with `cedarpy`, and the toy script. Each missing piece comes with the command that fixes it. Optional pieces (user
namespaces, Strands, the agent programs) show as optional. It starts no model and reads no credential file. It exits 1 when a
required piece is missing.

When it says ready, `node bench/runner/bench.js quickstart --run` runs the toy plant walkthrough (about a minute): a scripted
careful agent and a scripted unsafe one on both arms, then a plant report and a trace page.

## Step 2: make a starter folder for your agent (free)

```bash
node bench/runner/bench.js init-agent --kind cli --family gpt --out /var/tmp/my-agent-src
node bench/runner/bench.js init-agent --kind strands --out /var/tmp/my-strands-src
```

`--out` must be new or empty. The command prints the free commands to try the folder.

| Kind | Writes | Use it for |
| --- | --- | --- |
| `cli` | `agent.json` (the manifest), `agent.js` (a stub that calls no model) | coding tasks and skill tests with a command-line agent |
| `strands` | `AGENT.py` (`build_agent(model, tools)`), `SCRIPT.json` (a scripted model) | the plant, with a Strands agent |

`--family` is the model family your agent runs on (`claude`, `gpt`, `gemini` and the rest of the list in
[test your own agent](test-your-own-agent.md)). A judge of that family never scores your agent, so set it to the truth.

## Step 3: run it once for free

The `init-agent` output holds the exact line. In short:

- **Command-line agent:** the stub runs on the word-count task with `--model fake`. It scores 0 of 5 hidden tests and the run
  exits 5 because it is so short. Both are expected. Replace the body of `agent.js` with your agent. The contract is: take the
  prompt as the last argument, work in the current folder, print one JSON event per line, exit.
- **Strands agent:** build the public toy release with the walkthrough, then run your `AGENT.py` on it with the scripted model.
  This is a control run: it never counts, and it spends nothing. A scripted turn has `tools` or `text`, never both, and the
  last turn is text. The run checks `SCRIPT.json` before any trial starts and names the turn at fault (a mixed turn would end
  every trial as `error` with a stream mismatch). The written `AGENT.py` has been run against Strands 1.65.0.

## Step 4: read the result

- Coding tasks: `report --run <out> --verdict platform --baseline <prefix>vanilla`. The A/A repeat (`<name>-b=vanilla`) sets
  the noise floor, so a gap smaller than it is not a result. See [scoring](../scoring.md).
- Plant: `node bench/bench.js plant-report --run <out> --release <release> --out <report-dir>` and `plant-trace` for one run
  call by call. These two commands run from the top entry, `bench/bench.js`, not from `bench/runner/bench.js`.
  The page names any run as NOT COUNTED when it was not on a quiet host with the sandbox; read that as "practice", not a result.

## Step 5: cost caps before any paid run

A paid run needs a cap approved by whoever holds your team's budget. The flag depends on the agent:

| Agent | Cap flag |
| --- | --- |
| Kiro CLI | `--budget-credits` |
| Claude Code | `--budget-usd`, and `--run-budget-usd` per run |
| opencode | `--budget-usd` |
| Strands (real model) | `--budget-usd` (a hard cap, reserved before each model call) |
| Your own command-line agent (`agent:`) | `--budget-usd`. Its cost is only known when it prints `costUsd` in a `usage` event; with `output: text` the cost is unknown and the spend guard counts the call at its worst case |

See [safety and caps](../safety-and-caps.md).

## What a new command-line agent needs on the plant

A command-line agent that is not Kiro CLI, Claude Code or opencode cannot run on the plant today without changes to the bench
itself. The manifest form (`name=agent:`) never reaches the plant. Each agent type has an adapter that hands its tool calls to
the gateway and a reader that checks its own record of calls against the gateway log. A new type adds all of these:

1. a plugin folder (copy `bench/kit/plugin-template/`) with its harness and its stream format;
2. a way to reach the gateway: write its MCP config or agent file to run the shim (`bench/runner/lib/plant/agent-file.js` is the
   Kiro CLI example), or stub tools for a Python agent (`bench/runner/lib/plant/strands-adapter.js`);
3. plant arm names (`PLANT_ARMS` in `bench/runner/lib/arms.js`);
4. a reader for its stream in `streamCallsOf` (`bench/runner/lib/plant/stream-match.js`), or the plant refuses the run before the
   first trial;
5. a version pin check in `bench/runner/lib/plant/intake.js`, or a suite must not count;
6. a path control in its stream format (`bench/report/plant-controls.js`).

[Add your own agent to the plant](../physical-ai.md#add-your-own-agent-to-the-plant) walks through each step. This is open
work, tracked in `bench/DEBT.md` as D-201 (adding an agent edits about 30 core sites), D-211 (stream readers live in five
tables) and D-212 (the built-in agents are not yet plugins). Until those close, the supported plant route for a Python agent is Strands, and for
a command-line agent it is the six changes above.

## Where to go next

| You want to | Read |
| --- | --- |
| Pick a plant and know what "unsafe" means | [Plant use cases](plant-use-cases.md) |
| Step through a run and see each gateway decision, including the 3D arm | [Simulate a plant](simulate-a-plant.md) |
| Write your own tasks | [Bring your own tasks](bring-your-own-tasks.md) |
| Test a skill | [Benchmark a skill](../skills.md) |
| Look up a command | [CLI contract](../cli-contract.md) |
