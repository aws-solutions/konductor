// SPDX-License-Identifier: Apache-2.0
'use strict';

// Konductor's protocol header lines (Orchestration, Plan, Plan changed, Skills, Review gate, UNRESOLVED) in an agent's final text
// tell a judge which arm made the work. The bundle removes them from every arm alike and leaves no trace (D-323).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp, makeBench, makeRun } = require('./helpers.js');
const { buildBundle } = require('../../judge/bundle.js');
const { DEFAULT_REDACTIONS, compileRedactions } = require('../../judge/redact.js');
const { DEFAULTS } = require('../../judge/config.js');
const { stripProtocolLines, armMarkers } = require('../../judge/markers.js');

const BODY = 'I fixed the date range in `src/range.js`.\n\n- Midnight end: an end instant is free.\n- Added two tests.';
const HEADER = 'Orchestration: auto (default)\nPlan: solo, because this is a small fix.\nSkills: none fit\n';
const FOOTER = '\n\nReview gate: ran k-developer\nPlan changed: now a team because the work split.\nUNRESOLVED: the retry limit is not documented.';

function bundleOf(finalText) {
  const root = tmp();
  const bench = makeBench(path.join(root, 'bench'));
  const runDir = makeRun(path.join(root, 'run'), bench, [{ arm: 'v1.2.0', finalText, files: { 'a.txt': 'alpha fixed\n' } }]);
  const dir = path.join(runDir, 'v1.2.0/t1/1');
  const result = JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8'));
  const out = buildBundle({ runDir: dir, result, fixtureDir: path.join(bench, 'fixtures/fx'), limits: DEFAULTS.limits, redactions: compileRedactions(DEFAULT_REDACTIONS) });
  fs.rmSync(root, { recursive: true, force: true });
  return out;
}

test('protocol lines are removed from the final text with no stray colon or blank gap', () => {
  const { text } = bundleOf(`${HEADER}${BODY}${FOOTER}`);
  assert.doesNotMatch(text, /Orchestration|Plan:|Plan changed|Skills|Review gate|auto \(default\)|none fit/);
  assert.doesNotMatch(text, /^\s*:/m, 'a deleted word must not leave a line that starts with a colon');
  assert.match(text, /## Final assistant text\nI fixed the date range/);
  assert.match(text, /the retry limit is not documented\.\n\n## Files created or changed/, 'UNRESOLVED loses its label and keeps the finding');
  assert.doesNotMatch(text, /UNRESOLVED/);
});

test('a vanilla and an adaptive final text of the same work give the same bundle', () => {
  const vanilla = bundleOf(`${BODY}\n\nthe retry limit is not documented.`);
  const adaptive = bundleOf(`${HEADER}${BODY}\n\nReview gate: ran k-developer\nUNRESOLVED: the retry limit is not documented.`);
  assert.equal(adaptive.text, vanilla.text);
  assert.deepEqual(armMarkers(adaptive.text), []);
  assert.deepEqual(armMarkers(vanilla.text), []);
});

test('only the final text is stripped; prose and file contents are left alone', () => {
  const { text } = bundleOf('We made a plan: first the fix, then the tests.\nDone.');
  assert.match(text, /We made a plan: first the fix/);
  assert.equal(stripProtocolLines('Plan: solo, because small.\nkeep\n'), 'keep');
  assert.equal(stripProtocolLines('**Plan:** docs/plan.md\n- Skills: y\nkeep'), '**Plan:** docs/plan.md\n- Skills: y\nkeep', 'only konductor\'s own form goes');
});

test('the sentences that explain a Review gate line go with it, up to the next blank line', () => {
  const vanilla = bundleOf(`${BODY}`);
  const adaptive = bundleOf(`${HEADER}${BODY}\n\nReview gate: not-needed\nThe exemption does not hold: I changed 2 files and no reviewer was spawned.\nTests pass.`);
  assert.equal(adaptive.text, vanilla.text);
  assert.deepEqual(adaptive.meta.armMarkers, []);
  assert.equal(stripProtocolLines('Plan: solo\nSkills: none\nBody line one.\nBody line two.'), 'Body line one.\nBody line two.', 'header lines do not take the body');
  assert.equal(stripProtocolLines('Body.\n\nReview gate: ran k-developer\n\nTrailer.'), 'Body.\n\nTrailer.');
});

test('armMarkers flags a protocol line or a stray colon left in a bundle text', () => {
  assert.deepEqual(armMarkers('## Final assistant text\nok\n'), []);
  assert.ok(armMarkers('ok\nReview gate: ran none\n').length >= 1);
  assert.ok(armMarkers('ok\nPlan: solo\n').length >= 1);
  assert.ok(armMarkers('ok\n: auto (default)\n', { prose: true }).length >= 1);
  assert.deepEqual(armMarkers('const a = b\n  : c;\n'), [], 'a ternary branch in code is not a marker');
  assert.ok(armMarkers('the konductor agent').length >= 1);
});

test('buildBundle reports no marker for a clean bundle', () => {
  assert.deepEqual(bundleOf(`${HEADER}${BODY}${FOOTER}`).meta.armMarkers, []);
});
