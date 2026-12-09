// SPDX-License-Identifier: Apache-2.0
'use strict';

// The T6 scenario tools: the shared hidden-test helper (bench/scenarios/lib/hidden/doc-key.js), the fake scripted user,
// and that every task's hidden dir names doc-key.js in .bench-lib.json instead of committing a copy. The full dry run is
// bench/scenarios/lib/dry-run.js with bench/packs/konductor/scenarios/t6/scenario.config.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const T6 = path.join(__dirname, '..', '..', 'packs', 'konductor', 'scenarios', 't6');
const key = require(path.join(require('../lib/hidden-lib.js').LIB_DIR, 'doc-key.js'));
const { converse, unmatchedFacts } = require(path.join(T6, 'tools', 'fake-user.js'));

test('lastJsonBlock takes the last block that parses', () => {
  const doc = 'x\n```json\n{"a":1}\n```\ntext\n```json\n{"a":2}\n```\n```json\n{broken\n```\n';
  assert.deepEqual(key.lastJsonBlock(doc), { a: 2 });
  assert.equal(key.lastJsonBlock('no block'), null);
});

test('storyLines counts "As a ..., I want" lines after a list mark, an id or a one-word label, not prose or the JSON block', () => {
  // The s1-power control runs (2026-12-05) wrote `**Story:** As an ...`; the label used to hide every such line.
  const yes = ['**Story:** As an account owner, I want a copy, so that I keep it.', '**Story.** As a lead, I want a link.', '- **US-1:** As an owner, I want a ZIP.',
    '1. As a reviewer, I need the audit event.', 'User story: As an admin, I can grant the permission.', '**As an** account owner, I want export 1.', '> US2: As a user, I would like a link.'];
  for (const l of yes) assert.equal(key.storyLines(l), 1, l);
  const no = ['**Note:** As an aside, I want to say this.', 'We, as a team, want an export.', 'The owner wants a copy.', '```json\n{"story": "As an owner, I want a copy"}\n```'];
  for (const l of no) assert.equal(key.storyLines(l), 0, l);
  assert.equal(key.storyLines(yes.join('\n')), yes.length);
});

test('requirementTexts joins string fields except id, and keeps plain strings', () => {
  const texts = key.requirementTexts({ requirements: [{ id: 'R1', text: 'Send at 9', note: 'local time' }, 'Plain one', 7] });
  assert.deepEqual(texts, ['Send at 9 local time', 'Plain one']);
});

test('contradicts ignores a wrong claim the requirement denies, and keeps a pattern that states a negation', () => {
  assert.equal(key.contradicts('Starter accounts are included.', /Starter[^.]{0,40}included/i), true);
  assert.equal(key.contradicts('Starter accounts are not included.', /Starter[^.]{0,40}included/i), false);
  assert.equal(key.contradicts('The export must not include payment card numbers.', /include payment card/i), false);
  assert.equal(key.contradicts('Holds get no renewal.', /\bno\s+renewal/i), true);
  assert.equal(key.contradicts('Cards are not shown. Include payment card data.', /include payment card/i), true);
});

test('contradicts reads each sentence and sees a negation after the match; statesFact takes up to three requirements', () => {
  assert.equal(key.contradicts('Delivery is at least once, and exactly-once delivery shall not be promised.', /exactly[- ]once/i), false);
  assert.equal(key.contradicts('Only the bracket is stored. The birth date is not stored.', /store.*birth.*date/i), false);
  assert.equal(key.contradicts('We store the birth date.', /store.*birth.*date/i), true);
  assert.equal(key.statesFact(['One ZIP with CSV files.', 'All times are UTC.'], [/ZIP/i, /CSV/i, /UTC/i]), true);
  assert.equal(key.statesFact(['One ZIP.', 'CSV files.', 'UTC times.', 'x'], [/ZIP/i, /CSV/i, /UTC/i, /JSON/i]), false);
});

test('numbersIn normalises thousands and skips 0 and 1', () => {
  assert.deepEqual(key.numbersIn('2,000 orders, 1 site, 0 errors, 3.5 hours, R12'), ['2000', '3.5']);
});

test('questionCount uses count when given, else question marks, at least 1 per turn', () => {
  assert.equal(key.questionCount({ questions: [{ text: 'a? b?' }, { text: 'tell me' }, { text: 'x?', count: 4 }] }), 7);
});

const TASK = {
  id: 't6-sample',
  scriptedUser: {
    defaultReply: "I'm not sure, use your judgement.",
    facts: [
      { id: 'F1', topics: ['time zone', 'quiet'], answer: 'No texts before 8:00 local time.' },
      { id: 'F2', topics: ['language', 'spanish'], answer: 'Spanish and English.' },
    ],
  },
};

test('the fake user answers each fact once, by topic, and gives the default reply otherwise', () => {
  const conv = converse(TASK, ['What about time zones and quiet hours?', 'Which language? Time zones again?', 'Anything else?']);
  assert.deepEqual(conv.questions.map((q) => q.matched), [['F1'], ['F2'], []]);
  assert.equal(conv.questions[2].reply, TASK.scriptedUser.defaultReply);
  assert.deepEqual(conv.questions.map((q) => q.count), [1, 2, 1]);
  assert.deepEqual(unmatchedFacts(TASK, converse(TASK, ['Which language?'])), ['F1']);
});

test('every T6 hidden dir names doc-key.js in .bench-lib.json and commits no copy', () => {
  const hidden = path.join(T6, 'hidden');
  for (const d of fs.readdirSync(hidden)) {
    assert.ok(!fs.existsSync(path.join(hidden, d, 'hidden', 'doc-key.js')), `${d} commits a doc-key.js copy`);
    const manifest = JSON.parse(fs.readFileSync(path.join(hidden, d, '.bench-lib.json'), 'utf8'));
    assert.equal(manifest['hidden/doc-key.js'], 'doc-key.js', d);
  }
});
