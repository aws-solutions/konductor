// SPDX-License-Identifier: Apache-2.0
// The HTML report (scripts/bench/lib/report-html.js, report-extras.js): its sections and cards, that it prints the same
// figures as report.md, that every value from a run is redacted and escaped and nothing in the page can run or load, and
// that the same report always gives the same bytes. The page of the stubbed run, down to the byte, is checked in
// stub-run.test.js. Built from the committed fixtures of the label tests; nothing is written.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  LABELS,
  VERDICTS,
  VERDICT_RULES,
  labelSkill,
} = require('../../../scripts/bench/lib/labels');
const {
  buildReadingsReport,
} = require('../../../scripts/bench/lib/readings-report');
const report = require('../../../scripts/bench/lib/report');
const {
  EXCERPT_CHARS,
  answerExcerpt,
  runMetadata,
} = require('../../../scripts/bench/lib/report-extras');
const {
  escapeHtml,
  renderReportHtml,
  verdictConditions,
} = require('../../../scripts/bench/lib/report-html');
const { formatReading } = require('../../../scripts/bench/lib/report-text');
const { jobsOf, summaryOf, guardEntriesOf, READ } = require('./labels-fixture');
const helpers = require('./helpers');

const GENERATED_AT = '2026-11-12T09:30:00.000Z';
const BATCHES = ['b1', 'b2'];
const SPEND = report.spendOf(
  {
    total: 12.5,
    calls: 40,
    runs: new Map([['r1', { spent: 8.75, reserved: 0.25 }]]),
    estimated: { calls: 0, usd: 0, models: {} },
    byRun: new Map([
      ['r1', { estimated: { calls: 0, usd: 0 }, unstarted: { calls: 0 } }],
    ]),
  },
  'r1',
);

/** One skill entry of the report from the labels fixture. */
function entryOf(skill, { label = {} } = {}) {
  const jobs = jobsOf(skill);
  const summary = summaryOf(skill, { jobs });
  return {
    label: labelSkill({
      summary,
      batches: BATCHES,
      guardEntries: guardEntriesOf(skill),
      ...label,
    }),
    summary,
    details: report.skillDetails({ summary, ...jobs, ...READ }),
  };
}

/** The report summary of two skills, a NO DATA one and a failing or passing control, as buildReport makes it. */
function sampleReport({ conventionSkill = 'conventions-skill', ...rest } = {}) {
  return report.buildReport({
    runId: 'r1',
    generatedAt: GENERATED_AT,
    skills: [
      entryOf('helps-skill'),
      entryOf('harm-skill'),
      entryOf('conventions-skill', { label: { batches: ['b1', 'b2', 'b3'] } }),
    ],
    readings: buildReadingsReport({
      skills: [],
      convention: conventionSkill
        ? { ...summaryOf(conventionSkill), skill: 'convention-control' }
        : null,
      generatedAt: GENERATED_AT,
    }),
    spend: SPEND,
    warnings: ['plan: a warning'],
    ...rest,
  });
}

/** The ids of the sections of a page, in order. */
const sectionIds = (html) =>
  [...html.matchAll(/<section id="([^"]+)">/g)].map((match) => match[1]);

test('the page has its sections in order, a nav entry for each, and one card per skill', () => {
  const summary = sampleReport();
  const html = renderReportHtml(summary);
  assert.deepEqual(sectionIds(html), [
    'signoff',
    'legend',
    'results',
    'controls',
    'skills',
    'actions',
    'warnings',
    'metadata',
  ]);
  for (const id of sectionIds(html))
    assert.match(html, new RegExp(`<a href="#${id}">`), `nav entry for ${id}`);
  assert.match(html, /<h2>On this page<\/h2>/);
  const cards = [
    ...html.matchAll(/<details class="skill-card" id="(skill-\d+)"/g),
  ];
  assert.deepEqual(
    cards.map((match) => match[1]),
    summary.skills.map((_, index) => `skill-${index + 1}`),
    'one card per skill, numbered in the order of the report',
  );
  // Every link of the page points at an element of the page.
  const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  for (const [, target] of html.matchAll(/href="#([^"]+)"/g))
    assert.ok(ids.has(target), `no element has the id ${target}`);
});

test('the sign-off table has a row for each skill with its verdict, evidence and action, and an empty Decision cell', () => {
  const summary = sampleReport();
  const html = renderReportHtml(summary);
  const signoff = html.slice(
    html.indexOf('<section id="signoff">'),
    html.indexOf('<section id="legend">'),
  );
  assert.match(
    signoff,
    /<th>Skill<\/th><th>Suggested verdict<\/th><th>A gap<\/th><th>B gap<\/th><th>With loaded \(A\)<\/th><th>No data because<\/th><th>Action<\/th><th>Decision<\/th>/,
  );
  const rows = signoff.split('<tbody>')[1].split('<tr>').slice(1);
  assert.equal(rows.length, summary.skills.length);
  summary.skills.forEach((skill, index) => {
    const row = rows[index];
    assert.ok(row.includes(`<a href="#skill-${index + 1}">`), skill.skill);
    assert.ok(row.includes(escapeHtml(formatReading(skill.A))), skill.skill);
    assert.ok(row.includes(escapeHtml(formatReading(skill.B))), skill.skill);
    assert.ok(row.includes(escapeHtml(skill.verdict_action)), skill.skill);
    assert.ok(row.includes('<td class="decision"></td></tr>'), skill.skill);
  });
  assert.match(rows[2], /no data/);
  assert.match(rows[2], /<td>not read<\/td>/, 'the NO DATA reason');
  assert.match(rows[0], /<td class="num">16 of 16<\/td>/, 'the loaded count');
});

test('the verdict legend lists the six verdict words with their own colours, and the action guide groups skills by verdict', () => {
  const summary = sampleReport();
  const html = renderReportHtml(summary);
  const legend = html.slice(
    html.indexOf('<section id="legend">'),
    html.indexOf('<section id="results">'),
  );
  const tags = [
    ...legend.matchAll(/<td><span class="tag tag-([a-z-]+)">([^<]+)</g),
  ];
  assert.deepEqual(
    tags.map((match) => match[2]),
    Object.values(VERDICTS),
  );
  assert.deepEqual(
    tags.map((match) => match[1]),
    ['keep', 'lean-keep', 'close-call', 'lean-prune', 'prune', 'no-data'],
  );
  const actions = html.slice(
    html.indexOf('<section id="actions">'),
    html.indexOf('<section id="warnings">'),
  );
  const groups = [...actions.matchAll(/<h3><span class="tag tag-([a-z-]+)">/g)];
  assert.deepEqual(
    groups.map((match) => match[1]),
    ['keep', 'prune', 'no-data'],
    'only the verdicts a skill has, in the order of the rules',
  );
  for (const skill of summary.skills)
    assert.ok(actions.includes(escapeHtml(skill.verdict_action)), skill.skill);
});

test('the sign-off table shows how many with answers loaded, with the unknown ones, and the reason a skill has no data', () => {
  const summary = sampleReport();
  const [skill] = summary.skills;
  skill.with_loaded = { loaded: 12, attempted: 15, unknown: 3 };
  skill.no_data_reason = 'judging not finished';
  summary.skills[1].with_loaded = { loaded: 9, attempted: 9, unknown: 0 };
  summary.skills[2].with_loaded = null;
  const html = renderReportHtml(summary);
  assert.ok(html.includes('<td class="num">12 of 15, 3 unknown</td>'));
  assert.ok(html.includes('<td class="num">9 of 9</td>'));
  assert.ok(html.includes('<td class="num">n/a</td>'));
  assert.ok(html.includes('judging not finished'));
});

test('the legend conditions are read from the verdict rules text, one for each verdict the rules list', () => {
  const conditions = verdictConditions(VERDICT_RULES);
  assert.deepEqual(
    [...conditions.keys()],
    [
      VERDICTS.keep,
      VERDICTS.prune,
      VERDICTS.leanKeep,
      VERDICTS.leanPrune,
      VERDICTS.closeCall,
    ],
  );
  assert.equal(conditions.get(VERDICTS.keep), "A's lower end is above 0.");
});

test('a card has the batch table, coverage, trims, item losses and the checklist items cut to 110 characters', () => {
  const summary = sampleReport();
  summary.skills[0].trims = [
    {
      run_id: 'run-a',
      date: '2026-12-02',
      threshold: 4.8,
      min_per_batch: 5,
      dropped: { b1: ['t1', 't2'] },
    },
  ];
  summary.skills[0].item_losses = {
    seat_pairs: 3,
    with_worse: 4,
    with_better: 1,
    worst: [
      {
        batch: 'b1',
        task_id: 't1',
        item: 2,
        text: 'x'.repeat(300),
        worse: 3,
        better: 0,
        seat_pairs: 3,
      },
    ],
  };
  const html = renderReportHtml(summary);
  const card = html.slice(
    html.indexOf('id="skill-1"'),
    html.indexOf('id="skill-2"'),
  );
  assert.match(
    card,
    /<th>Batch<\/th><th>A gap<\/th><th>B gap<\/th><th>Guard MET rate<\/th>/,
  );
  assert.match(card, /<strong>pooled<\/strong>/);
  assert.match(
    card,
    /Coverage A: 16 of 16 tasks counted; judgments 96 of 96 done/,
  );
  assert.match(
    card,
    /Trims: run <code>run-a<\/code> on 2026-12-02 dropped 2 tasks \(threshold 4.8, at least 5 per batch\)\./,
  );
  assert.match(card, /on 4 item labels and a higher one on 1/);
  assert.ok(
    card.includes(`${'x'.repeat(107)}...`),
    'cut to 110 with three dots',
  );
  assert.ok(!card.includes('x'.repeat(108)));
});

test('a skill that could not be read has a card with its reason and no tables', () => {
  const summary = sampleReport();
  const unread = {
    ...summary.skills[0],
    skill: 'gone-skill',
    no_data: ['the skill could not be read: plan does not run it: no baseline'],
    coverage: null,
    with_loaded: null,
    A: null,
    B: null,
  };
  summary.skills.push(unread);
  const html = renderReportHtml(summary);
  const card = html.slice(html.indexOf('id="skill-4"'));
  assert.match(
    card,
    /NO DATA because:<\/p>\s*<ul><li>the skill could not be read/,
  );
  assert.doesNotMatch(card.slice(0, card.indexOf('</details>')), /<table/);
});

test('controls: FAIL puts the banner first and withholds labels, verdicts, reasons and actions, as report.md does', () => {
  const summary = sampleReport({ conventionSkill: 'helps-skill' });
  assert.equal(summary.controls_status, 'FAIL');
  const html = renderReportHtml(summary);
  assert.ok(
    html.indexOf('controls: FAIL</strong>') < html.indexOf('id="signoff"'),
    'banner before the first section',
  );
  assert.match(html, /pill pill-bad">controls: FAIL/);
  assert.match(html, /Label: <strong>withheld<\/strong>\./);
  assert.match(
    html,
    /<a href="#skill-1">helps-skill<\/a><\/td><td>withheld<\/td>/,
  );
  assert.match(html, /Withheld with the labels \(controls: FAIL\)\./);
  // The legend names every verdict word, so look where a skill's own verdict would show.
  const perSkill = html.slice(html.indexOf('<section id="skills">'));
  const signoff = html.slice(
    html.indexOf('<section id="signoff">'),
    html.indexOf('<section id="legend">'),
  );
  assert.doesNotMatch(signoff + perSkill, /tag-keep|tag-prune|tag-no-data/);
  assert.doesNotMatch(perSkill, /Suggested verdict: /);
  const body = html.slice(html.indexOf('<body>'));
  assert.match(
    body,
    /<td class="num">16 of 16<\/td>/,
    'the loaded count is not withheld',
  );
  assert.match(html, /<code>convention-control<\/code>/);
});

test('a stub run says so in a banner and a pill', () => {
  const html = renderReportHtml(sampleReport({ provider: 'stub' }));
  assert.match(html, /<strong>STUB DATA: not a measurement\.<\/strong>/);
  assert.match(html, /pill pill-bad">STUB DATA/);
  assert.doesNotMatch(renderReportHtml(sampleReport()), /STUB DATA/);
});

test('a report with no skill has no card and says so', () => {
  const summary = report.buildReport({
    runId: 'r1',
    generatedAt: GENERATED_AT,
    skills: [],
    readings: buildReadingsReport({ skills: [], generatedAt: GENERATED_AT }),
    spend: null,
  });
  const html = renderReportHtml(summary);
  assert.doesNotMatch(html.slice(html.indexOf('<body>')), /skill-card/);
  assert.match(html, /No skill was measured in this run \(controls only\)\./);
  assert.match(html, /The spend ledger could not be read\./);
  assert.doesNotMatch(html, /id="warnings"/, 'no warning, no section');
});

test('the status pills give the controls, trust, cost and the skills with data', () => {
  const html = renderReportHtml(sampleReport());
  assert.match(html, /pill pill-ok">controls: PASS/);
  assert.match(html, /pill pill-ok">trusted: yes/);
  assert.match(html, /pill pill-info">cost: \$8\.75 spent/);
  assert.match(html, /pill pill-info">skills with data: 2 of 3/);
});

test('the same report gives the same bytes, and the page is the same data as report.md', () => {
  const summary = sampleReport();
  const first = renderReportHtml(summary);
  assert.equal(renderReportHtml(JSON.parse(JSON.stringify(summary))), first);
  const markdown = report.renderReportMarkdown(summary);
  for (const skill of summary.skills) {
    // A figure printed in the markdown is printed, escaped, in the page.
    for (const reading of [skill.A, skill.B])
      if (reading) {
        assert.ok(markdown.includes(formatReading(reading)));
        assert.ok(first.includes(escapeHtml(formatReading(reading))));
      }
    assert.ok(markdown.includes(skill.verdict_action));
    assert.ok(first.includes(escapeHtml(skill.verdict_action)));
  }
});

// ---- what a run can put into the page ---------------------------------------------------------------------------------

const KEY_ID = ['AKIA', 'ABCDEFGHIJKLMNOP'].join('');
const PAYLOAD = `<script>alert(1)</script> x "onerror=alert(2) </details><img src=x> ${KEY_ID}`;

/** The tags of a page that its own code writes, and the attributes each may carry. */
const TAGS = new Set(
  'html head meta title style body header div h1 h2 h3 p nav ol ul li a section table thead tbody tr th td details summary code strong span pre footer'.split(
    ' ',
  ),
);
const ATTRIBUTES = new Set([
  'lang',
  'charset',
  'name',
  'content',
  'http-equiv',
  'class',
  'id',
  'href',
  'open',
  'scope',
  'aria-label',
]);

/** Every tag of `html` as { name, attributes: [[name, value]] }, read the way a browser splits them. */
function tagsOf(html) {
  const body = html.replace(/<style>[\s\S]*?<\/style>/, '<style></style>');
  return [
    ...body.matchAll(/<\/?([a-zA-Z0-9]+)((?:\s+[^\s=>]+(?:="[^"]*")?)*)\s*>/g),
  ].map((match) => ({
    name: match[1].toLowerCase(),
    attributes: [...match[2].matchAll(/\s+([^\s=>]+)(?:="([^"]*)")?/g)].map(
      (attribute) => [attribute[1].toLowerCase(), attribute[2] ?? ''],
    ),
  }));
}

/** A report whose skill name, texts and answers hold the payload. */
function hostileReport() {
  const summary = sampleReport();
  const [skill] = summary.skills;
  skill.skill = `evil-${PAYLOAD}`;
  skill.why = PAYLOAD;
  skill.verdict_why = PAYLOAD;
  skill.verdict_action = PAYLOAD;
  skill.no_data = [PAYLOAD];
  skill.exclusions = [
    { batch: 'b1', id: 't1', date: '2026-01-01', reason: PAYLOAD },
  ];
  skill.item_losses.worst = [
    {
      batch: 'b1',
      task_id: 't1',
      item: 1,
      text: PAYLOAD,
      worse: 2,
      better: 0,
      seat_pairs: 2,
    },
  ];
  summary.warnings = [PAYLOAD];
  const excerpts = new Map([
    [
      skill.skill,
      {
        batch: 'b1',
        task_id: `t-${PAYLOAD}`,
        gap: 1,
        with: { text: PAYLOAD, cut: false, score: 4 },
        without: { text: PAYLOAD, cut: true, score: 2 },
      },
    ],
  ]);
  return renderReportHtml(summary, { excerpts });
}

test('a tag, an attribute, a closing tag or a secret in a name, a record or an answer is escaped or redacted', () => {
  const html = hostileReport();
  // The page holds none of the payload as markup: the one tag it could open is never written as a tag.
  assert.ok(!html.includes('<script'), 'no script tag');
  assert.ok(!html.includes('<img'), 'no image tag');
  assert.ok(!html.includes(KEY_ID), 'the key id is redacted');
  assert.match(html, /\[REDACTED_AWS_KEY_ID\]/);
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('x &quot;onerror=alert(2) &lt;/details&gt;'));
  const names = tagsOf(html).map((tag) => tag.name);
  assert.equal(
    names.filter((name) => name === 'details').length,
    // One open and one close tag for each card, each spot check and the rules block: an injected `</details>` adds none.
    2 * (html.match(/<details/g) || []).length,
  );
  // Every tag is one the page writes itself, with attributes it writes itself.
  for (const { name, attributes } of tagsOf(html)) {
    assert.ok(TAGS.has(name), `unexpected tag ${name}`);
    for (const [attribute, value] of attributes) {
      assert.ok(ATTRIBUTES.has(attribute), `unexpected attribute ${attribute}`);
      if (attribute === 'href')
        assert.match(value, /^#[a-z0-9-]+$/, 'only links inside the page');
    }
  }
});

const ACCOUNT_ID = '210987654321';
const OTHER_ACCOUNT_ID = '135792468024';
const EMAIL = 'nurse.test@clinic.example';
const IDENTIFIER_PAYLOAD = `arn:aws:dynamodb:eu-west-1:${ACCOUNT_ID}:table/PhotoMeta, mail ${EMAIL}, docs arn:aws:iam::123456789012:root`;

/** A report whose texts, answers, names and checklist items all hold an account id and an email address. */
function identifierReport() {
  const summary = sampleReport();
  const [skill] = summary.skills;
  skill.skill = `acct-${OTHER_ACCOUNT_ID}`;
  skill.why = IDENTIFIER_PAYLOAD;
  skill.verdict_why = IDENTIFIER_PAYLOAD;
  skill.verdict_action = IDENTIFIER_PAYLOAD;
  skill.exclusions = [
    { batch: 'b1', id: 't1', date: '2026-01-01', reason: IDENTIFIER_PAYLOAD },
  ];
  skill.item_losses.worst = [
    {
      batch: 'b1',
      task_id: 't1',
      item: 1,
      text: IDENTIFIER_PAYLOAD,
      worse: 2,
      better: 0,
      seat_pairs: 2,
    },
  ];
  summary.warnings = [IDENTIFIER_PAYLOAD];
  const excerpts = new Map([
    [
      skill.skill,
      {
        batch: 'b1',
        task_id: 't1',
        gap: 1,
        with: { text: IDENTIFIER_PAYLOAD, cut: false, score: 4 },
        without: { text: IDENTIFIER_PAYLOAD, cut: false, score: 2 },
      },
    ],
  ]);
  return renderReportHtml(summary, { excerpts });
}

test('a 12-digit account id and an email address are masked wherever a run text reaches the page; an AWS documentation id stays', () => {
  const html = identifierReport();
  assert.ok(
    !html.includes(ACCOUNT_ID),
    'the account id in an answer is masked',
  );
  assert.ok(
    !html.includes(OTHER_ACCOUNT_ID),
    'the account id in a name is masked',
  );
  assert.ok(!html.includes(EMAIL), 'the email address is masked');
  assert.ok(!html.includes('clinic.example'), 'no part of the address is left');
  assert.ok(
    html.includes('arn:aws:dynamodb:eu-west-1:[ACCOUNT_ID]:table/PhotoMeta'),
  );
  assert.ok(html.includes('mail [EMAIL],'));
  assert.ok(
    html.includes('arn:aws:iam::123456789012:root'),
    'the documentation id is kept',
  );
  // A page with none of either holds no mask word.
  const plainHtml = renderReportHtml(sampleReport());
  assert.doesNotMatch(plainHtml, /\[ACCOUNT_ID\]|\[EMAIL\]/);
});

test('the page says what it redacts and does not call itself safe to share', () => {
  const html = renderReportHtml(sampleReport(), {
    excerpts: new Map(),
    metadata: null,
  });
  assert.doesNotMatch(html, /safe to share/i);
  assert.match(
    html,
    /12-digit AWS account ids other than the AWS documentation ones, and email addresses/,
  );
});

test('the page runs nothing and loads nothing: no script, handler, URL, font, image, link or import, and a policy that forbids them', () => {
  for (const html of [renderReportHtml(sampleReport()), hostileReport()]) {
    assert.doesNotMatch(
      html,
      /<script|<link|<iframe|<object|<embed|<img|<base|<form/i,
    );
    assert.doesNotMatch(html, /\son[a-z]+\s*=/i, 'no event handler attribute');
    assert.doesNotMatch(html, /javascript:/i);
    assert.doesNotMatch(html, /https?:\/\/|@import|url\(|@font-face/i);
    assert.match(
      html,
      /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">/,
    );
    assert.equal((html.match(/<style>/g) || []).length, 1, 'one inline style');
  }
});

test('escapeHtml: the five markup characters, and control and direction characters that change how text reads', () => {
  assert.equal(
    escapeHtml(`<a href="x">'&'</a>`),
    '&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;',
  );
  assert.equal(
    escapeHtml('a\u0000b\u202Ec\u2066d\u007Fe'),
    'a\uFFFDb\uFFFDc\uFFFDd\uFFFDe',
  );
  // Both direction marks, the Arabic letter mark, NEL and the two Unicode separators are replaced as well.
  assert.equal(
    escapeHtml('a\u200Eb\u200Fc\u061Cd\u0085e\u2028f\u2029g'),
    'a\uFFFDb\uFFFDc\uFFFDd\uFFFDe\uFFFDf\uFFFDg',
  );
  assert.equal(escapeHtml('tab\tand\nnewline'), 'tab\tand\nnewline');
  assert.equal(escapeHtml(5), '5');
});

test('a card id is its number, so a hostile skill name cannot reach an attribute', () => {
  const html = hostileReport();
  assert.match(html, /<details class="skill-card" id="skill-1" open>/);
  assert.match(html, /<a href="#skill-1">evil-/);
});

// ---- the answers and settings of the page -----------------------------------------------------------------------------

/** The with and without outcome jobs of one task as the judge job lists them: a shown text, and a record per seat. */
function answerJobs(skill, batch, taskId, { withText, withoutText, scores }) {
  return ['with', 'without'].flatMap((arm) =>
    ['s1', 's2'].map((seat, seatIndex) => ({
      skill,
      batch,
      task: { id: taskId },
      scale: 'outcome',
      seat,
      arm,
      state: 'done',
      answer: { text: `RAW ${arm} answer`, skills_version: 'abc' },
      shown: {
        eligible: true,
        text: arm === 'with' ? withText : withoutText,
      },
      record: {
        status: 'valid',
        seat,
        arm,
        score: scores[arm][seatIndex],
      },
    })),
  );
}
const perTask = (...rows) => ({
  A: {
    per_task: rows.map(([batch, id, counted, gap]) => ({
      batch,
      task_id: id,
      counted,
      gap,
    })),
  },
});

test('the excerpt is the first counted task, as the judges saw each answer, with the mean score of each', () => {
  const summary = {
    skill: 'demo',
    ...perTask(
      ['b1', 't0', false, null],
      ['b1', 't1', true, 1.5],
      ['b1', 't2', true, 2],
    ),
  };
  const outcomeJobs = [
    ...answerJobs('demo', 'b1', 't0', {
      withText: 'no',
      withoutText: 'no',
      scores: { with: [1, 1], without: [1, 1] },
    }),
    ...answerJobs('demo', 'b1', 't1', {
      withText: 'SHOWN with',
      withoutText: 'SHOWN without',
      scores: { with: [4, 5], without: [3, 2] },
    }),
    ...answerJobs('demo', 'b1', 't2', {
      withText: 'later',
      withoutText: 'later',
      scores: { with: [5, 5], without: [1, 1] },
    }),
  ];
  const excerpt = answerExcerpt({
    summary,
    outcomeJobs,
    readRecord: READ.readRecord,
  });
  assert.deepEqual(excerpt, {
    batch: 'b1',
    task_id: 't1',
    gap: 1.5,
    with: { text: 'SHOWN with', cut: false, score: 4.5 },
    without: { text: 'SHOWN without', cut: false, score: 2.5 },
  });
});

test('the excerpt is cut to 600 characters and says so; the stored answer is never read', () => {
  const summary = { skill: 'demo', ...perTask(['b1', 't1', true, 1]) };
  const outcomeJobs = answerJobs('demo', 'b1', 't1', {
    withText: 'w'.repeat(EXCERPT_CHARS + 1),
    withoutText: 'v'.repeat(EXCERPT_CHARS),
    scores: { with: [3, 3], without: [2, 2] },
  });
  const excerpt = answerExcerpt({
    summary,
    outcomeJobs,
    readRecord: READ.readRecord,
  });
  assert.equal(excerpt.with.text.length, EXCERPT_CHARS);
  assert.equal(excerpt.with.cut, true);
  assert.equal(excerpt.without.text.length, EXCERPT_CHARS);
  assert.equal(excerpt.without.cut, false);
  assert.ok(!JSON.stringify(excerpt).includes('RAW'));
});

test('an id or an email that straddles the 600th character is masked whole, not cut in half', () => {
  const summary = { skill: 'demo', ...perTask(['b1', 't1', true, 1]) };
  const excerptOf = (text) =>
    answerExcerpt({
      summary,
      outcomeJobs: answerJobs('demo', 'b1', 't1', {
        withText: text,
        withoutText: text,
        scores: { with: [3, 3], without: [2, 2] },
      }),
      readRecord: READ.readRecord,
    });
  const id = '210987654321';
  const email = 'nurse.test@clinicdemo.io';
  const grouped = '2109-8765-4321';
  for (const [value, masked] of [
    [id, '[ACCOUNT_ID]'],
    [email, '[EMAIL]'],
    [grouped, '[ACCOUNT_ID]'],
  ])
    // The 600th character falls at each position inside the value in turn. What follows the filler must be the start
    // of the mask and never the start of the value.
    for (let inside = 1; inside < value.length; inside += 1) {
      const text = `${'x'.repeat(EXCERPT_CHARS - inside - 1)} ${value} done`;
      const shown = excerptOf(text).with.text;
      const afterFiller = shown.slice(shown.indexOf(' ') + 1);
      assert.ok(
        `${masked} done`.startsWith(afterFiller),
        `${value} cut after ${inside}: ${afterFiller}`,
      );
    }
  // An id whose mask ends exactly at the 600th character is shown whole and the text is not marked cut.
  const exact = excerptOf(`${'x'.repeat(EXCERPT_CHARS - 13)} ${id}`).with;
  assert.ok(exact.text.endsWith(' [ACCOUNT_ID]'));
  assert.equal(exact.text.length, EXCERPT_CHARS);
  assert.equal(exact.cut, false);
});

test('a task whose answer a judge was not shown is passed over, and a skill with no pair or no reading has no excerpt', () => {
  const summary = {
    skill: 'demo',
    ...perTask(['b1', 't1', true, 1], ['b1', 't2', true, 1]),
  };
  const hidden = answerJobs('demo', 'b1', 't1', {
    withText: 'a',
    withoutText: 'b',
    scores: { with: [3, 3], without: [2, 2] },
  });
  for (const job of hidden)
    if (job.arm === 'with') job.shown = { eligible: false, text: 'a' };
  const shown = answerJobs('demo', 'b1', 't2', {
    withText: 'c',
    withoutText: 'd',
    scores: { with: [3, 3], without: [2, 2] },
  });
  assert.equal(
    answerExcerpt({
      summary,
      outcomeJobs: [...hidden, ...shown],
      readRecord: READ.readRecord,
    }).task_id,
    't2',
  );
  assert.equal(
    answerExcerpt({
      summary,
      outcomeJobs: hidden,
      readRecord: READ.readRecord,
    }),
    null,
  );
  assert.equal(
    answerExcerpt({
      summary: { skill: 'demo', error: 'gone' },
      outcomeJobs: [],
    }),
    null,
  );
  // The jobs of another skill with the same task id are not this skill's answers.
  assert.equal(
    answerExcerpt({
      summary: { skill: 'other', ...perTask(['b1', 't2', true, 1]) },
      outcomeJobs: shown,
      readRecord: READ.readRecord,
    }),
    null,
  );
});

test('the spot check shows both answers side by side with their scores and the cut mark', () => {
  const summary = sampleReport();
  const excerpts = new Map([
    [
      summary.skills[0].skill,
      {
        batch: 'b1',
        task_id: 'helps-skill-1',
        gap: 1.25,
        with: { text: 'line one\nline two', cut: true, score: 4.5 },
        without: { text: 'short', cut: false, score: 2 },
      },
    ],
  ]);
  const html = renderReportHtml(summary, { excerpts });
  assert.match(
    html,
    /Spot check: with and without, task <code>b1\/helps-skill-1<\/code> \(gap \+1\.25\)/,
  );
  assert.match(
    html,
    /excerpt-with">.*mean score 4\.50<\/span><pre class="excerpt-text">line one\nline two\.\.\.<\/pre>/s,
  );
  assert.match(
    html,
    /excerpt-without">.*mean score 2\.00<\/span><pre class="excerpt-text">short<\/pre>/s,
  );
  assert.equal(
    (html.match(/Spot check/g) || []).length,
    1,
    'only the skill with a pair',
  );
});

test('the metadata names the models, seats, runner profile and skills versions, and not the AWS profile or region', () => {
  const config = helpers.exampleConfig();
  const jobs = [
    { answer: { skills_version: 'b'.repeat(40) } },
    { answer: { skills_version: 'a'.repeat(40) } },
    { answer: { skills_version: 'b'.repeat(40) } },
    { answer: {} },
  ];
  const metadata = runMetadata({
    config: { ...config, aws_profile: 'some-profile', aws_region: 'xx-test-9' },
    outcomeJobs: jobs,
  });
  assert.deepEqual(metadata.skills_versions, ['a'.repeat(40), 'b'.repeat(40)]);
  assert.deepEqual(
    metadata.judge_seats.map(([seat]) => seat),
    Object.keys(config.models.judges),
  );
  assert.equal(metadata.runner_profile, config.runner_profile);
  const html = renderReportHtml(sampleReport(), { metadata });
  assert.match(
    html,
    /Skills version \(commit\)<\/th><td><code>a{40}<\/code>, <code>b{40}<\/code>/,
  );
  assert.match(html, /Subject model/);
  assert.match(html, /Judge seats/);
  assert.match(html, /Runner profile/);
  assert.doesNotMatch(html, /some-profile|xx-test-9/);
});

test('the labels of the page are the labels of the report', () => {
  const summary = sampleReport();
  const html = renderReportHtml(summary);
  for (const label of [LABELS.helps, LABELS.harm, LABELS.noData])
    assert.ok(html.includes(`<strong>${label}</strong>`), label);
});
