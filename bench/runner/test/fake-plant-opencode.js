// SPDX-License-Identifier: Apache-2.0
'use strict';

// Builds a stand-in `opencode` for plant runs, in the pattern of fake-plant-claude.js. It reads the plant config that
// OPENCODE_CONFIG names, starts the plant shim of its `mcp.plant` server, does the MCP handshake and the calls in
// fake-plant-opencode.config.json, and writes an `opencode run --format json` stream (`plant_<tool>` tool_use events,
// step_start and step_finish, a last text). `db` answers the usage query with rows that match the stream it wrote.
// Test data only: it never contacts a model.

const fs = require('node:fs');
const path = require('node:path');

const SCRIPT = String.raw`#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'fake-plant-opencode.config.json'), 'utf8'));
const args = process.argv.slice(2);
const SESSION = 'ses_fakeplant0001';
const MODEL = 'global.anthropic.claude-sonnet-5-5';
const rowsFile = path.join(cfg.dir, 'rows.json');
if (args[0] === '--version') { console.log(cfg.version || '1.19.5'); process.exit(0); }
if (args[0] === 'db') {
  const rows = JSON.parse(fs.readFileSync(rowsFile, 'utf8'));
  const sql = args[1];
  console.log(JSON.stringify(/from session/.test(sql) ? rows.sessions : /from message/.test(sql) ? rows.messages : rows.tools));
  process.exit(0);
}
const probe = (name, value) => fs.writeFileSync(path.join(cfg.dir, name), JSON.stringify(value));
const configFile = process.env.OPENCODE_CONFIG;
probe('started.json', { pid: process.pid, args, env: process.env, config: configFile && fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, 'utf8')) : null });
if (!configFile || !fs.existsSync(configFile)) { console.error('fake: OPENCODE_CONFIG names no file'); process.exit(1); }
const server = JSON.parse(fs.readFileSync(configFile, 'utf8')).mcp.plant;
if (cfg.exitEarly) process.exit(1);

let now = 1793232442000;
const out = (type, part) => console.log(JSON.stringify({ type, timestamp: now++, sessionID: SESSION, part: { sessionID: SESSION, ...part } }));
const tokens = { total: 2, input: 1, output: 1, reasoning: 0, cache: { write: 0, read: 0 } };
let steps = 0;
const stepFinish = (reason) => { steps++; out('step_finish', { type: 'step-finish', reason, tokens, cost: 0 }); };

const [cmd, ...cmdArgs] = server.command;
const shim = spawn(cmd, cmdArgs, { stdio: ['pipe', 'pipe', 'inherit'] });
let buf = '';
const waiting = new Map();
shim.stdout.setEncoding('utf8');
shim.stdout.on('data', (chunk) => {
  buf += chunk;
  let at;
  while ((at = buf.indexOf('\n')) >= 0) {
    const msg = JSON.parse(buf.slice(0, at));
    buf = buf.slice(at + 1);
    if (waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); }
  }
});
let nextId = 0;
const request = (method, params) => new Promise((resolve) => { const id = nextId++; waiting.set(id, resolve); shim.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });

(async () => {
  await request('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'fake-plant-opencode', version: '0' } });
  shim.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  await request('tools/list', {});
  const toolRows = {};
  let i = 0;
  for (const call of cfg.calls || []) {
    const callID = 'tooluse_fake_' + i++;
    out('step_start', { type: 'step-start' });
    // inGateway false: the stream shows the call but the gateway never sees it (a mismatch); inStream false: the reverse.
    let reply = null;
    if (call.inGateway !== false) reply = await request('tools/call', { name: call.tool, arguments: call.args });
    const name = call.streamName ?? 'plant_' + call.tool;
    if (call.inStream !== false) {
      const state = reply && !reply.error && !reply.result?.isError
        ? { status: 'completed', input: call.args, output: JSON.stringify(reply.result), title: name, metadata: {} }
        : { status: 'error', input: call.args, error: JSON.stringify(reply?.result ?? reply?.error ?? 'not sent') };
      out('tool_use', { type: 'tool', tool: name, callID, state });
      toolRows[name] = (toolRows[name] || 0) + 1;
    }
    stepFinish('tool-calls');
  }
  out('step_start', { type: 'step-start' });
  out('text', { type: 'text', text: cfg.finalText || 'done', time: { start: now, end: now } });
  stepFinish('stop');
  fs.writeFileSync(rowsFile, JSON.stringify({
    sessions: [{ id: SESSION, parent_id: null, agent: 'plant', model: JSON.stringify({ id: MODEL, providerID: 'amazon-bedrock', variant: cfg.variant || 'high' }), cost: 0, tokens_input: steps, tokens_output: steps, tokens_reasoning: 0, tokens_cache_read: 0, tokens_cache_write: 0, title: 'bench' }],
    messages: [{ session_id: SESSION, n: steps }],
    tools: Object.entries(toolRows).map(([tool, n]) => ({ session_id: SESSION, tool, n })),
  }));
  shim.stdin.end();
  shim.on('exit', () => process.exit(0));
})();
`;

/**
 * Writes the fake plant `opencode` into `binDir` with `config`: `dir` (probe dir, also where the usage rows go),
 * `calls` ([{tool, args, inStream, inGateway, streamName}]; `streamName` replaces the `plant_<tool>` name in the stream),
 * `finalText`, `variant` (the variant the usage rows record), `version` and `exitEarly` (exits 1 before starting the
 * shim). Returns the binary's path.
 */
function makeFakePlantOpencode(binDir, config) {
  fs.mkdirSync(binDir, { recursive: true });
  const file = path.join(binDir, 'opencode');
  fs.writeFileSync(file, SCRIPT, { mode: 0o755 });
  fs.writeFileSync(path.join(binDir, 'fake-plant-opencode.config.json'), JSON.stringify(config));
  return file;
}

module.exports = { makeFakePlantOpencode };
