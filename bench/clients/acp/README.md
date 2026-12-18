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
  "command": ["node", "/path/to/bench/clients/acp/acp-adapter.js", "--", "my-agent", "acp"],
  "output": "template-jsonl"
}
```

Then run it as any outside agent: `--arms mine=agent:<manifest.json>` (see
[Test your own agent](../../docs/how-to/test-your-own-agent.md)). The bench adds the prompt as the last argument.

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
ACP reports no token use or cost, so the run records cost as 0 and `--budget-usd` cannot see real spend: cap the agent's
spend on its own side. Exit codes: 0 when the turn ended, 1 on an agent error, the agent's own code when it died first,
64 on a bad call.

## Test

`bench/runner/test/acp-adapter.test.js` drives `test/fake-acp-agent.js`, a fake ACP server with no model: the
handshake, the session directory, the prompt, the permission answer, `--mcp-config`, an agent error and an agent crash.
