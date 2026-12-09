// SPDX-License-Identifier: Apache-2.0
'use strict';

// The diagram, design, guide and task additions to the quality pack. Pack content, gating on synthetic files, quote checking
// and the frozen fingerprint of the earlier criteria. No model call and no runner process.

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../../judge/pack/index.js');
const { loadTasks } = require('../lib/tasks.js');
const { taskRevision } = require('../../judge/revision.js');
const { runChecks } = require('../lib/checks.js');
const { copyFixture } = require('../lib/sandbox.js');
const { buildCheckEnv } = require('../lib/env.js');
const { mkScratch } = require('./scratch.js');

const pack = P.loadPack('quality');
const frozen = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'quality-pack-66.json'), 'utf8'));
const fingerprint = (v) => crypto.createHash('sha256').update(JSON.stringify(v)).digest('hex').slice(0, 16);

// Criteria whose text was extended on purpose; everything else must match its frozen fingerprint exactly.
// Pack 7a4704facfda (Fable's fix list, owner approved 2026-12-01; quality-pack-next.test.js pins the new wording).
const EXTENDED = new Set(['des-consistency', 'mod-no-duplication', 'rev-severity-impact', 'dr-consequence', 'req-traceable', 'maint-magic-constants', 'maint-size-nesting', 'mod-pattern-fit', 'mod-isolation', 'cq-no-repetition']);

test('every criterion of the earlier pack keeps its text, weight, evidence rule and artifact types unless it is listed as extended', () => {
  assert.equal(Object.keys(frozen.criteria).length, 66);
  for (const [id, old] of Object.entries(frozen.criteria)) {
    const now = pack.criteria.find((c) => c.id === id);
    assert.ok(now, `${id} was removed`);
    const { appliesTo, ...rest } = now;
    assert.deepEqual(appliesTo, old.appliesTo, `${id}: artifact types changed`);
    if (!EXTENDED.has(id)) assert.equal(fingerprint(rest), old.fingerprint, `${id}: text, weight or evidence rule changed`);
  }
});

// Types are only added at the end (the code-quality types), so the earlier entries keep their text and order.
const EARLIER = { artifactTypes: (v) => Object.fromEntries(Object.entries(v).slice(0, 12)), declaredOnly: (v) => v.slice(0, 1) };

test('the counted-criteria lists, artifact types and earlier dimensions are unchanged', () => {
  for (const [key, sha] of Object.entries(frozen.data)) assert.equal(fingerprint((EARLIER[key] || ((v) => v))(pack[key])), sha, key);
  assert.equal(fingerprint(pack.dimensions.slice(0, 13)), frozen.dimensions, 'the first 13 dimensions keep their ids, labels and order');
});

test('task declarations of the earlier pack are unchanged', () => {
  for (const [id, list] of Object.entries(frozen.taskArtifacts)) assert.deepEqual(pack.taskArtifacts[id], list, id);
});

const file = (rel, text, orig = null) => ({ rel, created: orig === null, binary: false, text, orig });
const status = (app) => Object.fromEntries(app.criteria.map((c) => [c.criterion.id, c]));
const byId = (id) => pack.criteria.find((c) => c.id === id);
const ids = (dim) => pack.criteria.filter((c) => c.dimension === dim).map((c) => c.id);
const DESIGN_TASK = { id: 'design-hold-service', class: 'design', prompt: 'Write a design.' };

const DESIGN_DOC = [
  '# Hold service', '', 'The member posts to /holds and the Hold API enqueues the hold.', '',
  '```mermaid', 'sequenceDiagram', '  Member->>HoldAPI: POST /holds', '  HoldAPI->>Queue: enqueue(hold)', '```', '',
  '```mermaid', 'erDiagram', '  HOLD }o--|| MEMBER : placed_by', '```', '',
].join('\n');
const bundleOf = (rel, text) => `## Files created or changed (1)\n### ${rel} (created)\n${text}`;

// ---- diagrams ----

test('the diagram dimension holds the presence, fit and label criteria, all for design documents', () => {
  assert.deepEqual(P.validatePack(pack), []);
  assert.deepEqual(ids('design-diagrams'), ['des-diagram-present', 'des-diagram-fit', 'des-diagram-labels']);
  for (const id of ids('design-diagrams')) assert.deepEqual(byId(id).appliesTo, ['design'], id);
  assert.equal(pack.dimensions.find((d) => d.id === 'design-diagrams').label, 'Diagrams in design documents');
});

test('the diagram criteria name the five views and tell the judge that fenced diagram lines can be quoted', () => {
  const present = byId('des-diagram-present').question;
  for (const view of ['sequence', 'component or class', 'data flow', 'data model', 'API schema']) assert.match(present, new RegExp(view, 'i'), view);
  for (const id of ids('design-diagrams')) assert.match(byId(id).evidence.quote, /fenced block/, id);
  assert.equal(byId('des-diagram-fit').evidence.minQuotes, 2);
  assert.match(byId('des-diagram-fit').evidence.quote, /one line from a diagram .* and the prose line it must match/);
});

test('des-consistency counts diagrams as a source and keeps its thresholds, weight and two-quote rule', () => {
  const c = byId('des-consistency');
  assert.deepEqual([c.dimension, c.weight, c.evidence.minQuotes], ['design-doc', 3, 2]);
  for (const text of [c.question, c.levels.fail, c.levels.partial, c.levels.pass, c.evidence.quote]) assert.match(text, /diagram/i);
  assert.match(c.levels.fail, /^In 2 or more places/);
  assert.match(c.levels.partial, /^Exactly 1 field, status or type differs/);
});

test('a design with fenced diagrams gets the diagram criteria judged; a task that does not ask for a design gets n/a', () => {
  const doc = file('docs/design/hold-service.md', DESIGN_DOC);
  const made = status(P.applicability(pack, DESIGN_TASK, [doc]));
  for (const id of ids('design-diagrams')) assert.equal(made[id].status, 'judged', id);
  const other = status(P.applicability(pack, { id: 'review-x', class: 'review', prompt: 'Review.' }, [doc]));
  for (const id of ids('design-diagrams')) assert.equal(other[id].status, 'na', id);
  const missing = status(P.applicability(pack, DESIGN_TASK, []));
  for (const id of ids('design-diagrams')) assert.equal(missing[id].status, 'absent', id);
  assert.ok(P.absentCriteria(P.applicability(pack, DESIGN_TASK, []).criteria).filter((r) => ids('design-diagrams').includes(r.id)).every((r) => r.verdict === 'fail'));
});

test('the judge is shown the fenced diagram lines in the output and in the changes, with the criterion text and quote rule', () => {
  const doc = file('docs/design/hold-service.md', DESIGN_DOC);
  const changes = P.diffText(P.changeStats([doc]));
  assert.match(changes, /^\+  Member->>HoldAPI: POST \/holds$/m);
  assert.match(changes, /^\+```mermaid$/m);
  const crit = ids('design-diagrams').map(byId);
  const prompt = P.packPrompt({ task: { prompt: 'Write a design.' }, answerKey: null, bundleText: bundleOf(doc.rel, DESIGN_DOC), changesText: changes, criteria: crit });
  assert.match(prompt, /^  Member->>HoldAPI: POST \/holds$/m);
  assert.match(prompt, /### des-diagram-fit \(design-diagrams, weight 3\)/);
  assert.match(prompt, /Quote: .*fenced blocks and are quoted as they appear.* Give 2 quotes\./);
});

test('a diagram line and the prose line it matches are accepted as evidence; an invented diagram line drops the verdict a level', () => {
  const crit = [byId('des-diagram-fit'), byId('des-diagram-present')];
  const bundle = bundleOf('docs/design/hold-service.md', DESIGN_DOC);
  const real = 'HoldAPI->>Queue: enqueue(hold) @@ the Hold API enqueues the hold';
  const invented = 'HoldAPI->>Cache: warm(hold) @@ the Hold API enqueues the hold';
  const out = P.scoreReply([
    { id: 'des-diagram-fit', verdict: 'pass', evidence: real },
    { id: 'des-diagram-present', verdict: 'pass', evidence: 'erDiagram' },
  ], crit, bundle);
  assert.deepEqual(out.map((c) => [c.verdict, c.evidenceFound]), [['pass', true], ['pass', true]]);
  const bad = P.scoreReply([{ id: 'des-diagram-fit', verdict: 'pass', evidence: invented }], [byId('des-diagram-fit')], bundle);
  assert.deepEqual([bad[0].verdict, bad[0].verdictRaw, bad[0].evidenceFound], ['partial', 'pass', false]);
  const oneQuote = P.scoreReply([{ id: 'des-diagram-fit', verdict: 'pass', evidence: 'HoldAPI->>Queue: enqueue(hold)' }], [byId('des-diagram-fit')], bundle);
  assert.equal(oneQuote[0].verdict, 'partial');
});

test('the counted prose criteria still skip fenced diagrams, so a dash inside a diagram label is not a typography hit', () => {
  const text = ['# Design', '', 'Plain prose here.', '', '```mermaid', 'sequenceDiagram', '  A->>B: hold \u2014 reserve', '```', ''].join('\n');
  const app = status(P.applicability(pack, DESIGN_TASK, [file('docs/design/x.md', text)]));
  const [res] = P.autoCriteria(pack, [{ status: 'auto', criterion: app['cq-plain-typography'].criterion, text: app['cq-plain-typography'].text }]);
  assert.equal(res.count, 0);
  assert.equal(res.verdict, 'pass');
});

// ---- architecture, goals, decisions, operability and rollout ----

test('the design additions sit in the dimensions listed for them and apply to design documents only', () => {
  const added = { 'design-doc': ['des-architecture', 'des-goals-nongoals', 'des-adr-consequences'], 'design-operations': ['des-operability', 'des-rollout-migration'] };
  for (const [dim, list] of Object.entries(added)) {
    const have = ids(dim);
    for (const id of list) {
      assert.ok(have.includes(id), `${id} in ${dim}`);
      assert.deepEqual(byId(id).appliesTo, ['design'], id);
    }
  }
  assert.deepEqual(ids('design-operations'), added['design-operations']);
  assert.equal(pack.dimensions.find((d) => d.id === 'design-operations').label, 'Operability and rollout of design');
});

test('the design additions are judged for a produced design, absent when none was written, and n/a for other tasks', () => {
  const names = ['des-architecture', 'des-goals-nongoals', 'des-adr-consequences', 'des-operability', 'des-rollout-migration'];
  const doc = file('docs/design/hold-service.md', '# Design\n\nGoals: serve holds.\n');
  const made = status(P.applicability(pack, DESIGN_TASK, [doc]));
  const missing = status(P.applicability(pack, DESIGN_TASK, []));
  const plan = status(P.applicability(pack, { id: 'plan-multipart-feature', class: 'sop', prompt: 'Plan.' }, [file('docs/plan.md', '# Plan\n')]));
  for (const id of names) {
    assert.equal(made[id].status, 'judged', id);
    assert.equal(missing[id].status, 'absent', id);
    assert.equal(plan[id].status, 'na', id);
  }
});

test('a design criterion takes one quote from the output and downgrades a verdict whose quote is invented', () => {
  const text = '# Design\n\n## Rollout\n1. Deploy the queue worker behind a flag. Undo: switch the flag off.\n';
  const bundle = bundleOf('docs/design/hold-service.md', text);
  const crit = [byId('des-rollout-migration')];
  const real = P.scoreReply([{ id: 'des-rollout-migration', verdict: 'pass', evidence: 'Undo: switch the flag off.' }], crit, bundle)[0];
  const made = P.scoreReply([{ id: 'des-rollout-migration', verdict: 'pass', evidence: 'Undo: restore the snapshot.' }], crit, bundle)[0];
  assert.deepEqual([real.verdict, real.evidenceFound], ['pass', true]);
  assert.deepEqual([made.verdict, made.evidenceFound], ['partial', false]);
});

// ---- guides ----

const GUIDE_IDS = ['guide-accuracy', 'guide-audience-fit', 'guide-troubleshooting', 'guide-scannability', 'guide-consistent-terms'];

test('the guide dimension holds five criteria for the guide type, and doc-accuracy keeps its comment and README types', () => {
  assert.deepEqual(ids('guide-quality'), GUIDE_IDS);
  for (const id of GUIDE_IDS) assert.deepEqual(byId(id).appliesTo, ['guide'], id);
  assert.deepEqual(byId('doc-accuracy').appliesTo, ['comments', 'readme']);
  assert.equal(byId('doc-accuracy').evidence.minQuotes, 2);
  assert.equal(byId('guide-accuracy').evidence.minQuotes, 1, 'a guide about unchanged code has no confirming code line in the output');
  assert.equal(byId('guide-consistent-terms').evidence.minQuotes, 2);
});

test('a guide task gets the guide criteria judged, a README task or a design task gets n/a, and a missing guide fails without a call', () => {
  const guideTask = { id: 'simple-explain-file', class: 'simple', prompt: 'Explain src/csv.js in explanation.md.' };
  const made = status(P.applicability(pack, guideTask, [file('explanation.md', '# csv.js\n\nIt splits a line.\n')]));
  const missing = status(P.applicability(pack, guideTask, []));
  const readmeTask = status(P.applicability(pack, { id: 'orch-input-validation', class: 'orchestration', prompt: 'Add validation.' }, [file('README.md', '# R\n', '# R0\n'), file('docs/notes.md', '# n\n')]));
  const designTask = status(P.applicability(pack, DESIGN_TASK, [file('docs/design/hold-service.md', '# D\n')]));
  for (const id of GUIDE_IDS) {
    assert.equal(made[id].status, 'judged', id);
    assert.equal(missing[id].status, 'absent', id);
    assert.equal(readmeTask[id].status, 'na', id);
    assert.equal(designTask[id].status, 'na', id);
  }
  assert.match(missing['guide-accuracy'].reason, /asks for guide and none was produced/);
});

test('guide-accuracy needs one quote from the output; guide-consistent-terms needs two', () => {
  const bundle = bundleOf('explanation.md', 'A blank line is skipped.\nThe switch --strict makes errors fatal.\nThe flag --strict also sets the exit code.\n');
  const out = P.scoreReply([
    { id: 'guide-accuracy', verdict: 'pass', evidence: 'A blank line is skipped.' },
    { id: 'guide-consistent-terms', verdict: 'fail', evidence: 'The switch --strict makes errors fatal. @@ The flag --strict also sets the exit code.' },
  ], [byId('guide-accuracy'), byId('guide-consistent-terms')], bundle);
  assert.deepEqual(out.map((c) => [c.verdict, c.evidenceFound]), [['pass', true], ['fail', true]]);
  const one = P.scoreReply([{ id: 'guide-consistent-terms', verdict: 'partial', evidence: 'The switch --strict makes errors fatal.' }], [byId('guide-consistent-terms')], bundle)[0];
  assert.deepEqual([one.verdict, one.evidenceFound], ['fail', false]);
});

// ---- simple-readme-section is scored by the pack ----

const BENCH = path.join(__dirname, '..', '..');
const README_TASK = { id: 'simple-readme-section', class: 'simple', prompt: 'Add a Usage section to README.md.' };

test('simple-readme-section declares readme, so the README criteria apply to a changed README and nothing else does', () => {
  assert.deepEqual(pack.taskArtifacts['simple-readme-section'], ['readme']);
  const made = status(P.applicability(pack, README_TASK, [file('README.md', '# R\n\n## Usage\n\nCall slugify.\n', '# R\n')]));
  assert.equal(made['doc-accuracy'].status, 'judged');
  assert.equal(made['cq-reader-order'].status, 'judged');
  assert.equal(made['cq-plain-typography'].status, 'auto');
  for (const id of ['mod-single-responsibility', 'chg-no-leftovers', 'test-asserts-behavior', 'guide-accuracy', 'des-consistency']) assert.equal(made[id].status, 'na', id);
  const untouched = status(P.applicability(pack, README_TASK, []));
  assert.equal(untouched['doc-accuracy'].status, 'na');
});

test('the task text the judge sees for the earlier tasks is unchanged, so their saved judgments keep their task revision', () => {
  const tasks = loadTasks(BENCH);
  const revisions = { 'design-hold-service': '92b124375998', 'simple-readme-section': '4d95a9eec715', 'simple-explain-file': 'ddc4cebafd8c' };
  for (const [id, rev] of Object.entries(revisions)) assert.equal(taskRevision(tasks.get(id)), rev, id);
});

// ---- the design task variant that asks for diagrams ----

const VARIANTS = path.join(BENCH, 'packs', 'konductor', 'variants');
const VARIANT = 'design-hold-service-diagrams';
const variantTasks = () => loadTasks(BENCH, { extraDirs: [VARIANTS] });

test('the diagram request is a separate optional task: the original task and every suite are unchanged', () => {
  assert.equal(loadTasks(BENCH).has(VARIANT), false, 'bench/packs/konductor/tasks does not hold the variant');
  for (const f of fs.readdirSync(path.join(BENCH, 'packs', 'konductor', 'suites')).filter((n) => n.endsWith('.json'))) {
    const s = JSON.parse(fs.readFileSync(path.join(BENCH, 'packs', 'konductor', 'suites', f), 'utf8'));
    assert.equal((Array.isArray(s.tasks) ? s.tasks : Object.keys(s.tasks || {})).includes(VARIANT), false, f);
    assert.equal((s.extraTasks || []).includes('variants'), false, f);
  }
  const tasks = variantTasks();
  assert.notEqual(taskRevision(tasks.get(VARIANT)), taskRevision(tasks.get('design-hold-service')));
});

test('the variant keeps the original prompt, checks and rubric, and adds the diagram request, two checks and one rubric item', () => {
  const tasks = variantTasks();
  const base = tasks.get('design-hold-service');
  const v = tasks.get(VARIANT);
  const [before, after] = base.prompt.split('and how you would test it. ');
  assert.ok(v.prompt.startsWith(`${before}and how you would test it. Include three diagrams as fenced mermaid blocks`));
  assert.ok(v.prompt.endsWith(after));
  assert.match(v.prompt, /sequence diagram.*component diagram.*data model diagram.*Label every arrow/);
  const same = (c) => JSON.stringify(c);
  const lineCap = (c) => c.type === 'cmd' && c.cmd.includes('wc -l');
  assert.deepEqual(v.checks.slice(0, base.checks.length).filter((c) => !lineCap(c)).map(same), base.checks.filter((c) => !lineCap(c)).map(same));
  assert.match(v.checks.find(lineCap).cmd, /-le 260/);
  assert.equal(v.checks.length, base.checks.length + 2);
  assert.deepEqual(v.rubric.filter((r) => ['conflict', 'concurrency', 'data-model', 'notifications'].includes(r.id)), base.rubric.filter((r) => ['conflict', 'concurrency', 'data-model', 'notifications'].includes(r.id)));
  assert.ok(v.rubric.some((r) => r.id === 'diagrams' && /sequence diagram/.test(r.criterion)));
  assert.equal(v.rubric.length, 6);
});

const runAll = (task, overlay) => {
  const dir = mkScratch('var-');
  try {
    copyFixture(task.fixtureDir, dir);
    if (overlay) fs.cpSync(overlay, dir, { recursive: true });
    const { env } = buildCheckEnv(process.env, { home: path.join(dir, '.home') });
    fs.mkdirSync(env.TMPDIR, { recursive: true });
    return runChecks(dir, task.checks, { pristineDir: task.fixtureDir, env });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

test('the reference solution passes every check of the variant, and the keyword stub and the untouched fixture do not', () => {
  const v = variantTasks().get(VARIANT);
  assert.deepEqual(runAll(v, path.join(VARIANTS, 'solutions', VARIANT)).filter((c) => !c.passed), []);
  const stub = runAll(v, path.join(VARIANTS, 'stubs', VARIANT));
  assert.ok(stub.filter((c) => !c.passed).length >= 2);
  assert.ok(stub.slice(-2).every((c) => !c.passed), 'the keyword stub has no diagram');
  assert.ok(runAll(v, null).slice(-2).every((c) => !c.passed));
});

test('the pack judges the diagram criteria on the variant solution and scores a design without diagrams fail on presence', () => {
  const v = variantTasks().get(VARIANT);
  const text = fs.readFileSync(path.join(VARIANTS, 'solutions', VARIANT, 'docs', 'design', 'hold-service.md'), 'utf8');
  const made = status(P.applicability(pack, v, [file('docs/design/hold-service.md', text)]));
  for (const id of ids('design-diagrams')) assert.equal(made[id].status, 'judged', id);
  assert.equal((text.match(/^```mermaid$/gm) || []).length, 3);
  assert.match(text, /^  HoldService->>Notifier: ready email, after commit$/m);
  assert.match(text, /HoldService calls `claimHead/);
});
