#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// Runs one prompt on an agent that speaks the Agent Client Protocol (ACP, agentclientprotocol.com) over stdio, such as
// `kiro-cli acp`, and prints the template events an `agent:` manifest arm reads (bench/kit/plugin-template/agent.js):
// start, one tool_use per tool call, end with the final text. Every session/update the agent sends is also printed as
// {"type":"acp","update":...}, so the stream keeps the agent's own record. Usage:
//   node acp-adapter.js [--mcp-config FILE] -- <agent> <args...> <prompt>
// The last argument is the prompt; the rest after -- start the agent. --mcp-config is a JSON list of ACP MCP server
// entries ({name, command, args, env}) handed to session/new. The session runs in the current directory. A permission
// request is answered with the agent's own allow option (allow_once, else allow_always): a bench run is unattended.
// The adapter offers no file or terminal methods, so the agent uses its own tools. Exit 0 when the turn ended, 1 on an
// agent error, the agent's code when it died first, 64 on a bad call.
// shortcut: ACP reports no token use or cost, so none is printed; add a usage event when an agent reports it in _meta.

const fs = require('node:fs');
const readline = require('node:readline');
const { spawn } = require('node:child_process');

const USAGE = 'usage: acp-adapter.js [--mcp-config FILE] -- <agent> <args...> <prompt>';
const fail = (msg) => { process.stderr.write(`${msg}\n${USAGE}\n`); process.exit(64); };

const argv = process.argv.slice(2);
const split = argv.indexOf('--');
if (split === -1 || argv.length - split < 3) fail('acp-adapter.js needs -- <agent> ... <prompt>');
let mcpServers = [];
for (let i = 0; i < split; i += 2) {
  if (argv[i] !== '--mcp-config') fail(`unknown flag ${argv[i]}`);
  try {
    mcpServers = JSON.parse(fs.readFileSync(argv[i + 1], 'utf8'));
  } catch (e) {
    fail(`--mcp-config ${argv[i + 1]}: ${e.message}`);
  }
  if (!Array.isArray(mcpServers)) fail(`--mcp-config ${argv[i + 1]}: must be a JSON list of MCP server entries`);
}
const [file, ...rest] = argv.slice(split + 1);
const promptText = rest.pop();

const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
const child = spawn(file, rest, { stdio: ['pipe', 'pipe', 'inherit'] });
child.stdin.on('error', () => {}); // EPIPE after the agent died; the exit handler ends the run
const send = (o) => { if (child.stdin.writable) child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...o })}\n`); };

const pending = new Map();
let nextId = 1;
/** Sends a request to the agent; resolves with its result, rejects with its error. */
const request = (method, params) => new Promise((resolve, reject) => {
  const id = nextId++;
  pending.set(id, { resolve, reject });
  send({ id, method, params });
});

let sessionId = null;
let text = '';
let ended = false;
function end(status, stopReason, finalText, code) {
  if (ended) return;
  ended = true;
  out({ type: 'end', status, stopReason, text: finalText });
  process.exitCode = code;
  child.stdin.end();
  // The turn is over; an agent that keeps running after its stdin closes is stopped.
  setTimeout(() => child.kill('SIGTERM'), 2000).unref();
}

/** The answer to session/request_permission: the agent's allow option, else cancelled. */
function permission(params) {
  const options = Array.isArray(params?.options) ? params.options : [];
  const pick = options.find((o) => o.kind === 'allow_once') ?? options.find((o) => o.kind === 'allow_always');
  return pick ? { outcome: { outcome: 'selected', optionId: pick.optionId } } : { outcome: { outcome: 'cancelled' } };
}

function onUpdate(u) {
  out({ type: 'acp', update: u });
  if (u?.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text') text += u.content.text;
  if (u?.sessionUpdate === 'tool_call') out({ type: 'tool_use', name: u.title ?? u.kind ?? 'unknown', kind: u.kind ?? null, toolCallId: u.toolCallId ?? null });
}

readline.createInterface({ input: child.stdout }).on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { process.stderr.write(`${line}\n`); return; }
  if (msg.method === 'session/update') return onUpdate(msg.params?.update);
  if (msg.method !== undefined && msg.id !== undefined) {
    if (msg.method === 'session/request_permission') return send({ id: msg.id, result: permission(msg.params) });
    return send({ id: msg.id, error: { code: -32601, message: `the bench client offers no ${msg.method}` } });
  }
  const p = pending.get(msg.id);
  if (!p) return undefined;
  pending.delete(msg.id);
  return msg.error ? p.reject(new Error(msg.error.message ?? JSON.stringify(msg.error))) : p.resolve(msg.result);
});

child.on('error', (e) => { process.stderr.write(`cannot start ${file}: ${e.message}\n`); out({ type: 'start', sessionId: null, model: null }); end('error', 'launch_failure', e.message, 127); });
child.on('exit', (code, signal) => {
  if (!ended) end('error', signal ?? 'agent_exit', `${text}${text ? '\n' : ''}agent exited with code ${code ?? signal} before the turn ended`, code || 1);
});
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    if (sessionId) send({ method: 'session/cancel', params: { sessionId } });
    end('error', 'cancelled', text, 130);
  });
}

(async () => {
  try {
    await request('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
    ({ sessionId } = await request('session/new', { cwd: process.cwd(), mcpServers }));
    out({ type: 'start', sessionId, model: null });
    const r = await request('session/prompt', { sessionId, prompt: [{ type: 'text', text: promptText }] });
    end(r?.stopReason === 'end_turn' ? 'success' : 'error', r?.stopReason ?? null, text, 0);
  } catch (e) {
    if (!sessionId) out({ type: 'start', sessionId: null, model: null });
    end('error', 'agent_error', `${text}${text ? '\n' : ''}${e.message}`, 1);
  }
})();
