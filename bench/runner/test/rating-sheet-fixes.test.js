// SPDX-License-Identifier: Apache-2.0
'use strict';

// Fable's blind rating of the sheet (2026-12-01): the ticket, backlog and design files a task points to were not shown, the
// diff stopped with a terse "[diff truncated ...]" line, and every bundle on a fixture with a git folder listed some 25
// deleted dotgit/* files that no agent touched (the sandbox renames dotgit/ to .git). No model call, no run on disk.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../../judge/pack/index.js');
const { mkScratch } = require('./scratch.js');
const { taskInputs, dropFixtureGit, plainDiffCut, sheetMarkdown, itemStats, readSpec } = require('../../ops/rating-sheet/sheet.js');

const pack = P.loadPack('quality');
const RUNS = path.join(__dirname, '..', '..', 'ops', 'rating-sheet', 'runs-2026-11-30.json');
const SC = path.join(__dirname, '..', '..', 'packs', 'konductor', 'scenarios');

test('taskInputs shows every file under the listed paths of the starting folder, sorted, and refuses a missing path', () => {
  const d = mkScratch('sheet-inputs-');
  fs.mkdirSync(path.join(d, 'docs', 'tickets'), { recursive: true });
  fs.writeFileSync(path.join(d, 'docs', 'tickets', 'B.md'), 'second\n');
  fs.writeFileSync(path.join(d, 'docs', 'tickets', 'A.md'), 'first\n');
  fs.writeFileSync(path.join(d, 'docs', 'team.md'), 'who\n');
  fs.writeFileSync(path.join(d, 'README.md'), 'not listed\n');
  const t = taskInputs(d, ['docs/tickets', 'docs/team.md']);
  assert.equal(t, '### docs/team.md\nwho\n\n### docs/tickets/A.md\nfirst\n\n### docs/tickets/B.md\nsecond\n');
  assert.throws(() => taskInputs(d, ['docs/missing.md']), /docs\/missing\.md is not in the starting folder/);
});

test('the run list names the inputs of the three tasks Fable found short, and each path exists in its fixture', () => {
  const spec = readSpec(RUNS);
  assert.deepEqual(Object.keys(spec.inputs.tasks).sort(), ['t12-mux-parallel-merge', 't12-parallel-backlog', 't4-threat-model-webhooks']);
  for (const [task, { paths }] of Object.entries(spec.inputs.tasks)) {
    const fx = path.join(SC, task.split('-')[0], 'fixtures', task);
    assert.ok(taskInputs(fx, paths).length > 0, task);
  }
});

test('dropFixtureGit removes the dotgit/* deleted list and keeps a real deleted file', () => {
  const b = '## Files created or changed (1)\n### a.js (created)\nx\n\n## Files deleted\n- dotgit/HEAD\n- dotgit/refs/heads/main';
  assert.equal(dropFixtureGit(b), '## Files created or changed (1)\n### a.js (created)\nx');
  const mixed = `${b}\n- src/old.js`;
  assert.equal(dropFixtureGit(mixed), '## Files created or changed (1)\n### a.js (created)\nx\n\n## Files deleted\n- src/old.js');
  assert.equal(dropFixtureGit('## Files deleted\n- src/dotgit/x'), '## Files deleted\n- src/dotgit/x');
});

test('plainDiffCut says where the diff stops and that the files are shown in full below', () => {
  const out = plainDiffCut('+a\n[diff truncated at 12000 chars]');
  assert.doesNotMatch(out, /\[diff truncated/);
  assert.match(out, /The diff stops here: the sheet shows its first 12,000 characters, the same cut the judges saw\. Every created or changed file is shown in full in the output bundle below\./);
  assert.equal(plainDiffCut('+a'), '+a');
});

test('the run pick of an added task reads the time without the task inputs, so adding them keeps the rated runs', () => {
  const { pickMinutes } = require('../../ops/rating-sheet/sheet.js');
  const item = { taskPrompt: 'x', bundle: 'y'.repeat(70000), changes: '', criteria: ['maint-naming'], inputs: 'z'.repeat(30000) };
  assert.equal(pickMinutes(item), pickMinutes({ ...item, inputs: undefined }));
});

test('Fable\'s rule notes (2026-12-01): one line under each listed criterion of each listed item, the rule text unchanged', () => {
  const { ruleNotes } = require('../../ops/rating-sheet/sheet.js');
  const spec = readSpec(RUNS);
  const want = { 'mod-no-duplication': ['item-03', 'item-20'], 'rev-severity-impact': ['item-05', 'item-07'], 'dr-consequence': ['item-05', 'item-07'],
    'req-traceable': ['item-09', 'item-12', 'item-16', 'item-17'], 'req-prioritized': ['item-09', 'item-12', 'item-16', 'item-17'], 'scn-traced': ['item-09', 'item-12', 'item-16', 'item-17'] };
  assert.deepEqual(Object.fromEntries(spec.ruleNotes.notes.map((n) => [n.criterion, n.items])), want);
  const items = [{ itemId: 'item-03', taskPrompt: 'x', bundle: 'y', changes: '', criteria: ['mod-no-duplication', 'maint-naming'] }];
  const notes = ruleNotes(spec.ruleNotes.notes.filter((n) => n.criterion === 'mod-no-duplication').map((n) => ({ ...n, items: ['item-03'] })), items);
  const md = sheetMarkdown({ pack, items, notes });
  const line = 'Rate this rule as written; it is the one the judges used. A copy the task or key accepts, such as a helper each module must own, still fails here. A fix is queued for the next pack.';
  assert.equal(md.split(line).length, 2);
  const crit = md.slice(md.indexOf('**mod-no-duplication**'), md.indexOf('**maint-naming**'));
  assert.ok(crit.includes(line));
  assert.ok(crit.includes(pack.criteria.find((c) => c.id === 'mod-no-duplication').levels.fail), 'the rule text stays as written');
  assert.throws(() => ruleNotes([{ criterion: 'scn-traced', items: ['item-03'], reason: 'r' }], items), /item-03 does not rate scn-traced/);
});

test('the sheet shows the task inputs before the changes, counts them in the time, and cue-checks them', () => {
  const item = { itemId: 'item-01', taskPrompt: 'Do the tickets.', inputs: '### docs/tickets/A.md\nfix the cart\n', bundle: 'done', changes: '', criteria: ['maint-naming'] };
  const md = sheetMarkdown({ pack, items: [item] });
  assert.match(md, /Files the task points to \(from the starting folder, unchanged; not part of the agent's work\):\n\n`+\n### docs\/tickets\/A\.md\nfix the cart/);
  assert.ok(md.indexOf('Files the task points to') < md.indexOf('Changes made by the agent'));
  const [withIn] = itemStats([item]);
  const [without] = itemStats([{ ...item, inputs: undefined }]);
  assert.equal(withIn.chars - without.chars, item.inputs.length);
  assert.throws(() => sheetMarkdown({ pack, items: [{ ...item, inputs: '- Tool Load: {"id":"tool::::"} (completed)' }] }), /arm cue/);
});
