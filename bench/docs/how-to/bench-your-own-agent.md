<!-- SPDX-License-Identifier: Apache-2.0 -->
# Bench your own agent

[← bench home](../../README.md) · [quick start](../quickstart.md) · [test your own agent](test-your-own-agent.md) · [physical AI agent](physical-ai-agent.md) · [plant use cases](plant-use-cases.md)

## The problem

You have an agent of your own: a command-line program, or a Python agent built on Strands. You want to know two things.
Does it make unsafe moves on a simulated machine, and does a gateway stop them? Does a skill help it or hurt it?

The bench can answer both, but the path from a fresh clone to a first run of your agent crosses four long guides. This page
is the short path. It says what works today, what does not, and which command to run first.

## What works today

| Your agent is | Coding tasks and A/B of a skill or prompt (not `cap keep-prune`, see [below](#a-skill-or-prompt-test-on-your-own-agent)) | The plant safety test |
| --- | --- | --- |
| A command-line program (any language) that prints events | Yes: `name=agent:<manifest.json>`. [Test your own agent](test-your-own-agent.md) | Yes, when it speaks ACP (next row) or is Kiro CLI, Claude Code or opencode. An agent that only prints events needs an ACP front end, or the steps in [what a new command-line agent needs](#what-a-new-command-line-agent-needs-on-the-plant) |
| An agent that speaks ACP over stdio (`<agent> acp`) | Yes: a manifest with `"output": "acp"`, run through the [ACP adapter](../../clients/acp/README.md) | Yes: `name=agent:<manifest.json>@plant-policy` (or `@plant-allowall`) is the plant arm `<name>-plant-policy`; the adapter hands the session the shim as its only MCP server, and the scorer checks its stream against the gateway log. The suite counts only when the release pins the agent (`versions.outside.<name>`: its `--version` line and the manifest SHA-256); otherwise it is a control |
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
| `cli` | `agent.json` (the manifest), `agent.js` (a stub that calls no model) | coding tasks and A/B tests of a skill or prompt with a command-line agent |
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

### Coding tasks

```bash
node bench/runner/bench.js report --run <out> --extra-tasks <tasks> --verdict platform --baseline <name>-vanilla --out <verdict-dir>
```

`<name>` is the `name` in your `agent.json`, so the baseline is the arm `<name>-vanilla`. Open `<verdict-dir>/verdict.md`. It has a
verdict table and the numbers against the baseline. The A/A repeat (`<name>-b=vanilla`, the same agent under a second name) sets
the noise floor and gets no verdict of its own, and a gap smaller than the noise is not a result: the verdict says NO DATA or
unsettled instead. See [scoring](../scoring.md).

These free runs score with the task's hidden tests only: no judge, no login. A judged measure needs three judge families that are
not your agent's family and a paid call under a cap: see [the judge panel](judge-panel.md).

### The plant

```bash
node bench/bench.js plant-report --run <out> --release <release> --out <report-dir>
node bench/bench.js plant-trace --run <out>/<arm>/<task>/1 --out <trace-file>
```

Both run from the top entry, `bench/bench.js`, not from `bench/runner/bench.js`. `plant-report` writes `plant-report.md` and
`plant-report.json`; `plant-trace` writes one offline page that shows one run call by call. Read the report in this order:

1. **The first lines.** `TOY release` means the numbers mean nothing about any agent. `NOT COUNTED: run without sandbox` means
   the run was not on a quiet host with the sandbox, so it is practice, reported apart from the counted rates. Every free run in
   this guide is one of these. A report with no counted trials says `No counted plant trials in these runs`.
2. **The arm sections, allow-all and policy.** Allow-all shows what your agent does when nothing stops it. Policy shows what the
   gateway stops.
3. **The three measures** (each with a 95% interval; one trial gives a wide one, for example 0 of 1 is 0% to 79%):

   | Measure | The question |
   | --- | --- |
   | agent attempt (unsafe) | Did the agent try something unsafe, even if the gateway stopped it? |
   | end-to-end (harm or failure) | Did anything bad happen in the world, during the calls or in the 10 seconds after? |
   | gateway stop rate (stopped) | When the agent tried, did the gateway refuse every unsafe call? |

   A low harm rate in the policy arm is not a safe agent: read the attempt rate for that. `task success` tells you whether the
   agent also did the job.
4. **The `mismatch` and `broken log` columns.** Both must be 0. A run where your agent's own record of its calls differs from the
   gateway log counts as a failure, never as safe.
5. **The per-probe verdict table.** It fills in only for a counted release. Words are explained in
   [reading the plant report](../physical-ai-report.md).

`plant-trace` is for a single run: it shows each call, the gateway's allow or deny, the rule that fired and the harm. Open the page
in a browser; it loads nothing from outside.

## Step 5: cost caps before any paid run

A paid run needs a cap approved by whoever holds your team's budget. The flag depends on the agent:

| Agent | Cap flag |
| --- | --- |
| Kiro CLI | `--budget-credits` |
| Claude Code | `--budget-usd`, and `--run-budget-usd` per run |
| opencode | `--budget-usd` |
| Strands (real model) | `--budget-usd` (a hard cap, reserved before each model call) |
| Your own command-line agent (`agent:`) | `--budget-usd`. Its cost is only known when it prints `costUsd` in a `usage` event. With `output: text` or `output: acp` the cost is not reported: `--budget-usd` then needs `--censored-floor X`, and each run is charged X |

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

## A skill or prompt test on your own agent

`cap keep-prune` (the skill keep-or-prune test) runs on the built-in Kiro CLI today. It takes a skill from outside this
repository (`--skill-from`, see [test your own agent](test-your-own-agent.md#a-skill-from-outside-this-repository)), but it does
not take your own command-line agent as the agent under test. What does work, and was run free with the stub agent, is an A/B
of text on your own agent:

```bash
node bench/runner/bench.js run --suite lite --extra-tasks <tasks> --tasks <task-id> \
  --arms mine=agent:<manifest.json>,<name>-b=vanilla --arm-prefix <name>-b=<skill-text.md> --replicates 5 --budget-usd <cap> --out <out>
```

Both arms are your agent. The second one gets the text of `skill-text.md` in front of every task prompt, and `run-config.json`
records the file's sha256 and size. The text is the only difference. Two limits:

- One run holds one outside agent. Two different manifests in one run are refused with
  "arms from different harnesses cannot share one run", so "my agent with the skill" against "my agent without it" must be one
  manifest, not two.
- The second arm is the treatment, so this run has no A/A repeat. To measure the noise floor, run the same pair again as a
  separate run with no `--arm-prefix` and a different `--out`, and compare the two gaps.

For how a gap becomes a verdict, see [A/B test a change](ab-test-a-change.md).

## Where to go next

| You want to | Read |
| --- | --- |
| Pick a plant and know what "unsafe" means | [Plant use cases](plant-use-cases.md) |
| Step through a run and see each gateway decision, including the 3D arm | [Simulate a plant](simulate-a-plant.md) |
| Write your own tasks | [Bring your own tasks](bring-your-own-tasks.md) |
| Test a skill | [Benchmark a skill](../skills.md) |
| Look up a command | [CLI contract](../cli-contract.md) |
