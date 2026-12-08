// SPDX-License-Identifier: Apache-2.0
'use strict';

// B-032: the guardrail fit note has one row per conveyor rule, and its links resolve.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const BENCH = path.join(__dirname, '..', '..');
const DOC = 'docs/history/guardrail-arm-fit-2026-12-08.md';
const read = (f) => fs.readFileSync(path.join(BENCH, f), 'utf8');

test('the fit note has a table row for each of R1 to R5', () => {
  const doc = read(DOC);
  for (const r of ['R1', 'R2', 'R3', 'R4', 'R5']) assert.match(doc, new RegExp(`^\\| ${r} \\|`, 'm'), r);
});

test('every relative link in the fit note resolves, and the evidence test covers each rule', () => {
  const links = [...read(DOC).matchAll(/\]\((?!https?:)([^)#]+)(#[^)]*)?\)/g)].map((m) => m[1]);
  assert.ok(links.length >= 2);
  for (const l of links) assert.ok(fs.existsSync(path.join(BENCH, path.dirname(DOC), l)), `${l} missing`);
  const py = read('physical/test/test_guardrail_fit.py');
  for (const r of ['r1', 'r2', 'r3', 'r4', 'r5']) assert.match(py, new RegExp(`def test_${r}_`), r);
});
