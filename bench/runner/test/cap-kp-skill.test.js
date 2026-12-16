// SPDX-License-Identifier: Apache-2.0
// D-306: the paid kiro provider of `cap keep-prune` (stage 1, skills), tested free on the fake kiro-cli
// (fake-kp-kiro.js). It is the unit-stage paid path (kiroprovider.js, paidcall.js): quick depth only, a credit cap
// checked against the ledger before every call at 15 credits, a resumable run, and a free --dry-run with the call count.
// It refuses before any call on a draft folder, an unsigned baseline or a sign-off of other bytes. No model, no spend.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp, write, skillsRepoAt } = require('./helpers.js');
const { ledgerSpent, PaidCallRefused } = require('../../cap/paidcall.js');
const { runKeepPrune, cmdKeepPrune } = require('../../cap/kprun.js');
const { PILOT_JUDGES } = require('../../cap/unitstage.js');
const { signBaseline, freezeBaseline } = require('../../cap/baselinefreeze.js');
const { SKILL_FRAME, printSkillPlan } = require('../../cap/kppaid.js');

const FAKE = path.join(__dirname, 'fake-kp-kiro.js');
const FAKE_SHA = require('node:crypto').createHash('sha256').update(fs.readFileSync(FAKE)).digest('hex');
process.env.BENCH_PAID_ENV_KEEP = ['LOG', 'CREDITS'].map((n) => `FAKE_KP_${n}`).join(',');
const DRAFTS = path.join(__dirname, '..', '..', 'cap', 'baseline-drafts');
const SKILL = 'verification';
// The skills tree at the commit the draft was written from, not the live checkout: a merge of main that edits the skill
// must not make the frozen draft stale under these tests (12-16, 519640008: verification/SKILL.md changed).
const REPO = skillsRepoAt(JSON.parse(fs.readFileSync(path.join(DRAFTS, 'MANIFEST.json'), 'utf8')).sources[SKILL].commit);
const SKILLS = path.join(REPO, 'skills');
test.after(() => fs.rmSync(REPO, { recursive: true, force: true }));

/** A scratch rig: the pilot draft of SKILL copied to a drafts folder, frozen with a sign-off; a fake sign-in db and a log. */
function rig({ sign = true } = {}) {
  const root = tmp();
  const drafts = path.join(root, 'drafts');
  const m = JSON.parse(fs.readFileSync(path.join(DRAFTS, 'MANIFEST.json'), 'utf8'));
  fs.cpSync(path.join(DRAFTS, SKILL), path.join(drafts, SKILL), { recursive: true });
  write(path.join(drafts, 'MANIFEST.json'), JSON.stringify({ format_version: 1, files: Object.fromEntries(Object.entries(m.files).filter(([k]) => k.startsWith(`${SKILL}/`))), sources: { [SKILL]: m.sources[SKILL] } }, null, 2));
  const frozen = path.join(root, 'frozen');
  write(path.join(frozen, 'MANIFEST.json'), JSON.stringify({ format_version: 1, files: {} }));
  const signoffs = path.join(root, 'signoffs.json');
  signBaseline({ from: drafts, skill: SKILL, by: 'owner', skillsDir: SKILLS, signoffsFile: signoffs, date: '2026-11-28' });
  freezeBaseline({ from: drafts, skill: SKILL, to: frozen, skillsDir: SKILLS, signoffsFile: signoffs });
  if (!sign) fs.rmSync(signoffs);
  const authDb = path.join(root, 'auth.sqlite3');
  write(authDb, 'fake');
  const log = path.join(root, 'calls.log');
  const paid = { cap: 100000, ledger: path.join(root, 'ledger.jsonl'), workDir: path.join(root, 'work'), bin: FAKE, sha: FAKE_SHA, authDb };
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean) : []);
  const base = { name: SKILL, repo: REPO, baselinesDir: frozen, signoffsFile: signoffs, outDir: path.join(root, 'runs'), runId: 'kp-skill', provider: 'kiro', depth: 'quick', subjectModel: 'claude-sonnet-5.5', judges: [...PILOT_JUDGES], paid };
  return { root, drafts, frozen, signoffs, log, paid, calls, base };
}

function withLog(r, fn, extra = {}) {
  const env = { FAKE_KP_LOG: r.log, ...extra };
  const old = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  try { return fn(); } finally { for (const [k, v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}

function printed(fn) {
  const lines = [];
  const old = console.log;
  console.log = (...a) => lines.push(a.join(' '));
  try { fn(); } finally { console.log = old; }
  return lines.join('\n');
}

test('the paid skill run refuses before any call: stub id, deep depth, short panel, no cap, a draft folder, no sign-off, other bytes', (t) => {
  const r = rig();
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }));
  withLog(r, () => {
    assert.throws(() => runKeepPrune({ ...r.base, runId: 'stub-1' }), /not a stub one/);
    assert.throws(() => runKeepPrune({ ...r.base, depth: 'both' }), /quick depth only/);
    assert.throws(() => runKeepPrune({ ...r.base, judges: ['qwen3-coder-next', 'claude-opus-5.5'] }), /not enough judge families/);
    assert.throws(() => runKeepPrune({ ...r.base, paid: { ...r.paid, cap: NaN } }), /--cap/);
    assert.throws(() => runKeepPrune({ ...r.base, provider: 'live' }), /stub provider and the paid kiro provider/);
    assert.throws(() => runKeepPrune({ ...r.base, baselinesDir: r.drafts, draft: true }), /no paid call made.*draft folder/);
    assert.throws(() => runKeepPrune({ ...r.base, signoffsFile: path.join(r.root, 'none.json') }), /no paid call made.*not signed off/);
    fs.appendFileSync(path.join(r.frozen, SKILL, 'selection.json'), ' ');
    const m = path.join(r.frozen, 'MANIFEST.json');
    const man = JSON.parse(fs.readFileSync(m, 'utf8'));
    man.files[`${SKILL}/selection.json`] = require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(r.frozen, SKILL, 'selection.json'))).digest('hex');
    fs.writeFileSync(m, JSON.stringify(man));
    assert.throws(() => runKeepPrune(r.base), /no paid call made.*signed off for other bytes/);
  });
  assert.equal(r.calls().length, 0);
});

test('the free dry run prints the call count by section and the cap check, and makes no call', (t) => {
  const r = rig();
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }));
  const opts = { skill: SKILL, 'repo-root': REPO, baselines: r.frozen, signoffs: r.signoffs, out: r.base.outDir, run: 'kp-skill', provider: 'kiro', cap: '3600', ledger: r.paid.ledger, work: r.paid.workDir, 'dry-run': true };
  // The rig's frozen folder stands in for bench/baselines, so the plan is called directly with draft false.
  const out = withLog(r, () => printed(() => printSkillPlan({ ...r.base, paid: { ...r.paid, cap: 7200 }, draft: false })));
  assert.match(out, /dry run, no call made: verification at quick depth/);
  assert.match(out, /the skill: 240 calls, 0 cached \(free\), 240 new, 3,600 counted/, out);
  assert.match(out, /convention control: \d+ calls/);
  assert.match(out, /at most 7,200 counted credits; cap 7,200.*: fits/);
  assert.doesNotMatch(out, /would stop/);
  // The command labels any folder other than bench/baselines draft, and a paid run would refuse it.
  const draft = withLog(r, () => printed(() => cmdKeepPrune(opts)));
  assert.match(draft, /\(draft folder\)/);
  assert.match(draft, /would stop before the first call: .*draft folder/);
  assert.throws(() => cmdKeepPrune({ ...opts, provider: 'stub' }), /--dry-run plans a paid run/);
  assert.equal(r.calls().length, 0);
});

test('the paid skill run goes through the real pipeline on the fake, stops at the cap, resumes, and a rerun is free', { timeout: 600000 }, (t) => {
  const r = rig();
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }));
  withLog(r, () => assert.throws(() => runKeepPrune({ ...r.base, paid: { ...r.paid, cap: 45 } }), PaidCallRefused), { FAKE_KP_CREDITS: '15' });
  assert.equal(r.calls().length, 3, 'three calls of 15 real credits fit a 45 credit cap');
  const { record } = withLog(r, () => runKeepPrune(r.base));
  const made = r.calls().length;
  assert.equal(ledgerSpent(r.paid.ledger), 45 + (made - 3) * 0.5, 'the first 3 calls settled at 15, the rest at the fake\'s 0.5');
  assert.equal(record.deep, null);
  assert.equal(record.quick.provider, 'kiro');
  assert.equal(record.quick.cost.credits, ledgerSpent(r.paid.ledger) - 45);
  assert.equal(record.quick.coverage.tasksTotal, 16);
  assert.equal(record.baseline.bank, 'full 16', 'D-370: the record names the bank it read, the full signed one');
  assert.equal(record.quick.controls.passed, true, 'the controls pass on the fake');
  assert.ok(record.quick.gapB.mean > 0, 'the fake judges score the with arm above the without arm on the rubric');
  assert.deepEqual(record.quick.judges.map((j) => j.model), [...PILOT_JUDGES]);
  const dir = path.join(r.base.outDir, 'kp-skill', 'calls', 'answer');
  const saved = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => fs.readFileSync(path.join(dir, f), 'utf8'));
  assert.ok(saved.some((s) => s.includes('UNIT-LOADED')) && saved.some((s) => !s.includes('UNIT-LOADED')), 'the with arm reads the skill file, the without arm does not');
  assert.match(SKILL_FRAME, /skill below/);
  withLog(r, () => runKeepPrune(r.base));
  assert.equal(r.calls().length, made, 'a rerun of the same run id makes no call');
});

test('controls only: the free plan counts the two controls and no skill call, and the flag is accepted', (t) => {
  const r = rig();
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }));
  const out = withLog(r, () => printed(() => printSkillPlan({ ...r.base, paid: { ...r.paid, cap: 3600 }, draft: false, controlsOnly: true })));
  assert.match(out, /controls only/);
  assert.match(out, /convention control: 120 calls, 0 cached \(free\), 120 new, 1,800 counted/);
  assert.match(out, /dose ladder: 120 calls, 0 cached \(free\), 120 new, 1,800 counted/);
  assert.match(out, /the skill: 0 calls/);
  assert.match(out, /at most 3,600 counted credits; cap 3,600.*: fits/);
  assert.equal(r.calls().length, 0);
});

test('controls only, paid on the fake: the control calls and no skill call, a hard stop at the cap, and the full run after it pays only the skill', { timeout: 600000 }, (t) => {
  const r = rig();
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }));
  withLog(r, () => assert.throws(() => runKeepPrune({ ...r.base, controlsOnly: true, paid: { ...r.paid, cap: 45 } }), PaidCallRefused), { FAKE_KP_CREDITS: '15' });
  assert.equal(r.calls().length, 3, 'three calls of 15 real credits fit a 45 credit cap');
  const first = withLog(r, () => runKeepPrune({ ...r.base, controlsOnly: true }));
  const controls = r.calls().length;
  assert.ok(controls > 3 && controls <= 240, 'the two controls make at most their 240 planned calls (the fake log skips repeats of one prompt)');
  assert.equal(ledgerSpent(r.paid.ledger), 45 + (controls - 3) * 0.5, 'every paid call is counted at its real credits');
  assert.ok(first.record.quick.noData.some((x) => /the unit was not run/.test(x)));
  withLog(r, () => runKeepPrune(r.base));
  const added = r.calls().length - controls;
  assert.ok(added > 0 && added <= 240, 'the full run reuses the saved control replies and pays only the skill calls');
  assert.equal(ledgerSpent(r.paid.ledger), 45 + (r.calls().length - 3) * 0.5);
});
