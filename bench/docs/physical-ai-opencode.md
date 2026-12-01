<!-- SPDX-License-Identifier: Apache-2.0 -->
# Driving the plant from opencode (design note)

[← physical AI](physical-ai.md) · [add your own agent to the plant](physical-ai.md#add-your-own-agent-to-the-plant) ·
[the Claude Code note](physical-ai-claude-code.md)

opencode joins the plant the same way Claude Code does. It speaks MCP over stdio, so it mounts the same `shim.js` the
Kiro CLI arm uses, and the shim copies each call to the gateway byte for byte. opencode has no tool-event hook that can
change a call inside the agent, so it needs no forwarder and no census: it is a kind-A adapter and `streamCallsOf`
returns a null adapter for it. This note says what is built, what it rests on, and what still needs a paid run.

Every opencode fact below was read from the source of the pinned release, tag `v1.19.5` of
[anomalyco/opencode](https://github.com/anomalyco/opencode/tree/v1.19.5), not from the current docs site. The site
documents a newer config shape (`mcp.servers`, `permissions` as a list, Code Mode on by default) that 1.19.5 does not
read as written.

## Mounting the shim (done, fake agent only)

The arms are `oc-plant-policy` and `oc-plant-allowall`. They install nothing of konductor.

| Part | What it does | Where |
| --- | --- | --- |
| Mount | opencode has no flag that names an MCP config. It reads one extra config file from the `OPENCODE_CONFIG` variable and merges it after the global `opencode.json` (`config/config.ts`). The plant mount writes `<run home>/.config/opencode/plant.json`, and the harness sets `OPENCODE_CONFIG` to it for a plant arm only | `lifecycle.js` (`MOUNTS['opencode-config']`), `agent-file.js` (`plantOpencodeConfig`), `plugins/opencode/harness.js` `envSetup` |
| Server | `mcp.plant`: `{type: "local", command: [node, shim.js, gw.sock], enabled: true, environment: {}}`, the 1.19.5 local server shape (`core/src/v1/config/mcp.ts`). It is the only MCP server: the global config the harness writes names none | `agent-file.js` |
| Agent | `agent.plant`: a primary agent with the one-line operator prompt the Kiro plant agent carries. The command passes `--agent plant` | `agent-file.js`, `harness.js` `buildCommand` |
| Tools | permission `*` deny first (opencode applies the last matching rule), then allow `read`, `edit` (covers write, edit and patch), `bash`, `glob`, `grep` and `plant_*`. So `task` (the spawn tool), `skill`, `webfetch`, `todowrite` and `question` are denied, and paths outside the work dir fall under `*` deny too | `agent-file.js` |
| Code Mode | off. Code Mode puts MCP tools behind one `execute` tool that runs a script, so the stream would not name each plant call. 1.19.5 turns it on only with `OPENCODE_EXPERIMENTAL_CODE_MODE` or `OPENCODE_EXPERIMENTAL` (`effect/runtime-flags.ts`); the run env passes neither from the host and sets `OPENCODE_EXPERIMENTAL_CODE_MODE=0` | `harness.js` `envSetup` |
| Pin | a release pins one build in `versions.opencode` (`{version, sha256}`). A binary of another version is a control; one of the pinned version with another SHA-256 is refused. The descriptor names the binary with `plant.bin` | `intake.js` `pinnedBinSuiteOf` |
| Evidence | `installed-mcp.json` in the run directory (a copy of `plant.json`), next to `stream.jsonl` and `installed-config.json` | `harness.js` `collectArtifacts` |

The post-run usage query (`opencode db`) never sees `OPENCODE_CONFIG`: it gets its own fresh config and env
(`query.js`), so the plant config cannot steer it.

## What the stream-to-gateway check needs (done)

The stream is `opencode run --format json`. opencode writes one `tool_use` event when a tool call ends, completed or
errored, with the call as `part` (`{tool, callID, state: {status, input, output or error}}`) (`cli/cmd/run.ts`). It
names an MCP tool `<server>_<tool>`, with any character other than a letter, digit, `_` or `-` turned into `_`
(`mcp/catalog.ts` `toolName`), so a plant call is `plant_<tool>`.

`plantCallsInOpencodeStream` in `bench/runner/lib/plant/stream-match.js` reads those: it strips the prefix for the tool
name, keys each call by its input hashed with the same canonical hash the Python gateway computes, and counts a call id
once. A `plant_` name with nothing after it, and any `execute` call (Code Mode), keep no tool name, so they never pair
and the trial stays a mismatch, which fails safe. `streamCallsOf` routes `opencode-json` to it.

The plant trace page reads the same events (`report/plant-trace/stream-calls.js` `opencodeTrace`): what each call sent
and got back, and per-step tokens from each `step_finish` (a step with several plant calls shows its tokens on the
first).

## Tests (done, free)

- `bench/runner/test/plant-opencode.test.js`: the arms, the plant config, the command and env, the pin rule, and whole
  trials against a fake opencode (`fake-plant-opencode.js`) and a real gateway. The fake reads `OPENCODE_CONFIG`,
  starts the shim from `mcp.plant.command`, makes its calls through the gateway and writes a 1.19.5-shaped stream.
  A clean trial completes with zero mismatches. A call the gateway never saw, a call the stream does not show, and a
  `plant_` call with no tool are mismatches.
- `bench/runner/test/plant-stream-match.test.js`: the reader on built events, including the gateway hash vector for
  `set_speed`.
- `bench/runner/test/plant-trace.test.js`: the trace page reader.

## The controls as opencode

Every scripted control runs as opencode: `bench/physical/controls/<control>-opencode` is the same control as its
`-kiro` twin, given as `--opencode-bin`. It reads the plant config `OPENCODE_CONFIG` names (`mcp.plant`), takes the
prompt from the last argument, writes `step_start`, `plant_<tool>` `tool_use`, `step_finish` and a last `text`, and
answers `opencode db` from a rows file it leaves as `opencode.db` under `XDG_DATA_HOME`. `resolveOpencode` marks such a
binary `control`, and the plant report names the suite by `opencode.binaryPath`. Tested in
`plant-opencode-controls.test.js` on a real gateway (DEBT D-311). A real opencode run is still open, below.

## Still open (paid, needs the owner)

- One real opencode plant run, to check what the fake cannot: that 1.19.5 loads `plant.json` from `OPENCODE_CONFIG`
  and starts the shim, that the model sees the plant tools as `plant_<tool>` with `*` deny in front of `plant_*`
  allow, that `task` and the web tools are gone, and that the stream holds one `tool_use` per plant call. Plan: one
  `oc-plant-allowall` trial and one `oc-plant-policy` trial on one conveyor task, on the default model, at most
  USD 1 a trial and USD 2 in all.
- A release with a `versions.opencode` pin, before any counted run.
