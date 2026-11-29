// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-315: the task prompt must not be in kiro-cli's command line. An agent that runs `pkill -f 'node --test'`
// matches every process whose argv holds that text, and a prompt that mentions it put kiro-cli on the list.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp } = require('./helpers.js');
const kiro = require('../../plugins/kiro-cli/harness.js');
const { spawnWithTimeout } = require('../lib/run-one.js');

const CONFIG = { model: 'm', effort: 'high', agentEngine: 'v3' };
const ARM = { id: 'main', agent: 'konductor', vanilla: false };
// A phrase only this test run uses, so pkill -f cannot hit the test runner or anything else.
const PHRASE = `selfkill-phrase-${process.pid}-${Date.now()}`;

// Stands for kiro-cli: takes the prompt from stdin when argv has none, then acts as the agent step and
// runs `pkill -f <phrase>` as a direct child (a `sh -c` wrapper would carry the phrase itself). Writes
// `survived` only if it is still alive afterwards.
const FAKE = `#!${process.execPath}
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const argv = process.argv.slice(2);
const last = argv[argv.length - 1] || '';
const prompt = last.includes(${JSON.stringify(PHRASE)}) ? last : fs.readFileSync(0, 'utf8');
const m = prompt.match(/pkill-this: (\\S+)/);
spawnSync('pkill', ['-f', m[1]]);
fs.writeFileSync('survived', 'yes');
`;

function runFake(root, { viaStdin }) {
  const bin = path.join(root, 'fake-kiro-cli');
  fs.writeFileSync(bin, FAKE, { mode: 0o755 });
  const task = { prompt: `Fix the bug, then run the tests. pkill-this: ${PHRASE}` };
  const cmd = kiro.buildCommand({ arm: ARM, task, config: CONFIG, ctx: { kiroBin: bin } });
  let args = cmd.args;
  let stdinPath = null;
  if (viaStdin) {
    stdinPath = path.join(root, 'prompt.txt');
    fs.writeFileSync(stdinPath, cmd.stdin);
  } else {
    args = [...cmd.args, task.prompt]; // the old way: the prompt as the last argument
  }
  return spawnWithTimeout(cmd.file, args, { cwd: root, env: { PATH: process.env.PATH }, timeoutMs: 20000, stdoutPath: path.join(root, 'o'), stderrPath: path.join(root, 'e'), stdinPath });
}

test('buildCommand puts the prompt on stdin, not in argv or the display line', () => {
  const task = { prompt: `run node --test now ${PHRASE}` };
  const cmd = kiro.buildCommand({ arm: ARM, task, config: CONFIG, ctx: {} });
  assert.equal(cmd.stdin, task.prompt);
  assert.ok(!cmd.args.some((a) => a.includes('node --test')), 'argv holds the prompt');
  assert.ok(!cmd.display.includes('node --test'), 'the display line holds the prompt');
  assert.match(cmd.display, /< prompt\.txt$/);
});

test('a resumed turn also sends its reply on stdin', () => {
  const cmd = kiro.buildCommand({ arm: ARM, task: { prompt: 'first' }, config: CONFIG, ctx: {}, resume: { sessionId: 'abc', prompt: 'the reply, node --test' } });
  assert.equal(cmd.stdin, 'the reply, node --test');
  assert.ok(cmd.args.includes('--resume-id') && !cmd.args.includes('the reply, node --test'));
});

test('an agent step that runs pkill -f on a phrase from the prompt does not kill kiro-cli', { timeout: 30000 }, async () => {
  const root = tmp();
  try {
    const exec = await runFake(root, { viaStdin: true });
    assert.equal(exec.exitCode, 0, `exit ${exec.exitCode}, signal ${exec.signal}`);
    assert.equal(fs.readFileSync(path.join(root, 'survived'), 'utf8'), 'yes');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('control: with the prompt in argv the same pkill kills kiro-cli', { timeout: 30000 }, async () => {
  const root = tmp();
  try {
    const exec = await runFake(root, { viaStdin: false });
    assert.equal(fs.existsSync(path.join(root, 'survived')), false, 'the fake survived, so the test cannot tell the two ways apart');
    assert.notEqual(exec.exitCode, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
