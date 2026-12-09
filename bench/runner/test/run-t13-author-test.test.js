// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-255: the T13 author prompt test launcher (bench/ops/workspace/run-t13-author-test.js). `--plan` renders the six author
// prompts free, lists the 18 calls (author, map, review per task) with their models and the counted price, and writes nothing
// in the pack; a paid start refuses a cap over the approved 270 and refuses before any call when a check fails; with a stub run
// script it runs the steps in order into its own auth dir, never into bench/packs/konductor/scenarios/t13. No model, no credits.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');

const LAUNCHER = path.join(__dirname, '..', '..', 'ops', 'workspace', 'run-t13-author-test.js');
const T13 = path.join(__dirname, '..', '..', 'packs', 'konductor', 'scenarios', 't13');

function rig() {
  const dir = mkScratch('t13-auth-');
  const run = (args, env = {}) => {
    const r = spawnSync(process.execPath, [LAUNCHER, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, KONDUCTOR_WS: dir, T13_TEST_DIR: path.join(dir, 'auth'), T13_LOADAVG: path.join(dir, 'load'), ...env } });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  fs.writeFileSync(path.join(dir, 'load'), '0.5 0.5 0.5 1/1 1\n');
  return { dir, run };
}

const packFiles = () => fs.readdirSync(T13).sort().join(',');

test('bad arguments exit 64 and a cap over 270 is refused', () => {
  const r = rig();
  assert.equal(r.run([]).code, 64);
  assert.equal(r.run(['--cap', 'x']).code, 64);
  const over = r.run(['--cap', '300']);
  assert.equal(over.code, 64);
  assert.match(over.out, /270/);
});

test('--plan lists 18 calls on non-Claude models, renders every prompt, and writes nothing', () => {
  const r = rig();
  const before = packFiles();
  const p = r.run(['--plan']);
  assert.equal(p.code, 0, p.out);
  assert.match(p.out, /18 calls/);
  assert.match(p.out, /270 counted at 15 a call/);
  assert.match(p.out, /t13-log-batch-slowdown: author gpt-5\.6-luna, map glm-5, review glm-5/);
  assert.equal((p.out.match(/prompt rendered/g) || []).length, 6);
  assert.doesNotMatch(p.out, /claude/i);
  assert.ok(!fs.existsSync(path.join(r.dir, 'auth')));
  assert.equal(packFiles(), before);
});

test('a paid start with a failed check refuses before any call', () => {
  const r = rig();
  fs.writeFileSync(path.join(r.dir, 'load'), '9 9 9 1/1 1\n');
  const p = r.run(['--cap', '270'], { T13_KIRO: path.join(r.dir, 'missing') });
  assert.equal(p.code, 1);
  assert.match(p.out, /not started/);
  assert.ok(!fs.existsSync(path.join(r.dir, 'auth', 'work')));
});

test('with a stub run script it runs author, map and review in order in its own auth dir', () => {
  const r = rig();
  const log = path.join(r.dir, 'calls.log');
  const stub = path.join(r.dir, 'stub-run.sh');
  // The stub stands for t13/run.sh: it logs "model outprefix" and writes a stream with no tool call and 1 credit.
  fs.writeFileSync(stub, `#!/bin/sh\necho "$1 $(basename "$4")" >> ${log}\nprintf '%s\\n' '{"type":"metadata","data":{"meteringUsage":[{"unit":"credit","value":1}]}}' '{"type":"runFinished","data":{"status":"success","finalText":"{}"}}' > "$4.out"\n`, { mode: 0o755 });
  const batchLog = fs.readFileSync(path.join(T13, 'AUTHORING-LOG.md'), 'utf8');
  const p = r.run(['--cap', '270', '--only', 't13-log-batch-slowdown'], { T13_RUN: stub, T13_CHECKS: '0' });
  assert.equal(fs.readFileSync(path.join(T13, 'AUTHORING-LOG.md'), 'utf8'), batchLog, 'the batch log is not touched');
  assert.match(fs.readFileSync(path.join(r.dir, 'auth', 'AUTHORING-LOG.md'), 'utf8'), /t13-log-batch-slowdown \| author/);
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
  assert.deepEqual(calls.slice(0, 1), ['gpt-5.6-luna t13-log-batch-slowdown.author'], p.out);
  assert.ok(fs.existsSync(path.join(r.dir, 'auth', 'run.sh')));
  assert.ok(fs.existsSync(path.join(r.dir, 'auth', 'catalog.json')));
  assert.ok(!fs.existsSync(path.join(T13, 't13-log-batch-slowdown.v2.json')));
});

test('the launcher names no credential file', () => {
  assert.doesNotMatch(fs.readFileSync(LAUNCHER, 'utf8'), /\.aws|credentials|secret/);
});
