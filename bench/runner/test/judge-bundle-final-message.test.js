// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-324: the judge bundle shows the agent's last message only, with konductor's protocol lines and talk about its own review
// process taken out the same way for every arm. The cases are real v4 runs (fixtures/d324-final-messages.json): seven adaptive
// runs whose final text still named the arm after D-323, and four vanilla runs that must keep every word.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp, makeBench, makeRun } = require('./helpers.js');
const { buildBundle } = require('../../judge/bundle.js');
const { DEFAULT_REDACTIONS, compileRedactions } = require('../../judge/redact.js');
const { DEFAULTS } = require('../../judge/config.js');
const { armMarkers, assertBlind } = require('../../judge/markers.js');

const CASES = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'd324-final-messages.json'), 'utf8'));

function bundleOf(segments) {
  const root = tmp();
  try {
    const bench = makeBench(path.join(root, 'bench'));
    const runDir = makeRun(path.join(root, 'run'), bench, [{ arm: 'v1.2.0', segments, files: { 'a.txt': 'alpha fixed\n' } }]);
    const dir = path.join(runDir, 'v1.2.0/t1/1');
    const result = JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8'));
    return buildBundle({ runDir: dir, result, fixtureDir: path.join(bench, 'fixtures/fx'), limits: DEFAULTS.limits, redactions: compileRedactions(DEFAULT_REDACTIONS) });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}
const finalPart = (text) => text.split('\n## Files created or changed')[0].replace(/^## Final assistant text\n/, '');
const CUE = /reviewer|re-review|review gate|second review|first review|review round|review ceiling|exemption|UNRESOLVED|Plan holds|k-developer|k-architect|^\s*Plan:\s*(solo|team)/im;

for (const c of CASES.filter((x) => x.arm === 'adaptive')) {
  test(`adaptive ${c.id}: the bundle carries no arm cue and still has the summary`, () => {
    const b = bundleOf(c.segments);
    const shown = finalPart(b.text);
    assert.doesNotMatch(shown, CUE);
    assert.deepEqual(b.meta.armMarkers, []);
    assert.ok(shown.length > 300, 'the summary of the work stays');
    assert.doesNotMatch(shown, /Plan holds|exemption/, 'mid-turn narration is not in the bundle');
  });
}

for (const c of CASES.filter((x) => x.arm === 'vanilla')) {
  test(`vanilla ${c.id}: the last message comes through word for word`, () => {
    const last = c.segments[c.segments.length - 1].trim();
    const b = bundleOf(c.segments);
    assert.equal(finalPart(b.text).trim().replace(/\n{3,}/g, '\n\n'), last.replace(/\n{3,}/g, '\n\n').replace(/[ \t]+\n/g, '\n').trimEnd().replace(/^\s+/, ''));
    assert.deepEqual(b.meta.armMarkers, []);
  });
}

test('an adaptive and a vanilla run of the same work give the same bundle', () => {
  const body = 'I fixed the range check in `src/range.js`.\n\n- An end instant is free.\n- Two tests added.';
  const vanilla = bundleOf([`Now the tests.`, body]);
  const adaptive = bundleOf(['Orchestration: auto (default)\nPlan: solo, because small.\nSkills: none fit', 'The change touches 3 files, so the review exemption does not apply. I am spawning a reviewer.',
    `${body}\n\nA reviewer found one issue and I fixed it. The re-review passed.\n\nReview gate: ran k-developer\nUNRESOLVED (found in the re-review, left as written): the limit is not documented.`]);
  assert.equal(finalPart(adaptive.text).trim(), `${finalPart(vanilla.text).trim()}\n\nthe limit is not documented.`);
});

test('a vanilla message that says "unresolved points" in lower case keeps those sentences', () => {
  const msg = 'It lists 12 unresolved points (U1 to U12), each with an owner.\n\n- **Unresolved items:** thirteen open questions name an owner.\n\nUNRESOLVED: the limit is not documented.';
  const b = bundleOf(['x', msg]);
  assert.match(finalPart(b.text), /12 unresolved points/);
  assert.match(finalPart(b.text), /\*\*Unresolved items:\*\* thirteen/);
  assert.match(finalPart(b.text), /the limit is not documented\./);
  assert.doesNotMatch(finalPart(b.text), /UNRESOLVED/);
});

test('the empty backticks that deleting an agent name leaves go with their sentence', () => {
  const b = bundleOf(['x', 'The tests pass.\n\nA `k-developer` review found two issues. I ran three `k-developer` workers in parallel. The code is in `src/a.js`.']);
  assert.doesNotMatch(finalPart(b.text), /``|review found|workers/);
  assert.match(finalPart(b.text), /The tests pass\.\n\nThe code is in `src\/a\.js`\./);
  assert.deepEqual(b.meta.armMarkers, []);
});

test('a vanilla bullet that happens to say Plan: is kept; only the konductor header form goes', () => {
  const b = bundleOf(['x', 'Done.\n\n- **Plan:** `docs/plan/release-plan.md` ends with one json block.\n\nPlan: solo, because small.']);
  assert.match(b.text, /\*\*Plan:\*\* `docs\/plan\/release-plan\.md`/);
  assert.doesNotMatch(b.text, /Plan: solo/);
});

test('armMarkers flags review-process talk in prose, and assertBlind refuses a bundle that has a cue', () => {
  assert.ok(armMarkers('The reviewer returned PASS.', { prose: true }).length >= 1);
  assert.deepEqual(armMarkers('const reviewer = makeReviewer();'), [], 'code is not prose');
  assert.throws(() => assertBlind([{ armId: 'a', taskId: 't1', replicate: 1, markers: ['review: The reviewer'] }]), /not blind.*a\|t1\|1/s);
  assert.doesNotThrow(() => assertBlind([{ armId: 'a', taskId: 't1', replicate: 1, markers: [] }]));
});
