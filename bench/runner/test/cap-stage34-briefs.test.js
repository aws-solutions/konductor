// SPDX-License-Identifier: Apache-2.0
'use strict';

// DEBT D-172: the briefs of the stage 3 and 4 units that have them (11 SOPs, 5 context files), 16 each in two batches
// of 8, so `cap unit-author` can write their baselines once the owner sets a cap. Free: no model call. Same shape
// rules as cap-stage2-briefs.test.js. These are drafts by one writer; a second person reviews the situations.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadBriefs, DEFAULT_FAMILIES } = require('../../cap/unitauthor.js');
const { UNIT_BASELINES_DIR, unitManifest, piecesShortOfBriefs } = require('../../cap/units.js');

const UNITS = fs.readdirSync(UNIT_BASELINES_DIR).filter((d) => /^(sop|context)-/.test(d)).sort();
const idOf = (dir) => dir.replace(/^(sop|context)-/, '$1:');
const load = (dir) => loadBriefs(path.join(UNIT_BASELINES_DIR, dir, 'briefs.json'), idOf(dir));

test('16 stage 3 and 4 units have briefs: the pilot context file, 4 more context files and 11 quick SOPs', () => {
  assert.equal(UNITS.filter((d) => d.startsWith('context-')).length, 5, UNITS.join(', '));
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

test('piecesShortOfBriefs lists each piece of 500 bytes or more with fewer than 2 briefs naming it (a brief names one or two pieces)', () => {
  const big = (word) => `${word} `.repeat(120).trim();
  const text = `# T\n\n## Alpha\n\n${big('alpha')}\n\n## Beta\n\n${big('beta')}\n\n## Tiny\n\nsmall\n`;
  const briefs = [{ id: 't01', piece: 'alpha' }, { id: 't02', piece: ['alpha', 'beta'] }, { id: 't03', piece: 'tiny' }, { id: 't04' }];
  assert.deepEqual(piecesShortOfBriefs(text, briefs).map((p) => [p.id, p.briefs]), [['beta', 1]]);
  assert.deepEqual(piecesShortOfBriefs(text, [...briefs, { id: 't05', piece: 'beta' }]), []);
  assert.deepEqual(piecesShortOfBriefs(text, briefs, { min: 3 }).map((p) => p.id), ['alpha', 'beta']);
  assert.throws(() => piecesShortOfBriefs(text, [{ id: 't01', piece: 'gamma' }]), /t01 names piece "gamma".*pieces: alpha, beta, tiny/);
});

// Trim runs (cap unit-stage --drop-piece) score the tasks that name the piece, so each of the three context units that
// have a trim run needs at least 2 briefs per piece of 500 bytes or more (Fable, 2026-12-07; shortcut: the pilot unit's
// signed briefs name sections, not piece ids, so it is not checked here; add `piece` to them before its trim run).
// `k-specialist-rules` is one piece, so the same check also holds for it.
const TRIM_UNITS = ['context-k-core-rules', 'context-k-direct-work', 'context-k-orchestrator-routing-rules', 'context-k-specialist-rules'];

test('every piece of 500 bytes or more of the 3 trim units and k-specialist-rules has at least 2 briefs naming its id (cap units --sections)', () => {
  const repo = path.join(UNIT_BASELINES_DIR, '..', '..', '..');
  for (const dir of TRIM_UNITS) {
    const name = idOf(dir).split(':')[1];
    const short = piecesShortOfBriefs(unitManifest({ repo, kind: 'context', name }).text, load(dir).briefs);
    assert.deepEqual(short.map((p) => `${p.id} (${p.briefs})`), [], `${dir}: pieces with fewer than 2 briefs`);
  }
});

test('batch 1 of each unit spans at least two sections, so it does not test one rule eight times', () => {
  for (const dir of UNITS) {
    const sections = new Set(load(dir).briefs.filter((x) => x.batch === 'b1').map((x) => x.section));
    assert.ok(sections.size >= 2, `${dir}: batch 1 covers ${[...sections].join(', ')}`);
  }
});
