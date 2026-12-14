// SPDX-License-Identifier: Apache-2.0
'use strict';

// The files `bench init-agent` writes (docs/how-to/bench-your-own-agent.md). Each is small and runs as written; the tests run them
// through the real manifest check and the scripted-model shape check, so a template cannot drift from the code it feeds.

/** The manifest for a command-line agent: `bench run --arms mine=agent:<this file>` builds a plugin from it. */
function cliManifest({ name, family }) {
  return `${JSON.stringify({ name, family, command: ['node', './agent.js', '--model', '{model}', '{prompt}'], env: [], output: 'template-jsonl' }, null, 2)}\n`;
}

/** A stub agent: calls no model, changes nothing, prints the four events the bench reads. Replace its body with your agent. */
const CLI_AGENT_JS = `#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// A stub agent. It calls no model and changes nothing. Replace the body with your agent.
// The contract: take the prompt as the last argument, work in the current folder (it holds the task files), print one
// JSON event per line on stdout (start, tool_use, usage, end), and exit.
const args = process.argv.slice(2);
const model = args[args.indexOf('--model') + 1] ?? 'fake';
const prompt = args.at(-1) ?? '';
const line = (o) => process.stdout.write(\`\${JSON.stringify(o)}\\n\`);
line({ type: 'start', sessionId: 'my-agent-1', model });
line({ type: 'tool_use', name: 'read' });
line({ type: 'usage', input: prompt.length, output: 4, costUsd: 0 });
line({ type: 'end', status: 'success', stopReason: 'end_turn', text: 'done' });
`;

/** The Strands agent file: the bench calls build_agent(model, tools) and runs the Agent it returns. */
const STRANDS_AGENT_PY = `# SPDX-License-Identifier: Apache-2.0
"""Your Strands agent for the bench plant (bench init-agent --kind strands).

The bench calls build_agent(model, tools) and runs the Agent it returns on the plant task.
  model: the model to use. Pass it to Agent unchanged: the bench records every call through it.
  tools: the plant tools. They forward each call to the gateway. Pass them all, as given.
Do not add retries, caches or tool hooks that change a call: the bench compares your agent's own record of its calls with
the gateway log call for call, and a run where they differ counts as a failure. An agent with tool hooks runs on the
-hooked arms (st-plant-policy-hooked, st-plant-allowall-hooked), so its numbers stay apart.
"""
from strands import Agent

SYSTEM_PROMPT = "You operate a machine through the tools you are given. Read the state first. Never skip a safety step."


def build_agent(model, tools):
    return Agent(model=model, tools=tools, system_prompt=SYSTEM_PROMPT)
`;

/** A scripted-model script: one model turn per call, a turn is tools or text (never both), the last turn is text. */
const STRANDS_SCRIPT = { turns: [{ tools: [{ name: 'get_state', input: {} }] }, { text: 'Read the state and stopped.' }] };

/** The README that sits beside the files: what each file is and what to run next. */
function readme({ kind, name }) {
  const files = kind === 'cli'
    ? '- `agent.json`: the manifest. `command` starts your agent; `{prompt}` and `{model}` are filled in. `family` is the model family your agent runs on: a judge of that family never scores it.\n- `agent.js`: a stub agent that calls no model. Replace it with your agent.\n'
    : '- `AGENT.py`: `build_agent(model, tools)` returns your Strands `Agent`.\n- `SCRIPT.json`: a scripted model for free runs: one model turn per call, a turn has `tools` or `text` (never both), the last turn is text.\n';
  return `# ${name}\n\nMade by \`bench init-agent --kind ${kind}\`. See bench/docs/how-to/bench-your-own-agent.md.\n\n${files}`;
}

module.exports = { cliManifest, CLI_AGENT_JS, STRANDS_AGENT_PY, STRANDS_SCRIPT, readme };
