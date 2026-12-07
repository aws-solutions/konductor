// SPDX-License-Identifier: Apache-2.0
'use strict';

// DEBT D-172: the briefs of the stage 3 and 4 units that have them (11 SOPs, 4 context files), 16 each in two batches
// of 8, so `cap unit-author` can write their baselines once the owner sets a cap. Free: no model call. Same shape
// rules as cap-stage2-briefs.test.js. These are drafts by one writer; a second person reviews the situations.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadBriefs, DEFAULT_FAMILIES } = require('../../cap/unitauthor.js');
const { UNIT_BASELINES_DIR } = require('../../cap/units.js');

const UNITS = fs.readdirSync(UNIT_BASELINES_DIR).filter((d) => /^(sop|context)-/.test(d)).sort();
const idOf = (dir) => dir.replace(/^(sop|context)-/, '$1:');
const load = (dir) => loadBriefs(path.join(UNIT_BASELINES_DIR, dir, 'briefs.json'), idOf(dir));

test('15 stage 3 and 4 units have briefs: the pilot context file, 3 more context files and 11 quick SOPs', () => {
  assert.equal(UNITS.filter((d) => d.startsWith('context-')).length, 4, UNITS.join(', '));
  assert.equal(UNITS.filter((d) => d.startsWith('sop-')).length, 11, UNITS.join(', '));
});

test('each unit has 16 briefs in two batches of 8, ids t01 to t16, every field filled', () => {
  for (const dir of UNITS) {
    const b = load(dir);
    assert.deepEqual(b.batches, ['b1', 'b2'], dir);
    assert.deepEqual(b.families, DEFAULT_FAMILIES, dir);
    assert.deepEqual(b.briefs.map((x) => x.id), Array.from({ length: 16 }, (_, i) => `t${String(i + 1).padStart(2, '0')}`), dir);
    for (const x of b.briefs) {
      assert.ok(typeof x.section === 'string' && x.section.trim().length > 2, `${dir} ${x.id} section`);
      for (const f of ['situation', 'good']) assert.ok(typeof x[f] === 'string' && x[f].trim().length > 20, `${dir} ${x.id} ${f}`);
      assert.equal(x.batch, Number(x.id.slice(1)) <= 8 ? 'b1' : 'b2', `${dir} ${x.id} batch`);
    }
  }
});

test('each unit ends with one plain control, no situation names the unit, and no situation repeats across units', () => {
  const seen = new Map();
  for (const dir of UNITS) {
    const { briefs } = load(dir);
    assert.deepEqual(briefs.filter((x) => x.section === 'Control').map((x) => x.id), ['t16'], dir);
    const name = idOf(dir).split(':')[1];
    for (const x of briefs) {
      assert.ok(!x.situation.toLowerCase().includes(name), `${dir} ${x.id} names the unit`);
      const key = x.situation.trim().toLowerCase();
      assert.ok(!seen.has(key), `${dir} ${x.id} repeats ${seen.get(key)}`);
      seen.set(key, `${dir} ${x.id}`);
    }
  }
});

test('batch 1 of each unit spans at least two sections, so it does not test one rule eight times', () => {
  for (const dir of UNITS) {
    const sections = new Set(load(dir).briefs.filter((x) => x.batch === 'b1').map((x) => x.section));
    assert.ok(sections.size >= 2, `${dir}: batch 1 covers ${[...sections].join(', ')}`);
  }
});
