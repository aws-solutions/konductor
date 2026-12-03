// SPDX-License-Identifier: Apache-2.0
/**
 * The HTML report (`report.html`): one self-contained page made from the same report summary (report.js buildReport)
 * as `report.md`, so the two files print the same figures, labels, verdicts and actions. Pure: no file is read or
 * written, and the same input always gives the same bytes.
 *
 * Parts, in order: the run header with its status pills, "On this page", the sign-off table (one row per skill, with an
 * empty Decision column for the reviewer), the verdict legend, the label and check table, the controls, one card per
 * skill (with a with and without answer excerpt), the action guide grouped by verdict, the warnings and the run
 * metadata. The summary says nothing about answers or settings, so those two come in `extras`:
 *   excerpts   Map of skill name to answerExcerpt result (report-extras.js)
 *   metadata   runMetadata result, or null
 *
 * What keeps the page safe to open:
 *   - Every value that comes from a run, a record, a name or the settings goes through `inline`, `block`, `plain` or
 *     `clipped` below, with no exception, numbers included: redacted first (as every other output of the benchmark is),
 *     then HTML-escaped by `escapeHtml`, the one escaping function of this file. The tags and attributes of the page
 *     are fixed text here and carry no value from the data, apart from the number of a card in its `id` and in the
 *     `#skill-<n>` links to it.
 *   - No script, no event handler attribute, no `javascript:` or other URL, no font, image or style sheet from outside:
 *     the CSS is inline and a Content-Security-Policy meta tag allows nothing but that style and forbids a `<base>` and
 *     a form target, so a tag that got through would still load nothing and run nothing.
 *
 * What the page masks before it is sent on: the secret shapes of redact.js, and, in the same step, 12-digit AWS account
 * ids (but the AWS documentation ones) and email addresses (identifiers.js). It masks nothing else: a name, a path or
 * a company term in an answer stays, so read the spot checks before you send the page to anyone.
 */
'use strict';

const { LABELS, VERDICTS } = require('./labels');
const { maskIdentifiers } = require('./identifiers');
const { redact } = require('./redact');
const {
  CONTROLS_FAIL_DETAIL,
  CONTROLS_LINE,
  HOW_TO_READ_LABEL,
  STUB_DETAIL,
  STUB_HEADLINE,
  NOT_RUN,
  coverageText,
  formatAgree,
  formatGap,
  formatLoaded,
  formatReading,
  formatUsd,
  guardBatchCell,
  guardCell,
  spendSentences,
} = require('./report-text');

/** Characters of a checklist item in the item-loss table, as in report.md. */
const ITEM_CHARS = 110;
const WITHHELD = 'withheld';

const HTML_ESCAPES = Object.freeze({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
});
// Control characters other than tab and newline, the line and paragraph separators, and every bidirectional mark,
// override and isolate (U+061C, U+200E, U+200F, U+202A-U+202E, U+2066-U+2069), which can make text read in another
// order than it is stored. Each is shown as U+FFFD.
const UNSAFE_CHARS =
  /[\u0000-\u0008\u000B-\u001F\u007F-\u0085\u061C\u200E\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]/g;

/** `value` as text that cannot open a tag or an attribute. The only place the page escapes. */
const escapeHtml = (value) =>
  String(value)
    .replace(UNSAFE_CHARS, '\uFFFD')
    .replace(/[&<>"']/g, (character) => HTML_ESCAPES[character]);

/** `value` with its secrets, account ids and email addresses masked (and not cut). */
const masked = (value) =>
  maskIdentifiers(redact(value, { maxChars: Number.POSITIVE_INFINITY }));

/** `value` masked, then escaped, with its line breaks kept. */
const plain = (value) => escapeHtml(masked(value));
/** A value on one line, for a cell or a sentence. */
const inline = (value) => plain(value).replace(/\s+/g, ' ').trim();
/** A longer text with its lines kept, for an answer excerpt. */
const block = (value) => plain(String(value).replace(/\r\n?/g, '\n'));
/** A fixed sentence with `code` spans, as the report text writes them. */
const withCode = (text) =>
  text
    .split('`')
    .map((part, index) =>
      index % 2 ? `<code>${plain(part)}</code>` : plain(part),
    )
    .join('');
/** A checklist item cut to ITEM_CHARS after masking, so a cut cannot leave the front half of a secret. */
const clipped = (value) => {
  const line = masked(value).replace(/\s+/g, ' ').trim();
  return escapeHtml(
    line.length > ITEM_CHARS ? `${line.slice(0, ITEM_CHARS - 3)}...` : line,
  );
};

/** The class suffix of each verdict word, for its coloured tag. A word that is not listed gets the plain tag. */
const VERDICT_CLASS = new Map([
  [VERDICTS.keep, 'keep'],
  [VERDICTS.leanKeep, 'lean-keep'],
  [VERDICTS.closeCall, 'close-call'],
  [VERDICTS.leanPrune, 'lean-prune'],
  [VERDICTS.prune, 'prune'],
  [VERDICTS.noData, 'no-data'],
]);
const tag = (verdict) =>
  `<span class="tag tag-${VERDICT_CLASS.get(verdict) || 'other'}">${inline(verdict)}</span>`;
const STATUS_CLASS = new Map([
  ['PASS', 'ok'],
  ['FAIL', 'bad'],
  ['NONE', 'warn'],
  [NOT_RUN, 'warn'],
]);
const pill = (text, kind) =>
  `<span class="pill pill-${kind}">${inline(text)}</span>`;

const cellHtml = (cell) =>
  Array.isArray(cell)
    ? `<td class="${cell[1]}">${cell[0]}</td>`
    : `<td>${cell}</td>`;
/** A table: `head` is a list of column names, `rows` a list of lists of cells (HTML, or [HTML, class]). */
function table(head, rows, { className = '' } = {}) {
  const attributes = className ? ` class="${className}"` : '';
  return [
    `<div class="table-scroll"><table${attributes}>`,
    `<thead><tr>${head.map((name) => `<th>${plain(name)}</th>`).join('')}</tr></thead>`,
    `<tbody>${rows.map((row) => `<tr>${row.map(cellHtml).join('')}</tr>`).join('')}</tbody>`,
    '</table></div>',
  ].join('\n');
}
const list = (items, className = '') =>
  `<ul${className ? ` class="${className}"` : ''}>${items.map((item) => `<li>${item}</li>`).join('')}</ul>`;
const skillLink = (skill, number) =>
  `<a href="#skill-${number}">${inline(skill.skill)}</a>`;

const CSS = `
:root {
  --ink: #1b1f24;
  --muted: #5b6470;
  --border: #d9dee3;
  --soft: #f6f8fa;
  --accent: #2f6f4f;
  --green-bg: #e6f4ea; --green-fg: #1e6b3c; --green-line: #a7d7b6;
  --lime-bg: #f0f6e4; --lime-fg: #4d6b1e; --lime-line: #c8dca0;
  --amber-bg: #fdf3e3; --amber-fg: #8a5a00; --amber-line: #f0d29a;
  --orange-bg: #fdece3; --orange-fg: #a1440e; --orange-line: #f2b791;
  --red-bg: #fbe7e7; --red-fg: #a3252a; --red-line: #eeb3b5;
  --grey-bg: #eef0f2; --grey-fg: #4a525c; --grey-line: #cdd2d8;
}
* { box-sizing: border-box; }
body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; color: var(--ink); line-height: 1.55; background: #fff; }
.wrap { max-width: 1040px; margin: 0 auto; padding: 0 24px 72px; }
.run-header { background: linear-gradient(135deg, #1e3a2f, #2f6f4f); color: #fff; padding: 32px 24px 24px; margin-bottom: 24px; }
.run-header .wrap { padding-bottom: 0; }
.run-header h1 { margin: 0 0 8px; font-size: 1.6rem; }
.run-header p { margin: 0; opacity: 0.92; }
.pills { margin-top: 14px; display: flex; gap: 8px; flex-wrap: wrap; }
.pill { display: inline-block; border-radius: 999px; padding: 4px 13px; font-size: 0.85rem; background: rgba(255,255,255,0.16); border: 1px solid rgba(255,255,255,0.4); }
.pill-ok { background: #e6f4ea; color: #1e6b3c; border-color: #a7d7b6; }
.pill-warn { background: #fdf3e3; color: #8a5a00; border-color: #f0d29a; }
.pill-bad { background: #fbe7e7; color: #a3252a; border-color: #eeb3b5; }
.toc { background: var(--soft); border: 1px solid var(--border); border-radius: 10px; padding: 14px 20px; margin-bottom: 28px; }
.toc h2 { margin: 0 0 8px; font-size: 0.95rem; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); border: 0; padding: 0; }
.toc ol { margin: 0; padding-left: 22px; columns: 2; }
.toc a, .back a, td a, li a { color: var(--accent); text-decoration: none; }
.toc a:hover, td a:hover, li a:hover { text-decoration: underline; }
h2 { font-size: 1.3rem; border-bottom: 2px solid var(--border); padding-bottom: 6px; margin-top: 44px; }
h3 { font-size: 1.05rem; margin: 26px 0 8px; }
section { scroll-margin-top: 12px; }
p { margin: 0 0 12px; }
code, pre { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.88em; }
.table-scroll { overflow-x: auto; margin: 12px 0 18px; }
table { width: 100%; border-collapse: collapse; font-size: 0.9rem; }
th, td { border: 1px solid var(--border); padding: 6px 10px; text-align: left; vertical-align: top; }
th { background: var(--soft); font-weight: 600; }
tbody tr:nth-child(even) td { background: #fafbfc; }
td.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
td.decision { min-width: 8rem; background: #fff !important; }
.tag { display: inline-block; padding: 1px 10px; border-radius: 999px; font-size: 0.82rem; font-weight: 600; white-space: nowrap; border: 1px solid var(--grey-line); background: var(--grey-bg); color: var(--grey-fg); }
.tag-keep { background: var(--green-bg); color: var(--green-fg); border-color: var(--green-line); }
.tag-lean-keep { background: var(--lime-bg); color: var(--lime-fg); border-color: var(--lime-line); }
.tag-close-call { background: var(--amber-bg); color: var(--amber-fg); border-color: var(--amber-line); }
.tag-lean-prune { background: var(--orange-bg); color: var(--orange-fg); border-color: var(--orange-line); }
.tag-prune { background: var(--red-bg); color: var(--red-fg); border-color: var(--red-line); }
.tag-ok { background: var(--green-bg); color: var(--green-fg); border-color: var(--green-line); }
.tag-bad { background: var(--red-bg); color: var(--red-fg); border-color: var(--red-line); }
.tag-warn { background: var(--amber-bg); color: var(--amber-fg); border-color: var(--amber-line); }
.note { border: 1px solid var(--amber-line); background: var(--amber-bg); border-radius: 8px; padding: 10px 14px; margin: 0 0 18px; }
.note-bad { border-color: var(--red-line); background: var(--red-bg); color: var(--red-fg); }
.muted { color: var(--muted); }
details { border: 1px solid var(--border); border-radius: 8px; padding: 2px 14px; margin: 10px 0; background: var(--soft); }
details > summary { cursor: pointer; font-weight: 600; padding: 7px 0; }
details[open] > summary { margin-bottom: 4px; }
.skill-card { background: #fff; padding: 4px 18px 12px; margin: 16px 0; }
.skill-card > summary { font-size: 1.02rem; }
.skill-name { margin-right: 8px; }
.skill-card ul { margin: 6px 0 12px; padding-left: 22px; }
.excerpt-pair { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin: 10px 0; }
.excerpt-box { border-radius: 8px; padding: 10px 14px; font-size: 0.86rem; border: 1px solid var(--border); background: #f2f2f4; min-width: 0; }
.excerpt-with { background: #eef6f0; border-color: var(--green-line); }
.excerpt-label { font-weight: 700; text-transform: uppercase; font-size: 0.72rem; letter-spacing: 0.05em; color: var(--muted); }
.excerpt-score { float: right; font-weight: 700; }
.excerpt-text { margin: 6px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; font-family: inherit; font-size: inherit; }
.rules { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 0.82rem; }
.back { font-size: 0.82rem; margin: 6px 0 0; }
footer { margin-top: 48px; padding-top: 16px; border-top: 1px solid var(--border); color: var(--muted); font-size: 0.85rem; }
@media (max-width: 720px) { .excerpt-pair { grid-template-columns: 1fr; } .toc ol { columns: 1; } }
@media print {
  .run-header { background: none; color: var(--ink); }
  .pill { color: var(--ink); background: none; border-color: var(--border); }
  details { border-color: var(--border); }
}
`;

/** The condition of each verdict, read from the verdict rules text of the report (`3. \`lean keep\`: A's mean ...`). */
function verdictConditions(rulesText) {
  const conditions = new Map();
  for (const line of String(rulesText).split('\n')) {
    const match = /^\d+\. `([^`]+)`: (.+)$/.exec(line);
    if (match) conditions.set(match[1], match[2]);
  }
  return conditions;
}

const published = (report) => report.labels_published;

function headerHtml(report) {
  const counted = report.skills.filter(
    (skill) => skill.label !== LABELS.noData,
  ).length;
  const pills = [
    [
      `controls: ${report.controls_status}`,
      STATUS_CLASS.get(report.controls_status) || 'warn',
    ],
    [
      `trusted: ${report.trusted ? 'yes' : 'no'}`,
      report.trusted ? 'ok' : 'warn',
    ],
    [
      report.spend
        ? `cost: ${formatUsd(report.spend.run_spent_usd)} spent`
        : 'cost: n/a',
      'info',
    ],
    [
      published(report)
        ? `skills with data: ${counted} of ${report.skills.length}`
        : `skills read: ${report.skills.length}`,
      'info',
    ],
  ];
  if (report.provider === 'stub') pills.push(['STUB DATA', 'bad']);
  return [
    '<header class="run-header"><div class="wrap">',
    '<h1>Skill benchmark report</h1>',
    `<p>Run <code>${inline(report.run_id)}</code>. Generated ${inline(report.generated_at)}. Label rules dated ${inline(report.label_rules_date)}; control pass rules dated ${inline(report.pass_rules_date)}.</p>`,
    `<div class="pills">${pills.map(([text, kind]) => pill(text, kind)).join('')}</div>`,
    '</div></header>',
  ].join('\n');
}

function noticesHtml(report) {
  const notices = [];
  if (report.provider === 'stub')
    notices.push(
      `<p class="note note-bad"><strong>${plain(STUB_HEADLINE)}</strong> ${plain(STUB_DETAIL)}</p>`,
    );
  if (report.controls_status === 'FAIL')
    notices.push(
      `<p class="note note-bad"><strong>controls: FAIL</strong> ${withCode(CONTROLS_FAIL_DETAIL)}</p>`,
    );
  else
    notices.push(
      `<p>Controls: <strong>${inline(report.controls_status)}</strong> (${plain(CONTROLS_LINE[report.controls_status])}).</p>`,
    );
  notices.push(`<p class="muted">${withCode(HOW_TO_READ_LABEL)}</p>`);
  return notices.join('\n');
}

function signOffHtml(report) {
  const intro =
    "<p>One row per skill: the suggested verdict, the evidence behind it and the action. The Decision column is for the reviewer. A suggestion is not a decision: the final call is the maintainer's.</p>";
  if (!report.skills.length)
    return `${intro}\n<p>No skill was measured in this run (controls only).</p>`;
  const rows = report.skills.map((skill, index) => [
    skillLink(skill, index + 1),
    published(report) ? tag(skill.verdict) : WITHHELD,
    [inline(formatReading(skill.A)), 'num'],
    [inline(formatReading(skill.B)), 'num'],
    [inline(formatLoaded(skill.with_loaded)), 'num'],
    published(report) ? inline(skill.no_data_reason || 'n/a') : WITHHELD,
    published(report) ? inline(skill.verdict_action) : WITHHELD,
    ['', 'decision'],
  ]);
  return `${intro}\n${table(
    [
      'Skill',
      'Suggested verdict',
      'A gap',
      'B gap',
      'With loaded (A)',
      'No data because',
      'Action',
      'Decision',
    ],
    rows,
  )}`;
}

function legendHtml(report) {
  const conditions = verdictConditions(report.verdict_rules);
  const rows = Object.values(VERDICTS).map((verdict) => {
    const count = report.skills.filter(
      (skill) => skill.verdict === verdict,
    ).length;
    return [
      tag(verdict),
      verdict === VERDICTS.noData
        ? "The skill's label is NO DATA: the reason is in the sign-off table."
        : inline(conditions.get(verdict) || ''),
      [published(report) ? inline(count) : WITHHELD, 'num'],
    ];
  });
  return [
    `<p>Each verdict is read from the pooled A and B readings by the rules below, dated ${inline(report.verdict_rules_date)}. The first rule that matches wins.</p>`,
    table(['Verdict', 'When it applies', 'Skills'], rows),
    `<details><summary>Verdict rules and label rules, in full</summary><h3>Suggested verdict rules (dated ${inline(report.verdict_rules_date)})</h3><pre class="rules">${block(report.verdict_rules)}</pre><h3>Label rules (dated ${inline(report.label_rules_date)})</h3><pre class="rules">${block(report.label_rules)}</pre></details>`,
  ].join('\n');
}

function resultsHtml(report) {
  if (!report.skills.length)
    return '<p>No skill was measured in this run (controls only).</p>';
  const agree = (skill) =>
    skill.seats_agree
      ? `A ${skill.seats_agree.A.unanimous} of ${skill.seats_agree.A.tasks}; B ${skill.seats_agree.B.unanimous} of ${skill.seats_agree.B.tasks}`
      : 'n/a';
  const ratio = (skill) =>
    skill.length_ratio && typeof skill.length_ratio.mean === 'number'
      ? `${skill.length_ratio.mean.toFixed(2)} (n=${skill.length_ratio.tasks})`
      : 'n/a';
  const rows = report.skills.map((skill, index) => [
    skillLink(skill, index + 1),
    published(report) ? `<strong>${inline(skill.label)}</strong>` : WITHHELD,
    inline(guardCell(skill.guard)),
    inline(formatAgree(skill.a_batches_agree)),
    inline(agree(skill)),
    [inline(ratio(skill)), 'num'],
  ]);
  return [
    `<p>A = <code>${inline(report.scales.A)}</code> (the request-only checklist), B = <code>${inline(report.scales.B)}</code> (the rules checklist, over the tasks A reads). Each answer is judged on its own. Gaps are with minus without on the 1 to 5 scale: the mean over the pooled tasks with a 95% t interval. The guard result, the batch agreement and the seat agreement sit beside the label and change nothing.</p>`,
    table(
      [
        'Skill',
        'Label',
        'Guard (pooled)',
        'A batches agree',
        'Seats agree (tasks)',
        'Length ratio',
      ],
      rows,
    ),
  ].join('\n');
}

function controlsHtml(report) {
  const controls = Object.entries(report.controls);
  if (!controls.length) return '<p>No control was read in this report.</p>';
  const rows = controls.map(([name, evaluation]) => {
    const checks =
      evaluation.status === NOT_RUN
        ? []
        : evaluation.checks.map(
            (entry) =>
              `${entry.ok ? 'ok' : 'NO'}: ${inline(entry.name)} (${inline(entry.detail)})`,
          );
    const missing = evaluation.missing.length
      ? [`missing: ${evaluation.missing.map(inline).join('; ')}`]
      : [];
    return [
      `<code>${inline(name)}</code>`,
      `<span class="tag tag-${STATUS_CLASS.get(evaluation.status) || 'warn'}">${inline(evaluation.status)}</span>`,
      list([...checks, ...missing]),
    ];
  });
  return table(['Control', 'Verdict', 'Checks'], rows);
}

/** The spot check of one skill: its with and without answers of one counted task, side by side. */
function excerptHtml(excerpt) {
  const box = (className, label, side) =>
    `<div class="excerpt-box ${className}"><span class="excerpt-label">${label}</span><span class="excerpt-score">mean score ${inline(side.score.toFixed(2))}</span><pre class="excerpt-text">${block(side.text)}${side.cut ? '...' : ''}</pre></div>`;
  return [
    `<details><summary>Spot check: with and without, task <code>${inline(excerpt.batch)}/${inline(excerpt.task_id)}</code> (gap ${inline(formatGap(excerpt.gap))})</summary>`,
    `<div class="excerpt-pair">${box('excerpt-with', 'With the skill', excerpt.with)}${box('excerpt-without', 'Without the skill', excerpt.without)}</div>`,
    '<p class="muted">The first counted task of reading A. Each answer is cut to its first 600 characters and shown as the judges saw it, after the sanitizer and the redactor, with account ids and email addresses masked. Scores are the mean of the counted seats.</p>',
    '</details>',
  ].join('');
}

function describeTrim(trim) {
  const count = Object.values(trim.dropped).reduce(
    (total, ids) => total + ids.length,
    0,
  );
  return `run <code>${inline(trim.run_id)}</code> on ${inline(trim.date)} dropped ${inline(count)} ${count === 1 ? 'task' : 'tasks'} (threshold ${inline(trim.threshold)}, at least ${inline(trim.min_per_batch)} per batch)`;
}

function skillCardHtml(report, skill, number, excerpt) {
  const open = [
    `<details class="skill-card" id="skill-${number}" open>`,
    `<summary><span class="skill-name">${inline(skill.skill)}</span>${published(report) ? tag(skill.verdict) : ''}</summary>`,
  ];
  const body = [
    published(report)
      ? `<p>Label: <strong>${inline(skill.label)}</strong>${skill.why ? ` (${inline(skill.why)})` : ''}. Suggested verdict: ${tag(skill.verdict)} (${inline(skill.verdict_why)}).</p><p><strong>Action:</strong> ${inline(skill.verdict_action)}</p>`
      : `<p>Label: <strong>${WITHHELD}</strong>.</p>`,
  ];
  if (skill.no_data.length)
    body.push(
      '<p>NO DATA because:</p>',
      list(skill.no_data.map((reason) => inline(reason))),
    );
  if (skill.coverage) {
    const batches = [
      ...new Set([
        ...Object.keys(skill.by_batch.A),
        ...Object.keys(skill.by_batch.B),
      ]),
    ];
    const guardOf = (batch) =>
      skill.guard && skill.guard.batches.find((entry) => entry.batch === batch);
    const rows = batches.map((batch) => [
      inline(batch),
      [inline(formatReading(skill.by_batch.A[batch])), 'num'],
      [inline(formatReading(skill.by_batch.B[batch])), 'num'],
      inline(guardBatchCell(guardOf(batch))),
    ]);
    rows.push([
      '<strong>pooled</strong>',
      [inline(formatReading(skill.A)), 'num'],
      [inline(formatReading(skill.B)), 'num'],
      inline(guardCell(skill.guard)),
    ]);
    if (skill.exclusions.length)
      rows.push([
        `<strong>pooled, B over all ${inline(skill.B_all.tasks)} tasks</strong>`,
        '',
        [inline(formatReading(skill.B_all)), 'num'],
        '',
      ]);
    body.push(table(['Batch', 'A gap', 'B gap', 'Guard MET rate'], rows));
    const facts = skill.exclusions.map(
      (record) =>
        `Left out of A: ${inline(record.batch)}/${inline(record.id)} (${inline(record.date)}). Reason: ${inline(record.reason)}`,
    );
    facts.push(
      `Seats agree (every counted seat scored the same arm higher, or both the same): A ${inline(skill.seats_agree.A.unanimous)} of ${inline(skill.seats_agree.A.tasks)} tasks; B ${inline(skill.seats_agree.B.unanimous)} of ${inline(skill.seats_agree.B.tasks)} tasks.`,
      `Length ratio (with / without words, mean per task): ${inline(typeof skill.length_ratio.mean === 'number' ? skill.length_ratio.mean.toFixed(2) : 'n/a')} (n=${inline(skill.length_ratio.tasks)}).`,
    );
    for (const [reading, coverage] of Object.entries(skill.coverage))
      facts.push(`Coverage ${reading}: ${inline(coverageText(coverage))}`);
    if (skill.trims.length)
      facts.push(`Trims: ${skill.trims.map(describeTrim).join('; ')}.`);
    for (const [reading, rows] of Object.entries(skill.not_counted))
      for (const row of rows)
        facts.push(
          `Not counted in ${inline(reading)}: ${inline(row.batch)}/${inline(row.task_id)}: ${inline(row.invalid)}`,
        );
    body.push(list(facts));
    const losses = skill.item_losses;
    body.push(
      `<p>Rules checklist items (B): ${inline(losses.seat_pairs)} seat(s) with both judgments; the with answer got a lower label than the without answer on ${inline(losses.with_worse)} item labels and a higher one on ${inline(losses.with_better)}.</p>`,
    );
    if (!losses.worst.length)
      body.push('<p>No item is lost more often than it is won.</p>');
    else
      body.push(
        table(
          [
            'Batch',
            'Task',
            'Item',
            'Checklist item',
            'Worse',
            'Better',
            'Seats',
          ],
          losses.worst.map((row) => [
            inline(row.batch),
            inline(row.task_id),
            [inline(row.item), 'num'],
            clipped(row.text),
            [inline(row.worse), 'num'],
            [inline(row.better), 'num'],
            [inline(row.seat_pairs), 'num'],
          ]),
        ),
      );
  }
  if (excerpt) body.push(excerptHtml(excerpt));
  body.push(
    '<p class="back"><a href="#signoff">Back to the sign-off table</a></p>',
  );
  return [...open, ...body, '</details>'].join('\n');
}

function actionGuideHtml(report) {
  if (!report.skills.length) return '<p>No skill was measured in this run.</p>';
  if (!published(report))
    return '<p>Withheld with the labels (controls: FAIL).</p>';
  const groups = [];
  for (const verdict of Object.values(VERDICTS)) {
    const members = report.skills
      .map((skill, index) => [skill, index + 1])
      .filter(([skill]) => skill.verdict === verdict);
    if (!members.length) continue;
    groups.push(
      `<h3>${tag(verdict)} (${inline(members.length)})</h3>`,
      list(
        members.map(
          ([skill, number]) =>
            `${skillLink(skill, number)}: ${inline(skill.verdict_action)} <span class="muted">(${inline(skill.verdict_why)})</span>`,
        ),
      ),
    );
  }
  return groups.join('\n');
}

function metadataHtml(report, metadata) {
  const rows = [
    ['Run', `<code>${inline(report.run_id)}</code>`],
    [
      'Data',
      report.provider === 'stub' ? 'stub provider (not a measurement)' : 'live',
    ],
    ['Generated', inline(report.generated_at)],
    [
      'Masked in this page',
      'Secret shapes (keys, tokens, bearer values), 12-digit AWS account ids other than the AWS documentation ones, and email addresses. Nothing else is masked: read the spot checks before you send the page on.',
    ],
  ];
  if (metadata) {
    rows.push(
      [
        'Skills version (commit)',
        metadata.skills_versions.length
          ? metadata.skills_versions
              .map((version) => `<code>${inline(version)}</code>`)
              .join(', ')
          : 'n/a',
      ],
      ['Subject model', `<code>${inline(metadata.subject_model)}</code>`],
      [
        'Judge seats',
        list(
          metadata.judge_seats.map(
            ([seat, model]) => `${inline(seat)}: <code>${inline(model)}</code>`,
          ),
        ),
      ],
      [
        'Checklist writer model',
        `<code>${inline(metadata.writer_model)}</code>`,
      ],
      ['Runner profile', `<code>${inline(metadata.runner_profile)}</code>`],
    );
  }
  rows.push(
    [
      'Readings',
      `A = <code>${inline(report.scales.A)}</code>, B = <code>${inline(report.scales.B)}</code>`,
    ],
    [
      'Judge prompts',
      Object.entries(report.prompt_versions)
        .map(
          ([reading, prompt]) =>
            `${inline(reading)}: version ${inline(prompt.version)}, sha256 <code>${inline(String(prompt.sha256).slice(0, 12))}</code>`,
        )
        .join('; '),
    ],
    ['Label rules dated', inline(report.label_rules_date)],
    ['Verdict rules dated', inline(report.verdict_rules_date)],
    ['Control pass rules dated', inline(report.pass_rules_date)],
  );
  const spend = report.spend
    ? spendSentences(report.spend).map(
        (sentence) => `<p>${inline(sentence)}</p>`,
      )
    : ['<p>The spend ledger could not be read.</p>'];
  return [
    `<table class="meta">${rows.map(([name, value]) => `<tr><th scope="row">${plain(name)}</th><td>${value}</td></tr>`).join('')}</table>`,
    '<h3>Spend</h3>',
    ...spend,
  ].join('\n');
}

/**
 * The HTML page of a report summary (report.js buildReport). `extras.excerpts` is a Map of skill name to
 * answerExcerpt result and `extras.metadata` a runMetadata result; a page made without them has no spot checks and a
 * shorter metadata table.
 */
function renderReportHtml(
  report,
  { excerpts = new Map(), metadata = null } = {},
) {
  const sections = [
    [
      'signoff',
      'Sign-off: suggested verdicts and actions',
      signOffHtml(report),
    ],
    ['legend', 'Verdict legend', legendHtml(report)],
    ['results', 'Labels and checks', resultsHtml(report)],
    ['controls', 'Controls', controlsHtml(report)],
    [
      'skills',
      'Per-skill detail',
      report.skills.length
        ? report.skills
            .map((skill, index) =>
              skillCardHtml(
                report,
                skill,
                index + 1,
                excerpts.get(skill.skill),
              ),
            )
            .join('\n')
        : '<p>No skill was measured in this run (controls only).</p>',
    ],
    ['actions', 'Action guide, by verdict', actionGuideHtml(report)],
  ];
  if (report.warnings.length)
    sections.push([
      'warnings',
      'Warnings',
      list(report.warnings.map((warning) => inline(warning))),
    ]);
  sections.push(['metadata', 'Run metadata', metadataHtml(report, metadata)]);
  return `${[
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="UTF-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
    // Nothing but this page's own inline style may load or run, whatever the data held.
    "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'\">",
    `<title>Skill benchmark report: ${inline(report.run_id)}</title>`,
    `<style>${CSS}</style>`,
    '</head>',
    '<body>',
    headerHtml(report),
    '<div class="wrap">',
    noticesHtml(report),
    '<nav class="toc" aria-label="On this page"><h2>On this page</h2><ol>',
    ...sections.map(
      ([id, title]) => `<li><a href="#${id}">${plain(title)}</a></li>`,
    ),
    '</ol></nav>',
    ...sections.map(
      ([id, title, html]) =>
        `<section id="${id}">\n<h2>${plain(title)}</h2>\n${html}\n</section>`,
    ),
    `<footer>A label is not a verdict, and a suggested verdict is a suggestion: the final call is the maintainer's. Labels: ${Object.values(
      LABELS,
    )
      .map((label) => `<code>${inline(label)}</code>`)
      .join(', ')}. Suggested verdicts: ${Object.values(VERDICTS)
      .map((verdict) => `<code>${inline(verdict)}</code>`)
      .join(', ')}.</footer>`,
    '</div>',
    '</body>',
    '</html>',
  ].join('\n')}\n`;
}

module.exports = {
  escapeHtml,
  verdictConditions,
  renderReportHtml,
};
