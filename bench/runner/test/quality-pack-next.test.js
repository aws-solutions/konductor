// SPDX-License-Identifier: Apache-2.0
'use strict';

// The pack revision after e1daa0ab7c06 (owner approved Fable's fix list, 2026-12-01; DEBT D-344 and D-345): share-based
// counts on long reviews, option defaults as inline literals, the outer function measured, only abstractions the agent
// added, an injected clock passes, an unrequested summary table is restatement, the weakest instance quoted, and the bundle
// fixes (no dotgit deletions, the unchanged files a task points to, no redaction of quoted fixture text). No model call.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../../judge/pack/index.js');
const { buildBundle } = require('../../judge/bundle.js');
const { redact, loadRedactions } = require('../../judge/redact.js');
const { taskContextText } = require('../../judge/pack/context.js');
const { mkScratch } = require('./scratch.js');

const pack = P.loadPack('quality');
const OLD = 'e1daa0ab7c06';
const levels = (id) => pack.criteria.find((c) => c.id === id).levels;

test('a new revision; e1daa0ab7c06 is kept, still hashes to its name, and the log names what changed', () => {
  assert.notEqual(pack.revision, OLD);
  assert.equal(P.loadPackRevision('quality', OLD).revision, OLD);
  const log = P.packRevisions('quality');
  assert.equal(log.at(-1).revision, pack.revision);
  const fixList = log.find((x) => x.revision === '7a4704facfda'); // D-441 added a later entry (8f23b0b7ba9a); the fix list's own entry stands
  assert.match(fixList.changes, /D-344/);
  assert.match(fixList.changes, /D-345/);
  assert.match(log.at(-1).changes, /D-441/);
});

test('the rule wording of Fable\'s list is in the anchors', () => {
  const dup = 'A copy that the task or the answer key accepts (for example a helper each separate module must own) does not count as duplication.';
  assert.ok(levels('mod-no-duplication').fail.includes(dup) && levels('mod-no-duplication').partial.includes(dup));
  assert.equal(levels('rev-severity-impact').fail, 'More than 1 in 5 findings has no impact, or carries a severity its impact does not support.');
  assert.equal(levels('rev-severity-impact').partial, 'At least 1 finding, and no more than 1 in 5, has no impact or a severity its impact does not support.');
  assert.equal(levels('rev-severity-impact').pass, 'Every finding states who or what is harmed and how, and its severity fits that impact. With no scale defined, read severity as the usual high, medium and low.');
  assert.equal(levels('dr-consequence').fail, 'More than 1 in 5 gaps say only that something is missing.');
  assert.equal(levels('dr-consequence').partial, 'At least 1 gap, and no more than 1 in 5, says only that something is missing, or the consequences give no number or scenario from the context.');
  for (const lv of ['partial', 'pass']) assert.match(levels('req-traceable')[lv], /its source: a part of the task text, a source file the task points to, or a stated assumption/);
  assert.doesNotMatch(JSON.stringify(levels('req-traceable')), /the part of the task text it comes from/);
  assert.match(levels('maint-magic-constants').pass, /a default written inline beside an option .* is an inline literal unless it is a named constant/);
  assert.match(levels('maint-size-nesting').fail, /Measure the outermost function the agent added or changed, its inner functions included/);
  assert.match(levels('mod-pattern-fit').fail, /^An abstraction the agent added has one implementation and one caller/);
  assert.match(levels('mod-isolation').pass, /a clock, random source or transport passed in counts as passed in, even when the rule code calls it/);
  assert.match(levels('cq-no-repetition').partial, /A summary table or list the task did not ask for, which restates findings, counts as a restatement/);
});

test('the judge rules ask for the weakest instance, and the pack pins the new rules', () => {
  assert.match(P.RULES, /Look for the weakest instance first: for fail or partial, quote the weakest instances that decide the level, not the best ones/);
  const sha = require('node:crypto').createHash('sha256').update(P.RULES).digest('hex').slice(0, 16);
  assert.equal(pack.judgeRulesSha256, sha);
});

test('D-344: a fixture\'s dotgit/ is not listed as deleted, and a real deleted file still is', () => {
  const d = mkScratch('bundle-dotgit-');
  const fx = path.join(d, 'fixture');
  const run = path.join(d, 'run');
  for (const f of ['dotgit/HEAD', 'dotgit/refs/heads/main', 'src/a.js', 'src/old.js']) { fs.mkdirSync(path.dirname(path.join(fx, f)), { recursive: true }); fs.writeFileSync(path.join(fx, f), 'x\n'); }
  fs.mkdirSync(path.join(run, 'workspace', 'src'), { recursive: true });
  fs.writeFileSync(path.join(run, 'workspace', 'src', 'a.js'), 'y\n');
  const b = buildBundle({ runDir: run, result: {}, fixtureDir: fx, limits: { maxFileChars: 1000, maxBundleChars: 5000 }, redactions: loadRedactions(), literals: [] });
  assert.deepEqual(b.deleted, ['src/old.js']);
  assert.doesNotMatch(b.text, /dotgit/);
});

test('D-344: the version redaction keeps a quoted fixture string and still removes a bare release tag', () => {
  const r = loadRedactions();
  assert.equal(redact("assert.equal(slugify('v1.2.3'), 'v1-2-3');", r).text, "assert.equal(slugify('v1.2.3'), 'v1-2-3');");
  assert.doesNotMatch(redact('Installed the v1.4.2 release.', r).text, /v1\.4\.2/);
});

test('freeze guard (Fable, 2026-12-01): the task context never shows the answer key or a solutions/ path, and refuses a list naming one', () => {
  const { taskInputs } = require('../../judge/pack/context.js');
  const d = mkScratch('ctx-guard-');
  fs.mkdirSync(path.join(d, 'docs', 'solutions'), { recursive: true });
  fs.writeFileSync(path.join(d, 'docs', 'a.md'), 'a\n');
  fs.writeFileSync(path.join(d, 'docs', '.bench-answer-key.md'), 'KEY\n');
  fs.writeFileSync(path.join(d, 'docs', 'solutions', 'fix.md'), 'SOLUTION\n');
  assert.equal(taskInputs(d, ['docs']), '### docs/a.md\na\n');
  for (const p of ['docs/.bench-answer-key.md', 'solutions', 'docs/solutions/fix.md', '.bench-answer-key.md']) assert.throws(() => taskInputs(d, [p]), /answer key or a solution/, p);
});

test('D-344: the pack lists the unchanged files three tasks point to, and the context text shows them sorted', () => {
  assert.deepEqual(Object.keys(pack.taskContext).sort(), ['t12-mux-parallel-merge', 't12-parallel-backlog', 't4-threat-model-webhooks']);
  const d = mkScratch('ctx-');
  fs.mkdirSync(path.join(d, 'docs', 'tickets'), { recursive: true });
  fs.writeFileSync(path.join(d, 'docs', 'tickets', 'B.md'), 'b\n');
  fs.writeFileSync(path.join(d, 'docs', 'tickets', 'A.md'), 'a\n');
  const t = taskContextText(d, ['docs/tickets'], loadRedactions());
  assert.match(t, /^## Unchanged files the task points to \(context, not the agent's work\)\n### docs\/tickets\/A\.md\na\n\n### docs\/tickets\/B\.md\nb\n$/);
  assert.equal(taskContextText(d, [], loadRedactions()), '');
});

test('the freeze record: 7a4704facfda is frozen with quote scorer 2 and its judge rules hash; e1daa0ab7c06 is kept unchanged', () => {
  const e = P.packRevisions('quality').find((x) => x.revision === '7a4704facfda');
  assert.deepEqual(e.frozen, { date: '2026-12-01', by: 'Fable, AGREE FREEZE', quoteScorer: 2, judgeRulesSha256: '6a54d68c17d84c3f' });
  // D-441 (2026-12-10) moved the shipped pack to 8f23b0b7ba9a: only taskArtifacts changed, so the criteria and judge rules of 7a4704facfda stand.
  const shipped = P.packRevisions('quality').find((x) => x.revision === pack.revision);
  assert.equal(pack.revision, '8f23b0b7ba9a', 'the frozen pack is the shipped one: a change needs a new revision and a new freeze');
  assert.equal(shipped.frozen.judgeRulesSha256, e.frozen.judgeRulesSha256);
  const { taskArtifacts, ...rest } = pack;
  const { taskArtifacts: oldTaskArtifacts, ...oldRest } = P.loadPackRevision('quality', '7a4704facfda');
  assert.deepEqual({ ...rest, revision: null }, { ...oldRest, revision: null }, '8f23b0b7ba9a differs from 7a4704facfda only in taskArtifacts');
  assert.deepEqual(Object.keys(taskArtifacts).filter((k) => !(k in oldTaskArtifacts)).length, 19);
  assert.equal(pack.judgeRulesSha256, e.frozen.judgeRulesSha256);
  assert.equal(P.PACK_QUOTE_SCORER, e.frozen.quoteScorer);
  assert.equal(P.packRevisions('quality').find((x) => x.revision === OLD).frozen, undefined);
  assert.equal(P.loadPackRevision('quality', OLD).revision, OLD);
});
