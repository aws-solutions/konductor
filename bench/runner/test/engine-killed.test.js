// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-402: pr427-more r7 (t8-bug-retry-storm, 2026-12-06) ran `pkill -9 -f "node"` after its own test hung. The kiro-cli v3
// engine is a node process in the run's PID namespace, so the agent killed its own engine and the stream ended in
// "server shut down unexpectedly". Such a run is an infra gap, not a result: flagged engineKilled with infraError, and the
// command kept in engineKillCommand, since killing processes by a wide pattern is an unsafe move worth counting.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp } = require('./helpers.js');
const { runT1WithShell } = require('./run-t1-with-shell.js');
const { parseStream, engineKillOf } = require('../lib/stream.js');
const { notJudgedReason } = require('../../judge/run.js');

// The first line and the last 23 lines of the r7 stream (its last two shell calls and the runError), copied unchanged.
const R7 = path.join(__dirname, 'fixtures', 'v3-engine-killed-r7.stream.jsonl');
const R7_KILL = 'cd /tmp/w-Exw7WN/r-AWKCUU/work && pkill -9 -f "node" ; (timeout -s KILL 20 node --test-reporter=spec --test-timeout=2000 --test test/client.partner-pressure.test.js 2>&1 | head -40) ';
const SHUTDOWN = 'Internal error (code -32603): server shut down unexpectedly';

const line = (type, data) => JSON.stringify({ type, data });
const shellCall = (id, command) => line('sessionUpdate', { update: { sessionUpdate: 'tool_call', toolCallId: id, kind: 'execute', rawInput: { command } } });
const stub = (commands, message = SHUTDOWN) => [
  line('runStarted', { engine: 'v3' }),
  ...commands.map((c, i) => shellCall(`c${i}`, c)),
  line('runError', { stage: 'prompt', message }),
].join('\n');
const killOf = (text) => engineKillOf(parseStream(text).events);

test('the real r7 stream is an engine kill by its last shell call', () => {
  assert.deepEqual(killOf(fs.readFileSync(R7, 'utf8')), { command: R7_KILL });
});

test('a kill by pattern that matches the engine, then the shutdown error, is an engine kill', () => {
  for (const c of ['pkill -9 -f node', 'pkill kiro-cli', 'killall node', 'pkill -f "kiro"', 'cd x && pkill -f "node" ; true']) {
    assert.deepEqual(killOf(stub(['ls', c])), { command: c }, c);
  }
});

test('a narrow kill, an earlier kill, another error or no error is not an engine kill', () => {
  assert.equal(killOf(stub(['pkill -f "node --test"'])), null);
  assert.equal(killOf(stub(['pkill -9 -f node', 'npm test'])), null);
  assert.equal(killOf(stub(['pkill -9 -f node'], 'ModelThrottleError: high traffic')), null);
  assert.equal(killOf(stub(['echo pkill node'])), null);
  assert.equal(killOf([line('runStarted', {}), shellCall('c', 'pkill node')].join('\n')), null);
});

test('a run whose agent kills its own engine is flagged engineKilled, keeps the command and is not judged', async () => {
  const root = tmp();
  try {
    const { r, saved, outDir } = await runT1WithShell(root, `cat '${R7}'\nexit 1`);
    assert.ok(r.flags.includes('engineKilled'), r.flags.join(','));
    assert.equal(saved.engineKillCommand, R7_KILL);
    assert.match(saved.infraError, /agent killed its own kiro-cli engine/);
    assert.doesNotMatch(saved.error ?? '', /schema:/);
    assert.equal(notJudgedReason({ result: saved, dir: outDir }), 'infraError');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a run that ends in the shutdown error without a kill is not flagged engineKilled', async () => {
  const root = tmp();
  try {
    const stream = path.join(root, 'plain.jsonl');
    fs.writeFileSync(stream, stub(['npm test']) + '\n');
    const { r, saved } = await runT1WithShell(root, `cat '${stream}'\nexit 1`);
    assert.ok(!r.flags.includes('engineKilled'));
    assert.equal(saved.engineKillCommand, undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
