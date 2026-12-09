// SPDX-License-Identifier: Apache-2.0
'use strict';

// The routed judge caller (judge/panel-route.js, judge/panel-caller.js): each judge goes to the backend the calibration
// record names, spend counts in that backend's unit (USD for opencode, credits with reserve-settle for kiro-cli), and a
// missing cap refuses before any call. Stub callers for both backends: no model, no kiro-cli, no network.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const { routePanel, capsProblems, routeLines, backendsOf } = require('../../judge/panel-route.js');
const { makePanelCaller } = require('../../judge/panel-caller.js');
const { readJsonl, totalsOf } = require('../../core/spend.js');
const { sandbox } = require('./judge-backend-sandbox.js');

const FILE = {
  bar: 0.4,
  calibrationPack: 'e1daa0ab7c06',
  calibrated: [
    { judge: 'gpt-5.6-luna', family: 'gpt', kappa: 0.44, backend: 'opencode' },
    { judge: 'amazon-ergo', family: 'ergo', kappa: 0.45, backend: 'kiro' },
  ],
  failed: [{ judge: 'deepseek-3.2', family: 'deepseek', kappa: 0.09 }],
  pending: [{ seat: 3, judge: 'grok-4.7', backend: 'kiro', test: 'grok-4.7 on kiro-cli' }],
};
const PANEL = ['gpt-5.6-luna', 'amazon-ergo', 'grok-4.7'];

test('each judge routes to the backend of its record, and a pending seat is marked pending', () => {
  const rows = routePanel(PANEL, FILE);
  assert.deepEqual(rows.map((r) => [r.judge, r.backend, r.unit, r.state]), [
    ['gpt-5.6-luna', 'opencode', 'usd', 'calibrated'],
    ['amazon-ergo', 'kiro', 'credits', 'calibrated'],
    ['grok-4.7', 'kiro', 'credits', 'pending'],
  ]);
  assert.deepEqual(backendsOf(rows), ['opencode', 'kiro']);
  assert.match(routeLines(rows).join('\n'), /grok-4\.7 \(\w+\): PENDING seat 3, kiro-cli, credits/);
});

test('a judge the record routes nowhere is refused', () => {
  assert.throws(() => routePanel(['deepseek-3.2'], FILE), /deepseek-3\.2 has no backend/);
  assert.throws(() => routePanel(['mystery-1'], FILE), /mystery-1 has no backend/);
});

test('the repo record routes luna to opencode, and Ergo and grok-4.7 to kiro-cli, all calibrated', () => {
  const rows = routePanel(PANEL);
  assert.deepEqual(rows.map((r) => [r.judge, r.backend, r.state]), [['gpt-5.6-luna', 'opencode', 'calibrated'], ['amazon-ergo', 'kiro', 'calibrated'], ['grok-4.7', 'kiro', 'calibrated']]);
});

test('bench judge --plan --judge-backend panel passes the routing with no cap and lists grok as calibrated', () => {
  const s = sandbox();
  try {
    const run = s.mkRun('r');
    const r = s.cli(['judge', '--run', run, '--bench-dir', s.bench, '--judges', PANEL.join(','), '--judge-backend', 'panel', '--mode', 'rubric', '--plan']);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /backend: panel/);
    assert.match(r.stdout, /gpt-5\.6-luna \(gpt\): calibrated, opencode \(Bedrock\), usd/);
    assert.match(r.stdout, /amazon-ergo \(ergo\): calibrated, kiro-cli, credits/);
    assert.match(r.stdout, /grok-4\.7 \(grok\): calibrated, kiro-cli, credits/);
  } finally { s.cleanup(); }
});

test('a paid panel pass with one cap missing refuses before any call; the panel flags need --judge-backend panel', () => {
  const s = sandbox();
  try {
    const run = s.mkRun('r');
    const base = ['judge', '--run', run, '--bench-dir', s.bench, '--judges', PANEL.join(','), '--judge-backend', 'panel', '--mode', 'rubric'];
    const r = s.cli([...base, '--cap-credits', '20']);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /--cap-usd is required/);
    assert.equal(fs.existsSync(path.join(run, 'judge', 'panel-ledger.jsonl')), false);
    const bare = s.cli(['judge', '--run', run, '--bench-dir', s.bench, '--judges', 'gpt-5.6-luna', '--allow-small-panel', '--cap-usd', '1', '--plan']);
    assert.match(bare.stderr, /apply with --judge-backend panel only/);
    const old = s.cli([...base, '--budget-usd', '1', '--plan']);
    assert.match(old.stderr, /use --cap-usd and --cap-credits/);
  } finally { s.cleanup(); }
});

test('a mixed panel needs both caps; a missing cap names its flag', () => {
  const rows = routePanel(PANEL, FILE);
  assert.deepEqual(capsProblems(rows, { capUsd: 0.5, capCredits: 40 }), []);
  assert.match(capsProblems(rows, { capCredits: 40 }).join(), /--cap-usd/);
  assert.match(capsProblems(rows, { capUsd: 0.5 }).join(), /--cap-credits/);
  assert.match(capsProblems(rows, {}).join(), /--cap-usd.*--cap-credits|--cap-credits.*--cap-usd/);
  assert.deepEqual(capsProblems(routePanel(['gpt-5.6-luna'], FILE), { capUsd: 1 }), []);
  assert.match(capsProblems(rows, { capUsd: 0, capCredits: 40 }).join(), /--cap-usd/);
});

// A stub backend caller that records its calls and answers with a fixed cost.
const stub = (cost) => {
  const calls = [];
  const fn = async ({ model, prompt }) => { calls.push({ model, prompt }); return { text: 'ok', latencyMs: 1, ...cost }; };
  fn.calls = calls;
  return fn;
};

function mk(dir, over = {}) {
  const opencode = over.opencode ?? stub({ credits: 0, usd: 0.02 });
  const kiro = over.kiro ?? stub({ credits: 1.5 });
  const caller = makePanelCaller({ rows: routePanel(PANEL, FILE), callers: { opencode, kiro }, caps: over.caps ?? { usd: 0.5, credits: 40 }, ledger: path.join(dir, 'panel-ledger.jsonl') });
  return { caller, opencode, kiro, ledger: path.join(dir, 'panel-ledger.jsonl') };
}

test('calls go to the judge\'s backend and spend lands in that backend\'s unit', async () => {
  const dir = mkScratch('panel-caller-');
  try {
    const { caller, opencode, kiro, ledger } = mk(dir);
    await caller({ model: 'gpt-5.6-luna', prompt: 'p1' });
    await caller({ model: 'amazon-ergo', prompt: 'p2' });
    await caller({ model: 'grok-4.7', prompt: 'p3' });
    assert.deepEqual(opencode.calls.map((c) => c.model), ['gpt-5.6-luna']);
    assert.deepEqual(kiro.calls.map((c) => c.model), ['amazon-ergo', 'grok-4.7']);
    const totals = totalsOf(readJsonl(ledger).entries);
    assert.equal(totals.usd, 0.02);
    assert.equal(totals.credits, 3);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a kiro call reserves its worst case before the call and settles at the real credits', async () => {
  const dir = mkScratch('panel-caller-');
  try {
    let seen = null;
    const kiro = async () => { seen = readJsonl(path.join(dir, 'panel-ledger.jsonl')).entries; return { text: 'ok', credits: 1.5 }; };
    const { caller, ledger } = mk(dir, { kiro });
    await caller({ model: 'amazon-ergo', prompt: 'p' });
    assert.equal(seen.length, 1);
    assert.deepEqual([seen[0].type, seen[0].unit, seen[0].credits], ['reserve', 'credits', 15]);
    const rows = readJsonl(ledger).entries;
    assert.deepEqual([rows[1].type, rows[1].id === rows[0].id, rows[1].credits], ['settle', true, 1.5]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a kiro call that reports no credits settles at its reserve', async () => {
  const dir = mkScratch('panel-caller-');
  try {
    const { caller, ledger } = mk(dir, { kiro: stub({ credits: null }) });
    await caller({ model: 'amazon-ergo', prompt: 'p' });
    assert.equal(totalsOf(readJsonl(ledger).entries).credits, 15);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the credit cap stops a kiro call whose worst case would pass it, and the USD cap stops an opencode call, with no backend call', async () => {
  const dir = mkScratch('panel-caller-');
  try {
    const { caller, opencode, kiro } = mk(dir, { caps: { usd: 0.04, credits: 20 } });
    const a = await caller({ model: 'amazon-ergo', prompt: 'p' }); // 15 reserved, settles at 1.5
    assert.equal(a.error, undefined);
    const b = await caller({ model: 'grok-4.7', prompt: 'p' }); // 1.5 + 15 fits 20
    assert.equal(b.error, undefined);
    const c = await caller({ model: 'amazon-ergo', prompt: 'p' }); // 3 + 15 = 18 fits
    assert.equal(c.error, undefined);
    const d = await caller({ model: 'amazon-ergo', prompt: 'p' }); // 4.5 + 15 = 19.5 fits
    const e = await caller({ model: 'amazon-ergo', prompt: 'p' }); // 6 + 15 = 21 passes 20
    assert.equal(d.error, undefined);
    assert.match(e.error, /budget reached.*credits/);
    assert.equal(kiro.calls.length, 4);
    await caller({ model: 'gpt-5.6-luna', prompt: 'p' }); // 0.05 worst > 0.04 cap
    assert.equal(opencode.calls.length, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an unknown backend result unit never counts as zero: a USD call with no cost settles at its reserve', async () => {
  const dir = mkScratch('panel-caller-');
  try {
    const { caller, ledger } = mk(dir, { opencode: stub({ credits: 0 }) });
    await caller({ model: 'gpt-5.6-luna', prompt: 'p' });
    assert.equal(totalsOf(readJsonl(ledger).entries).usd, 0.05);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the cache salt follows the judge: opencode judges take the backend\'s salt, kiro judges none', () => {
  const dir = mkScratch('panel-caller-');
  try {
    const opencode = stub({ credits: 0, usd: 0.01 });
    opencode.cacheSalt = (m) => `opencode\n${m}`;
    const { caller } = mk(dir, { opencode });
    assert.equal(caller.cacheSalt('gpt-5.6-luna'), 'opencode\ngpt-5.6-luna');
    assert.equal(caller.cacheSalt('amazon-ergo'), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a model outside the route is refused', async () => {
  const dir = mkScratch('panel-caller-');
  try {
    const { caller } = mk(dir);
    await assert.rejects(caller({ model: 'other', prompt: 'p' }), /not in the routed panel/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// The free mapping check (panel-cli.js check): every judge of the panel must resolve on the backend the record names, before any call.
const { checkPanelMappings } = require('../../judge/panel-cli.js');
const PANEL_CLI = path.join(__dirname, '..', '..', 'judge', 'panel-cli.js');

test('the mapping check passes the repo record and refuses a judge the record sends to opencode with no Bedrock mapping', () => {
  assert.doesNotThrow(() => checkPanelMappings(PANEL));
  const wrong = { ...FILE, calibrated: FILE.calibrated.map((c) => (c.judge === 'amazon-ergo' ? { ...c, backend: 'opencode' } : c)) };
  assert.throws(() => checkPanelMappings(['gpt-5.6-luna', 'amazon-ergo'], wrong), /no Bedrock mapping for judge "amazon-ergo" on the opencode backend/);
});

test('panel-cli check prints ok for the repo panel and REFUSED with exit 1 for a judge with no backend', () => {
  const { spawnSync } = require('node:child_process');
  const good = spawnSync(process.execPath, [PANEL_CLI, 'check', PANEL.join(',')], { encoding: 'utf8' });
  assert.equal(good.status, 0, good.stderr);
  assert.match(good.stdout, /^ok/);
  const bad = spawnSync(process.execPath, [PANEL_CLI, 'check', 'gpt-5.6-luna,mystery-1'], { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /^REFUSED: mystery-1 has no backend/);
});
