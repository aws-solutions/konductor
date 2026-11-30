#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// The person's rating sheet for the quality pack (reports/judge-disagreement-2026-11-30.md section 7): 20 blind runs, the
// criteria to rate with their anchors and quote rule, and an empty row per criterion (verdict, quote, reason, minutes).
// The judges' verdicts and the arm are not in the sheet; key.json maps each item back. Criteria come from the shipped pack:
// in a run whose artifact types the pack revision changed (t2, t6 after D-329) every judged criterion, elsewhere only those
// the stored judges split on.
//   node sheet.js ROOT RUNS_FILE OUT_DIR SHEET_MD [--extra DIR]
// ROOT holds the runs (only read). OUT_DIR gets sheet.json and key.json; SHEET_MD the readable sheet.

const fs = require('node:fs');
const path = require('node:path');
const P = require('../../judge/pack/index.js');
const { fence, criterionMarkdown } = require('../../judge/calibrate.js');
const { armMarkers } = require('../../judge/markers.js');
const { readAnswerKey } = require('../../judge/revision.js');
const { seededShuffle } = require('../../runner/lib/util.js');
const { openRun } = require('../pack-rescore/open-run.js');
const { loadRedactions } = require('../../judge/redact.js');

/** The criteria a person rates in one run: every judged one when `all`, else the judged ones the judges split on. */
const sheetCriteria = ({ judged, disputed, all }) => (all ? [...judged] : judged.filter((id) => disputed.has(id)));

/** The sheet as Markdown. Throws when a bundle still carries an arm cue, so the sheet stays blind. */
function sheetMarkdown({ pack, items }) {
  const byId = new Map(pack.criteria.map((c) => [c.id, c]));
  const head = [
    `# Quality-pack rating sheet (pack revision ${pack.revision})`,
    'Rate each listed criterion pass, partial or fail from its three anchors only, against the output bundle. Count where an anchor gives a number; between two anchors choose the lower one. Copy one line of the bundle as the quote, write one line of reason, and note the minutes you spent. The arm and the judges\u2019 verdicts are hidden; do not open key.json until you are done.',
  ].join('\n\n');
  const body = items.map((it) => {
    const cue = armMarkers(it.bundle);
    if (cue.length) throw new Error(`${it.itemId}: arm cue in the bundle (${cue[0]}); the sheet would not be blind`);
    const crits = it.criteria.map((id) => byId.get(id));
    return [
      `## ${it.itemId}`,
      `Task given to the agent:\n\n> ${it.taskPrompt.replace(/\n/g, '\n> ')}`,
      ...(it.answerKey ? [`Answer key (for checking statements only):\n\n${fence(it.answerKey)}`] : []),
      `Criteria:\n\n${crits.map((c) => criterionMarkdown({ id: c.id, dimension: c.dimension, question: c.question, levels: c.levels, quote: c.evidence.quote })).join('\n') || '(none)'}`,
      ['| criterion | your verdict | quote | reason | minutes |', '|---|---|---|---|---|', ...crits.map((c) => `| ${c.id} |  |  |  |  |`)].join('\n'),
      `Changes made by the agent:\n\n${fence(it.changes || '(no text changes)')}`,
      `Output bundle:\n\n${fence(it.bundle)}`,
    ].join('\n\n');
  });
  return `${[head, ...body].join('\n\n---\n\n')}\n`;
}

/** Ids the stored judges did not all give the same verdict. */
function disputedOf(quality) {
  const by = new Map();
  for (const r of quality.records) for (const c of r.criteria) if (c.status === 'judged') (by.get(c.id) ?? by.set(c.id, new Set()).get(c.id)).add(c.verdict);
  return new Set([...by].filter(([, s]) => s.size > 1).map(([id]) => id));
}

function build({ root, runsFile, extraDirs }) {
  const pack = P.loadPack('quality');
  const spec = JSON.parse(fs.readFileSync(runsFile, 'utf8'));
  const order = seededShuffle(spec.runs, spec.seed);
  const items = [];
  const key = { pack: pack.revision, root, items: {} };
  order.forEach((rel, i) => {
    const { quality, plan: p } = openRun(path.join(root, rel), pack, { extraDirs });
    const judged = p.app.criteria.filter((c) => c.status === 'judged').map((c) => c.criterion.id);
    const before = quality.records[0]?.artifacts?.declared ?? [];
    const all = before.join(',') !== p.app.declared.join(',');
    const itemId = `item-${String(i + 1).padStart(2, '0')}`;
    items.push({ itemId, taskPrompt: p.task.prompt, answerKey: readAnswerKey(p.task.fixtureDir), bundle: p.input.promptText, changes: P.redactedChanges(p.app.stats, loadRedactions()), criteria: sheetCriteria({ judged, disputed: disputedOf(quality), all }) });
    key.items[itemId] = { run: rel, armId: p.run.armId, taskId: p.run.taskId, replicate: p.run.replicate, allCriteria: all };
  });
  return { pack, items, key };
}

function main(argv) {
  const [root, runsFile, outDir, mdPath] = argv;
  const i = argv.indexOf('--extra');
  const { pack, items, key } = build({ root, runsFile, extraDirs: i < 0 ? [] : [argv[i + 1]] });
  fs.mkdirSync(outDir, { recursive: true });
  const labels = items.map((it) => ({ itemId: it.itemId, labels: Object.fromEntries(it.criteria.map((id) => [id, { verdict: null, quote: '', reason: '', minutes: null }])) }));
  fs.writeFileSync(path.join(outDir, 'sheet.json'), `${JSON.stringify({ schemaVersion: 1, pack: pack.revision, items: labels }, null, 2)}\n`);
  fs.writeFileSync(path.join(outDir, 'key.json'), `${JSON.stringify(key, null, 2)}\n`);
  fs.writeFileSync(mdPath, sheetMarkdown({ pack, items }));
  console.log(`rating sheet: ${items.length} items, ${items.reduce((n, it) => n + it.criteria.length, 0)} ratings, pack ${pack.revision}; ${mdPath}, ${outDir}/sheet.json, ${outDir}/key.json`);
  return 0;
}

if (require.main === module) {
  try { process.exit(main(process.argv.slice(2))); } catch (e) { console.error(`rating sheet: ${e.message}`); process.exit(1); }
}

module.exports = { sheetCriteria, sheetMarkdown, disputedOf, build };
