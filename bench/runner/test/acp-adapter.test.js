// SPDX-License-Identifier: Apache-2.0
'use strict';

// bench/clients/acp/acp-adapter.js (12-18, Harbor gap 4): drives an agent that speaks the Agent Client Protocol over stdio
// and prints the template events an `agent:` manifest arm reads. The agent here is a fake ACP server
// (bench/clients/acp/test/fake-acp-agent.js): no model, no network, no paid call.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { tmp, write } = require('./helpers.js');
const { parseStream } = require('../lib/stream.js');

const ACP = path.join(__dirname, '..', '..', 'clients', 'acp');
const ADAPTER = path.join(ACP, 'acp-adapter.js');
const FAKE = path.join(ACP, 'test', 'fake-acp-agent.js');
const TEMPLATE = path.join(__dirname, '..', '..', 'kit', 'plugin-template', 'harness.js');

/** Runs the adapter on the fake agent with `prompt`; returns {status, stderr, events, log} (log: what the fake agent received). */
function adapt(prompt, { mode = '', adapterArgs = [], cwd } = {}) {
  const root = tmp();
  const log = path.join(root, 'fake.jsonl');
  const r = spawnSync(process.execPath, [ADAPTER, ...adapterArgs, '--', process.execPath, FAKE, prompt], {
    cwd: cwd ?? root, encoding: 'utf8', timeout: 30000, env: { ...process.env, FAKE_ACP_LOG: log, FAKE_ACP_MODE: mode },
  });
  const got = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  return { status: r.status, stderr: r.stderr, events: parseStream(r.stdout).events, log: got, root };
}

test('one prompt: initialize, a session in the working directory, the prompt as text, then start, tool_use and end events', () => {
  const { status, stderr, events, log, root } = adapt('Fix the bug.');
  assert.equal(status, 0, stderr);
  assert.deepEqual(log.filter((m) => m.method).map((m) => m.method), ['initialize', 'session/new', 'session/prompt']);
  assert.equal(log[0].params.protocolVersion, 1);
  assert.deepEqual(log[0].params.clientCapabilities, { fs: { readTextFile: false, writeTextFile: false }, terminal: false });
  assert.equal(log[1].params.cwd, fs.realpathSync(root));
  assert.deepEqual(log[1].params.mcpServers, []);
  assert.deepEqual(log[2].params.prompt, [{ type: 'text', text: 'Fix the bug.' }]);
  const types = events.map((e) => e.type);
  assert.equal(types[0], 'start');
  assert.equal(types.at(-1), 'end');
  assert.deepEqual(events[0], { type: 'start', sessionId: 'fake-session-1', model: null });
  assert.deepEqual(events.filter((e) => e.type === 'tool_use'), [{ type: 'tool_use', name: 'Read file', kind: 'read', toolCallId: 'call-1' }]);
  assert.deepEqual(events.at(-1), { type: 'end', status: 'success', stopReason: 'end_turn', text: 'Looked at it. Fixed.' });
  assert.ok(events.filter((e) => e.type === 'acp').length >= 4, 'every session/update is kept as an acp event');
});

test('a permission request is answered with the agent\'s own allow option, as an unattended run must', () => {
  const { status, log } = adapt('Write a file.');
  assert.equal(status, 0);
  const answer = log.find((m) => m.permissionAnswer);
  assert.deepEqual(answer.permissionAnswer, { outcome: { outcome: 'selected', optionId: 'allow-once' } });
});

test('the template harness reads the adapter output as one run: session, tool count and final text', () => {
  const { events } = adapt('Fix the bug.');
  const root = tmp();
  write(path.join(root, 'stream.jsonl'), `${events.map((e) => JSON.stringify(e)).join('\n')}\n`);
  const { turnSummary } = require(TEMPLATE);
  const s = turnSummary(fs.readFileSync(path.join(root, 'stream.jsonl'), 'utf8'));
  assert.equal(s.sessionId, 'fake-session-1');
  assert.equal(s.runFinishedStatus, 'success');
  assert.equal(s.finalText, 'Looked at it. Fixed.');
});

test('--mcp-config hands the listed MCP servers to the session, so a plant shim or skills server can reach the agent', () => {
  const root = tmp();
  const servers = [{ name: 'plant', command: '/usr/bin/node', args: ['shim.js'], env: [] }];
  write(path.join(root, 'mcp.json'), JSON.stringify(servers));
  const { status, log } = adapt('Go.', { adapterArgs: ['--mcp-config', path.join(root, 'mcp.json')] });
  assert.equal(status, 0);
  assert.deepEqual(log[1].params.mcpServers, servers);
});

test('an agent error ends the run with status error and the message, exit 1', () => {
  const { status, events } = adapt('Fail.', { mode: 'error' });
  assert.equal(status, 1);
  assert.equal(events.at(-1).type, 'end');
  assert.equal(events.at(-1).status, 'error');
  assert.match(events.at(-1).text, /model unavailable/);
});

test('an agent that dies mid-prompt still gets an end event, with its exit code', () => {
  const { status, events } = adapt('Crash.', { mode: 'crash' });
  assert.equal(status, 3);
  assert.equal(events.at(-1).status, 'error');
  assert.match(events.at(-1).text, /exited with code 3/);
});

test('a bad call is a usage error (exit 64) and starts nothing', () => {
  const r = spawnSync(process.execPath, [ADAPTER, 'prompt-only'], { encoding: 'utf8' });
  assert.equal(r.status, 64);
  assert.match(r.stderr, /usage: acp-adapter\.js/);
  const r2 = spawnSync(process.execPath, [ADAPTER, '--mcp-config', '/no/such.json', '--', 'agent', 'p'], { encoding: 'utf8' });
  assert.equal(r2.status, 64);
  assert.match(r2.stderr, /--mcp-config/);
});
