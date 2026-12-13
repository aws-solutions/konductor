// SPDX-License-Identifier: Apache-2.0
// Kiro CLI as the subject agent of the skill benchmark (run-sheet row 55, owner 12-11): subject_backend "kiro" runs
// each answer as one turn of the pinned kiro-cli with no tools and a fresh HOME, spends credits in the run's credit
// ledger under kiro_cap_credits (shared with the kiro judge seats), and the plan prices it from measured credits.
// BENCH_ONLY_SKILLS narrows a job's --skills to a subset, so one row runs only the skills that passed their bar.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { loadConfig } = require('../../../scripts/bench/lib/config');
const { createLayout } = require('../../../scripts/bench/lib/layout');
const { buildPlan, renderPlan } = require('../../../scripts/bench/lib/plan');
const { SpendStopError } = require('../../../scripts/bench/lib/ledger');
const kiroSubject = require('../../../scripts/bench/lib/kiro-subject');
const { onlySkills } = require('../../../scripts/bench/job');
const helpers = require('./helpers');

const settingsFile = (dir, changes) => {
  const file = path.join(dir, 'settings.json');
  helpers.write(file, helpers.settingsWith(changes));
  return file;
};

/** Arms as buildArms returns them, for one skill: the agent prompts of both arms and the `with` arm's skill file. */
function fakeArms(dir, { explicit = true } = {}) {
  const withDir = path.join(dir, 'with');
  fs.mkdirSync(path.join(withDir, 'skills', 'brew-log'), { recursive: true });
  helpers.write(path.join(withDir, 'skills', 'brew-log', 'SKILL.md'), '# Brew log\nAlways log the grind size.\n');
  const withPrompt = 'You are a developer.\n\n## Answer style\n\nWrite the final answer.' + (explicit ? kiroSubject.loadInstructionOf('brew-log') : '');
  return {
    withDir,
    agent: 'k-developer',
    explicitInstruction: explicit,
    agentsJson: {
      with: JSON.stringify({ 'k-developer': { description: 'd', prompt: withPrompt } }),
      without: JSON.stringify({ 'k-developer': { description: 'd', prompt: 'You are a developer.\n\n## Answer style\n\nWrite the final answer.' } }),
    },
  };
}

const config = { models: { subject: 'claude-sonnet-5.5' }, kiro_cap_credits: 40 };

test('subject_backend: claude by default; kiro needs kiro_cap_credits and refuses a Claude Code pin', () =>
  helpers.withTmp((dir) => {
    assert.equal(helpers.exampleConfig().subject_backend, 'claude');
    const load = (changes) => loadConfig({ file: settingsFile(dir, changes) });
    assert.throws(() => load({ subject_backend: 'other' }), /subject_backend: must be "claude" or "kiro"/);
    assert.throws(() => load({ subject_backend: 'kiro' }), /kiro_cap_credits: a kiro subject needs a credit cap above 0/);
    assert.throws(() => load({ subject_backend: 'kiro', kiro_cap_credits: 10, subject_bin: '/x/claude', subject_bin_sha256: 'a'.repeat(64) }), /subject_bin: pins Claude Code; leave it null with subject_backend "kiro"/);
    assert.equal(load({ subject_backend: 'kiro', kiro_cap_credits: 10 }).subject_backend, 'kiro');
    assert.equal(load({ subject_backend: undefined }).subject_backend, 'claude', 'a file from before row 55 still loads');
    for (const name of fs.readdirSync(path.join(__dirname, '../../../bench/ops/row54')))
      assert.equal(loadConfig({ file: path.join(__dirname, '../../../bench/ops/row54', name) }).subject_backend, 'claude', name);
  }));

test('the kiro prompt: the with arm carries the skill text in place of the Skill-tool instruction; the without arm has neither', () =>
  helpers.withTmp((dir) => {
    const arms = fakeArms(dir);
    const withPrompt = kiroSubject.subjectPrompt({ arms, arm: 'with', skill: 'brew-log', request: 'Plan my brew.' });
    const withoutPrompt = kiroSubject.subjectPrompt({ arms, arm: 'without', skill: 'brew-log', request: 'Plan my brew.' });
    assert.match(withPrompt, /Always log the grind size\./);
    assert.doesNotMatch(withPrompt, /call the Skill tool/);
    assert.match(withPrompt, /## Request\n\nPlan my brew\.$/);
    assert.doesNotMatch(withoutPrompt, /grind size|Skill tool|brew-log/);
    assert.match(withoutPrompt, /^You are a developer\./);
    assert.match(withoutPrompt, /## Request\n\nPlan my brew\.$/);
  }));

const stub = (reply) => {
  const calls = [];
  return { calls, caller: async ({ model, prompt }) => { calls.push({ model, prompt }); return typeof reply === 'function' ? reply(calls.length) : reply; } };
};

test('a kiro subject run: one call, an ok outcome in the pairs shape, settled in the credit ledger, loaded only in the with arm', () =>
  helpers.withTmpAsync(async (dir) => {
    const ledgerFile = path.join(dir, 'kiro-ledger.jsonl');
    const runDir = path.join(dir, 'run');
    fs.mkdirSync(runDir);
    const { caller, calls } = stub({ text: 'Grind 18 g.', credits: 0.2, latencyMs: 7 });
    const base = { config, arms: fakeArms(dir), skill: 'brew-log', prompt: 'Plan my brew.', label: 'brew-log/b1/t1:with', runDir, kiro: { ledgerFile, capCredits: 40, caller } };
    const outcome = await kiroSubject.runKiroSubjectTask({ ...base, arm: 'with' });
    assert.equal(outcome.status, 'ok');
    assert.equal(outcome.result.text, 'Grind 18 g.');
    assert.equal(outcome.result.skillLoad.loaded, true);
    assert.deepEqual(outcome.result.modelsUsed, ['claude-sonnet-5.5']);
    assert.deepEqual(outcome.result.tools, []);
    assert.equal(outcome.result.credits, 0.2);
    assert.equal(calls[0].model, 'claude-sonnet-5.5');
    assert.ok(fs.existsSync(path.join(runDir, 'raw.jsonl')), 'the reply is kept as the raw log');
    const without = await kiroSubject.runKiroSubjectTask({ ...base, arm: 'without', runDir: fs.mkdtempSync(path.join(dir, 'w-')) });
    assert.equal(without.result.skillLoad.loaded, false);
    const rows = fs.readFileSync(ledgerFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(rows.map((r) => r.type), ['reserve', 'settle', 'reserve', 'settle']);
  }));

test('a kiro subject run retries a failed call up to 3 times, then fails; the cap stops it as a spend stop', () =>
  helpers.withTmpAsync(async (dir) => {
    const ledgerFile = path.join(dir, 'kiro-ledger.jsonl');
    const runDir = path.join(dir, 'run');
    fs.mkdirSync(runDir);
    const failing = stub({ text: '', credits: 0.01, error: 'kiro-cli exit 1, status failed: model temporarily unavailable' });
    const base = { config, arms: fakeArms(dir), arm: 'with', skill: 'brew-log', prompt: 'p', label: 'l', runDir, sleep: async () => {} };
    const failed = await kiroSubject.runKiroSubjectTask({ ...base, kiro: { ledgerFile, capCredits: 40, caller: failing.caller } });
    assert.equal(failed.status, 'failed');
    assert.equal(failing.calls.length, 3);
    assert.equal(failed.tries.length, 3);
    const capped = stub({ text: 'x', credits: 1 });
    await assert.rejects(
      kiroSubject.runKiroSubjectTask({ ...base, kiro: { ledgerFile, capCredits: 10, caller: capped.caller } }),
      (error) => error instanceof SpendStopError && /10-credit cap/.test(error.message),
    );
    assert.equal(capped.calls.length, 0);
  }));

test('the plan prices a kiro subject in credits, not USD, and prints it with a price per skill', () =>
  helpers.withTmp((dir) => {
    const root = helpers.fixtureRoot();
    const claude = buildPlan({ layout: createLayout({ root, runId: 'r55-a' }), config: helpers.exampleConfig(), skills: ['brew-log'] });
    const file = settingsFile(dir, { subject_backend: 'kiro', kiro_cap_credits: 1450, models: { subject: 'claude-sonnet-5.5' } });
    const plan = buildPlan({ layout: createLayout({ root, runId: 'r55-b' }), config: loadConfig({ file }), skills: ['brew-log'] });
    assert.ok(plan.pending_usd < claude.pending_usd, 'the subject runs left the USD total');
    const text = renderPlan(plan);
    assert.match(text, /subject: claude-sonnet-5\.5 on kiro-cli \(pinned, credits, one turn, no tools, own scratch HOME, no resume\)/);
    const { mean, p90, high } = kiroSubject.MEASURED_SUBJECT_CREDITS;
    assert.ok(mean > 0 && p90 >= mean && high >= p90);
    assert.deepEqual({ mean, p90, high }, { mean: 0.76, p90: 1.34, high: 2.03 }, 'row 55 measured: 270 settled answers of worktrees/r55-bench/bench/out/kiro-ledger.jsonl (12-12)');
    assert.match(text, /^ {2}per skill: brew-log: \d+ subject \+ \d+ kiro judge calls, expected [\d.]+, p90 [\d.]+, worst [\d.]+ credits; USD mean [\d.]+$/m);
    assert.match(text, /kiro calls: \d+ \(\d+ subject, \d+ judge\)/);
  }));

test('the credit fit holds one 15-credit reserve per kiro call that can run at once (subject_concurrency), not one in all (12-13: row 59 fit 280 <= 303 at --plan, then stopped at 259.5 + 3 reserves)', () =>
  helpers.withTmp((dir) => {
    const root = helpers.fixtureRoot();
    const planFor = (conc, cap) => buildPlan({ layout: createLayout({ root, runId: `r59-${conc}-${cap}` }), config: loadConfig({ file: settingsFile(dir, { subject_backend: 'kiro', subject_concurrency: conc, kiro_cap_credits: cap, models: { subject: 'claude-sonnet-5.5' } }) }), skills: ['brew-log'] });
    const one = planFor(1, 1450).rerun.kiro;
    const three = planFor(3, 1450).rerun.kiro;
    assert.equal(three.need_credits - one.need_credits, 30, 'two more calls in flight hold two more reserves');
    assert.match(renderPlan(planFor(3, 1450)), /credit fit \(reserve and settle\): spent 0 \+ expected [\d.]+ \+ 3 reserves of 15 = [\d.]+ <= cap 1450: fits/);
    const tight = Math.ceil(one.need_credits);
    assert.equal(planFor(1, tight).rerun.kiro.fits, true);
    assert.equal(planFor(3, tight).rerun.kiro.fits, false, 'a cap that holds one reserve does not hold three');
  }));

test('BENCH_ONLY_SKILLS narrows the selected skills; unset keeps them all; a name that cannot be a skill is refused', () => {
  const all = ['e2e-test-strategy', 'task-decomposition'];
  assert.deepEqual(onlySkills(all, {}), all);
  assert.deepEqual(onlySkills(all, { BENCH_ONLY_SKILLS: 'task-decomposition, frontend-development' }), ['task-decomposition']);
  assert.deepEqual(onlySkills(['sprint-planning'], { BENCH_ONLY_SKILLS: 'task-decomposition' }), []);
  assert.throws(() => onlySkills(all, { BENCH_ONLY_SKILLS: 'Bad Name' }), /BENCH_ONLY_SKILLS: "Bad Name" is not a skill name/);
});
