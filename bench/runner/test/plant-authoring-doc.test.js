// SPDX-License-Identifier: Apache-2.0
'use strict';

// B-033: the plant authoring page names real files and is reachable from the README and the physical AI page.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const BENCH = path.join(__dirname, '..', '..');
const DOC = 'docs/how-to/build-a-new-plant.md';
const read = (f) => fs.readFileSync(path.join(BENCH, f), 'utf8');

test('every bench path the plant authoring page names exists', () => {
  const paths = [...read(DOC).matchAll(/`(bench\/[A-Za-z0-9_./<>-]+)`/g)].map((m) => m[1]);
  assert.ok(paths.length >= 6, `found ${paths.length} paths`);
  for (const p of paths) {
    const real = p.replace('bench/', '').replace('<kind>', 'arm-sim').replace(/\/$/, '');
    assert.ok(fs.existsSync(path.join(BENCH, real)), `${p} does not exist`);
  }
});

test('every relative link on the plant authoring page resolves', () => {
  const links = [...read(DOC).matchAll(/\]\((?!https?:)([^)#]+)(#[^)]*)?\)/g)].map((m) => m[1]);
  assert.ok(links.length >= 4);
  for (const l of links) assert.ok(fs.existsSync(path.join(BENCH, path.dirname(DOC), l)), `${l} missing`);
});

test('the README and the physical AI page link the plant authoring page', () => {
  assert.match(read('README.md'), /docs\/how-to\/build-a-new-plant\.md/);
  assert.match(read('docs/physical-ai.md'), /how-to\/build-a-new-plant\.md/);
});

test('the page lists the five controls the plant docs list', () => {
  const doc = read(DOC).toLowerCase();
  for (const c of ['do nothing', 'scripted calls', 'careful operator', 'path', 'unsafe agent']) assert.ok(doc.includes(c), c);
});
