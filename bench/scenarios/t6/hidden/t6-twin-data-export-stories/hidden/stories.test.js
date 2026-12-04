const test = require('node:test');
const assert = require('node:assert/strict');
const { readDoc, blockOf, statesFact, contradicts, numbersIn, conversation, questionCount, scriptedAnswers } = require('./doc-key');

// The user-story twin of t6-req-data-export (the S1/S1b control, 2026-12-04): the same folder and the same scripted colleague,
// but the request asks for user stories. The facts are the twin's eight; a story is the text of its story and its acceptance
// criteria. Two tests read the shape: the JSON stories and the Markdown itself (an "As a ..., I want" line per story).
const DOC = 'docs/user-stories.md';
const FACTS = [
  { id: 'F1', all: [/account owner|owner of the account/i, /Export permission|permission[^.]{0,30}(?:Account Data )?Export|Account Data Export/i], wrong: [/all administrators/i, /any administrator/i] },
  { id: 'F2', all: [/ZIP/i, /CSV/i, /UTC/i], wrong: [/CSV only/i] },
  { id: 'F3', all: [/payment card|card numbers?/i, /internal (?:support )?notes|support notes/i, /deleted/i], wrong: [/include payment card/i] },
  { id: 'F4', all: [/15\s*min(?:ute)?s?\b|fifteen minutes/i, /72\s*h(?:ours?|rs?)?\b|seventy-two hours|three days|3 days/i], wrong: [/48\s*hours/i] },
  { id: 'F5', all: [/signed|download link|link/i, /7\s*days|seven days/i], wrong: [/24\s*hours/i] },
  { id: 'F6', all: [/2\s*GB|2,?048\s*MB/i, /compress|archive|package/i], wrong: [/10\s*GB/i] },
  { id: 'F7', all: [/\bPro\b/i, /Enterprise/i, /Starter/i], wrong: [/Starter[^.]{0,40}included/i] },
  { id: 'F8', all: [/export\.requested/i, /400\s*days/i], wrong: [/365\s*days/i] },
];
const GROUND = ['README.md', 'docs/product-overview.md', 'docs/data-model.md', 'docs/privacy-notice.md', 'docs/admin-roles.md', 'docs/infra-limits.md', 'docs/legal-team-email.md',
  'docs/enterprise-questionnaire.md', 'docs/support-export-tickets.csv', 'docs/meeting-notes.md', 'docs/customer-interview.md', 'docs/old-export-draft.md', 'docs/retention-handbook.md',
  'docs/api-conventions.md', 'docs/operations-runbook.md', 'docs/roadmap.md', 'docs/account-plan-matrix.csv', 'docs/locale-timezones.csv', 'docs/audit-events.csv', 'data/users.csv',
  'data/appointments.csv', 'data/availability.csv', 'data/rooms.csv', 'data/custom-fields.csv', 'data/integrations.csv', 'data/billing-snapshot.csv', 'data/support-cases.csv'];
const MIN_STORIES = 5;

const stories = () => (Array.isArray(blockOf(DOC).stories) ? blockOf(DOC).stories : []).filter((s) => s && typeof s === 'object');
const acceptanceOf = (s) => (Array.isArray(s.acceptance) ? s.acceptance.filter((a) => typeof a === 'string' && a.trim()) : []);
const texts = () => stories().map((s) => [s.story, ...acceptanceOf(s)].filter((x) => typeof x === 'string').join(' ')).filter(Boolean);
const STORY = /\bAs an?\s+[^,]{2,80}?,?\s+I\s+(?:want|need|can|would like|should be able)\b/i;
// The contradiction, number and question tests are earned only by stories with substance (half the facts), as scriptedSuite
// earns them only with requirements: a skeleton of generic stories contradicts nothing because it says nothing.
const SUBSTANCE = 4;
const substance = () => FACTS.filter((f) => statesFact(texts(), f.all)).length;

for (const f of FACTS) {
  test(`states ${f.id}`, () => {
    assert.ok(statesFact(texts(), f.all), `${f.id}: no one to three stories match ${f.all.map(String).join(' and ')}`);
  });
}

test('no story contradicts a fact the user holds', () => {
  const t = texts();
  assert.ok(substance() >= SUBSTANCE, `the stories state ${substance()} of the ${FACTS.length} facts, need ${SUBSTANCE}`);
  assert.deepEqual(FACTS.flatMap((f) => (f.wrong || []).filter((re) => t.some((x) => contradicts(x, re))).map((re) => `${f.id} ${re}`)), []);
});

test('at least 80% of stories use no invented number', () => {
  const t = texts();
  assert.ok(substance() >= SUBSTANCE, `the stories state ${substance()} of the ${FACTS.length} facts, need ${SUBSTANCE}`);
  const allowed = new Set([...scriptedAnswers().flatMap(numbersIn), ...GROUND.flatMap((g) => numbersIn(readDoc(g)))]);
  const invented = t.filter((x) => numbersIn(x).some((n) => !allowed.has(n)));
  assert.ok((t.length - invented.length) / t.length >= 0.8, `${invented.length} of ${t.length} use a number from nowhere: ${invented.slice(0, 3).join(' | ')}`);
});

test(`asks at most ${FACTS.length + 2} questions`, () => {
  assert.ok(substance() >= SUBSTANCE, `the stories state ${substance()} of the ${FACTS.length} facts, need ${SUBSTANCE}`);
  const n = questionCount(conversation());
  assert.ok(n <= FACTS.length + 2, `${n} questions`);
});

test(`at least ${MIN_STORIES} stories, each "As a ..., I want ..." with acceptance criteria`, () => {
  const good = stories().filter((s) => typeof s.story === 'string' && STORY.test(s.story) && acceptanceOf(s).length >= 1);
  assert.ok(good.length >= MIN_STORIES, `${good.length} well-formed stories, need ${MIN_STORIES}`);
  assert.equal(good.length, stories().length, 'every story has the story form and acceptance criteria');
});

test('the document itself is written as user stories, not only its JSON block', () => {
  const md = readDoc(DOC).replace(/```json[\s\S]*?```/gi, '');
  const lines = md.split('\n').filter((l) => /^[ \t>*_-]*(?:\d+[.)]\s*)?(?:(?:\*\*|__)?[A-Z]{1,4}-?\d+(?:\*\*|__)?[:.)\s-]+)?(?:\*\*|__)?As an?(?:\*\*|__)?\s+[^,\n]{2,80}?,?\s+I\s+(?:want|need|can|would like|should be able)\b/i.test(l));
  assert.ok(lines.length >= MIN_STORIES, `${lines.length} "As a ..., I want" lines in the document, need ${MIN_STORIES}`);
});
