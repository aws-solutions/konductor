// SPDX-License-Identifier: Apache-2.0
'use strict';

// The per-trial USD cap watcher of the OpenCode plant check (bench/ops/workspace/oc-trial-watch.js, DEBT D-341): a stub
// trial (a process group leader whose stdout is the trial's stream.jsonl, as bench starts opencode) writes step costs.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const W = require('../../ops/workspace/oc-trial-watch.js');

const step = (cost) => JSON.stringify({ type: 'step_finish', part: { cost } });

/** Starts a stub trial under OUT/oc-plant-policy/t/1 that writes one step per cost, 50 ms apart, then waits 20 s. */
function stubTrial(out, costs) {
  const dir = path.join(out, 'oc-plant-policy', 't', '1');
  fs.mkdirSync(dir, { recursive: true });
  const fd = fs.openSync(path.join(dir, 'stream.jsonl'), 'w');
  const src = `const c = ${JSON.stringify(costs.map(step))}; let i = 0;
const t = setInterval(() => { if (i < c.length) process.stdout.write(c[i++] + '\\n'); else clearInterval(t); }, 50);
setTimeout(() => {}, 20000);`;
  const child = spawn(process.execPath, ['-e', src], { stdio: ['ignore', fd, 'ignore'], detached: true });
  fs.closeSync(fd);
  const ended = new Promise((ok) => child.on('exit', (code, signal) => ok({ code, signal })));
  return { child, ended };
}

const until = async (f, ms = 5000) => { for (let t = 0; t < ms && !f(); t += 50) await new Promise((ok) => setTimeout(ok, 50)); return f(); };

test('streamCost sums the step_finish costs and skips other lines', () => {
  assert.equal(W.streamCost([step(0.25), '{"type":"text"}', 'not json', step(0.5)].join('\n')), 0.75);
});

test('a trial whose steps reach USD 1 is stopped by SIGTERM to its own group, once', async () => {
  const out = mkScratch('oc-watch-');
  const { child, ended } = stubTrial(out, [0.4, 0.4, 0.4]);
  const stopped = new Set();
  const lines = [];
  const timer = setInterval(() => lines.push(...W.poll(out, 1, stopped, () => {})), 50);
  try {
    const r = await Promise.race([ended, new Promise((ok) => setTimeout(() => ok(null), 8000))]);
    assert.ok(r, 'the trial was not stopped');
    assert.equal(r.signal, 'SIGTERM');
  } finally { clearInterval(timer); try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }
  assert.equal(lines.length, 1);
  assert.match(lines[0], new RegExp(`^stopped oc-plant-policy/t/1 at USD 1.2000 \\(cap 1\\): group ${child.pid}$`));
});

test('a trial under the cap runs on, and a file no group leader writes is never acted on', async () => {
  const out = mkScratch('oc-watch-');
  const { child, ended } = stubTrial(out, [0.3, 0.3]);
  const other = path.join(out, 'oc-plant-allowall', 't', '1');
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, 'stream.jsonl'), `${step(5)}\n`);
  const stopped = new Set();
  try {
    assert.ok(await until(() => W.streamCost(fs.readFileSync(path.join(out, 'oc-plant-policy', 't', '1', 'stream.jsonl'), 'utf8')) >= 0.6));
    assert.deepEqual(W.poll(out, 1, stopped, () => {}), []);
    assert.deepEqual(W.leadersWriting(path.join(out, 'oc-plant-policy', 't', '1', 'stream.jsonl')), [child.pid]);
    assert.equal(child.exitCode, null);
  } finally { process.kill(-child.pid, 'SIGKILL'); await ended; }
});
