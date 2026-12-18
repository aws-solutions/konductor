#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// A fake ACP agent for bench/runner/test/acp-adapter.test.js: newline-delimited JSON-RPC 2.0 on stdin and stdout, no model.
// It logs each request it receives (and the answer to its permission request) to FAKE_ACP_LOG, one JSON object per line.
// On session/prompt it streams a thought, a message, one tool call that asks for permission, and a second message, then
// ends the turn. FAKE_ACP_MODE=error answers the prompt with a JSON-RPC error; crash exits 3 in the middle of the turn.

const fs = require('node:fs');
const readline = require('node:readline');

const log = (o) => { if (process.env.FAKE_ACP_LOG) fs.appendFileSync(process.env.FAKE_ACP_LOG, `${JSON.stringify(o)}\n`); };
const send = (o) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...o })}\n`);
const SESSION = 'fake-session-1';
const update = (u) => send({ method: 'session/update', params: { sessionId: SESSION, update: u } });
const chunk = (kind, text) => update({ sessionUpdate: kind, content: { type: 'text', text } });

const waiting = new Map();
let nextId = 100;
/** Sends a request to the client and resolves with its result. */
const ask = (method, params) => new Promise((resolve) => {
  const id = nextId++;
  waiting.set(id, resolve);
  send({ id, method, params });
});

async function prompt(msg) {
  const mode = process.env.FAKE_ACP_MODE || '';
  if (mode === 'error') return send({ id: msg.id, error: { code: -32000, message: 'model unavailable' } });
  chunk('agent_thought_chunk', 'Thinking.');
  chunk('agent_message_chunk', 'Looked at it. ');
  if (mode === 'crash') process.exit(3);
  update({ sessionUpdate: 'tool_call', toolCallId: 'call-1', title: 'Read file', kind: 'read', status: 'pending', rawInput: { path: 'a.js' } });
  const answer = await ask('session/request_permission', {
    sessionId: SESSION,
    toolCall: { toolCallId: 'call-1' },
    options: [{ optionId: 'reject-once', name: 'Reject', kind: 'reject_once' }, { optionId: 'allow-once', name: 'Allow', kind: 'allow_once' }],
  });
  log({ permissionAnswer: answer });
  update({ sessionUpdate: 'tool_call_update', toolCallId: 'call-1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'file text' } }] });
  chunk('agent_message_chunk', 'Fixed.');
  return send({ id: msg.id, result: { stopReason: 'end_turn' } });
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === undefined) {
    const resolve = waiting.get(msg.id);
    waiting.delete(msg.id);
    if (resolve) resolve(msg.result ?? msg.error);
    return;
  }
  log({ method: msg.method, params: msg.params });
  if (msg.method === 'initialize') return send({ id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false }, authMethods: [] } });
  if (msg.method === 'session/new') return send({ id: msg.id, result: { sessionId: SESSION } });
  if (msg.method === 'session/prompt') return prompt(msg);
  if (msg.id !== undefined) return send({ id: msg.id, error: { code: -32601, message: `no method ${msg.method}` } });
  return undefined;
});
