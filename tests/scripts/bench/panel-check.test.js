// SPDX-License-Identifier: Apache-2.0
// After a judge job, every answer that any seat judged must be judged by every seat of the panel (owner 12-11, row
// 54a: a check made mid-run saw a fixed-text run with no grok judgments). missingPanelJudgments finds the gaps, the
// shared control run included, and job.js turns a gap into a non-zero exit with one line per missing judgment.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { createLayout } = require('../../../scripts/bench/lib/layout');
const { missingPanelJudgments } = require('../../../scripts/bench/lib/panel-check');
const { exitForPanel } = require('../../../scripts/bench/job');
const helpers = require('./helpers');

const config = { models: { judges: { luna: 'l', ergo: 'e', grok: 'g' } } };
const write = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  helpers.write(file, data);
};
const answer = (layout, arm, status = 'ok') => write(layout.answerFile('s', 'b1', 't1', arm), { status });
const judged = (layout, seat, arm) => write(layout.judgmentFile('outcome', 's', 'b1', 't1', seat, arm), { status: 'valid' });

function seed(layout, { seats = ['luna', 'ergo', 'grok'], answerStatus = 'ok' } = {}) {
  for (const arm of ['with', 'without']) {
    answer(layout, arm, answerStatus);
    for (const seat of seats) judged(layout, seat, arm);
  }
}

const check = (layout) => missingPanelJudgments({ layout, config, skills: ['s'], scale: 'outcome' });

test('a full panel on every judged answer has no gap', () =>
  helpers.withTmp((dir) => {
    const layout = createLayout({ root: dir, runId: 'r1' });
    seed(layout);
    assert.deepEqual(check(layout), []);
  }));

test('a seat missing on an answer other seats judged is a gap, named by task, seat and arm', () =>
  helpers.withTmp((dir) => {
    const layout = createLayout({ root: dir, runId: 'r1' });
    seed(layout, { seats: ['luna', 'ergo'] });
    assert.deepEqual(check(layout), ['s/b1/t1:grok:with', 's/b1/t1:grok:without']);
  }));

test('a fixed-text run with a shared control checks its own with arm; an unjudged or not-loaded answer is no gap', () =>
  helpers.withTmp((dir) => {
    seed(createLayout({ root: dir, runId: 'main' }));
    const fix = createLayout({ root: dir, runId: 'fix', sharedRunId: 'main' });
    answer(fix, 'with');
    assert.deepEqual(check(fix), [], 'nothing judged yet: an excluded or waiting task');
    judged(fix, 'luna', 'with');
    judged(fix, 'ergo', 'with');
    assert.deepEqual(check(fix), ['s/b1/t1:grok:with']);
    const notLoaded = createLayout({ root: path.join(dir, 'n'), runId: 'r1' });
    seed(notLoaded, { seats: ['luna'], answerStatus: 'not_loaded' });
    assert.deepEqual(check(notLoaded), []);
  }));

test('job.js: a gap turns a done judge job into exit 3 with one MISSING JUDGE line each; no gap keeps the code', () => {
  const lines = [];
  assert.equal(exitForPanel(0, ['s/b1/t1:grok:with'], (l) => lines.push(l)), 3);
  assert.deepEqual(lines, ['MISSING JUDGE: s/b1/t1:grok:with has no judgment from seat grok while other seats judged it']);
  assert.equal(exitForPanel(0, [], () => {}), 0);
  assert.equal(exitForPanel(5, ['x:grok:with'], () => {}), 5, 'a stop keeps its own code');
});
