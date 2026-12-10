// SPDX-License-Identifier: Apache-2.0
'use strict';

// The quality-strict pack (owner approved 2026-12-02; reports/lenient-judges-2026-12-02.md and Fable's note): the frozen
// quality pack 7a4704facfda with one more judge rule (quote the weakest instance for every verdict, pass included, and say in
// reason why it still meets the verdict), the reason field on, and the pass quote of the 11 criteria judges pass most often on
// cells Fable fails reworded to ask for the weakest instance. No anchor moves. A new pack beside the frozen one, never an edit
// of it. No model call.

const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../../judge/pack/index.js');
const { packPromptOf } = require('../../judge/packrun.js');

const BASE = P.loadPack('quality');
const STRICT = P.loadPack('quality-strict');
const QUOTE_IDS = ['mod-no-duplication', 'maint-magic-constants', 'maint-naming', 'mod-single-responsibility', 'maint-error-handling', 'maint-size-nesting',
  'cq-concrete', 'cq-human-voice', 'test-one-scenario', 'test-names', 'req-assumptions-and-questions'];
const NEW_KEYS = ['id', 'description', 'judgeRules', 'reason'];

test('quality-strict is a new pack beside the frozen quality pack, which stays 7a4704facfda; its log names its base and its freeze', () => {
  // D-441 (2026-12-10) added 19 taskArtifacts entries to quality, 7a4704facfda -> 8f23b0b7ba9a; criteria and rules are the same as 7a4704facfda's, which the strict pack is based on.
  assert.equal(BASE.revision, '8f23b0b7ba9a', 'the frozen pack is not edited');
  assert.equal(STRICT.id, 'quality-strict');
  assert.notEqual(STRICT.revision, BASE.revision);
  const log = P.packRevisions('quality-strict');
  assert.equal(log.length, 1);
  assert.equal(log[0].revision, STRICT.revision);
  assert.equal(log[0].basedOn, 'quality 7a4704facfda');
  // Fable's AGREE FREEZE, 2026-12-02: the asked freeze block became the frozen record.
  assert.deepEqual(log[0].frozen, { date: '2026-12-02', by: 'Fable, AGREE FREEZE', quoteScorer: P.PACK_QUOTE_SCORER, judgeRulesSha256: STRICT.judgeRulesSha256 });
  assert.equal(log[0].freeze, undefined);
  assert.equal(STRICT.revision, 'fa4c239a85a2', 'the frozen strict pack is the shipped one: a change needs a new revision and a new freeze');
});

test('no bar moves: every criterion and every other part is the frozen pack\'s own; only the 11 pass quotes differ', () => {
  assert.deepEqual(STRICT.criteria.map((c) => c.id), BASE.criteria.map((c) => c.id));
  const changed = [];
  STRICT.criteria.forEach((c, i) => {
    const b = BASE.criteria[i];
    assert.deepEqual(c.levels, b.levels, `${c.id}: an anchor moved`);
    const noQuote = (x) => (x.evidence ? { ...x, evidence: { ...x.evidence, quote: '' } } : x);
    assert.deepEqual(noQuote(c), noQuote(b), c.id);
    if (c.evidence?.quote !== b.evidence?.quote) changed.push(c.id);
  });
  assert.deepEqual(changed.sort(), [...QUOTE_IDS].sort());
  const rest = (p) => Object.fromEntries(Object.entries(p).filter(([k]) => !['criteria', 'revision', 'taskArtifacts', ...NEW_KEYS].includes(k)));
  assert.deepEqual(rest(STRICT), rest(BASE));
  // D-441: quality gained 19 taskArtifacts entries; the strict pack, which no study judges with yet, keeps the older list. Every entry it has is quality's own.
  for (const [id, types] of Object.entries(STRICT.taskArtifacts)) assert.deepEqual(BASE.taskArtifacts[id], types, id);
  assert.equal(STRICT.judgeRulesSha256, BASE.judgeRulesSha256, 'the shared rules in ask.js are not changed');
});

test('the new pass quotes ask for the weakest instance and quote no task text', () => {
  const quoted = /(^|[\s(])'(?! @@ ')[^']+'(?=[\s.,;:)]|$)/;
  for (const id of QUOTE_IDS) {
    const q = STRICT.criteria.find((c) => c.id === id).evidence.quote;
    assert.match(q, /weakest|least|most abstract|closest|most jobs|most assertions|most alike|shortest|most generic|worst|longest/, id);
    if (q !== BASE.criteria.find((c) => c.id === id).evidence.quote) {
      const added = q.replace(BASE.criteria.find((c) => c.id === id).evidence.quote, '');
      assert.doesNotMatch(added, quoted, `${id}: a quoted example could hand the judge an answer`);
      assert.doesNotMatch(added, /`/, `${id}: a code example could hand the judge an answer`);
    }
  }
  for (const s of [...STRICT.judgeRules, STRICT.reason]) assert.doesNotMatch(s, /`|spec example/);
});

test('the strict prompt adds the weakest-instance rule and its reason field; the quality prompt is the frozen one', () => {
  const p = {
    task: { prompt: 'Do the task.', fixtureDir: '/nonexistent' },
    input: { promptText: 'the output' },
    app: { stats: [], criteria: BASE.criteria.slice(0, 2).map((criterion) => ({ status: 'judged', criterion })) },
  };
  const base = packPromptOf(p, [], false, BASE);
  assert.equal(base, P.packPrompt({ task: p.task, answerKey: null, bundleText: 'the output', changesText: P.redactedChanges(p.app.stats, []), criteria: p.app.criteria.map((c) => c.criterion) }));
  assert.doesNotMatch(base, /"reason"/);
  for (const r of STRICT.judgeRules) assert.doesNotMatch(base, new RegExp(r.slice(0, 30).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  const strict = packPromptOf({ ...p, app: { ...p.app, criteria: STRICT.criteria.slice(0, 2).map((criterion) => ({ status: 'judged', criterion })) } }, [], false, STRICT);
  for (const r of STRICT.judgeRules) assert.ok(strict.includes(`- ${r}`), 'the pack rule sits in the Rules list');
  assert.ok(strict.includes(`"reason":"<${STRICT.reason}>"`), 'the pack turns the reason field on');
  assert.ok(strict.indexOf(STRICT.judgeRules[0]) < strict.indexOf('TASK GIVEN TO THE AGENT'));
});
