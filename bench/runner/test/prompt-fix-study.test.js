// SPDX-License-Identifier: Apache-2.0
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const { cells, forecast, mayStart, judgeMayStart, gate, rebook, spent, largest, STEPS } = require('../../ops/prompt-fixes/study.js');

const tmp = () => mkScratch('pfs-');
const ledger = (dir, credits) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'credit-ledger.jsonl'), `${JSON.stringify({ ts: '2026-11-27T00:00:00Z', kind: 'run', credits, armId: 'vanilla', taskId: 'x', replicate: 1 })}\n`); };
const result = (dir, r) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(r)); };

test('cells: smoke is 4 tasks x 3 arms x 1 rep with the team task first; A is 81 runs; B is 45', () => {
  const s = cells('smoke');
  assert.equal(s.length, 12);
  assert.equal(s[0].task, 't12-mux-parallel-merge');
  assert.equal(cells('A').length, 81);
  assert.equal(cells('B').length, 45);
  assert.throws(() => cells('D'), /step must be/);
});

test('forecast: every step has runs, arms, a cap and a worst case; caps are the approved ones', () => {
  const { steps: f, judge } = forecast(path.join(tmp(), 'none'));
  assert.deepEqual([f.smoke.cap, f.A.cap, f.B.cap, f.C.cap], [90, 2300, 2200, 598], "A and B: owner, 2026-11-28 ~22:10 UTC (all 3 arms)");
  assert.equal(f.B.runLimit, 100);
  assert.equal(f.A.worstCase, 81 * 100);
  assert.ok(f.smoke.total > 0 && f.smoke.arms.vanilla > 0);
  assert.deepEqual(judge.panel, ['gpt-5.6-luna', 'deepseek-3.2', 'qwen3-coder-next']);
  assert.ok(judge.capUsd >= judge.high && judge.high > judge.mid && judge.mid > 0);
});

test('batch C: 3 arms x 3 reps of CardDemo (607.5) do not fit 598, so 2 reps; at the soft worst case 270 all 6 runs start (the owner ruled 598, D-298)', () => {
  const { steps } = forecast(path.join(tmp(), 'none'));
  assert.equal(steps.C.reps, 2);
  assert.equal(steps.C.runs, 6);
  assert.equal(steps.C.total, 405);
  assert.equal(steps.C.soft, true);
  assert.equal(steps.C.startable, 6);
});

test('judgeMayStart: refuses when judge USD spent plus one run high estimate passes the cap', () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, 'a'), { recursive: true });
  fs.writeFileSync(path.join(d, 'a', 'credit-ledger.jsonl'), `${JSON.stringify({ kind: 'judge', unit: 'usd', usd: 1.9, credits: 0 })}\n`);
  assert.equal(judgeMayStart(d, 't1-bug-date-range', 3), null);
  assert.match(judgeMayStart(d, 'cx-carddemo-batchday', 2), /judge cap: USD 1.9 spent of 2/);
});

test('mayStart: refuses when spend plus one run limit passes the cap, and on unknown cost', () => {
  const d = tmp();
  ledger(path.join(d, 'a'), 50);
  assert.equal(mayStart(d, 'smoke', []), null, '50 + 25 <= 90, under 60%');
  ledger(path.join(d, 'b'), 16);
  assert.match(mayStart(d, 'smoke', []), /cap: 66 spent of 90/);
});

test('mayStart: the 60% stop rule fires when the forecast of the cells left passes the cap', () => {
  const d = tmp();
  ledger(path.join(d, 'a'), 490);
  const done = [{ taskId: 't1-bug-date-range', armId: 'vanilla', replicate: 1, credits: 50 }];
  assert.match(mayStart(d, 'A', done, 800), /stop rule: 490 spent is 60% or more of the cap 800/, 'a cap given to mayStart wins over the step cap');
  assert.equal(mayStart(d, 'A', done), null, '490 is under 60% of the step cap 2300');
  ledger(path.join(d, 'b'), 890);
  assert.match(mayStart(d, 'A', done), /stop rule: 1380 spent is 60% or more of the cap 2300/);
  const d2 = tmp();
  ledger(path.join(d2, 'a'), 470);
  assert.equal(mayStart(d2, 'A', cells('A').slice(0, 80).map((c) => ({ taskId: c.task, armId: c.arm, replicate: c.rep, credits: 1 })), 800), null, 'one cell left at 1 credit fits');
});

test('gate: PASS needs a parsed Plan line on every adaptive run and 2 writers on the team task', () => {
  const d = tmp();
  for (const t of STEPS.smoke.tasks) result(path.join(d, t), { taskId: t, armId: 'konductor-adaptive', planLine: 'Plan: solo, because x', planCall: { plan: 'solo' }, writerSpawns: t === 't12-mux-parallel-merge' ? 3 : 0 });
  assert.deepEqual(gate(d), []);
  result(path.join(d, 't1-bug-date-range'), { taskId: 't1-bug-date-range', armId: 'konductor-adaptive', planLine: null, planCall: { plan: null }, writerSpawns: 0 });
  result(path.join(d, 't12-mux-parallel-merge'), { taskId: 't12-mux-parallel-merge', armId: 'konductor-adaptive', planLine: 'Plan: team', planCall: { plan: 'team' }, writerSpawns: 1 });
  const why = gate(d).join('; ');
  assert.match(why, /t1-bug-date-range: no Plan line/);
  assert.match(why, /1 k-developer writer spawns/);
});

test('gate: k-developer writers count on the team task; a placeholder Plan line and a wrong Review gate line fail', () => {
  const run = (t, planCall, writerSpawns = 0) => result(path.join(d, t), { taskId: t, armId: 'konductor-adaptive', planLine: 'Plan: x', planCall, writerSpawns });
  const d = tmp();
  for (const t of STEPS.smoke.tasks) run(t, { plan: 'solo', developerWriters: t === 't12-mux-parallel-merge' ? 2 : 0 });
  assert.deepEqual(gate(d), []);
  run('t12-mux-parallel-merge', { plan: 'team', developerWriters: 1 }, 3);
  assert.match(gate(d).join('; '), /1 k-developer writer spawns/, 'three other spawns do not make writers');
  run('t12-mux-parallel-merge', { plan: 'team', developerWriters: 2 });
  run('t1-bug-date-range', { plan: null });
  assert.match(gate(d).join('; '), /t1-bug-date-range: no Plan line/, 'the placeholder has no plan word');
  run('t1-bug-date-range', { plan: 'solo', reviewGateOk: false, reviewGateWhy: ['the run changed 3 files'] });
  assert.match(gate(d).join('; '), /t1-bug-date-range: Review gate line fails the rule check \(the run changed 3 files\)/);
});

test('smoke8 is vanilla and the adaptive arm on the 4 smoke tasks at cap 100; smoke12 is all three arms at cap 170; neither adds judge cost', () => {
  const s8 = cells('smoke8');
  assert.equal(s8.length, 8);
  assert.ok(s8.every((c) => c.arm !== 'konductor-coordinator'));
  assert.equal(cells('smoke12').length, 12);
  assert.deepEqual([STEPS.smoke8.cap, STEPS.smoke8.runLimit, STEPS.smoke12.cap, STEPS.smoke12.runLimit], [100, 25, 170, 25]);
  const none = path.join(tmp(), 'none');
  const f = forecast(none);
  assert.equal(f.steps.smoke8.arms['konductor-coordinator'], 0);
  const main = ['smoke', 'A', 'B', 'C'].reduce((n, k) => n + f.steps[k].judgeUsd.mid, 0);
  assert.ok(Math.abs(f.judge.mid - main) < 0.05, 'the judge total counts the four main steps only');
  const d = tmp();
  ledger(path.join(d, 'a'), 62);
  assert.match(mayStart(d, 'smoke8', []), /stop rule/, 'the 60% stop rule is measured on cap 100');
});

// The smoke stop of 2026-11-27 (D-297): the adaptive t12 run was stopped at an estimate of 26.005 under a limit of 25 and
// booked 26.005, while its session's creditSplit said 3.29.
test('rebook: an estimate-fault stop is moved aside and re-booked at its measured spend; a real stop is left alone', () => {
  const d = tmp();
  const steps = path.join(d, 'runs/smoke');
  const aside = path.join(d, 'incomplete');
  const split = (main) => `${JSON.stringify({ payload: { type: 'session_metadata', key: 'creditSplit', value: { main, delegated: 0, auxiliary: 0.01 } } })}\n`;
  const cell = (rel, { charged, r, mains }) => {
    const u = path.join(steps, rel);
    fs.mkdirSync(u, { recursive: true });
    fs.writeFileSync(path.join(u, 'credit-ledger.jsonl'), `${JSON.stringify({ kind: 'run', unit: 'credits', arm: r.armId, task: r.taskId, replicate: 1, credits: null, charged, censored: true })}\n`);
    const run = path.join(u, `${r.armId}/${r.taskId}/1`);
    result(run, r);
    fs.mkdirSync(path.join(run, 'session/sess_a'), { recursive: true });
    fs.writeFileSync(path.join(run, 'session/sess_a/messages.jsonl'), mains.map(split).join(''));
    return u;
  };
  const stop = { status: 'error', flags: ['creditLimit'], creditLimit: 25, creditsCensored: true };
  const fault = cell('t12-mux-parallel-merge/konductor-adaptive/r1', { charged: 26, r: { ...stop, armId: 'konductor-adaptive', taskId: 't12-mux-parallel-merge', creditEstimate: 26.005 }, mains: [0, 0.4, 3.28] });
  const real = cell('t1-bug-date-range/konductor-adaptive/r1', { charged: 31, r: { ...stop, armId: 'konductor-adaptive', taskId: 't1-bug-date-range', creditEstimate: 31 }, mains: [0, 12, 26] });
  ledger(path.join(steps, 't1-bug-date-range/vanilla/r1'), 1.62);
  assert.equal(spent(steps).credits, 58.62);
  const dry = rebook(steps, aside, { apply: false });
  assert.equal(dry.length, 1);
  assert.equal(dry[0].measured, 3.29);
  assert.equal(dry[0].charge, 6.17, 'measured plus the largest rise between two lines (2.88), the most one unwritten call adds');
  assert.equal(fs.existsSync(fault), true, 'a dry run moves nothing');
  const done = rebook(steps, aside, { apply: true });
  assert.equal(fs.existsSync(fault), false);
  assert.equal(fs.existsSync(path.join(done[0].movedTo, 'konductor-adaptive/t12-mux-parallel-merge/1/result.json')), true, 'the evidence is kept');
  assert.equal(fs.existsSync(real), true, 'a stop whose measured spend passed the limit stays booked');
  assert.equal(spent(steps).credits, 38.79, '31 + 1.62 + 6.17');
  assert.deepEqual(rebook(steps, aside, { apply: true }), [], 'a second pass finds nothing');
});

test('largest: the largest charge of one run under DIR (charged, else credits), 0 when there is none (D-347 overshoot)', () => {
  const d = tmp();
  assert.equal(largest(path.join(d, 'none')), 0);
  ledger(path.join(d, 'a'), 9.5);
  fs.mkdirSync(path.join(d, 'b'), { recursive: true });
  fs.writeFileSync(path.join(d, 'b', 'credit-ledger.jsonl'), [{ kind: 'run', credits: 26.885 }, { kind: 'run', credits: null, charged: 15.204, censored: true }, { kind: 'judge', unit: 'usd', usd: 40 }].map((e) => JSON.stringify(e)).join('\n'));
  assert.equal(largest(d), 26.885);
  // A carried line (the spend of runs moved aside with an old arm, still counted) is no one run's charge.
  fs.mkdirSync(path.join(d, 'carried'), { recursive: true });
  fs.writeFileSync(path.join(d, 'carried', 'credit-ledger.jsonl'), `${JSON.stringify({ kind: 'run', unit: 'credits', credits: 112.16, charged: 112.16, carried: true })}\n`);
  assert.equal(largest(d), 26.885);
  assert.equal(spent(d).credits, 163.75, "the carried spend still counts against the cap");
});
