// SPDX-License-Identifier: Apache-2.0
'use strict';

// The quality-pack fixes of DEBT D-329, D-330 and D-331 (reports/judge-disagreement-2026-11-30.md, F1 to F8): the artifact
// type from the task's phase, criteria that are n/a when their input is missing, the quote and count rules, the optional
// reason, the kept old revision, the free re-score of stored verdicts and the rating sheet. No model call, no run on disk.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const P = require('../../judge/pack/index.js');
const { loadTasks } = require('../lib/tasks.js');
const { rescoreRecord, dimensionTable } = require('../../judge/pack/rescore.js');
const { sheetMarkdown, sheetCriteria } = require('../../ops/rating-sheet/sheet.js');

const BENCH = path.join(__dirname, '..', '..');
const pack = P.loadPack('quality');
const OLD_REV = '0dc896b670c7';
const old = P.loadPackRevision('quality', OLD_REV);
const byId = (id) => pack.criteria.find((c) => c.id === id);
const file = (rel, text, orig = null) => ({ rel, created: orig === null, binary: false, text, orig });
const status = (app) => Object.fromEntries(app.criteria.map((c) => [c.criterion.id, c]));
const DESIGN = { id: 'x-design', class: 'design', prompt: 'Write the design to docs/design.md.' };
const DOC_NO_DIAGRAM = '# Holds\n\nThe Hold API stores a hold.\n';
const DOC_DIAGRAM = `${DOC_NO_DIAGRAM}\n\`\`\`mermaid\nsequenceDiagram\n  Member->>HoldAPI: POST /holds\n\`\`\`\n`;

// ---- F1 (D-329): the artifact type comes from the task's phase ----

test('F1: a design-class task declares what its phase asks for; a task with no mapped phase keeps design', () => {
  const d = (phase) => P.declaredArtifacts(pack, { ...DESIGN, phase });
  assert.deepEqual(d('design-review'), ['design-review']);
  assert.deepEqual(d('requirements'), ['requirements']);
  assert.deepEqual(d('planning'), ['plan']);
  assert.deepEqual(d('decisions'), ['decision']);
  assert.deepEqual(d('architecture'), ['design']);
  assert.deepEqual(d(undefined), ['design']);
  // The phase map is for design-class tasks only: the threat-model review keeps review and threat-model.
  assert.deepEqual(P.declaredArtifacts(pack, { id: 'x', class: 'review', phase: 'design-review', prompt: 'Write a threat model.' }), ['review', 'threat-model']);
});

test('F1: t2-dr-rate-limits is a design review and t6-req-data-export a requirements document', () => {
  const tasks = loadTasks(BENCH, { extraDirs: ['t2', 't6'].map((t) => path.join(BENCH, 'scenarios', t)) });
  assert.deepEqual(P.declaredArtifacts(pack, tasks.get('t2-dr-rate-limits')), ['design-review']);
  assert.deepEqual(P.declaredArtifacts(pack, tasks.get('t6-req-data-export')), ['requirements']);
  const req = status(P.applicability(pack, tasks.get('t6-req-data-export'), [file('docs/requirements.md', '# Export\n\nR1. The owner shall request an export.\n')]));
  assert.equal(req['req-testable'].status, 'judged');
  assert.equal(req['des-problem-first'].status, 'na');
});

test('F1: every phase in the map names an artifact type of the pack', () => {
  for (const [phase, list] of Object.entries(pack.designPhaseArtifacts)) for (const t of list) assert.ok(t in pack.artifactTypes, `${phase}: ${t}`);
  const bad = JSON.parse(JSON.stringify(pack));
  bad.designPhaseArtifacts.requirements = ['nope'];
  assert.match(P.validatePack(bad).join(' | '), /designPhaseArtifacts\.requirements: "nope"/);
});

// ---- F2 to F4 (D-330): n/a when the input is missing ----

test('F2: an answer-key criterion is n/a when the task has no answer key, judged when it has one or when unknown', () => {
  const files = [file('docs/design.md', DOC_DIAGRAM)];
  const none = status(P.applicability(pack, DESIGN, files, { answerKey: null }));
  assert.equal(none['des-conflicts-surfaced'].status, 'na');
  assert.match(none['des-conflicts-surfaced'].reason, /no answer key/);
  assert.equal(none['des-nfr-addressed'].status, 'na');
  assert.equal(none['des-problem-first'].status, 'judged');
  assert.equal(status(P.applicability(pack, DESIGN, files, { answerKey: '# key' }))['des-conflicts-surfaced'].status, 'judged');
  assert.equal(status(P.applicability(pack, DESIGN, files))['des-conflicts-surfaced'].status, 'judged');
  for (const id of ['des-conflicts-surfaced', 'des-nfr-addressed', 'req-conflicts-and-gaps', 'plan-dependencies-order', 'plan-coverage', 'prod-cost-estimate']) assert.equal(byId(id).needsAnswerKey, true, id);
});

test('F3: diagram fit and labels are n/a without a diagram block; a missing diagram fails once, in diagram-present', () => {
  const without = status(P.applicability(pack, DESIGN, [file('docs/design.md', DOC_NO_DIAGRAM)], { answerKey: '# key' }));
  assert.equal(without['des-diagram-present'].status, 'judged');
  assert.equal(without['des-diagram-fit'].status, 'na');
  assert.match(without['des-diagram-fit'].reason, /no diagram/);
  assert.equal(without['des-diagram-labels'].status, 'na');
  const withIt = status(P.applicability(pack, DESIGN, [file('docs/design.md', DOC_DIAGRAM)], { answerKey: '# key' }));
  assert.equal(withIt['des-diagram-fit'].status, 'judged');
  assert.equal(withIt['des-diagram-labels'].status, 'judged');
  for (const id of ['des-diagram-fit', 'des-diagram-labels']) assert.doesNotMatch(JSON.stringify(byId(id).levels) + byId(id).question, /no diagram/i, id);
});

test('F3: a text block of boxes and arrows and a plantuml or dot block count as diagrams; a code block does not', () => {
  assert.equal(P.hasDiagram('```\n[API] --> [Queue]\n[Queue] --> [Worker]\n```'), true);
  assert.equal(P.hasDiagram('```plantuml\n@startuml\nA -> B\n@enduml\n```'), true);
  assert.equal(P.hasDiagram('```dot\ndigraph { a -> b }\n```'), true);
  assert.equal(P.hasDiagram('```js\nconst a = b;\n```'), false);
  assert.equal(P.hasDiagram('No block. A -> B in prose.'), false);
});

test('F4: scn-traced applies to design, requirements and plan only, so unit tests of a fix are not asked for end-to-end scenarios', () => {
  assert.deepEqual(byId('scn-traced').appliesTo, ['design', 'requirements', 'plan']);
  const app = status(P.applicability(pack, { id: 'x', class: 'hard', prompt: 'Fix it and add tests.' }, [file('src/a.js', Array.from({ length: 12 }, (_, i) => `const v${i} = ${i};`).join('\n')), file('test/a.test.js', "test('a', () => {});")]));
  assert.equal(app['scn-traced'].status, 'na');
  assert.match(byId('scn-traced').levels.pass, /requirement id or rule/);
});

// ---- F5 to F7 (D-331): quote and count rules ----

test('F5: quotes that can show the verdict', () => {
  for (const id of ['mod-single-responsibility', 'maint-size-nesting', 'cq-no-repetition']) assert.equal(byId(id).evidence.minQuotes, 2, id);
  assert.match(byId('mod-single-responsibility').evidence.quote, /body line that does its second job/);
  assert.match(byId('maint-size-nesting').evidence.quote, /most deeply nested line/);
  assert.match(byId('cq-no-repetition').evidence.quote, /^At every level: the two sentences that come closest/);
  assert.match(byId('test-names').evidence.quote, /^At every level: the least informative test name/);
  assert.match(byId('cq-lead-with-point').evidence.quote, /never the title itself/);
  for (const lv of ['partial', 'pass']) assert.match(byId('cq-no-repetition').levels[lv], /summary block the task asks for/);
});

test('F6 and F7: the judge rules count before choosing a level and keep the evidence field to copied text', () => {
  const prompt = P.packPrompt({ task: { prompt: 'Do it.' }, answerKey: null, bundleText: 'x', changesText: '', criteria: [byId('maint-naming')] });
  assert.match(prompt, /count the instances first\. One instance never meets a '2 or more' anchor/);
  assert.match(prompt, /no words of your own before or after it/);
  assert.match(prompt, /Write "\(nothing in the output\)" only for a fail/);
  // Both separator spellings split the same way, so the criteria keep ' @@ ' and their stored verdicts stay comparable.
  assert.deepEqual(P.QUOTE_SEPARATOR.trim(), '@@');
});

test('the judge rules are pinned in the pack, so a change to them is a new pack revision', () => {
  const sha = require('node:crypto').createHash('sha256').update(P.RULES).digest('hex').slice(0, 16);
  assert.equal(pack.judgeRulesSha256, sha, 'RULES in judge/pack/ask.js changed: set judgeRulesSha256 and add a revision entry');
});

// ---- F8: the reason, off by default ----

test('F8: the reason is asked only with askReason, and scoreReply keeps it when asked', () => {
  const args = { task: { prompt: 'Do it.' }, answerKey: null, bundleText: 'const total = 1;', changesText: '', criteria: [byId('maint-naming')] };
  assert.doesNotMatch(P.packPrompt(args), /"reason"/);
  assert.match(P.packPrompt({ ...args, askReason: true }), /"reason":"<under 40 words/);
  const reply = [{ id: 'maint-naming', verdict: 'pass', evidence: 'const total = 1;', reason: 'one name, it says what it holds' }];
  assert.equal(P.scoreReply(reply, [byId('maint-naming')], args.bundleText)[0].reason, undefined);
  assert.equal(P.scoreReply(reply, [byId('maint-naming')], args.bundleText, null, { askReason: true })[0].reason, 'one name, it says what it holds');
  assert.equal(P.checkReason([{ id: 'a', reason: 'x' }]).ok, true);
  assert.equal(P.checkReason([{ id: 'a' }]).ok, false);
});

// ---- the old revision is kept ----

test('the old revision is kept, hashes to its name and is listed with what changed', () => {
  assert.equal(old.revision, OLD_REV);
  assert.notEqual(pack.revision, OLD_REV);
  const log = P.packRevisions('quality');
  assert.equal(log[0].revision, OLD_REV);
  assert.equal(log.at(-1).revision, pack.revision, 'a pack change adds an entry to criteria/revisions/quality-revisions.json');
  assert.match(log.find((x) => x.revision === '92bb30cda39a').changes, /D-329/);
  for (const e of log.slice(0, -1)) assert.equal(P.loadPackRevision('quality', e.revision).revision, e.revision);
  assert.match(P.revisionLabel('quality', OLD_REV), /^0dc896b670c7 \(2026-11-30/);
  assert.throws(() => P.loadPackRevision('quality', 'ffffffffffff'), /no kept revision/);
});

// ---- the free re-score ----

const rec = (criteria) => ({ judge: 'j', packRevision: OLD_REV, criteria });
const v = (id, verdict, st = 'judged') => ({ id, dimension: old.criteria.find((c) => c.id === id).dimension, status: st, verdict, verdictRaw: verdict, evidence: 'q' });

test('rescore: n/a drops a verdict, an unchanged anchor keeps it, a changed anchor or a new criterion needs a call', () => {
  const app = { criteria: [
    { criterion: byId('maint-naming'), status: 'judged' },
    { criterion: byId('maint-size-nesting'), status: 'judged' },
    { criterion: byId('des-diagram-fit'), status: 'na', reason: 'no diagram' },
    { criterion: byId('req-testable'), status: 'judged' },
  ] };
  const out = rescoreRecord({ oldPack: old, newPack: pack, app, record: rec([v('maint-naming', 'pass'), v('maint-size-nesting', 'fail'), v('des-diagram-fit', 'fail')]) });
  assert.deepEqual(out.kept.map((c) => [c.id, c.verdict]), [['maint-naming', 'pass']]);
  assert.deepEqual(out.dropped, ['des-diagram-fit']);
  assert.deepEqual(out.needsCall.sort(), ['maint-size-nesting', 'req-testable']);
});

test('dimensionTable: median over judges, mean over runs, by arm, with the weight still waiting for a call', () => {
  const runs = [
    { arm: 'vanilla', judges: { a: { modularity: { got: 1, total: 2 } }, b: { modularity: { got: 2, total: 2 } }, c: { modularity: { got: 0, total: 2 } } }, waiting: { modularity: 1 } },
    { arm: 'konductor-adaptive', judges: { a: { modularity: { got: 2, total: 2 } }, b: { modularity: { got: 2, total: 2 } }, c: { modularity: { got: 2, total: 2 } } }, waiting: {} },
  ];
  const t = dimensionTable(runs, ['vanilla', 'konductor-adaptive'], [{ id: 'modularity', label: 'Modularity' }]);
  assert.deepEqual(t[0], { id: 'modularity', label: 'Modularity', cells: { vanilla: { score: 50, n: 1, waitingRuns: 1, spread: 1 }, 'konductor-adaptive': { score: 100, n: 1, waitingRuns: 0, spread: 0 } } });
});

// ---- the rating sheet ----

test('rating sheet: the criteria a person rates, with no judge verdict and no arm in the text', () => {
  const crit = sheetCriteria({ judged: ['maint-naming', 'mod-isolation', 'test-names'], disputed: new Set(['maint-naming']), all: false });
  assert.deepEqual(crit, ['maint-naming']);
  assert.deepEqual(sheetCriteria({ judged: ['dr-gap-specific', 'rev-severity-impact'], disputed: new Set(), all: true }), ['dr-gap-specific', 'rev-severity-impact']);
  const md = sheetMarkdown({ pack, items: [{ itemId: 'item-01', taskPrompt: 'Fix it.', bundle: 'the fix is in', changes: '+x', criteria: ['maint-naming'] }] });
  assert.match(md, /## item-01/);
  assert.match(md, /\| criterion \| your verdict \| quote \| reason \| minutes \|/);
  assert.match(md, /fail: 2 or more identifiers/);
  assert.match(md, /\| maint-naming \| {2}\| {2}\| {2}\| {2}\|/);
  assert.throws(() => sheetMarkdown({ pack, items: [{ itemId: 'item-02', taskPrompt: 'x', bundle: 'Plan: solo', changes: '', criteria: [] }] }), /arm cue/);
});
