// SPDX-License-Identifier: Apache-2.0
'use strict';

// Parallel judging: the judges of one bundle at the same time (the pass's --concurrency), N bundles at once (judge/bundle-pool.js),
// and the spend guard under both. Fake callers and fake launches only: no model, no kiro-cli, no child process.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp, write, makeBench, makeRun } = require('./helpers.js');
const { runPackJudging } = require('../../judge/packrun.js');
const { loadPack } = require('../../judge/pack/index.js');
const { compileRedactions, DEFAULT_REDACTIONS } = require('../../judge/redact.js');
const { makePanelCaller } = require('../../judge/panel-caller.js');
const { runBundlePool, sliceOf } = require('../../judge/bundle-pool.js');

const pack = loadPack('quality');
const DESIGN = '# Hold service design\n\nThis document says how holds work and what a librarian can do with them.\n\n## Testing\n\nTwo returns at once: exactly one hold becomes reserved.\n';
const THREE = ['gpt-test', 'deepseek-test', 'glm-test'];
const idsOf = (prompt) => (/exactly one entry for each criterion id: (.+)\.$/m.exec(prompt) ?? [])[1]?.split(', ') ?? [];

function setup() {
  const root = tmp();
  const bench = makeBench(path.join(root, 'bench'));
  const t1 = JSON.parse(fs.readFileSync(path.join(bench, 'tasks/t1.json'), 'utf8'));
  write(path.join(bench, 'tasks/d1.json'), JSON.stringify({ ...t1, id: 'd1', class: 'design', prompt: 'Write a design for the hold service.' }));
  const runDir = makeRun(path.join(root, 'run'), bench, [{ arm: 'vanilla', task: 'd1', files: { 'docs/design.md': DESIGN } }], { taskIds: ['t1', 'd1'] });
  return { root, bench, runDir };
}
const passArgs = (s, caller, concurrency) => ({
  runDir: s.runDir, benchDir: s.bench, judges: THREE, concurrency, budgetCredits: null, caller,
  limits: { maxFileChars: 6000, maxBundleChars: 24000 }, redactions: compileRedactions(DEFAULT_REDACTIONS), log: () => {}, pack,
});

// A caller that takes `ms` and counts the calls in flight; `fail` names a judge whose call throws.
function slowCaller({ ms = 40, fail = null } = {}) {
  const st = { inFlight: 0, max: 0 };
  const fn = async ({ model, prompt }) => {
    st.inFlight++; st.max = Math.max(st.max, st.inFlight);
    await new Promise((r) => setTimeout(r, ms));
    st.inFlight--;
    if (model === fail) throw new Error(`${model} backend crashed`);
    return { text: JSON.stringify({ criteria: idsOf(prompt).map((id) => ({ id, verdict: 'pass', evidence: 'Hold service design' })) }), credits: 0.1, latencyMs: ms };
  };
  fn.st = st;
  return fn;
}

test('the judges of one bundle run at the same time with --concurrency 3, one after another with 1', async () => {
  const s = setup();
  try {
    const par = slowCaller();
    await runPackJudging(passArgs(s, par, 3));
    assert.equal(par.st.max, 3);
    const s2 = setup();
    try {
      const seq = slowCaller();
      await runPackJudging(passArgs(s2, seq, 1));
      assert.equal(seq.st.max, 1);
    } finally { fs.rmSync(s2.root, { recursive: true, force: true }); }
  } finally { fs.rmSync(s.root, { recursive: true, force: true }); }
});

test('one judge failing does not lose the others: their records are written and the failed one carries its error', async () => {
  const s = setup();
  try {
    const out = await runPackJudging(passArgs(s, slowCaller({ fail: 'deepseek-test' }), 3));
    const rec = (j) => out.records.find((r) => r.judge === j);
    assert.equal(rec('gpt-test').judgeError, null);
    assert.equal(rec('glm-test').judgeError, null);
    assert.match(rec('deepseek-test').judgeError, /deepseek-test backend crashed/);
    assert.ok(rec('gpt-test').criteria.length > 0);
  } finally { fs.rmSync(s.root, { recursive: true, force: true }); }
});

const ROWS = [
  { judge: 'luna', backend: 'opencode', unit: 'usd' },
  { judge: 'ergo', backend: 'kiro', unit: 'credits' },
  { judge: 'grok', backend: 'kiro', unit: 'credits' },
];

test('parallel reserves on one ledger never pass the cap: 6 calls at once, cap 40, worst 15 admits 2', async () => {
  const dir = tmp();
  try {
    const ledger = path.join(dir, 'panel-ledger.jsonl');
    const kiro = async () => { await new Promise((r) => setTimeout(r, 20)); return { text: 'x', credits: 8 }; };
    const call = makePanelCaller({ rows: ROWS, callers: { kiro, opencode: async () => ({ text: 'x', usd: 0.01 }) }, caps: { usd: 1, credits: 40 }, ledger });
    const outs = await Promise.all(Array.from({ length: 6 }, (_, i) => call({ model: i % 2 ? 'ergo' : 'grok', prompt: 'p' })));
    assert.equal(outs.filter((o) => !o.error).length, 2);
    assert.equal(outs.filter((o) => /budget reached/.test(o.error ?? '')).length, 4);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a bundle slice holds two calls of each judge, in the judge\'s own unit', () => {
  assert.deepEqual(sliceOf(ROWS), { usd: 0.1, credits: 60 });
});

// A fake world for the pool: each launch spends `cost` credits at its end; `global` is the spend all ledgers hold now.
function world({ cost = 8, ms = 10, failOn = null } = {}) {
  const w = { spent: { usd: 0, credits: 0 }, own: new Map(), granted: [], inFlight: 0, max: 0, started: [] };
  w.spentOf = () => ({ ...w.spent });
  w.ledgerOf = (dir) => ({ usd: 0, credits: w.own.get(dir) ?? 0 });
  w.launch = async (u, caps) => {
    w.inFlight++; w.max = Math.max(w.max, w.inFlight); w.started.push(u.id);
    w.granted.push({ id: u.id, caps, atSpent: w.spent.credits });
    await new Promise((r) => setTimeout(r, ms));
    const spend = Math.min(cost, caps.credits - (w.own.get(u.dir) ?? 0));
    w.own.set(u.dir, (w.own.get(u.dir) ?? 0) + spend); w.spent.credits += spend;
    w.inFlight--;
    return { ok: u.id !== failOn };
  };
  return w;
}
const mkUnits = (dir, n) => Array.from({ length: n }, (_, i) => ({ id: `b${i}`, dir: path.join(dir, `b${i}`), done: path.join(dir, `b${i}.judged`) }));
const FULL = { usd: 0, credits: 60 };

test('N bundles run at once: two in flight, never three, and each success writes its done marker', async () => {
  const dir = tmp();
  try {
    const w = world();
    const r = await runBundlePool({ units: mkUnits(dir, 5), parallel: 2, caps: { usd: 1, credits: 3500 }, full: FULL, spentOf: w.spentOf, ledgerOf: w.ledgerOf, launch: w.launch });
    assert.equal(w.max, 2);
    assert.equal(r.done, 5);
    assert.equal(r.failed.length, 0);
    assert.equal(fs.readdirSync(dir).filter((f) => f.endsWith('.judged')).length, 5);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a restart skips the bundles already judged and launches only the rest', async () => {
  const dir = tmp();
  try {
    const units = mkUnits(dir, 4);
    fs.writeFileSync(units[0].done, '');
    fs.writeFileSync(units[2].done, '');
    const w = world();
    const r = await runBundlePool({ units, parallel: 2, caps: { usd: 1, credits: 3500 }, full: FULL, spentOf: w.spentOf, ledgerOf: w.ledgerOf, launch: w.launch });
    assert.deepEqual(w.started.sort(), ['b1', 'b3']);
    assert.equal(r.done, 2);
    assert.equal(r.skipped, 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the caps hold under parallel reserves: granted slices plus spend never pass the cap, and the pool stops at the cap', async () => {
  const dir = tmp();
  try {
    const w = world({ cost: 60 });   // every bundle spends its whole slice
    const r = await runBundlePool({ units: mkUnits(dir, 10), parallel: 2, caps: { usd: 1, credits: 200 }, full: FULL, spentOf: w.spentOf, ledgerOf: w.ledgerOf, launch: w.launch });
    assert.ok(w.spent.credits <= 200, `spent ${w.spent.credits}`);
    for (const g of w.granted) assert.ok(g.caps.credits <= 200, `a child cap of ${g.caps.credits}`);
    assert.ok(r.done < 10);
    assert.match(r.stopped, /cap/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('with parallel 2 and room for one slice only, the second bundle waits for the first to settle', async () => {
  const dir = tmp();
  try {
    const w = world({ cost: 8, ms: 30 });
    await runBundlePool({ units: mkUnits(dir, 3), parallel: 2, caps: { usd: 1, credits: 90 }, full: FULL, spentOf: w.spentOf, ledgerOf: w.ledgerOf, launch: w.launch });
    assert.equal(w.max, 1);   // 90 holds one 60 slice plus 30 left: under a slice, so no second bundle while one runs
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a failed bundle stops new launches, lets the one in flight finish, and is reported', async () => {
  const dir = tmp();
  try {
    const w = world({ failOn: 'b1', ms: 20 });
    const r = await runBundlePool({ units: mkUnits(dir, 6), parallel: 2, caps: { usd: 1, credits: 3500 }, full: FULL, spentOf: w.spentOf, ledgerOf: w.ledgerOf, launch: w.launch });
    assert.deepEqual(r.failed.map((f) => f.id), ['b1']);
    assert.ok(w.started.length < 6);
    assert.equal(w.inFlight, 0);
    assert.equal(fs.existsSync(path.join(dir, 'b0.judged')), true);
    assert.equal(fs.existsSync(path.join(dir, 'b1.judged')), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
