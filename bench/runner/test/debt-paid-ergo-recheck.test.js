// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-374 (Fable's ruling of 2026-12-05): the free wiring one amazon-ergo recheck of t9-impl-cart-summary-v4 needs to go
// through debt-paid/run.sh. stage.js knows the Ergo family, measured.txt counts the call at the 15 floor, the jobs file
// holds the job, and the recheck bundle of a versioned task carries its base task's reference solution.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const { families, callsOf } = require('../../ops/workspace/debt-paid/apply-recheck.js');

const REPO = path.join(__dirname, '..', '..', '..');
const DP = path.join(REPO, 'bench/ops/workspace/debt-paid');
const ID = 't9-impl-cart-summary-v4';

test('stage.js FAMILY reads amazon-ergo as the ergo family', () => {
  assert.equal(require('../../authoring/lib/stage.js').FAMILY['amazon-ergo'], 'ergo');
});

test('measured.txt has an amazon-ergo recheck small line at the 15 floor', () => {
  const line = fs.readFileSync(path.join(DP, 'measured.txt'), 'utf8').split('\n').find((l) => /^amazon-ergo recheck small /.test(l));
  assert.ok(line, 'no amazon-ergo recheck small line');
  assert.equal(line.split(/\s+/)[3], '15');
});

test('jobs.txt holds D-374: one amazon-ergo recheck of v4, cap 30, measured, own checkout; Ergo clears the author and editor families', () => {
  const jobs = path.join(DP, 'jobs.txt');
  const lines = fs.readFileSync(jobs, 'utf8').split('\n');
  assert.ok(lines.includes('cap D-374 30'));
  assert.ok(lines.includes('measured D-374'));
  assert.ok(lines.includes('own D-374 d374-recheck'), 'its own checkout, so --go needs --cap');
  assert.deepEqual(callsOf(jobs, 'D-374'), [{ name: 'R1', model: 'amazon-ergo', ids: [ID] }]);
  assert.deepEqual(families(REPO, jobs, 'D-374').map(({ author, editor, reviewer, ok }) => ({ author, editor, reviewer, ok })), [{ author: 'openai', editor: 'claude', reviewer: 'ergo', ok: true }]);
});

test('the recheck bundle of v4 carries the base task reference as solution/', () => {
  const out = mkScratch('ergo-bundle-');
  const r = spawnSync(process.execPath, [path.join(REPO, 'bench/ops/workspace/standard-recheck/bundle.js'), out, ID], { encoding: 'utf8', env: { ...process.env, BENCH_REPO: REPO } });
  assert.equal(r.status, 0, r.stderr);
  const dst = path.join(out, 'tasks', ID);
  const files = (d) => fs.readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(d, path.join(e.parentPath, e.name)));
  assert.deepEqual(files(path.join(dst, 'solution')).sort(), ['docs/promo.md', 'src/cart/catalog.js', 'src/cart/view.js', 'test/promo-view.test.js']);
  assert.match(fs.readFileSync(path.join(dst, 'edits.md'), 'utf8'), /t9-impl-cart-summary-v4/);
  fs.rmSync(out, { recursive: true, force: true });
});
