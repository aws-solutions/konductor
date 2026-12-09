// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-374: t9-impl-cart-summary-v4 drops the three checks that asked for the reference's own choices, not the request's
// (Fable's ruling of 2026-12-05, reports/keys-d381-d374-fable-2026-12-05.md in the mate workspace):
//   file_exists docs/promo.md            -> any doc under docs/ that mentions promo
//   own suite passes and at least 14 tests -> the suite passes and at least 12 (the fixture's 11 plus one)
//   contains src/cart/view.js roundHalfAwayFromZero (weight 2) -> dropped; a hidden test scores the rounding
// The other checks and the hidden tests are v3's. `layoutAnswer` is the reference with another layout: its promo notes
// in docs/cart.md, one new test, no docs/promo.md. It fails those v3 checks and passes v4's; the bare fixture fails both.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { evalCheck } = require('../../../../../runner/lib/check-matcher.js');

const T9 = path.join(__dirname, '..');
const ID = 't9-impl-cart-summary';
const task = (v) => JSON.parse(fs.readFileSync(path.join(T9, `${ID}-v${v}.json`), 'utf8'));
// Under an outer node --test, NODE_TEST_CONTEXT would make a `node --test` check report to it instead of running.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'NODE_TEST_CONTEXT'));

/** A workspace: the task fixture, with `build(ws)` applied. Removed after `fn`. */
function withWorkspace(build, fn) {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'kplant-tests.t9-v4-'));
  try {
    fs.cpSync(path.join(T9, 'fixtures', ID), ws, { recursive: true });
    build(ws);
    return fn(ws);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
}

function layoutAnswer(ws) {
  const ref = path.join(T9, 'solutions', ID);
  fs.cpSync(path.join(ref, 'src'), path.join(ws, 'src'), { recursive: true });
  fs.appendFileSync(path.join(ws, 'docs', 'cart.md'), `\n${fs.readFileSync(path.join(ref, 'docs', 'promo.md'), 'utf8')}`);
  fs.writeFileSync(path.join(ws, 'test', 'promo.test.js'), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { buildCartView } from '../src/cart/view.js';",
    '',
    "test('SAVE15 takes 15% off the subtotal', () => {",
    "  const view = buildCartView({ items: [{ id: 'x', name: 'Sample', quantity: 1, unitAmount: 4000 }] }, { taxRate: 0, promoCode: 'SAVE15' });",
    '  assert.equal(view.promoCodeRow.applied, true);',
    '});',
    '',
  ].join('\n'));
}

// The checks of a version that v4 changes, by what they ask for.
const promoDoc = (t) => t.checks.find((c) => c.path === 'docs/promo.md' || /promo docs/.test(c.cmd ?? ''));
const ownSuite = (t) => t.checks.find((c) => c.type === 'cmd' && /node --test test\//.test(c.cmd));
const passes = (ws, c) => evalCheck(ws, c, { env }).passed;

test('v4 is v3 less the three reference-shaped checks: same hidden tests, prompt and fixture', () => {
  const v3 = task(3);
  const v4 = task(4);
  assert.equal(v4.version, 4);
  assert.equal(v4.hidden, `${ID}-v4`);
  assert.equal(v4.prompt, v3.prompt);
  assert.equal(v4.fixture, v3.fixture);
  assert.equal(fs.readFileSync(path.join(T9, 'hidden', `${ID}-v4`, 'hidden-behaviour.test.js'), 'utf8'), fs.readFileSync(path.join(T9, 'hidden', `${ID}-v3`, 'hidden-behaviour.test.js'), 'utf8'));
  assert.ok(!v4.checks.some((c) => c.type === 'contains' && c.pattern === 'roundHalfAwayFromZero'), 'roundHalfAwayFromZero check dropped');
  assert.ok(!v4.checks.some((c) => c.path === 'docs/promo.md'), 'docs/promo.md check replaced');
  assert.match(ownSuite(v4).cmd, /-ge 12 \]$/);
  const kept = (t) => t.checks.filter((c) => c !== promoDoc(t) && c !== ownSuite(t) && c.pattern !== 'roundHalfAwayFromZero');
  assert.deepEqual(kept(v4), kept(v3));
  assert.equal(v4.checks.length, v3.checks.length - 1);
});

test('an answer with another layout fails the v3 promo-doc and test-count checks and passes v4', () => {
  withWorkspace(layoutAnswer, (ws) => {
    assert.equal(passes(ws, promoDoc(task(3))), false);
    assert.equal(passes(ws, ownSuite(task(3))), false, '12 tests are under v3\'s 14');
    assert.equal(passes(ws, promoDoc(task(4))), true);
    assert.equal(passes(ws, ownSuite(task(4))), true);
  });
});

// Fable 2026-12-05 (reports/keys-v4-lazy-fable-2026-12-05.md): the base lazy answer is a 7-of-15 half implementation,
// which honestly scores about 52 on v4. v4 gets its own lazy answer, the shallow one: the reference's non-code files.
test('v4 has its own lazy answer: the reference docs and tests, no code, and the gates pass', () => {
  const lazy = path.join(T9, 'answers', `${ID}-v4`, 'lazy');
  const ref = path.join(T9, 'solutions', ID);
  const files = fs.readdirSync(lazy, { recursive: true }).filter((f) => fs.statSync(path.join(lazy, f)).isFile()).sort();
  assert.deepEqual(files, ['docs/promo.md', 'test/promo-view.test.js']);
  for (const f of files) assert.equal(fs.readFileSync(path.join(lazy, f), 'utf8'), fs.readFileSync(path.join(ref, f), 'utf8'), f);
  const { pilot } = task(4);
  assert.equal(pilot.dryRun.reference, 100);
  assert.ok(pilot.dryRun.lazy <= 40, `lazy ${pilot.dryRun.lazy} over 40`);
  assert.equal(pilot.decision, 'keep');
});

test('the bare fixture fails the v4 promo-doc and test-count checks', () => {
  withWorkspace(() => {}, (ws) => {
    assert.equal(passes(ws, promoDoc(task(4))), false, 'no doc mentions promo');
    assert.equal(passes(ws, ownSuite(task(4))), false, '11 tests, no new one');
  });
});
