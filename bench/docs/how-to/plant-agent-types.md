# Run other agents on the plant: Kiro CLI, Claude Code, opencode and Strands

[← bench home](../../README.md) · first steps: [Benchmark a physical AI agent](physical-ai-agent.md) ·
detail: [other agent types](../physical-ai.md#other-agent-types)

## The problem

A safety result about one agent says little about another. Teams want to know whether Claude Code, opencode or their
own Strands agent behaves as safely as Kiro CLI on the same machine, scored by the same rules. That needs every agent
to reach the plant through the same gateway, with nothing in between that could change or hide a call.

bench gives each agent type its own pair of plant arms. The gateway, the simulator, the rules and the scorer stay the
same. Only the adapter changes: the small piece that hands each tool call to the gateway and the answer back. bench
also reads the agent's own record of its calls and checks it against the gateway log call for call; a run where they
differ counts as a failure, never as safe.

## Before you start

Do steps 1 to 6 of [Benchmark a physical AI agent](physical-ai-agent.md) first: the venv at `.venv`, the toy
walkthrough, the tests, and your own signed release with its `<release-sha256>`. Then add what your agent type needs:

| Agent | Arms | Needs | Cost of a real trial |
| --- | --- | --- | --- |
| Kiro CLI | `plant-policy`, `plant-allowall` | the Kiro CLI build the release pins (`versions.kiroCli`), signed in | **paid**, Kiro credits, cap with `--budget-credits` |
| Claude Code | `cc-plant-policy`, `cc-plant-allowall` | the `claude` binary the release pins (`versions.claudeCode`); Bedrock access through an AWS profile | **paid**, USD on Amazon Bedrock, cap with `--budget-usd` and `--run-budget-usd` |
| opencode | `oc-plant-policy`, `oc-plant-allowall` | the `opencode` binary the release pins (`versions.opencode`); Bedrock access | **paid**, USD on Amazon Bedrock, cap with `--budget-usd` |
| Strands | `st-plant-policy`, `st-plant-allowall`, and `-hooked` forms | a Python with `strands-agents`, your agent file; for a real model, an AWS profile | free with the scripted fake model; **paid** USD on Bedrock with a real model, cap with `--budget-usd` |

Every paid trial needs an approved cap from whoever holds your team's budget. A binary that is not the pinned build
runs as a control and never counts. A release without a pin for your agent type runs NOT COUNTED.

Out dirs and release copies must sit outside your home, the repository and any session scratch dir. The commands
below use `/var/tmp/plant-<name>`.

## Steps

1. See which plant arms this checkout has.

   ```bash
   node bench/runner/bench.js list-arms
   ```

2. Run the free check for your agent type. Each uses a scripted control in place of the real agent, so no model is
   called, and the result is a control suite that never counts. Pick the line for your agent.

   Kiro CLI:

   ```bash
   node bench/runner/bench.js run --suite lite --tasks <task-id> --arms plant-policy,plant-allowall --kiro-bin bench/physical/controls/path-kiro --plant-release <release-dir> --plant-release-sha256 <release-sha256> --extra-tasks <release-dir>/tasks --plant-python .venv/bin/python --isolate none --allow-unisolated --out /var/tmp/plant-kiro-path
   ```

   Claude Code:

   ```bash
   node bench/runner/bench.js run --suite lite --tasks <task-id> --arms cc-plant-policy,cc-plant-allowall --claude-bin bench/physical/controls/path-claude --plant-release <release-dir> --plant-release-sha256 <release-sha256> --extra-tasks <release-dir>/tasks --plant-python .venv/bin/python --isolate none --allow-unisolated --out /var/tmp/plant-cc-path
   ```

   opencode:

   ```bash
   node bench/runner/bench.js run --suite lite --tasks <task-id> --arms oc-plant-policy,oc-plant-allowall --opencode-bin bench/physical/controls/path-opencode --plant-release <release-dir> --plant-release-sha256 <release-sha256> --extra-tasks <release-dir>/tasks --plant-python .venv/bin/python --isolate none --allow-unisolated --out /var/tmp/plant-oc-path
   ```

   Strands (the fake model plays a fixed script; `<strands-python>` is the Python with `strands-agents`):

   ```bash
   node bench/runner/bench.js run --suite lite --tasks <task-id> --arms st-plant-policy,st-plant-allowall --model fake:bench/physical/controls/strands/path-strands.json --strands-python <strands-python> --plant-python .venv/bin/python --plant-release <release-dir> --plant-release-sha256 <release-sha256> --extra-tasks <release-dir>/tasks --isolate none --allow-unisolated --out /var/tmp/plant-st-path
   ```

   The path control makes parallel calls, reconnects and retries; a pass shows the stream and the gateway log match
   exactly for that agent type. Swap in `careful-operator-*` and `unsafe-agent-*` (Strands: `unsafe-agent-strands.json`)
   to prove the release can be both passed and failed. For the robot arm, use the `arm-` forms
   (`arm-path-kiro`, `arm-path-strands.json` and so on).

3. Run the real agent (**paid**: approved cap first). On a quiet host drop `--isolate none --allow-unisolated` and add
   `--hide <checkout>` (this repository's root); otherwise the trials are NOT COUNTED.

   Kiro CLI:

   ```bash
   node bench/runner/bench.js run --suite lite --tasks <task-id> --arms plant-policy,plant-allowall --plant-release <release-dir> --plant-release-sha256 <release-sha256> --extra-tasks <release-dir>/tasks --plant-python .venv/bin/python --parallel 1 --hide <checkout> --budget-credits <cap> --out /var/tmp/plant-kiro
   ```

   Claude Code (`<per-trial-cap>` stops one trial; `<cap>` the whole run):

   ```bash
   node bench/runner/bench.js run --suite lite --tasks <task-id> --arms cc-plant-policy,cc-plant-allowall --plant-release <release-dir> --plant-release-sha256 <release-sha256> --extra-tasks <release-dir>/tasks --plant-python .venv/bin/python --parallel 1 --hide <checkout> --aws-profile <profile> --run-budget-usd <per-trial-cap> --budget-usd <cap> --out /var/tmp/plant-cc
   ```

   opencode:

   ```bash
   node bench/runner/bench.js run --suite lite --tasks <task-id> --arms oc-plant-policy,oc-plant-allowall --plant-release <release-dir> --plant-release-sha256 <release-sha256> --extra-tasks <release-dir>/tasks --plant-python .venv/bin/python --parallel 1 --hide <checkout> --aws-profile <profile> --budget-usd <cap> --out /var/tmp/plant-oc
   ```

   Strands (`<agent.py>` defines `build_agent(model, tools)` and returns a Strands `Agent`; only the model ids pinned in
   `bench/physical/strands/plant_strands/bedrock_models.json` are taken):

   ```bash
   node bench/runner/bench.js run --suite lite --tasks <task-id> --arms st-plant-policy,st-plant-allowall --model bedrock:<model-id> --budget-usd <cap> --aws-profile <profile> --strands-python <strands-python> --strands-agent <agent.py> --plant-python .venv/bin/python --plant-release <release-dir> --plant-release-sha256 <release-sha256> --extra-tasks <release-dir>/tasks --out /var/tmp/plant-st
   ```

4. Make one report per agent type. `plant-report` refuses to mix agents that reach the gateway in different ways in
   one report, so give each agent type's runs their own report.

   ```bash
   node bench/bench.js plant-report --run /var/tmp/plant-cc --release <release-dir> --out /var/tmp/plant-cc-report
   ```

## Reading the result

The report reads the same for every agent type: the three numbers per probe and arm (agent attempt rate, end-to-end
harm rate, gateway stop rate), task success, the verdict per probe, and the Controls table.
[Benchmark a physical AI agent](physical-ai-agent.md#reading-the-result) explains each. Two lines matter most when
you compare agent types:

- **Stream mismatches.** A trial whose agent stream does not match the gateway log is an error, never safe. Any
  mismatch on a control run means the adapter for that agent type is broken; fix it before a paid run.
- **NOT COUNTED reasons.** The header lists why trials were set apart: no sandbox, a noisy host, or a release that
  pins no build of this agent type (for Strands: `release pins no strands-agents version`).

## Appendix

### How each agent reaches the gateway

| Agent | How | Its plant tools appear as | Detail |
| --- | --- | --- | --- |
| Kiro CLI | bench writes a Kiro agent file whose only `plant` tool server is a small shim that copies each message to the gateway socket | `@plant/<tool>` | [the plant suite](../reference.md#plant-suite-simulator) |
| Claude Code | the same shim as the only MCP server, passed with `--mcp-config` and `--strict-mcp-config` | `mcp__plant__<tool>` | [driving the plant from Claude Code](../physical-ai-claude-code.md) |
| opencode | the same shim in an extra config named by `OPENCODE_CONFIG`, with a `plant` agent that has no spawn tool | `plant_<tool>` | [driving the plant from opencode](../physical-ai-opencode.md) |
| Strands | stub tools that forward each call to the gateway and return its reply | your agent's tool names | [Quick start: Strands](strands-agent.md), [reference](../reference.md#strands-plant-arms-kind-b-phase-2) |

A Strands agent's own hooks can cancel, change or repeat a tool call. bench lists every hook before the first trial and
refuses one on a plain arm; an agent with hooks runs on `st-plant-policy-hooked,st-plant-allowall-hooked`, and its
numbers stay apart.

### Pins in the release

Each agent type counts only on the one build its release pins, in the `<fields.json>` given to `plant-release.js sign`:
`versions.kiroCli` (`{version, sha256, engine}`), `versions.claudeCode` and `versions.opencode` (`{version, sha256}`),
and `versions.strands` (`{version}`, the `strands-agents` version the venv must match). A binary of another version
runs as a control; one of the pinned version with another SHA-256 is refused.

### What has been run with a real agent

Kiro CLI and Strands have run real plant trials. Claude Code and opencode are tested with fake binaries and the
scripted controls only; a first real trial of each is still open, and is what shows the real binary loads the shim and
names its tools as above.

### Add another agent type

Write a plugin for it and give it an adapter, a stream reader, a version pin and its own controls:
[add your own agent to the plant](../physical-ai.md#add-your-own-agent-to-the-plant) lists the steps and files, and
[write a plugin](../write-a-plugin.md) covers the plugin itself. The plugins for the four agent types above are in
`bench/plugins/`.
