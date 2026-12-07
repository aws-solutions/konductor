#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-416: runs an agent that prints plain text (manifest `"output": "text"`) and turns its stdout into the template
// events (start, end) the generated harness reads. The agent's whole stdout is the final answer. Usage:
//   node outside-text-wrap.js -- <program> <args...>
// The agent's stderr goes through unchanged and the exit code is kept. No tool or usage event is written: this agent
// reports none, and the harness records them as not measured.
// shortcut: a stop signal is passed to the agent but not to anything it started, upgrade when a text agent leaks processes.
const { spawn } = require('node:child_process');

const split = process.argv.indexOf('--');
const [file, ...args] = process.argv.slice(split + 1);
if (split === -1 || !file) {
  process.stderr.write('usage: outside-text-wrap.js -- <program> <args...>\n');
  process.exit(64);
}

const child = spawn(file, args, { stdio: ['ignore', 'pipe', 'inherit'] });
const chunks = [];
child.stdout.on('data', (c) => chunks.push(c));
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal));
child.on('error', (e) => {
  process.stderr.write(`cannot start ${file}: ${e.message}\n`);
  process.exit(127);
});
child.on('close', (code, signal) => {
  const line = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
  line({ type: 'start', sessionId: null });
  line({ type: 'end', status: code === 0 ? 'success' : 'error', stopReason: signal ?? 'end_turn', text: Buffer.concat(chunks).toString('utf8') });
  process.exitCode = code ?? 1;
});
