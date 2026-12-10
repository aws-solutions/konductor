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
const { runBundlePool, sliceOf, sliceCovers, bundleState } = require('../../judge/bundle-pool.js');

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

test('a bundle slice covers the pass guard\'s hold for every judge (luna too) plus one call of margin', () => {
  assert.deepEqual(sliceOf(ROWS), { usd: 0.1, credits: 105 });
  assert.equal(sliceCovers(ROWS, sliceOf(ROWS)), true);
  assert.equal(sliceCovers(ROWS, { usd: 0.1, credits: 60 }), false);
});

test('a 3-judge bundle at real reserves completes inside one slice; the old 60-credit slice refused two judges', async () => {
  const s = setup();
  try {
    const ok = await runPackJudging({ ...passArgs(s, slowCaller({ ms: 5 }), 3), budgetCredits: sliceOf(ROWS).credits });
    assert.deepEqual(ok.records.map((r) => r.judgeError), [null, null, null]);
    const s2 = setup();
    try {
      const old = await runPackJudging({ ...passArgs(s2, slowCaller({ ms: 5 }), 3), budgetCredits: 60 });
      assert.ok(old.records.some((r) => /budget reached/.test(r.judgeError ?? '')));
    } finally { fs.rmSync(s2.root, { recursive: true, force: true }); }
  } finally { fs.rmSync(s.root, { recursive: true, force: true }); }
});

test('noCache: the same prompt is asked live again on a rerun; with the cache on, the stored verdict is reused', async () => {
  const s = setup();
  try {
    const count = { n: 0 };
    const counting = async (a) => { count.n++; return slowCaller({ ms: 1 })(a); };
    await runPackJudging({ ...passArgs(s, counting, 3), noCache: true });
    const first = count.n;
    fs.rmSync(path.join(s.runDir, 'judgments-quality.json'));
    await runPackJudging({ ...passArgs(s, counting, 3), noCache: true });
    assert.equal(count.n, 2 * first, 'a rerun reused an earlier verdict');
    assert.ok(!fs.existsSync(path.join(s.runDir, 'judge', 'cache')) || fs.readdirSync(path.join(s.runDir, 'judge', 'cache')).length === 0, 'noCache wrote a cache');
    const before = count.n;
    fs.rmSync(path.join(s.runDir, 'judgments-quality.json'));
    await runPackJudging(passArgs(s, counting, 3));   // cache on: live calls, now stored
    fs.rmSync(path.join(s.runDir, 'judgments-quality.json'));
    const mid = count.n;
    await runPackJudging(passArgs(s, counting, 3));
    assert.equal(count.n, mid, 'with the cache on, the stored verdicts were not reused');
    assert.ok(mid > before);
  } finally { fs.rmSync(s.root, { recursive: true, force: true }); }
});

test('a restart judges only the missing judge: a judge with a valid score is not called again', async () => {
  const s = setup();
  try {
    await runPackJudging(passArgs(s, slowCaller({ ms: 5, fail: 'deepseek-test' }), 3));
    const again = slowCaller({ ms: 5 });
    const calls = [];
    const spy = async (a) => { calls.push(a.model); return again(a); };
    const out = await runPackJudging(passArgs(s, spy, 3));
    assert.deepEqual(calls, ['deepseek-test']);
    assert.deepEqual(out.records.map((r) => r.judgeError), [null, null, null]);
  } finally { fs.rmSync(s.root, { recursive: true, force: true }); }
});

const rec = (judge, judgeError = null) => ({ judge, judgeError, dimensions: judgeError ? null : { a: 1 } });
const putScores = (dir, records, extra = {}) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'judgments-quality.json'), JSON.stringify({ records, notJudged: [], ...extra })); };

test('a bundle is complete only when every panel judge has a valid score', () => {
  const dir = tmp();
  try {
    assert.equal(bundleState(path.join(dir, 'none'), THREE).complete, false);
    putScores(path.join(dir, 'a'), THREE.map((j) => rec(j)));
    assert.equal(bundleState(path.join(dir, 'a'), THREE).complete, true);
    putScores(path.join(dir, 'b'), [rec(THREE[0]), rec(THREE[1], 'budget reached (60 credits)'), rec(THREE[2], 'x')]);
    const b = bundleState(path.join(dir, 'b'), THREE);
    assert.deepEqual([b.complete, b.missing, b.budget], [false, [THREE[1], THREE[2]], 'budget reached (60 credits)']);
    putScores(path.join(dir, 'c'), [rec(THREE[0])]);
    assert.deepEqual(bundleState(path.join(dir, 'c'), THREE).missing, [THREE[1], THREE[2]]);
    putScores(path.join(dir, 'd'), [], { notJudged: [{ reason: 'infraError' }] });
    assert.equal(bundleState(path.join(dir, 'd'), THREE).complete, true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('D-441: with a pack revision, only a score made against that revision counts; without one, any valid score does (row 48 is unchanged)', () => {
  const dir = tmp();
  try {
    const at = (rev) => THREE.map((j) => ({ ...rec(j), packRevision: rev }));
    putScores(path.join(dir, 'old'), at('7a4704facfda'));
    putScores(path.join(dir, 'new'), at('8f23b0b7ba9a'));
    putScores(path.join(dir, 'mix'), [...at('8f23b0b7ba9a').slice(0, 2), ...at('7a4704facfda').slice(2)]);
    for (const d of ['old', 'new', 'mix']) assert.equal(bundleState(path.join(dir, d), THREE).complete, true, `${d}: no revision asked`);
    assert.equal(bundleState(path.join(dir, 'old'), THREE, '8f23b0b7ba9a').complete, false);
    assert.equal(bundleState(path.join(dir, 'new'), THREE, '8f23b0b7ba9a').complete, true);
    const mix = bundleState(path.join(dir, 'mix'), THREE, '8f23b0b7ba9a');
    assert.deepEqual([mix.complete, mix.missing, mix.partly], [false, [THREE[2]], true]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a call with no reported cost settles at its reserve and the row says so; a call with a real cost does not', async () => {
  const dir = tmp();
  try {
    const ledger = path.join(dir, 'panel-ledger.jsonl');
    const kiro = async ({ prompt }) => (prompt === 'real' ? { text: 'x', credits: 8 } : { text: '', credits: null, error: 'timed out after 300000 ms' });
    const call = makePanelCaller({ rows: ROWS, callers: { kiro, opencode: async () => ({ text: 'x', usd: 0.01 }) }, caps: { usd: 1, credits: 100 }, ledger });
    await call({ model: 'ergo', prompt: 'real' });
    await call({ model: 'grok', prompt: 'lost' });
    const settles = fs.readFileSync(ledger, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.type === 'settle');
    assert.deepEqual(settles.map((r) => [r.credits, r.unsettled === true]), [[8, false], [15, true]]);
    const { panelSpentSince } = require('../../judge/panel-cli.js');
    assert.deepEqual(panelSpentSince(dir), { usd: 0, credits: 23, unsettled: 15 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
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
    if ([].concat(failOn ?? []).includes(u.id)) return { ok: false };
    putScores(u.dir, THREE.map((j) => rec(j)));
    return { ok: true };
  };
  return w;
}
const mkUnits = (dir, n) => Array.from({ length: n }, (_, i) => ({ id: `b${i}`, dir: path.join(dir, `b${i}`), done: path.join(dir, `b${i}.judged`) }));
const FULL = { usd: 0, credits: 60 };
const POOL = { judges: THREE };

test('N bundles run at once: two in flight, never three, and each success writes its done marker', async () => {
  const dir = tmp();
  try {
    const w = world();
    const r = await runBundlePool({ units: mkUnits(dir, 5), parallel: 2, caps: { usd: 1, credits: 3500 }, full: FULL, ...POOL, spentOf: w.spentOf, ledgerOf: w.ledgerOf, launch: w.launch });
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
    putScores(units[0].dir, THREE.map((j) => rec(j)));
    putScores(units[2].dir, THREE.map((j) => rec(j)));
    fs.writeFileSync(units[1].done, '');   // a marker over a luna-only bundle does not count
    putScores(units[1].dir, [rec(THREE[0]), rec(THREE[1], 'budget reached (60 credits)'), rec(THREE[2], 'budget reached (60 credits)')]);
    const w = world();
    const r = await runBundlePool({ units, parallel: 2, caps: { usd: 1, credits: 3500 }, full: FULL, ...POOL, spentOf: w.spentOf, ledgerOf: w.ledgerOf, launch: w.launch });
    assert.deepEqual(w.started.sort(), ['b1', 'b3']);
    assert.equal(r.done, 2);
    assert.equal(r.skipped, 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a pass that leaves a budget error on a judge stops the whole pass with a STOP line and marks nothing', async () => {
  const dir = tmp();
  try {
    const w = world();
    const launch = async (u, caps) => {
      await w.launch(u, caps);
      if (u.id === 'b1') putScores(u.dir, [rec(THREE[0]), rec(THREE[1], 'budget reached (60 credits)'), rec(THREE[2], 'budget reached (60 credits)')]);
      return { ok: true };
    };
    const r = await runBundlePool({ units: mkUnits(dir, 6), parallel: 2, caps: { usd: 1, credits: 3500 }, full: FULL, ...POOL, spentOf: w.spentOf, ledgerOf: w.ledgerOf, launch });
    assert.match(r.stopped, /^STOP: .*b1.*budget reached \(60 credits\)/);
    assert.equal(fs.existsSync(path.join(dir, 'b1.judged')), false);
    assert.ok(w.started.length < 6);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the caps hold under parallel reserves: granted slices plus spend never pass the cap, and the pool stops at the cap', async () => {
  const dir = tmp();
  try {
    const w = world({ cost: 60 });   // every bundle spends its whole slice
    const r = await runBundlePool({ units: mkUnits(dir, 10), parallel: 2, caps: { usd: 1, credits: 200 }, full: FULL, ...POOL, spentOf: w.spentOf, ledgerOf: w.ledgerOf, launch: w.launch });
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
    await runBundlePool({ units: mkUnits(dir, 3), parallel: 2, caps: { usd: 1, credits: 90 }, full: FULL, ...POOL, spentOf: w.spentOf, ledgerOf: w.ledgerOf, launch: w.launch });
    assert.equal(w.max, 1);   // 90 holds one 60 slice plus 30 left: under a slice, so no second bundle while one runs
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('with a pass in flight and the cap under a second slice, the pool waits for the pass to settle instead of stopping', async () => {
  const dir = tmp();
  try {
    const w = world({ cost: 8, ms: 20 });
    const r = await runBundlePool({ units: mkUnits(dir, 3), parallel: 2, caps: { usd: 1, credits: 70 }, full: FULL, ...POOL, spentOf: w.spentOf, ledgerOf: w.ledgerOf, launch: w.launch });
    assert.equal(r.stopped, null);
    assert.equal(r.done, 3);
    assert.equal(w.max, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

const runPool = (dir, n, w, parallel = 2) => runBundlePool({ units: mkUnits(dir, n), parallel, caps: { usd: 1, credits: 3500 }, full: FULL, ...POOL, spentOf: w.spentOf, ledgerOf: w.ledgerOf, launch: w.launch });

// A provider outage is not a bad judge: Ergo answered "temporarily unavailable" on 12-09 at 18:05 and again at 22:13 (2 bundles, stopped by the 5% rule).
const OUTAGE = "kiro-cli exit 1, status null: Internal error (code -32603): The model you've selected is temporarily unavailable. Please use '/model' to select a different model.";
const outageScores = (dir, error = OUTAGE) => putScores(dir, [rec(THREE[0]), { judge: THREE[1], judgeError: error, dimensions: null }, rec(THREE[2])]);

test('service errors (unavailable, throttling, 5xx) are told apart from bad replies, and only when every missing judge has one', () => {
  const dir = tmp();
  try {
    outageScores(path.join(dir, 'a'));
    const a = bundleState(path.join(dir, 'a'), THREE);
    assert.equal(a.service?.judge, THREE[1]);
    assert.match(a.service.error, /temporarily unavailable/);
    for (const e of ['ThrottlingException: Too many requests', 'HTTP 503 Service Unavailable', 'throttled by the provider']) {
      outageScores(path.join(dir, 'b'), e);
      assert.ok(bundleState(path.join(dir, 'b'), THREE).service, e);
    }
    outageScores(path.join(dir, 'c'), 'unusable after retry: not valid JSON');
    assert.equal(bundleState(path.join(dir, 'c'), THREE).service, null);
    putScores(path.join(dir, 'd'), [rec(THREE[0]), { judge: THREE[1], judgeError: OUTAGE, dimensions: null }, { judge: THREE[2], judgeError: 'unusable after retry: empty', dimensions: null }]);
    assert.equal(bundleState(path.join(dir, 'd'), THREE).service, null, 'a bad reply beside an outage is a quality failure');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// A fake clock: sleep() records the wait and moves `now` on.
function clock() {
  const c = { t: Date.parse('2026-12-09T21:00:00Z'), waits: [] };
  c.now = () => c.t;
  c.sleep = async (ms) => { c.waits.push(ms); c.t += ms; };
  return c;
}
const MIN = 60000;

test('an outage pauses the pool and asks the same bundle again after 2 min; a bundle that then scores counts as judged, not failed', async () => {
  const dir = tmp();
  try {
    const w = world({ ms: 2 });
    const c = clock();
    let tries = 0;
    const launch = async (u, caps) => { const r = await w.launch(u, caps); if (u.id === 'b1' && tries++ === 0) outageScores(u.dir); return r; };
    const notes = [];
    const r = await runBundlePool({ units: mkUnits(dir, 4), parallel: 2, caps: { usd: 1, credits: 3500 }, full: FULL, ...POOL, spentOf: w.spentOf, ledgerOf: w.ledgerOf, launch, sleep: c.sleep, now: c.now, note: (l) => notes.push(l) });
    assert.deepEqual(c.waits, [2 * MIN]);
    assert.equal(r.done, 4);
    assert.deepEqual(r.failed, []);
    assert.equal(r.stopped, null);
    assert.equal(w.started.filter((id) => id === 'b1').length, 2);
    assert.ok(notes.some((l) => l.includes(`${THREE[1]} unavailable: waiting 2 min before asking b1 again (try 1 of 3)`)), notes.join('\n'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a pool paused for an outage launches no other bundle until the wait is over', async () => {
  const dir = tmp();
  try {
    const w = world({ ms: 2 });
    const c = clock();
    let first = true;
    const startedAtWait = [];
    c.sleep = async (ms) => { startedAtWait.push([...w.started]); c.waits.push(ms); c.t += ms; };
    const launch = async (u, caps) => { const r = await w.launch(u, caps); if (u.id === 'b0' && first) { first = false; outageScores(u.dir); } return r; };
    await runBundlePool({ units: mkUnits(dir, 3), parallel: 2, caps: { usd: 1, credits: 3500 }, full: FULL, ...POOL, spentOf: w.spentOf, ledgerOf: w.ledgerOf, launch, sleep: c.sleep, now: c.now });
    assert.equal(startedAtWait.length, 1);
    assert.ok(!startedAtWait[0].includes('b2'), `b2 started before the wait: ${startedAtWait[0]}`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an outage that lasts through waits of 2, 5 and 10 min ends with STOP: <judge> unavailable since HH:MM, apart from the quality rules', async () => {
  const dir = tmp();
  try {
    const w = world({ ms: 2 });
    const c = clock();
    const launch = async (u, caps) => { const r = await w.launch(u, caps); if (u.id === 'b1') outageScores(u.dir); return r; };
    const r = await runBundlePool({ units: mkUnits(dir, 8), parallel: 1, caps: { usd: 1, credits: 3500 }, full: FULL, ...POOL, spentOf: w.spentOf, ledgerOf: w.ledgerOf, launch, sleep: c.sleep, now: c.now });
    assert.deepEqual(c.waits, [2 * MIN, 5 * MIN, 10 * MIN]);
    assert.match(r.stopped, new RegExp(`^STOP: ${THREE[1]} unavailable since 21:00 \\(`));
    assert.doesNotMatch(r.stopped, /5%|in a row/);
    assert.deepEqual(r.failed.map((f) => f.id), ['b1']);
    assert.equal(fs.existsSync(path.join(dir, 'b1.judged')), false);
    assert.ok(w.started.length < 8);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('bad or empty replies still count toward the 3-in-a-row and 5% rules, and are never waited for', async () => {
  const dir = tmp();
  try {
    const w = world({ failOn: ['b2', 'b3', 'b4'], ms: 2 });
    const c = clock();
    const r = await runBundlePool({ units: mkUnits(dir, 12), parallel: 1, caps: { usd: 1, credits: 3500 }, full: FULL, ...POOL, spentOf: w.spentOf, ledgerOf: w.ledgerOf, launch: w.launch, sleep: c.sleep, now: c.now });
    assert.match(r.stopped, /^STOP: 3 bundles in a row failed/);
    assert.deepEqual(c.waits, []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('one failed bundle is recorded, left unmarked and the pass goes on with the other bundles', async () => {
  const dir = tmp();
  try {
    const w = world({ failOn: 'b1', ms: 5 });
    const r = await runPool(dir, 6, w);
    assert.deepEqual(r.failed.map((f) => f.id), ['b1']);
    assert.equal(r.stopped, null);
    assert.equal(r.done, 5);
    assert.equal(w.inFlight, 0);
    assert.equal(fs.existsSync(path.join(dir, 'b1.judged')), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('three bundles failing in a row stop the pass with a STOP line', async () => {
  const dir = tmp();
  try {
    const w = world({ failOn: ['b2', 'b3', 'b4'], ms: 5 });
    const r = await runPool(dir, 12, w, 1);
    assert.match(r.stopped, /^STOP: 3 bundles in a row failed/);
    assert.deepEqual(r.failed.map((f) => f.id), ['b2', 'b3', 'b4']);
    assert.ok(w.started.length < 12);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('failures that are not in a row stop the pass when more than 5% of the bundles judged so far failed (checked from 20 bundles on)', async () => {
  const dir = tmp();
  try {
    const w = world({ failOn: ['b4', 'b9'], ms: 2 });
    const r = await runPool(dir, 60, w, 1);
    assert.match(r.stopped, /^STOP: 2 of 20 bundles .* more than 5%/);
    assert.equal(w.started.length, 20);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('one failure in 40 bundles (2.5%) does not stop the pass', async () => {
  const dir = tmp();
  try {
    const r = await runPool(dir, 40, world({ failOn: ['b7'], ms: 2 }), 1);
    assert.equal(r.stopped, null);
    assert.equal(r.done, 39);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

const { judgeOnce } = require('../../judge/run.js');
const okReply = JSON.stringify({ criteria: [] });

test('the kiro, panel and opencode backends take a prompt of the same size: the prompts go on stdin, not in argv', () => {
  const { maxPromptBytes } = require('../../judge/config.js');
  assert.equal(maxPromptBytes('kiro'), maxPromptBytes('opencode'));
  assert.equal(maxPromptBytes('panel'), maxPromptBytes('opencode'));
  assert.ok(maxPromptBytes('kiro') >= 400000);
});

test('a prompt over the limit is a local error: no call is made and the result says so', async () => {
  let called = 0;
  const out = await judgeOnce({ caller: async () => { called++; return { text: okReply }; }, model: 'm', prompt: 'x'.repeat(50), check: () => ({ ok: true }), maxPromptBytes: 10 });
  assert.equal(called, 0);
  assert.equal(out.local, true);
  assert.match(out.error, /prompt too large/);
});

test('the pack plan reports the largest prompt and the limit', () => {
  const s = setup();
  try {
    const { describePackPlan } = require('../../judge/packrun.js');
    const { loadTasks } = require('../lib/tasks.js');
    const d = describePackPlan({ run: require('../../report/load.js').loadRun(s.runDir), tasks: loadTasks(s.bench), benchDir: s.bench, limits: { maxFileChars: 6000, maxBundleChars: 24000 }, redactions: compileRedactions(DEFAULT_REDACTIONS), thePack: pack, judges: THREE, backend: 'kiro' });
    assert.ok(d.largestPrompt > 1000 && d.largestPrompt < 200000, `largest ${d.largestPrompt}`);
    assert.equal(d.promptLimit, require('../../judge/config.js').maxPromptBytes('kiro'));
    assert.equal(d.tooLarge, 0);
  } finally { fs.rmSync(s.root, { recursive: true, force: true }); }
});

test('a bundle whose judges failed before any call (a local error) stops the pass at once, and does not count toward the 3-in-a-row rule', async () => {
  const dir = tmp();
  try {
    const w = world({ ms: 2 });
    const launch = async (u, caps) => {
      const r = await w.launch(u, caps);
      if (u.id === 'b1') putScores(u.dir, THREE.map((j) => ({ judge: j, judgeError: 'prompt too large for one argument', dimensions: null, localError: true, calls: [] })));
      return r;
    };
    const r = await runBundlePool({ units: mkUnits(dir, 8), parallel: 1, caps: { usd: 1, credits: 3500 }, full: FULL, ...POOL, spentOf: w.spentOf, ledgerOf: w.ledgerOf, launch });
    assert.match(r.stopped, /^STOP: local error in b1: prompt too large.*our code, not a model failure/);
    assert.equal(w.started.length, 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an empty reply is a bad reply: judgeOnce re-asks once, and a good second reply wins', async () => {
  const replies = ['', okReply];
  const asked = [];
  const out = await judgeOnce({ caller: async ({ prompt }) => { asked.push(prompt); return { text: replies.shift(), credits: 7 }; }, model: 'm', prompt: 'P', check: () => ({ ok: true }) });
  assert.equal(asked.length, 2);
  assert.ok(asked[1].startsWith('P') && asked[1].length > 1);
  assert.equal(out.error, undefined);
  assert.equal(out.calls.length, 2);
});

test('two empty replies end as an error on that judge, after exactly two calls', async () => {
  let n = 0;
  const out = await judgeOnce({ caller: async () => { n++; return { text: '', credits: 7 }; }, model: 'm', prompt: 'P', check: () => ({ ok: true }) });
  assert.equal(n, 2);
  assert.match(out.error, /unusable after retry/);
});
