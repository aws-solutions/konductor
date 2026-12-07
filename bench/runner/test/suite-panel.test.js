// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-354: the pack suite's judge panel comes from the calibration record (judge/calibrated-panel.json), never from an old
// ops list. Two judges pass the bar today; the third seat is pending, and a consumer that needs three judges stops with
// that message instead of using an uncalibrated judge.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const BENCH = path.join(__dirname, '..', '..');
const HELPER = path.join(BENCH, 'judge', 'suite-panel.js');
const { panelOfSuite } = require('../../judge/suite-panel.js');
const { packSuite } = require('../../scenarios/pack-suite.js');
const { resolveJudges } = require('../eval-commands.js');
const record = require('../../judge/calibrated-panel.json');

const PENDING = [{ seat: 3, judge: 'grok-4.7', backend: 'kiro', test: 'grok-4.7 on kiro-cli', source: 'owner run sheet row 5' }];

test('the record lists only judges at or above its bar, and the failed ones below it', () => {
  for (const j of record.calibrated) assert.ok(j.kappa >= record.bar, `${j.judge} kappa ${j.kappa}`);
  for (const j of record.failed) assert.ok(j.kappa < record.bar, `${j.judge} kappa ${j.kappa}`);
  assert.deepEqual(record.calibrated.map((j) => j.judge), ['gpt-5.6-luna', 'amazon-ergo']);
});

test('the pack suite carries the calibrated judges with their backends and the pending seat', () => {
  const suite = packSuite();
  assert.deepEqual(suite.judges, ['gpt-5.6-luna', 'amazon-ergo']);
  assert.deepEqual(suite.judgeBackends, { 'gpt-5.6-luna': 'opencode', 'amazon-ergo': 'kiro' });
  assert.deepEqual(suite.judgePending, PENDING);
  for (const failed of ['deepseek-3.2', 'qwen3-coder-next', 'glm-5']) assert.ok(!suite.judges.includes(failed), failed);
});

test('panelOfSuite: three judges are returned as they are', () => {
  const r = panelOfSuite({ judges: ['a', 'b', 'c'] });
  assert.deepEqual(r, { judges: ['a', 'b', 'c'], stop: null });
});

test('panelOfSuite: two judges and a pending seat stop with the pending message', () => {
  const r = panelOfSuite({ judges: ['gpt-5.6-luna', 'amazon-ergo'], judgePending: PENDING });
  assert.deepEqual(r.judges, ['gpt-5.6-luna', 'amazon-ergo']);
  assert.match(r.stop, /third judge family is pending: grok-4\.7 on kiro-cli \(owner run sheet row 5\)/);
  assert.match(r.stop, /gpt-5\.6-luna, amazon-ergo/);
});

test('the helper prints the judges when there are three and stops with exit 3 and the message when one is pending', () => {
  const run = (suite) => spawnSync(process.execPath, [HELPER, '-'], { input: JSON.stringify(suite), encoding: 'utf8' });
  const ok = run({ judges: ['a', 'b', 'c'] });
  assert.equal(ok.status, 0);
  assert.equal(ok.stdout.trim(), 'a,b,c');
  const stop = run({ judges: ['a', 'b'], judgePending: PENDING });
  assert.equal(stop.status, 3);
  assert.equal(stop.stdout, '');
  assert.match(stop.stderr, /pending: grok-4\.7/);
});

test('the real pack.json stops the helper today, and says which test it waits for', () => {
  const r = spawnSync(process.execPath, [HELPER, path.join(BENCH, 'suites', 'pack.json')], { encoding: 'utf8' });
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(r.stderr, /grok-4\.7/);
});

test('DEFAULT_JUDGES is the record\'s calibrated judges: no failed judge is a default', () => {
  const { DEFAULT_JUDGES } = require('../eval-commands.js');
  assert.deepEqual(DEFAULT_JUDGES, ['gpt-5.6-luna', 'amazon-ergo']);
  for (const f of record.failed) assert.ok(!DEFAULT_JUDGES.includes(f.judge), f.judge);
});

test('the docs name no failed judge as a default or in an example judge command, and keep one failed-calibration line', () => {
  const fs = require('node:fs');
  const docs = ['how-to/judge-panel.md', 'reference.md'].map((f) => ({ f, text: fs.readFileSync(path.join(BENCH, 'docs', f), 'utf8') }));
  for (const { f, text } of docs) {
    for (const line of text.split('\n')) {
      if (!/default panel|else the suite file|--judges gpt/.test(line)) continue;
      for (const bad of record.failed) assert.ok(!line.includes(bad.judge) || /failed calibration/.test(line), `${f}: ${line.slice(0, 120)}`);
    }
  }
  assert.match(docs[0].text, /deepseek-3\.2[^\n]*failed calibration[^\n]*0\.09/, 'judge-panel.md keeps the one failed-calibration line');
});

test('with no suite panel and no --judges the default is two judges: refused with the pending seat, allowed small on request', () => {
  const { resolveJudges } = require('../eval-commands.js');
  assert.throws(() => resolveJudges({ subjectModel: 'claude-sonnet-5.5' }), /SR-24[\s\S]*third judge family is pending: grok-4\.7 on kiro-cli/);
  const small = resolveJudges({ subjectModel: 'claude-sonnet-5.5', allowSmallPanel: true });
  assert.deepEqual(small.judges, ['gpt-5.6-luna', 'amazon-ergo']);
  assert.equal(small.small, true);
});

test('a default panel for a GPT subject never swaps in a judge that failed calibration', () => {
  const { resolveJudges } = require('../eval-commands.js');
  const r = resolveJudges({ subjectModel: 'gpt-5.6-luna', allowSmallPanel: true });
  assert.deepEqual(r.judges, ['amazon-ergo']);
  for (const f of record.failed) assert.ok(!r.judges.includes(f.judge), f.judge);
});

test('the helper --pass accepts judges the record passes and names one it does not', () => {
  const run = (list) => spawnSync(process.execPath, [HELPER, '--pass', list], { encoding: 'utf8' });
  assert.equal(run('gpt-5.6-luna,amazon-ergo').status, 0);
  const bad = run('gpt-5.6-luna,deepseek-3.2');
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /deepseek-3\.2 did not pass the calibration bar/);
  assert.match(run('mystery-judge').stderr, /mystery-judge is not in the calibration record/);
});

test('bench judge with the pack suite panel refuses two judges and names the pending seat', () => {
  assert.throws(() => resolveJudges({ cliJudges: null, suiteJudges: ['gpt-5.6-luna', 'amazon-ergo'], suitePending: PENDING, subjectModel: 'claude-sonnet-5.5' }),
    /SR-24[\s\S]*third judge family is pending: grok-4\.7 on kiro-cli/);
});
