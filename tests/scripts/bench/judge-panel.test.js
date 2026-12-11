// SPDX-License-Identifier: Apache-2.0
// The judge panel a skill-benchmark report names (owner 12-11, option C): row 54 is read now with luna, DeepSeek V3.2
// and grok, the third seat labelled uncalibrated (DeepSeek kappa 0.09); row 54e later adds Ergo on the same answers,
// and its calibrated reading (luna, Ergo, grok) goes to its own report file, beside the first.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { loadConfig } = require('../../../scripts/bench/lib/config');
const { createLayout } = require('../../../scripts/bench/lib/layout');
const { applyConfigToLayout } = require('../../../scripts/bench/lib/layout-config');
const { panelOf, panelLines } = require('../../../scripts/bench/lib/judge-panel');
const { loadRegistry } = require('../../../bench/runner/lib/rows/registry');
const helpers = require('./helpers');

const OPS = path.join(__dirname, '..', '..', '..', 'bench', 'ops');
const load = (row, name) => loadConfig({ file: path.join(OPS, row, name) });

test('the row-54 panel: luna and grok calibrated, DeepSeek the uncalibrated third seat (0.09 against the 0.4 bar)', () => {
  const panel = panelOf(load('row54', 'config-main.json'));
  assert.deepEqual(panel.seats.map((s) => [s.seat, s.family, s.calibrated, s.kappa]), [
    ['luna', 'gpt', true, 0.44],
    ['deepseek', 'deepseek', false, 0.09],
    ['grok', 'grok', true, 0.63],
  ]);
  assert.equal(panel.bar, 0.4);
  assert.equal(panel.note, 'third seat uncalibrated (DeepSeek 0.09)');
  assert.deepEqual(panelLines(panel), [
    'Judge panel: luna global.openai.gpt-5.6-luna (gpt, calibrated, kappa 0.44), deepseek deepseek.v3.2 (deepseek, uncalibrated, kappa 0.09), grok us.xai.grok-4.7 (grok, calibrated, kappa 0.63). Calibration bar 0.4.',
    '',
    '**Third seat uncalibrated (DeepSeek 0.09).** Read the labels below as provisional until a reading with calibrated seats only.',
    '',
  ]);
});

test('the row-54e panel is luna, Ergo and grok, all calibrated, with no note; it writes report-calibrated beside report', () =>
  helpers.withTmp((dir) => {
    for (const name of fs.readdirSync(path.join(OPS, 'row54e'))) {
      const config = load('row54e', name);
      const panel = panelOf(config);
      assert.deepEqual(panel.seats.map((s) => [s.seat, s.calibrated]), [['luna', true], ['ergo', true], ['grok', true]], name);
      assert.equal(panel.note, null, name);
      assert.equal(config.judge_backend_by_seat.ergo, 'kiro', name);
      const twin = load('row54', name);
      assert.equal(config.skills_root, twin.skills_root, `${name}: the same answers as row 54`);
      assert.equal(config.shared_control_run, twin.shared_control_run, name);
      assert.equal(config.report_label, 'calibrated', name);
    }
    const config = load('row54e', 'config-main.json');
    const layout = applyConfigToLayout(createLayout({ root: dir, runId: 'main-r1' }), config);
    assert.equal(path.basename(layout.reportMd), 'report-calibrated.md');
    assert.equal(path.basename(layout.reportJson), 'report-calibrated.json');
    assert.equal(path.basename(createLayout({ root: dir, runId: 'main-r1' }).reportMd), 'report.md');
  }));

test('report_label: null or a short name of lowercase letters, digits and "-"', () =>
  helpers.withTmp((dir) => {
    const file = path.join(dir, 'settings.json');
    helpers.write(file, helpers.settingsWith({ report_label: 'Bad Name' }));
    assert.throws(() => loadConfig({ file }), /report_label: must be null or a name of lowercase letters, digits and "-"/);
    assert.equal(helpers.exampleConfig().report_label, null);
  }));

test('row 54e judges Ergo only on the row-54 runs, waits for row 54 and a file that says Ergo is back, inside row 54\'s credit cap', () => {
  const { rows } = loadRegistry(path.join(OPS, 'rows.json'));
  const row = rows.find((r) => r.id === '54e');
  assert.ok(row, 'row 54e is registered');
  assert.deepEqual(row.needs, ['54']);
  assert.deepEqual(row.needsFile.map((f) => f.path), ['{WS}/reports/ergo-up.txt']);
  assert.equal(row.checkout, 'r54-bench');
  assert.ok(row.each.every((entry) => entry[0] === 'judge' && entry.includes('outcome')), 'judge jobs only');
  const runs = row.each.map((entry) => entry[entry.indexOf('--run') + 1]);
  assert.deepEqual(runs, ['main-r1', 'fix-td-r1', 'fix-sp-r1', 'fix-fe-r1', 'fix-e2e-r1', 'main-r2', 'fix-td-r2', 'fix-sp-r2', 'fix-fe-r2', 'fix-e2e-r2']);
  assert.ok(row.each.every((entry) => entry[entry.indexOf('--config') + 1].includes('/row54e/')));
  assert.deepEqual(row.caps, [{ via: 'fixed', value: 1350, unit: 'credits' }]);
});
