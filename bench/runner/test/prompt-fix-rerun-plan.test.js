// SPDX-License-Identifier: Apache-2.0
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const { cells, perTask, limit, plan, remaining, mayStart, extract, judgeHead, STEPS, VANILLA, V5 } = require('../../ops/prompt-fixes/rerun-plan.js');

test('judgeHead: a judge-only checkout must hold the commit the study was frozen at', () => {
  const repo = mkScratch('judgehead-');
  const git = (...a) => require('node:child_process').execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'pin');
  const pin = git('rev-parse', 'HEAD');
  git('commit', '-q', '--allow-empty', '-m', 'later');
  assert.equal(judgeHead(repo, pin), null, 'a later commit on the pin is allowed');
  // Judge inputs: a changed prompt builder, rubric or answer key stops it; a spend-guard file or a new task does not.
  const put = (f, text) => { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), text); };
  const commit = (m) => { git('add', '-A'); git('commit', '-q', '-m', m); };
  put('bench/judge/system-prompt.js', 'a'); put('bench/packs/konductor/scenarios/t1/t1-a.json', '{"rubric":1}'); put('bench/judge/run.js', 'a'); commit('base inputs');
  const frozen = git('rev-parse', 'HEAD');
  put('bench/judge/run.js', 'b'); put('bench/packs/konductor/scenarios/t1/t1-new.json', '{}'); commit('ledger code and a new task');
  assert.equal(judgeHead(repo, frozen), null);
  put('bench/judge/system-prompt.js', 'b'); commit('prompt');
  assert.match(judgeHead(repo, frozen), /bench\/judge\/system-prompt\.js changed since the frozen commit/);
  put('bench/judge/system-prompt.js', 'a'); put('bench/packs/konductor/scenarios/t1/t1-a.json', '{"rubric":2}'); commit('rubric');
  assert.match(judgeHead(repo, frozen), /bench\/packs\/konductor\/scenarios\/t1\/t1-a\.json changed/);
  git('checkout', '-q', '--orphan', 'other');
  git('commit', '-q', '--allow-empty', '-m', 'unrelated');
  assert.match(judgeHead(repo, pin), /does not hold the frozen bench commit/);
});

test('judgeHead (D-445): the reply parser (validate.js) is not a judge input, so a change there does not refuse a judge-only start', () => {
  const repo = mkScratch('judgehead-parse-');
  const git = (...a) => require('node:child_process').execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  const put = (f, text) => { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), text); };
  put('bench/judge/validate.js', 'a'); put('bench/judge/prompts.js', 'a'); git('add', '-A'); git('commit', '-q', '-m', 'frozen');
  const frozen = git('rev-parse', 'HEAD');
  put('bench/judge/validate.js', 'b'); git('add', '-A'); git('commit', '-q', '-m', 'parser reads a plan line');
  assert.equal(judgeHead(repo, frozen), null);
  put('bench/judge/prompts.js', 'b'); git('add', '-A'); git('commit', '-q', '-m', 'prompt');
  assert.match(judgeHead(repo, frozen), /bench\/judge\/prompts\.js changed/, 'a prompt change still refuses');
});

test('judgeHead with packRedo (D-441): the pack may gain taskArtifacts entries and nothing else; other judge inputs still refuse', () => {
  const repo = mkScratch('judgehead-redo-');
  const git = (...a) => require('node:child_process').execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  const put = (f, text) => { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), text); };
  const pack = (o) => put('bench/criteria/quality-pack.json', JSON.stringify({ id: 'quality', criteria: [{ id: 'c1', levels: { fail: 'x' } }], taskArtifacts: { a: ['code'] }, ...o }));
  const commit = (m) => { git('add', '-A'); git('commit', '-q', '-m', m); };
  pack({}); put('bench/judge/system-prompt.js', 'a'); commit('frozen');
  const frozen = git('rev-parse', 'HEAD');
  pack({ taskArtifacts: { a: ['code'], b: ['plan'], c: [] } }); put('bench/criteria/revisions/quality-x.json', '{}'); commit('declare b and c');
  assert.match(judgeHead(repo, frozen), /bench\/criteria\/quality-pack\.json changed/, 'refused without packRedo');
  assert.equal(judgeHead(repo, frozen, { packRedo: true }), null);
  pack({ taskArtifacts: { a: ['plan'], b: ['plan'] } }); commit('an old entry changed');
  assert.match(judgeHead(repo, frozen, { packRedo: true }), /taskArtifacts entry a changed/);
  pack({ taskArtifacts: { a: ['code'], b: ['plan'] }, criteria: [{ id: 'c1', levels: { fail: 'y' } }] }); commit('an anchor changed');
  assert.match(judgeHead(repo, frozen, { packRedo: true }), /quality-pack\.json changed beyond taskArtifacts/);
  pack({ taskArtifacts: { a: ['code'], b: ['plan'] } }); put('bench/judge/system-prompt.js', 'b'); commit('prompt');
  assert.match(judgeHead(repo, frozen, { packRedo: true }), /bench\/judge\/system-prompt\.js changed/);
});

// A gate of 3 tasks in 2 batches (t3 is skipped by the gate and is not in `run`), and an old-credits table with one task of each source.
const GATE = {
  run: [{ id: 't1-a', batch: 't1', credits: 2 }, { id: 't1-b', batch: 't1' }, { id: 't2-c', batch: 't2', credits: 9 }],
  batches: { t1: { tasks: ['t1-a', 't1-b'], expected: 10 }, t2: { tasks: ['t2-c', 't2-skipped'], expected: 9 } },
};
const TABLE = {
  ratio: { median: 3 },
  tasks: {
    't1-a': { standard: { vanilla: { n: 2, mean: 4, max: 5 } }, v4: { adaptive: { n: 3, mean: 10, max: 14 } } },
    't1-b': { lite: { vanilla: { n: 3, mean: 2, max: 3 } } },
    't2-c': {},
  },
};

test('cells: rep, then batch, then task; vanilla then v5q, so a stop leaves whole pairs; a task outside the gate run is left out', () => {
  const c = cells('standard-a', GATE);
  assert.deepEqual(c.map((x) => `${x.batch} ${x.task} ${x.arm} ${x.rep}`), [
    `t1 t1-a ${VANILLA} 1`, `t1 t1-a ${V5} 1`, `t1 t1-b ${VANILLA} 1`, `t1 t1-b ${V5} 1`, `t2 t2-c ${VANILLA} 1`, `t2 t2-c ${V5} 1`,
  ]);
  assert.equal(cells('lite', GATE).length, 18, 'lite: 3 reps of 6');
  assert.deepEqual([...new Set(cells('lite', GATE).map((x) => x.rep))], [1, 2, 3]);
  assert.deepEqual([...new Set(cells('standard-b', GATE).map((x) => x.rep))], [2]);
  assert.throws(() => cells('nope', GATE), /step must be/);
  assert.throws(() => cells('claude-a', GATE), /step must be/, 'no script runs a Claude Code step (D-355)');
});

test('perTask: vanilla from the old runs of the step first, v5q from v4 (3 runs or more) else vanilla times the median ratio, both with the review factor', () => {
  const p = perTask('standard-a', GATE, TABLE);
  assert.equal(p['t1-a'].vanilla, 4);
  assert.equal(p['t1-a'].v5, 12, 'v4 adaptive mean 10 x 1.2');
  assert.match(p['t1-a'].v5From, /v4 adaptive, 3 runs/);
  assert.equal(p['t1-b'].vanilla, 2, 'only the old LITE vanilla exists, so the standard step takes it');
  assert.ok(Math.abs(p['t1-b'].v5 - 7.2) < 1e-9, '2 x 3 x 1.2');
  assert.equal(p['t2-c'].vanilla, 9, 'no old run: the gate pilot cost');
  assert.equal(perTask('lite', GATE, TABLE)['t1-b'].vanilla, 2);
});

test('limit: the base unless twice the forecast is more (up to 5, at most 150)', () => {
  assert.equal(limit('standard-a', GATE, 't1-a', VANILLA, TABLE), 30);
  assert.equal(limit('standard-a', GATE, 't1-a', V5, TABLE), 80);
  const big = { ...TABLE, tasks: { ...TABLE.tasks, 't2-c': { standard: { vanilla: { n: 1, mean: 40, max: 40 } } } } };
  assert.equal(limit('standard-a', GATE, 't2-c', V5, big), 150, '2 x 40 x 3 x 1.2 is over 150');
  assert.equal(limit('standard-a', GATE, 't2-c', VANILLA, big), 80, '2 x 40');
});

test('plan: forecast, high, ceiling, cap in steps of 50, the 60% stop and the time', () => {
  const p = plan('standard-a', GATE, TABLE);
  assert.equal(p.runs, 6);
  assert.deepEqual(p.expected, { vanilla: 15, v5q: 51.6, total: 66.6 });
  assert.equal(p.cap, 100);
  assert.equal(p.stopAt, 60);
  assert.equal(p.high, 99.9);
  assert.equal(p.ceiling, 3 * 30 + 3 * 80);
  assert.equal(p.unit, 'credits');
  assert.ok(p.hours.mid > 0 && p.hours.low < p.hours.mid && p.hours.mid < p.hours.high);
  assert.equal(p.judge.runs, 6);
});

test('remaining and mayStart: a done run leaves the forecast; a run starts only with its limit left, and from 60% only while the rest fits', () => {
  const d = mkScratch('rerunrem-');
  assert.equal(remaining('standard-a', GATE, d, TABLE), 66.6);
  const done = (batch, task, arm, rep) => { fs.mkdirSync(path.join(d, batch, task, arm), { recursive: true }); fs.writeFileSync(path.join(d, batch, task, arm, `r${rep}.done`), ''); };
  done('t1', 't1-a', VANILLA, 1);
  assert.equal(remaining('standard-a', GATE, d, TABLE), 62.6);
  assert.equal(mayStart('standard-a', GATE, d, 0, V5, 't1-a', 100, TABLE), null);
  assert.match(mayStart('standard-a', GATE, d, 30, V5, 't1-a', 100, TABLE), /^cap: 30 credits spent of 100, and one more .* may cost up to 80/);
  assert.equal(mayStart('standard-a', GATE, d, 10, VANILLA, 't1-b', 100, TABLE), null);
  assert.match(mayStart('standard-a', GATE, d, 61, VANILLA, 't1-b', 100, TABLE), /^60% stop: 61 credits spent of 100 and the runs left may cost 62.6 more/);
  assert.equal(mayStart('standard-a', GATE, d, 60, VANILLA, 't1-b', 200, TABLE), null, 'under 60% of a larger cap');
});

test('extract: per task and arm runs, mean and max from the ledgers; the v4 ratio is the median over tasks with 3 runs in both arms', () => {
  const root = mkScratch('rerunext-');
  const put = (dir, lines) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'credit-ledger.jsonl'), `${lines.map((l) => JSON.stringify({ kind: 'run', unit: 'credits', ...l })).join('\n')}\n{broken`); };
  const dirs = { lite: path.join(root, 'lite'), standard: path.join(root, 'std'), v4: path.join(root, 'v4') };
  put(path.join(dirs.standard, 'r1/t1'), [{ arm: 'vanilla', task: 'x', credits: 2, charged: 4 }, { arm: 'vanilla', task: 'x', credits: 2 }, { arm: 'konductor', task: 'x', credits: 9 }]);
  put(path.join(dirs.lite, 'r1/t1'), [{ arm: 'vanilla', task: 'y', credits: 5 }]);
  put(path.join(dirs.v4, 'A'), [1, 2, 3].flatMap((i) => [{ arm: 'vanilla', task: 'z', credits: 2 }, { arm: 'konductor-adaptive', task: 'z', credits: 6 + i }]));
  const out = path.join(root, 'table.json');
  const t = extract(out, dirs);
  assert.deepEqual(t.tasks.x.standard.vanilla, { n: 2, mean: 3, max: 4 }, 'charged wins over credits');
  assert.deepEqual(t.tasks.y.lite.vanilla, { n: 1, mean: 5, max: 5 });
  assert.equal(t.tasks.z.v4.adaptive.mean, 8);
  assert.equal(t.ratio.median, 4);
  assert.equal(t.cc, undefined, 'no Claude Code table (D-355)');
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')).ratio.tasks, [{ task: 'z', ratio: 4 }]);
});

test('extract with the default sources needs KONDUCTOR_WS, and the table names the workspace by the variable (D-343)', () => {
  const env = { ...process.env, KONDUCTOR_WS: '' };
  const r = require('node:child_process').spawnSync(process.execPath, [require.resolve('../../ops/prompt-fixes/rerun-plan.js'), 'extract', '/dev/null'], { env, encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /set KONDUCTOR_WS/);
  const t = JSON.parse(fs.readFileSync(path.join(__dirname, '../../ops/prompt-fixes/rerun-old-credits.json'), 'utf8'));
  assert.equal(t.sources.lite, '$KONDUCTOR_WS/reports/lite-run-2026-11-21/runs');
});

test('the committed old-credits table covers the current gates and every step name has a config', () => {
  const t = JSON.parse(fs.readFileSync(path.join(__dirname, '../../ops/prompt-fixes/rerun-old-credits.json'), 'utf8'));
  assert.ok(t.ratio.median > 1 && t.cc === undefined && Object.keys(t.tasks).length > 60);
  assert.deepEqual(Object.keys(STEPS), ['lite', 'standard-a', 'standard-b']);
});
