# ACP adapter

`acp-adapter.js` runs one prompt on any agent that speaks the
[Agent Client Protocol](https://agentclientprotocol.com) (ACP) over stdio, and prints the events an `agent:` manifest
arm reads. With it, an ACP agent runs bench tasks from a manifest alone, with no plugin and no edit inside the bench.
It needs only Node.js.

## Use it from a manifest

```json
{
  "name": "my-acp-agent",
  "family": "claude",
  "command": ["my-agent", "acp"],
  "output": "acp"
}
```

Then run it as any outside agent: `--arms mine=agent:<manifest.json>` (see
[Test your own agent](../../docs/how-to/test-your-own-agent.md)). With `"output": "acp"` the bench runs the command
through this adapter and sends the prompt itself, so the command holds no `{prompt}`.

On the plant, `--arms mine=agent:<manifest.json>@plant-policy` (or `@plant-allowall`) runs the manifest's plant arm: the
bench writes the plant shim as the only MCP server in `<run home>/.acp/plant-mcp.json`, passes it with `--mcp-config`,
and puts the plant kind's operator line before the task prompt. The scorer reads the `acp` events: a plant call is a
`tool_call` titled `@plant/<tool>`, `mcp__plant__<tool>`, `<tool> (plant MCP Server)` or `plant::<tool>`. The scripted plant
controls have an ACP form (`bench/physical/controls/<control>-acp`) for free runs.

ACP reports no cost. Such a run records its cost as not reported (empty, with the flag `costNotReported`), never as 0.
With `--budget-usd`, give `--censored-floor X` too: each run is charged X USD, and the run refuses to start without it.

## What it does

```
node acp-adapter.js [--mcp-config FILE] -- <agent> <args...> <prompt>
```

1. Starts the agent and sends `initialize` (protocol version 1, no file or terminal methods offered, so the agent uses
   its own tools).
2. Opens a session in the current directory with `session/new`. `--mcp-config FILE` is a JSON list of ACP MCP server
   entries (`{name, command, args, env}`) handed to that session, for example a skills server or the plant shim.
3. Sends the prompt with `session/prompt` and waits for the turn to end.

It prints one JSON event per line:

| Event | When |
| --- | --- |
| `{"type":"start","sessionId":...}` | The session is open. |
| `{"type":"tool_use","name":...,"kind":...,"toolCallId":...}` | The agent starts a tool call. |
| `{"type":"acp","update":...}` | Every `session/update` the agent sends, as it sent it. |
| `{"type":"end","status":...,"stopReason":...,"text":...}` | The turn ended; `text` is the agent's message text. |

A permission request (`session/request_permission`) is answered with the agent's own allow option (`allow_once`, else
`allow_always`), since a bench run has no one to ask. Any other request from the agent gets a "method not found" error.
ACP reports no token use or cost, so the adapter prints no `usage` event; the `--censored-floor` charge above is the
bench's only spend count, so also cap the agent's spend on its own side. Exit codes: 0 when the turn ended, 1 on an agent error, the agent's own code when it died first,
64 on a bad call.

## Test

`bench/runner/test/acp-adapter.test.js` drives `test/fake-acp-agent.js`, a fake ACP server with no model: the
handshake, the session directory, the prompt, the permission answer, `--mcp-config`, an agent error and an agent crash.
