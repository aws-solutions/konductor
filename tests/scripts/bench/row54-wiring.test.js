// SPDX-License-Identifier: Apache-2.0
// The settings that let the benchmark rerun a skill on another checkout's text with our calibrated panel (run-sheet
// row 54, owner 12-10): skills_root (the arms read skills/ and agents/ from another konductor checkout), only_tasks
// (a pilot runs only the named tasks), judge_backend_by_seat (a seat runs through the pinned kiro-cli, spend in
// credits under kiro_cap_credits), and subject_bin with subject_bin_sha256 (Claude Code is a pinned file).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { loadConfig } = require('../../../scripts/bench/lib/config');
const { createLayout } = require('../../../scripts/bench/lib/layout');
const { loadBaseline } = require('../../../scripts/bench/lib/baseline');
const { applyConfigToLayout, pinnedSubjectBin } = require('../../../scripts/bench/lib/layout-config');
const kiroJudge = require('../../../scripts/bench/lib/kiro-judge');
const { buildPlan, renderPlan } = require('../../../scripts/bench/lib/plan');
const { judgeCallFor, pinnedKiroCaller } = require('../../../scripts/bench/lib/judge-job');
const helpers = require('./helpers');

const settingsFile = (dir, changes) => {
  const file = path.join(dir, 'settings.json');
  helpers.write(file, helpers.settingsWith(changes));
  return file;
};

test('the example holds the row-54 settings at their off defaults', () => {
  const example = helpers.exampleConfig();
  assert.equal(example.skills_root, null);
  assert.equal(example.only_tasks, null);
  assert.deepEqual(example.judge_backend_by_seat, {});
  assert.equal(example.kiro_cap_credits, null);
  assert.equal(example.subject_bin, null);
  assert.equal(example.subject_bin_sha256, null);
  assert.equal(example.shared_control_run, null);
});

test('the row-54 settings are checked: a kiro seat needs a credit cap, a backend is opencode or kiro, a pin needs both fields', () =>
  helpers.withTmp((dir) => {
    const load = (changes) => loadConfig({ file: settingsFile(dir, changes) });
    assert.throws(() => load({ judge_backend_by_seat: { xai: 'kiro' } }), /kiro_cap_credits: a kiro judge seat needs a credit cap above 0/);
    assert.throws(() => load({ judge_backend_by_seat: { xai: 'bedrock' } }), /judge_backend_by_seat\.xai: must be "opencode" or "kiro"/);
    assert.throws(() => load({ judge_backend_by_seat: { nope: 'kiro' }, kiro_cap_credits: 10 }), /judge_backend_by_seat\.nope: no such judge seat/);
    assert.throws(() => load({ subject_bin: '/x/claude' }), /subject_bin_sha256: set it with subject_bin/);
    assert.throws(() => load({ subject_bin: 'claude', subject_bin_sha256: 'a'.repeat(64) }), /subject_bin: must be an absolute path/);
    assert.throws(() => load({ only_tasks: [] }), /only_tasks: must be null or a non-empty list of task ids/);
    assert.throws(() => load({ skills_root: '' }), /skills_root: must be null or a non-empty path/);
    const ok = load({ judge_backend_by_seat: { xai: 'kiro' }, kiro_cap_credits: 675, only_tasks: ['brew-log-rules-1'], skills_root: '../other' });
    assert.equal(ok.kiro_cap_credits, 675);
  }));

test('skills_root moves skills/ and agents/ to another checkout (relative to the root); only_tasks keeps the named tasks', () =>
  helpers.withFixtureCopy((dir) => {
    const other = path.join(path.dirname(dir), `${path.basename(dir)}-text`);
    fs.cpSync(path.join(dir, 'skills'), path.join(other, 'skills'), { recursive: true });
    fs.cpSync(path.join(dir, 'agents'), path.join(other, 'agents'), { recursive: true });
    try {
      const layout = createLayout({ root: dir });
      const firstId = loadBaseline(layout, helpers.SKILL).batches[0].tasks.scenarios[0].id;
      const moved = applyConfigToLayout(layout, { skills_root: path.relative(dir, other), only_tasks: [firstId] });
      assert.equal(moved.skillsDir, path.join(other, 'skills'));
      assert.equal(moved.agentsDir, path.join(other, 'agents'));
      assert.equal(moved.skillMd(helpers.SKILL), path.join(other, 'skills', helpers.SKILL, 'SKILL.md'));
      assert.equal(moved.skillsRoot, other);
      assert.equal(moved.baselinesDir, layout.baselinesDir, 'the baselines stay in the bench checkout');
      const kept = loadBaseline(moved, helpers.SKILL).batches.flatMap((b) => b.tasks.scenarios.map((s) => s.id));
      assert.deepEqual(kept, [firstId]);
      assert.equal(applyConfigToLayout(layout, { skills_root: null, only_tasks: null, shared_control_run: null }), layout, 'off: the same layout');
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  }));

test('subject_bin: the pinned Claude Code file is used only when its sha256 matches; a bare name or another build is refused', () =>
  helpers.withTmp((dir) => {
    const bin = path.join(dir, 'claude');
    fs.writeFileSync(bin, '#!/bin/sh\necho stub\n', { mode: 0o755 });
    const sha = crypto.createHash('sha256').update(fs.readFileSync(bin)).digest('hex');
    assert.equal(pinnedSubjectBin({ subject_bin: bin, subject_bin_sha256: sha }), bin);
    assert.equal(pinnedSubjectBin({ subject_bin: null, subject_bin_sha256: null }), undefined, 'off: the runner default');
    assert.throws(() => pinnedSubjectBin({ subject_bin: bin, subject_bin_sha256: '0'.repeat(64) }), /is not the pinned build/);
    assert.throws(() => pinnedSubjectBin({ subject_bin: path.join(dir, 'gone'), subject_bin_sha256: sha }), /no file at/);
  }));

/** A stub kiro caller: returns `reply` with `credits`, and records each prompt. */
const stubCaller = (reply, credits) => {
  const calls = [];
  const caller = async ({ model, prompt }) => {
    calls.push({ model, prompt });
    return { text: reply, credits, latencyMs: 5 };
  };
  return { caller, calls };
};

test('the kiro judge reserves 15 credits before a call and settles to the real credits, in its own credit ledger', () =>
  helpers.withTmpAsync(async (dir) => {
    const ledger = path.join(dir, 'kiro-ledger.jsonl');
    const { caller, calls } = stubCaller('{"labels":["MET"]}', 1.25);
    const result = await kiroJudge.judgeCall({ ledgerFile: ledger, capCredits: 30, modelId: 'amazon-ergo', prompt: 'p', label: 'x:ergo', caller });
    assert.equal(result.ok, true);
    assert.equal(result.text, '{"labels":["MET"]}');
    assert.equal(result.costUnit, 'credits');
    assert.equal(result.credits, 1.25);
    assert.equal(result.reportedUsd, 0);
    assert.deepEqual(calls, [{ model: 'amazon-ergo', prompt: 'p' }]);
    const rows = fs.readFileSync(ledger, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(rows.map((r) => [r.type, r.credits]), [['reserve', 15], ['settle', 1.25]]);
    assert.equal(kiroJudge.creditsSpent(ledger), 1.25);
  }));

test('the kiro judge refuses a call whose reserve would pass the credit cap, before calling; an unmetered call settles at its reserve', () =>
  helpers.withTmpAsync(async (dir) => {
    const ledger = path.join(dir, 'kiro-ledger.jsonl');
    const unmetered = stubCaller('{"labels":["MET"]}', null);
    const first = await kiroJudge.judgeCall({ ledgerFile: ledger, capCredits: 20, modelId: 'amazon-ergo', prompt: 'p', label: 'a', caller: unmetered.caller });
    assert.equal(first.credits, 15, 'no metering: counted at the reserve');
    const second = stubCaller('x', 1);
    await assert.rejects(
      kiroJudge.judgeCall({ ledgerFile: ledger, capCredits: 20, modelId: 'amazon-ergo', prompt: 'p', label: 'b', caller: second.caller }),
      (error) => error.fatal === true && /spent 15 \+ reserve 15 would pass the 20-credit cap/.test(error.message),
    );
    assert.equal(second.calls.length, 0);
  }));

test('the kiro judge reports a failed call as not ok, settled at its real credits, and the settle row keeps the error', () =>
  helpers.withTmpAsync(async (dir) => {
    const ledger = path.join(dir, 'kiro-ledger.jsonl');
    const caller = async () => ({ text: '', credits: 0.4, error: 'kiro-cli exit 1, status failed: model temporarily unavailable' });
    const result = await kiroJudge.judgeCall({ ledgerFile: ledger, capCredits: 30, modelId: 'amazon-ergo', prompt: 'p', label: 'c', caller });
    assert.equal(result.ok, false);
    assert.match(result.error, /temporarily unavailable/);
    assert.equal(kiroJudge.creditsSpent(ledger), 0.4);
    const settle = fs.readFileSync(ledger, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).find((r) => r.type === 'settle');
    assert.match(settle.error, /temporarily unavailable/, 'the pre-check reads the error from the ledger');
    const ok = await kiroJudge.judgeCall({ ledgerFile: ledger, capCredits: 30, modelId: 'amazon-ergo', prompt: 'p', label: 'd', caller: async () => ({ text: 'x', credits: 1 }) });
    assert.equal(ok.ok, true);
    assert.equal(fs.readFileSync(ledger, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).at(-1).error, null);
  }));

test('recentOutage: the seat model\'s last 3 settles all failed unavailable within 30 min; an older, a mixed or a short run is no outage', () =>
  helpers.withTmp((dir) => {
    const ledger = path.join(dir, 'kiro-ledger.jsonl');
    const now = Date.parse('2026-12-11T06:00:00Z');
    const row = (min, error, model = 'amazon-ergo', real = null) => JSON.stringify({ type: 'settle', model, real, error, at: new Date(now - min * 60000).toISOString() });
    const down = "kiro-cli exit 1, status null: The model you've selected is temporarily unavailable.";
    const seed = (rows) => fs.writeFileSync(ledger, `${rows.join('\n')}\n`);
    seed([row(20, down), row(10, down), row(9, null, 'gpt', 0.1), row(5, down)]);
    assert.equal(kiroJudge.recentOutage(ledger, 'amazon-ergo', now), true);
    const busy = 'Error: amazon-ergo is experiencing high traffic. (code -32000): {"errorType":"ModelThrottleError","retryErrorType":"THROTTLING"}';
    seed([row(20, down), row(10, busy), row(5, busy)]);
    assert.equal(kiroJudge.recentOutage(ledger, 'amazon-ergo', now), true, 'high traffic counts as the same outage');
    seed([row(40, down), row(10, down), row(5, down)]);
    assert.equal(kiroJudge.recentOutage(ledger, 'amazon-ergo', now), false, 'one of the 3 is older than 30 min');
    seed([row(20, down), row(10, null, 'amazon-ergo', 0.8), row(5, down)]);
    assert.equal(kiroJudge.recentOutage(ledger, 'amazon-ergo', now), false, 'a success among the 3');
    seed([row(10, down), row(5, down)]);
    assert.equal(kiroJudge.recentOutage(ledger, 'amazon-ergo', now), false, 'fewer than 3 calls');
    assert.equal(kiroJudge.recentOutage(path.join(dir, 'none.jsonl'), 'amazon-ergo', now), false);
  }));

test('judgeCallFor routes a kiro seat to the kiro judge with the layout credit ledger and cap; other seats keep the default call', () => {
  const layout = { outDir: '/tmp/out' };
  const config = { judge_backend_by_seat: { ergo: 'kiro' }, kiro_cap_credits: 675 };
  const fallback = async () => 'opencode';
  assert.equal(judgeCallFor({ seat: 'openai', config, layout, judgeCall: fallback }), fallback);
  const routed = judgeCallFor({ seat: 'ergo', config, layout, judgeCall: fallback, kiroCaller: async () => ({ text: 't', credits: 1 }) });
  assert.notEqual(routed, fallback);
  assert.equal(routed.backend, 'kiro');
  assert.equal(routed.ledgerFile, path.join('/tmp/out', 'kiro-ledger.jsonl'));
  assert.equal(routed.capCredits, 675);
});

test('the kiro judge is a fresh session per call: each call of the real caller gets its own HOME and no resume flag', () =>
  helpers.withTmpAsync(async (dir) => {
    const seen = path.join(dir, 'seen.jsonl');
    const bin = path.join(dir, 'kiro-cli');
    // The stub records the HOME and the arguments it was started with, and ends the turn with a reply.
    helpers.write(bin, `#!/usr/bin/env node
const fs = require('fs');
fs.appendFileSync(${JSON.stringify(seen)}, JSON.stringify({ home: process.env.HOME, args: process.argv.slice(2) }) + '\\n');
process.stdout.write(JSON.stringify({ type: 'runFinished', data: { status: 'success', finalText: 'ok' } }) + '\\n');
`);
    fs.chmodSync(bin, 0o755);
    const authDb = path.join(dir, 'data.sqlite3');
    helpers.write(authDb, '');
    const call = pinnedKiroCaller(20000, { kiroBin: bin, authDb, scratchRoot: dir });
    assert.equal((await call({ model: 'm', prompt: 'same prompt' })).text, 'ok');
    assert.equal((await call({ model: 'm', prompt: 'same prompt' })).text, 'ok');
    const calls = fs.readFileSync(seen, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(calls.length, 2, 'the same prompt twice is two live runs, none served from a store');
    assert.notEqual(calls[0].home, calls[1].home);
    for (const c of calls) assert.ok(!c.args.some((a) => /resume|continue/.test(a)), `no resume flag: ${c.args.join(' ')}`);
    assert.equal(kiroJudge.FRESH_SESSION, true);
  }));

test('the plan prints the rerun block: skill text, pilot tasks, each seat with its backend, a fresh session, the credit fit', () =>
  helpers.withTmp((dir) => {
    const root = helpers.fixtureRoot();
    const config = loadConfig({ file: settingsFile(dir, { judge_backend_by_seat: { xai: 'kiro' }, kiro_cap_credits: 1350, only_tasks: ['t1'] }) });
    const layout = applyConfigToLayout(createLayout({ root, runId: 'r54-plan-test' }), config);
    const plan = buildPlan({ layout, config, skills: ['brew-log'] });
    const text = renderPlan(plan);
    assert.match(text, /Rerun settings \(run-sheet row 54\)/);
    assert.match(text, /pilot tasks: t1/);
    assert.match(text, /judge seat xai: us\.xai\.grok-4\.7 on kiro-cli \(pinned, credits\)/);
    assert.match(text, /judge seat openai: us\.openai\.gpt-6\.1-terra on opencode \(Bedrock, USD\)/);
    assert.match(text, /^fresh session per judge call: yes/m);
    assert.match(text, /credit fit \(reserve and settle\): spent 0 \+ expected [\d.]+ \+ one reserve 15 = [\d.]+ <= cap 1350: fits/);
    assert.equal(plan.rerun.kiro.cap_credits, 1350);
  }));

test('a plan with none of the rerun settings on has no rerun block', () => {
  const plan = buildPlan({ layout: createLayout({ root: helpers.fixtureRoot(), runId: 'r54-off' }), config: helpers.exampleConfig(), skills: ['brew-log'] });
  assert.equal(plan.rerun, undefined);
  assert.doesNotMatch(renderPlan(plan), /Rerun settings/);
});

test('shared_control_run: the without arm, its judgments and the checklists come from that run; the with arm stays in this one', () =>
  helpers.withTmp((dir) => {
    const config = loadConfig({ file: settingsFile(dir, { shared_control_run: 'main-r1' }) });
    const layout = applyConfigToLayout(createLayout({ root: dir, runId: 'fix-td-r1' }), config);
    const own = path.join(dir, 'bench', 'out', 'fix-td-r1');
    const shared = path.join(dir, 'bench', 'out', 'main-r1');
    assert.equal(layout.sharedRunId, 'main-r1');
    assert.equal(layout.answerFile('s', 'b', 't1', 'without'), path.join(shared, 'answers', 's', 'b', 't1.without.json'));
    assert.equal(layout.answerFile('s', 'b', 't1', 'with'), path.join(own, 'answers', 's', 'b', 't1.with.json'));
    assert.equal(layout.subjectRunDir('s', 'b', 't1', 'without'), path.join(shared, 'raw', 's', 'b', 't1.without'));
    assert.equal(layout.subjectRunDir('s', 'b', 't1', 'with'), path.join(own, 'raw', 's', 'b', 't1.with'));
    assert.equal(layout.checklistFile('s', 'b', 't1'), path.join(shared, 'checklists', 's', 'b', 't1.json'));
    assert.equal(layout.judgmentFile('outcome', 's', 'b', 't1', 'luna', 'without'), path.join(shared, 'judgments', 'outcome', 's', 'b', 't1.luna.without.json'));
    assert.equal(layout.judgmentFile('outcome', 's', 'b', 't1', 'luna', 'with'), path.join(own, 'judgments', 'outcome', 's', 'b', 't1.luna.with.json'));
    const off = createLayout({ root: dir, runId: 'fix-td-r1' });
    assert.equal(off.answerFile('s', 'b', 't1', 'without'), path.join(own, 'answers', 's', 'b', 't1.without.json'));
    assert.throws(() => loadConfig({ file: settingsFile(dir, { shared_control_run: '' }) }), /shared_control_run: must be null or a run id/);
    assert.throws(() => createLayout({ root: dir, runId: 'a', sharedRunId: 'a' }), /shared run must be another run/);
  }));

test('the kiro judge refuses a call with no caller, before it reserves anything', () =>
  helpers.withTmpAsync(async (dir) => {
    const ledger = path.join(dir, 'kiro-ledger.jsonl');
    await assert.rejects(kiroJudge.judgeCall({ ledgerFile: ledger, capCredits: 30, modelId: 'amazon-ergo', prompt: 'p', label: 'n' }), /caller must be a function/);
    assert.equal(fs.existsSync(ledger), false);
  }));
