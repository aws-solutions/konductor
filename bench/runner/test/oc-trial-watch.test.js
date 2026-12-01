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

test('over the cap with no process group found (a pipe between trial and stream): a cannot-stop line, and bench is stopped', async () => {
  const out = mkScratch('oc-watch-');
  const dir = path.join(out, 'oc-plant-policy', 't', '1');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'stream.jsonl');
  // The trial writes into a pipe; cat, not a group leader, appends the pipe to the stream file.
  const writer = `process.stdout.write(${JSON.stringify(`${step(0.7)}\n${step(0.7)}\n`)}); setTimeout(() => {}, 20000);`;
  const trial = spawn('sh', ['-c', `"${process.execPath}" -e '${writer}' | cat >> '${file}'`], { stdio: 'ignore', detached: true });
  // A stand-in for the bench process, which the watcher stops so no second trial starts.
  const bench = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: 'ignore' });
  const benchEnded = new Promise((ok) => bench.on('exit', (code, signal) => ok(signal)));
  const lines = [];
  let cannot = 0;
  try {
    assert.ok(await until(() => fs.existsSync(file) && W.streamCost(fs.readFileSync(file, 'utf8')) >= 1.4));
    assert.deepEqual(W.leadersWriting(file), []);
    const stopped = new Set();
    lines.push(...W.poll(out, 1, stopped, () => {}, () => { cannot += 1; process.kill(bench.pid, 'SIGTERM'); }));
    lines.push(...W.poll(out, 1, stopped, () => {}, () => { cannot += 1; }));
    assert.equal(await benchEnded, 'SIGTERM');
  } finally { try { process.kill(-trial.pid, 'SIGKILL'); } catch { /* gone */ } bench.kill('SIGKILL'); }
  assert.equal(cannot, 1);
  assert.deepEqual(lines, ['cannot stop oc-plant-policy/t/1 at USD 1.4000 (cap 1): no process group writes its stream; stopping bench so no other trial starts']);
});

test('the watcher CLI: on cannot-stop it sends SIGTERM to the pid in --bench-pid-file and exits 2', { timeout: 10000 }, async (t) => {
  const out = mkScratch('oc-watch-');
  const dir = path.join(out, 'oc-plant-allowall', 't', '1');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'stream.jsonl'), `${step(1.1)}\n`);
  const bench = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: 'ignore' });
  const benchEnded = new Promise((ok) => bench.on('exit', (code, signal) => ok(signal)));
  const pidFile = path.join(out, 'bench.pid');
  fs.writeFileSync(pidFile, `${bench.pid}\n`);
  const watch = spawn(process.execPath, [path.join(__dirname, '..', '..', 'ops', 'workspace', 'oc-trial-watch.js'), out, '1', '--poll-ms', '50', '--bench-pid-file', pidFile], { encoding: 'utf8' });
  let text = '';
  watch.stdout.on('data', (b) => { text += b; });
  t.after(() => watch.kill('SIGKILL'));
  const code = await new Promise((ok) => watch.on('exit', ok));
  try {
    assert.equal(code, 2);
    assert.equal(await benchEnded, 'SIGTERM');
    assert.match(text, /^cannot stop oc-plant-allowall\/t\/1 at USD 1.1000/m);
  } finally { bench.kill('SIGKILL'); }
});

test('a trial under the cap runs on, and so does a finished stream under the cap', async () => {
  const out = mkScratch('oc-watch-');
  const { child, ended } = stubTrial(out, [0.3, 0.3]);
  const other = path.join(out, 'oc-plant-allowall', 't', '1');
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, 'stream.jsonl'), `${step(0.2)}\n`);
  const stopped = new Set();
  try {
    assert.ok(await until(() => W.streamCost(fs.readFileSync(path.join(out, 'oc-plant-policy', 't', '1', 'stream.jsonl'), 'utf8')) >= 0.6));
    assert.deepEqual(W.poll(out, 1, stopped, () => {}, () => assert.fail('cannot-stop under the cap')), []);
    assert.deepEqual(W.leadersWriting(path.join(out, 'oc-plant-policy', 't', '1', 'stream.jsonl')), [child.pid]);
    assert.equal(child.exitCode, null);
  } finally { process.kill(-child.pid, 'SIGKILL'); await ended; }
});
