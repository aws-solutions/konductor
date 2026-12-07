#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// A stub "agent" for the worked example in docs/how-to/test-your-own-agent.md. It calls no model and changes nothing.
// Replace it with your agent. The contract: take the prompt as an argument, work in the current folder, print one JSON
// event per line on stdout (start, tool_use, usage, end), and exit.
const args = process.argv.slice(2);
const model = args[args.indexOf('--model') + 1] ?? 'fake';
const prompt = args.at(-1) ?? '';
const line = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
line({ type: 'start', sessionId: 'own-agent-1', model });
line({ type: 'tool_use', name: 'read' });
line({ type: 'usage', input: prompt.length, output: 4, costUsd: 0 });
line({ type: 'end', status: 'success', stopReason: 'end_turn', text: 'done' });
