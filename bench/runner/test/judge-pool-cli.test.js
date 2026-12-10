// SPDX-License-Identifier: Apache-2.0
'use strict';

// judge/pool-cli.js end to end with a fake `bench.js`: the passes are real child processes, the spend is the fake's own ledger rows.
// No model call. A restart reads the .judged markers and the ledgers the first pass left.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const { main, parse } = require('../../judge/pool-cli.js');
const { panelSpentSince } = require('../../judge/panel-cli.js');

const FAKE = `'use strict';
const fs = require('node:fs'); const path = require('node:path');
const a = process.argv.slice(2); const v = (k) => a[a.indexOf(k) + 1];
const run = v('--run');
if (a.includes('--plan')) {
  if (run.endsWith('big')) { console.log('largest prompt: 500000 bytes (limit 400000)'); console.log('REFUSED: 1 prompt(s) are over the 400000-byte limit and cannot be sent'); process.exit(1); }
  console.log('largest prompt: ' + (run.endsWith('c') ? 90000 : 1234) + ' bytes (limit 400000)'); process.exit(0);
}
if (run.endsWith('bad')) process.exit(3);
fs.mkdirSync(path.join(run, 'judge'), { recursive: true });
const at = new Date().toISOString();
fs.appendFileSync(path.join(run, 'judge', 'panel-ledger.jsonl'), JSON.stringify({ type: 'settle', id: run, unit: 'credits', judge: 'amazon-ergo', credits: 8, at }) + '\\n');
const judges = v('--judges').split(',');
fs.writeFileSync(path.join(run, 'judgments-quality.json'), JSON.stringify({ notJudged: [], records: judges.map((judge) => ({ judge, judgeError: null, dimensions: { a: 1 }, ...(process.env.FAKE_PACK_REV ? { packRevision: process.env.FAKE_PACK_REV } : {}) })) }));
fs.appendFileSync(path.join(run, 'judge.args'), JSON.stringify({ to: v('--judge-timeout-sec'), cc: v('--cap-credits'), conc: v('--concurrency'), backend: v('--judge-backend') }));
`;

function setup(names) {
  const dir = mkScratch('pool-cli');
  const bench = path.join(dir, 'fake-bench.js');
  fs.writeFileSync(bench, FAKE);
  const runs = names.map((n) => path.join(dir, 'root', n));
  for (const r of runs) fs.mkdirSync(r, { recursive: true });
  const manifest = path.join(dir, 'm.tsv');
  fs.writeFileSync(manifest, `${runs.map((r) => `${r}\textra`).join('\n')}\n`);
  const argv = ['--manifest', manifest, '--parallel', '2', '--judges', 'gpt-5.6-luna,amazon-ergo,grok-4.7', '--bench', bench, '--profile', 'p', '--cap-usd', '16', '--cap-credits', '3500', '--spent-dir', path.join(dir, 'root'), '--since', ''];
  return { dir, runs, argv };
}

test('every bundle is judged by a routed panel pass with all three judges at once, and a restart skips them', async () => {
  const s = setup(['a', 'b', 'c']);
  try {
    assert.equal(await main(s.argv), 0);
    for (const r of s.runs) assert.ok(fs.existsSync(`${r}.judged`));
    const args = JSON.parse(fs.readFileSync(path.join(s.runs[0], 'judge.args'), 'utf8'));
    assert.deepEqual([args.conc, args.backend], ['3', 'panel']);
    assert.equal(panelSpentSince(path.join(s.dir, 'root')).credits, 24);
    assert.equal(await main(s.argv), 0);   // restart: nothing left, nothing spent
    assert.equal(panelSpentSince(path.join(s.dir, 'root')).credits, 24);
  } finally { fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('D-441: --pack-revision judges again a bundle scored on an older pack revision; without it that bundle is skipped, as before', async () => {
  const s = setup(['a', 'b']);
  try {
    const judges = ['gpt-5.6-luna', 'amazon-ergo', 'grok-4.7'];
    for (const r of s.runs) fs.writeFileSync(path.join(r, 'judgments-quality.json'), JSON.stringify({ notJudged: [], records: judges.map((judge) => ({ judge, judgeError: null, dimensions: { a: 1 }, packRevision: 'old' })) }));
    assert.equal(await main(s.argv), 0);
    assert.ok(!fs.existsSync(path.join(s.runs[0], 'judge.args')), 'no pass ran: every judge has a valid score');
    assert.equal(panelSpentSince(path.join(s.dir, 'root')).credits, 0);
    process.env.FAKE_PACK_REV = 'new';
    try { assert.equal(await main([...s.argv, '--pack-revision', 'new']), 0); } finally { delete process.env.FAKE_PACK_REV; }
    for (const r of s.runs) assert.ok(fs.existsSync(path.join(r, 'judge.args')), 'a fresh pass ran on each');
    assert.equal(panelSpentSince(path.join(s.dir, 'root')).credits, 16);
    assert.equal(await main([...s.argv, '--pack-revision', 'new']), 0);   // restart: scores on the new revision are skipped
    assert.equal(panelSpentSince(path.join(s.dir, 'root')).credits, 16);
  } finally { fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('--status-file gets one line at the end: STATUS complete when every bundle is judged, STATUS partial when a bundle failed', async () => {
  const ok = setup(['a', 'b']);
  const bad = setup(['a', 'bad']);
  try {
    const f1 = path.join(ok.dir, 'pool.status');
    assert.equal(await main([...ok.argv, '--status-file', f1]), 0);
    assert.match(fs.readFileSync(f1, 'utf8'), /^STATUS complete: 2 of 2 bundle\(s\) judged\n$/);
    const f2 = path.join(bad.dir, 'pool.status');
    assert.equal(await main([...bad.argv, '--status-file', f2]), 1);
    assert.match(fs.readFileSync(f2, 'utf8'), /^STATUS partial: 1 bundle\(s\) not judged/);
  } finally { fs.rmSync(ok.dir, { recursive: true, force: true }); fs.rmSync(bad.dir, { recursive: true, force: true }); }
});

test('--stop-file gets every FAILED and STOP line of the run, starts empty on each run, and stays empty when all is well (a cheap watcher tests it with -s)', async () => {
  const bad = setup(['a', 'bad']);
  const ok = setup(['a']);
  try {
    const f = path.join(bad.dir, 'rerun.stop');
    fs.writeFileSync(f, 'STOP: an old run\n');
    assert.equal(await main([...bad.argv, '--stop-file', f]), 1);
    const text = fs.readFileSync(f, 'utf8');
    assert.match(text, /FAILED .*bad: /);
    assert.ok(!text.includes('an old run'));
    const g = path.join(ok.dir, 'rerun.stop');
    fs.writeFileSync(g, 'STOP: an old run\n');
    assert.equal(await main([...ok.argv, '--stop-file', g]), 0);
    assert.equal(fs.statSync(g).size, 0);
  } finally { fs.rmSync(bad.dir, { recursive: true, force: true }); fs.rmSync(ok.dir, { recursive: true, force: true }); }
});

test('a failing pass exits 1 and the others still finish', async () => {
  const s = setup(['a', 'bad', 'c']);
  try {
    assert.equal(await main(s.argv), 1);
    assert.ok(fs.existsSync(`${s.runs[0]}.judged`));
    assert.ok(!fs.existsSync(`${s.runs[1]}.judged`));
  } finally { fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('a flag with no value, or a value with no flag, is refused instead of shifting the later pairs (D-438)', () => {
  const s = setup(['a']);
  try {
    assert.throws(() => parse([...s.argv, '--parallel']), /no value|odd/);
    assert.throws(() => parse(['stray', ...s.argv]), /--flag|odd|not a flag/);
    assert.throws(() => parse([...s.argv, 'cap', '5']), /not a flag/);
  } finally { fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('each pass gets a 600 s call timeout (grok took 126 s serial, 225 s median and up to 296 s with 2 bundles at once, so 300 s cut calls off); --judge-timeout-sec overrides it', async () => {
  const s = setup(['a']);
  const seen = (r) => JSON.parse(fs.readFileSync(path.join(r, 'judge.args'), 'utf8')).to;
  try {
    assert.equal(await main(s.argv), 0);
    assert.equal(seen(s.runs[0]), '600');
    fs.rmSync(path.join(s.runs[0], 'judge.args'));
    fs.rmSync(path.join(s.runs[0], 'judgments-quality.json'));
    assert.equal(await main([...s.argv, '--judge-timeout-sec', '900']), 0);
    assert.equal(seen(s.runs[0]), '900');
  } finally { fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('the final line separates the spend that is an unsettled reserve (a call that reported no cost)', async () => {
  const s = setup(['a']);
  fs.mkdirSync(path.join(s.runs[0], 'judge'), { recursive: true });
  fs.writeFileSync(path.join(s.runs[0], 'judge', 'panel-ledger.jsonl'), `${JSON.stringify({ type: 'settle', id: 'u1', unit: 'credits', judge: 'grok-4.7', credits: 15, unsettled: true, at: new Date().toISOString() })}\n`);
  const lines = [];
  const log = console.log;
  console.log = (l) => lines.push(l);
  try { await main(s.argv); } finally { console.log = log; fs.rmSync(s.dir, { recursive: true, force: true }); }
  assert.match(lines.join('\n'), /credits 23 of 3500 \(of which 15 unsettled reserve: calls that reported no cost\)/);
});

test('--plan counts complete, partly done and to-do bundles, says whether a slice covers a 3-judge bundle, and writes nothing', async () => {
  const s = setup(['a', 'b', 'c']);
  const put = (r, recs) => { fs.mkdirSync(r, { recursive: true }); fs.writeFileSync(path.join(r, 'judgments-quality.json'), JSON.stringify({ notJudged: [], records: recs })); };
  const ok = (judge) => ({ judge, judgeError: null, dimensions: { a: 1 } });
  put(s.runs[0], ['gpt-5.6-luna', 'amazon-ergo', 'grok-4.7'].map(ok));
  put(s.runs[1], [ok('gpt-5.6-luna'), { judge: 'amazon-ergo', judgeError: 'budget reached (60 credits)', dimensions: null }]);
  const lines = [];
  const log = console.log;
  console.log = (l) => lines.push(l);
  try {
    assert.equal(await main([...s.argv, '--plan', '1']), 0);
  } finally { console.log = log; fs.rmSync(s.dir, { recursive: true, force: true }); }
  const text = lines.join('\n');
  assert.match(text, /3 bundles: 1 complete, 1 partly done, 1 to do; a complete bundle is not redone/);
  assert.match(text, /per-child slice covers a 3-judge bundle: yes/);
  assert.match(text, /fresh session per judge call: yes/);
  assert.match(text, /judge prompts built for 2 bundle\(s\) still to judge: largest 90000 bytes \(limit 400000, bundle [^)]*c\); every one can be sent/);
  assert.ok(!fs.existsSync(`${s.runs[2]}.judge-quality.log`));
});

test('--plan refuses (exit 1) when a bundle\'s judge prompt cannot be sent, and names it', async () => {
  const s = setup(['a', 'big']);
  const lines = [];
  const log = console.log;
  console.log = (l) => lines.push(l);
  try {
    assert.equal(await main([...s.argv, '--plan', '1']), 1);
  } finally { console.log = log; fs.rmSync(s.dir, { recursive: true, force: true }); }
  assert.match(lines.join('\n'), /1 cannot be sent[\s\S]*REFUSED: .*big: REFUSED: 1 prompt\(s\) are over/);
});

test('a restart judges a luna-only bundle again, whatever its .judged marker says', async () => {
  const s = setup(['a']);
  try {
    fs.writeFileSync(`${s.runs[0]}.judged`, '');
    fs.writeFileSync(path.join(s.runs[0], 'judgments-quality.json'), JSON.stringify({ notJudged: [], records: [{ judge: 'gpt-5.6-luna', judgeError: null, dimensions: { a: 1 } }] }));
    assert.equal(await main(s.argv), 0);
    assert.ok(fs.existsSync(path.join(s.runs[0], 'judge.args')));
  } finally { fs.rmSync(s.dir, { recursive: true, force: true }); }
});

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (f, ms = 10000) => { for (let t = 0; t < ms && !f(); t += 50) await new Promise((r) => setTimeout(r, 50)); return f(); };

test('stopping the pool with SIGTERM ends its passes: no judge process is left running', async () => {
  const s = setup(['a', 'b']);
  const pidFile = path.join(s.dir, 'hang.pid');
  fs.writeFileSync(path.join(s.dir, 'fake-bench.js'), `require('node:fs').appendFileSync(${JSON.stringify(pidFile)}, process.pid + '\\n'); setInterval(() => {}, 1000);`);
  const { spawn } = require('node:child_process');
  const statusFile = path.join(s.dir, 'pool.status');
  const stopFile = path.join(s.dir, 'rerun.stop');
  const pool = spawn(process.execPath, [path.join(__dirname, '../../judge/pool-cli.js'), ...s.argv, '--status-file', statusFile, '--stop-file', stopFile], { stdio: 'ignore' });
  const exited = new Promise((r) => pool.on('close', (code, sig) => r({ code, sig })));
  try {
    assert.ok(await until(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').trim().split('\n').length === 2), 'both passes started');
    const pids = fs.readFileSync(pidFile, 'utf8').trim().split('\n').map(Number);
    pool.kill('SIGTERM');
    const r = await exited;
    assert.equal(r.code, 143);
    assert.match(fs.readFileSync(statusFile, 'utf8'), /^STATUS stopped: STOP: SIGTERM/);
    assert.match(fs.readFileSync(stopFile, 'utf8'), /STOP: SIGTERM received/);
    assert.ok(await until(() => pids.every((p) => !alive(p))), 'the passes are gone');
  } finally { try { pool.kill('SIGKILL'); } catch { /* gone */ } fs.rmSync(s.dir, { recursive: true, force: true }); }
});

test('JUDGE_PARALLEL below 1 or not a whole number is refused', () => {
  const s = setup(['a']);
  try {
    for (const bad of ['0', 'x', '1.5']) assert.throws(() => parse([...s.argv, '--parallel', bad]), /whole number/);
  } finally { fs.rmSync(s.dir, { recursive: true, force: true }); }
});
