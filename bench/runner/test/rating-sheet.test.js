// SPDX-License-Identifier: Apache-2.0
'use strict';

// Fable's review of the rating sheet (2026-11-30): the work log named the arm (Tool Load exists only in konductor), a
// criterion asked for files the sheet did not show, two anchors named an answer key or request the rater cannot see, no
// "cannot tell" choice, and no size or time per item. No model call, no run on disk.

const test = require('node:test');
const assert = require('node:assert/strict');
const { armMarkers } = require('../../judge/markers.js');
const { armTooling } = require('../../judge/toolcalls.js');
const P = require('../../judge/pack/index.js');
const { dropWorkLog, sheetCriteria, sheetMarkdown, itemStats, VERDICT_CHOICES } = require('../../ops/rating-sheet/sheet.js');
const { scoreSheet } = require('../../ops/rating-sheet/score.js');

const pack = P.loadPack('quality');
const LOG = '## Work log: tool calls the agent made (2)\nThis log shows how the work was done.\n- Tool Load: {"id":"tool::::"} (completed)\n- execute_bash: command=npm test (completed)';
const BUNDLE = `## Final assistant text\nDone.\n\n## Files created or changed (1)\n### src/a.js (created)\nconst a = 1;\n\n${LOG}`;

test('the cue check rejects a work-log call of a konductor-only tool, and keeps an ordinary one', () => {
  assert.ok(armMarkers(LOG).some((m) => /Tool Load/.test(m)), 'Tool Load must be a cue');
  for (const t of ['get_skill_placeholder', 'job_cancel', 'load_resource']) assert.ok(armMarkers(`- ${t}: x (completed)`).length, t);
  assert.deepEqual(armMarkers('- execute_bash: command=ls (completed)\n- fs_write: path=a.js (completed)'), []);
});

test('the judge bundle leaves konductor-only tool calls out of the work log', () => {
  for (const tool of ['Tool Load', 'load_resource', 'get_skill_placeholder', 'job_cancel']) assert.equal(armTooling({ tool, input: {} }), true, tool);
  assert.equal(armTooling({ tool: 'execute_bash', input: { command: 'npm test' } }), false);
});

test('the sheet drops the work log, and refuses a bundle where it is not the last section', () => {
  const out = dropWorkLog(BUNDLE);
  assert.doesNotMatch(out, /Work log|Tool Load/);
  assert.match(out, /const a = 1;/);
  assert.equal(dropWorkLog('## Final assistant text\nDone.'), '## Final assistant text\nDone.');
  // A section after the log (the bundle's "Files deleted") stays; a heading inside an indented tool result does not end the log.
  const after = dropWorkLog(`${LOG}\n    ## heading inside a result\n\n## Files deleted\n- src/old.js`);
  assert.doesNotMatch(after, /Tool Load|heading inside/);
  assert.match(after, /## Files deleted\n- src\/old\.js/);
  assert.throws(() => sheetMarkdown({ pack, items: [{ itemId: 'item-01', taskPrompt: 'x', bundle: BUNDLE, changes: '', criteria: [] }] }), /arm cue/);
});

test('a per-run skip list drops a criterion the sheet cannot show the input for', () => {
  assert.deepEqual(sheetCriteria({ judged: ['test-rule-would-fail', 'maint-naming'], disputed: new Set(['test-rule-would-fail', 'maint-naming']), all: false, skip: ['test-rule-would-fail'] }), ['maint-naming']);
});

test('req-nfr-coverage and req-traceable point the rater at the task text', () => {
  const c = (id) => JSON.stringify(pack.criteria.find((x) => x.id === id));
  assert.doesNotMatch(c('req-nfr-coverage'), /answer key/);
  assert.match(c('req-nfr-coverage'), /the task text/);
  assert.doesNotMatch(c('req-traceable'), /request statement/);
  assert.match(c('req-traceable'), /the task text/);
});

test('every criterion offers cannot tell, and the agreement leaves it out of the count', () => {
  assert.deepEqual(VERDICT_CHOICES, ['pass', 'partial', 'fail', 'cannot tell']);
  const md = sheetMarkdown({ pack, items: [{ itemId: 'item-01', taskPrompt: 'Fix it.', bundle: 'the fix is in', changes: '', criteria: ['maint-naming'] }] });
  assert.match(md, /pass, partial, fail or cannot tell/);
  const sheet = { items: [{ itemId: 'item-01', labels: { 'maint-naming': { verdict: 'pass' }, 'maint-dead-code': { verdict: 'cannot tell' }, 'mod-isolation': { verdict: null } } }] };
  const records = { 'item-01': [{ judge: 'a', criteria: [{ id: 'maint-naming', status: 'judged', verdict: 'pass' }, { id: 'maint-dead-code', status: 'judged', verdict: 'fail' }, { id: 'mod-isolation', status: 'judged', verdict: 'fail' }] }] };
  const s = scoreSheet({ sheet, records });
  assert.deepEqual([s.rated, s.cannotTell, s.blank], [1, 1, 1]);
  assert.deepEqual([s.judges.a.n, s.judges.a.agreement], [1, 1]);
});

test('the header gives each item its size and a time estimate', () => {
  const items = [{ itemId: 'item-01', taskPrompt: 'x', bundle: 'y'.repeat(20000), changes: 'z'.repeat(2000), criteria: ['maint-naming', 'mod-isolation'] }];
  const [st] = itemStats(items);
  assert.equal(st.ratings, 2);
  assert.ok(st.chars > 22000);
  assert.equal(st.minutes, Math.ceil(st.chars / 2000) + 2 * 2);
  assert.match(sheetMarkdown({ pack, items }), /\| item-01 \| \d+ \| 2 \| \d+ \|/);
});
