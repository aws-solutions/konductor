#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// The person's rating sheet for the quality pack (reports/judge-disagreement-2026-11-30.md section 7): 20 blind runs plus the
// added tasks of the run list (one run per arm and task, every judged criterion), the
// criteria to rate with their anchors and quote rule, and an empty row per criterion (verdict, quote, reason, minutes).
// The judges' verdicts and the arm are not in the sheet; key.json maps each item back. Criteria come from the shipped pack:
// in a run whose artifact types the pack revision changed (t2, t6 after D-329) every judged criterion, elsewhere only those
// the stored judges split on.
//   node sheet.js ROOT RUNS_FILE OUT_DIR SHEET_MD [--extra DIR] [--key FILE]
//   node sheet.js --spot-check STUDY_DIR OUT.md KEY.json [--n N] [--top K] [--seed S]    the pair-level spot-check of the judges on a quality-pack study (spot-check.js)
//   node sheet.js --spot-check-blind STUDY_DIR KEY.json OUT.md OUT_KEY.json   its blind form for an AI reviewer: full answers, point text, no marks
// ROOT holds the runs (only read). OUT_DIR gets sheet.json and key.json (or --key FILE, kept away from the rater); SHEET_MD the readable sheet.

const fs = require('node:fs');
const path = require('node:path');
const P = require('../../judge/pack/index.js');
const { fence, criterionMarkdown } = require('../../judge/calibrate.js');
const { armMarkers } = require('../../judge/markers.js');
const { readAnswerKey } = require('../../judge/revision.js');
const { seededShuffle } = require('../../runner/lib/util.js');
const { openRun } = require('../pack-rescore/open-run.js');
const { loadRedactions, redact } = require('../../judge/redact.js');
// The files a task points to: the same reader the pack's task context uses (judge/pack/context.js).
const { taskInputs } = require('../../judge/pack/context.js');

// A rater may say the bundle does not show enough to rate; the agreement leaves that out of the count (score.js).
const VERDICT_CHOICES = ['pass', 'partial', 'fail', 'cannot tell'];
// Sheet-only cue: in study v4 only konductor runs called read_file. The judges' log keeps it (both arms may call it); the sheet has no log.
const SHEET_CUE = /^[ \t]*- read_file:/m;

const readSpec = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** Whether any of `criteria` grades against the answer key (its text names the key or its Pattern key, or it needs one). */
const usesAnswerKey = (criteria) => criteria.some((c) => c.needsAnswerKey || /answer key|pattern key/i.test(JSON.stringify([c.question, c.levels, c.evidence])));

/**
 * One run of a task and arm, by the rule of the first 20 items: the most judge splits first, ties in the seeded order.
 * `runs`: `[{ run, splits, minutes, cue }]`. A run with an arm cue or over `maxMinutes` is skipped with the reason; when every
 * blind run is too long, the shortest is taken and `overLimit` says so. Throws when no run is blind.
 */
function pickRun(runs, { seed, maxMinutes }) {
  const ranked = seededShuffle(runs, seed).sort((a, b) => b.splits - a.splits);
  const skipped = [];
  for (const r of ranked) {
    if (r.cue.length) { skipped.push({ run: r.run, why: 'arm cue' }); continue; }
    if (r.minutes > maxMinutes) { skipped.push({ run: r.run, why: 'too long' }); continue; }
    return { pick: r, skipped, overLimit: false };
  }
  const blind = ranked.filter((r) => !r.cue.length).sort((a, b) => a.minutes - b.minutes);
  if (!blind.length) throw new Error(`no blind run among ${runs.map((r) => r.run).join(', ')}`);
  return { pick: blind[0], skipped, overLimit: true };
}

/** The two arms' items of one task in a seeded order, so the arm cannot be read from the position. */
const pairOrder = (pair, seed, salt) => seededShuffle(pair, seed + [...String(salt)].reduce((n, ch) => n + ch.charCodeAt(0), 0));

/**
 * The criteria a person rates in one run: every judged one when `all`, else the judged ones the judges split on, less
 * `skip` (criteria whose input the sheet does not show for that run).
 */
const sheetCriteria = ({ judged, disputed, all, skip = [] }) => (all ? [...judged] : judged.filter((id) => disputed.has(id))).filter((id) => !skip.includes(id));

/**
 * `text` without its work log. The log names the arm's tools (rating-sheet review 2026-11-30) and is not a deliverable. It runs
 * to the next top-level `## ` heading (tool results inside it are indented, so their headings do not end it) or to the end.
 */
function dropWorkLog(text) {
  const i = text.search(/^## Work log/m);
  if (i < 0) return text;
  const next = text.slice(i + 1).search(/^## /m);
  const rest = next < 0 ? '' : text.slice(i + 1 + next);
  return `${text.slice(0, i).replace(/\s+$/, '')}${rest ? `\n\n${rest}` : ''}`;
}


/**
 * `bundle` without the deleted `dotgit/*` lines. The sandbox renames a fixture's dotgit/ to .git, so the bundle lists every
 * file of it as deleted though no agent touched it; the section goes when nothing else is left in it.
 */
function dropFixtureGit(bundle) {
  return bundle.replace(/(\n*)## Files deleted\n((?:- .*(?:\n|$))+)/, (all, lead, list) => {
    const keep = list.split('\n').filter((l) => l && !l.startsWith('- dotgit/'));
    return keep.length ? `${lead}## Files deleted\n${keep.join('\n')}` : '';
  });
}

/** `changes` with the pack's terse diff-cut line said in plain words: where it stops, and that the files are complete below. */
const plainDiffCut = (changes) => changes.replace(/\[diff truncated at (\d+) chars\]/, (all, n) => `[The diff stops here: the sheet shows its first ${Number(n).toLocaleString('en-US')} characters, the same cut the judges saw. Every created or changed file is shown in full in the output bundle below.]`);

/** Per item: characters to read (task, inputs, answer key, changes, bundle), ratings, and minutes at 2,000 characters a minute plus 2 a rating. */
const itemStats = (items) => items.map((it) => {
  const chars = [it.taskPrompt, it.inputs ?? '', it.answerKey ?? '', it.changes ?? '', it.bundle].reduce((n, s) => n + s.length, 0);
  return { itemId: it.itemId, chars, ratings: it.criteria.length, minutes: Math.ceil(chars / 2000) + 2 * it.criteria.length };
});

/**
 * `{ itemId: { criterionId: line } }` from the run list's rule notes (`[{ criterion, items, reason }]`): the line a rater reads
 * under a rule that stays as written for this sheet (Fable, 2026-12-01). Throws when a listed item does not rate the criterion.
 */
function ruleNotes(notes, items) {
  const out = {};
  for (const n of notes ?? []) {
    for (const id of n.items) {
      const it = items.find((x) => x.itemId === id);
      if (!it || !it.criteria.includes(n.criterion)) throw new Error(`${id} does not rate ${n.criterion}`);
      (out[id] ??= {})[n.criterion] = `Rate this rule as written; it is the one the judges used. ${n.reason}. A fix is queued for the next pack.`;
    }
  }
  return out;
}

/** The minutes the run pick compares: without the task inputs, which are the same for every run of a task (so adding them keeps the pick). */
const pickMinutes = (item) => itemStats([{ itemId: 'x', ...item, inputs: undefined }])[0].minutes;

/** Throws when OUT_DIR's sheet.json holds ratings or a prefill: a sheet someone has started is never overwritten. */
function assertNoRatings(outDir) {
  const old = path.join(outDir, 'sheet.json');
  if (!fs.existsSync(old)) return;
  const s = JSON.parse(fs.readFileSync(old, 'utf8'));
  if (s.items.some((it) => it.prefilled_from || Object.values(it.labels).some((l) => l.verdict !== null))) throw new Error(`${old} holds ratings; nothing written (use another OUT_DIR)`);
}

/** The sheet as Markdown. Throws when a bundle still carries an arm cue, so the sheet stays blind. */
function sheetMarkdown({ pack, items, notes = {}, howTo = [], howToTitle = 'How to review (the sheet is prefilled from Fable\'s ratings)' }) {
  const byId = new Map(pack.criteria.map((c) => [c.id, c]));
  const stats = itemStats(items);
  const head = [
    `# Quality-pack rating sheet (pack revision ${pack.revision})`,
    ...(howTo.length ? [`## ${howToTitle}\n\n${howTo.map((l, i) => `${i + 1}. ${l}`).join('\n')}`] : []),
    'Rate each listed criterion pass, partial, fail or cannot tell from its three anchors only, against the output bundle. Choose cannot tell when the bundle does not show enough to decide; it is left out of the agreement count. Count where an anchor gives a number; between two anchors choose the lower one. Copy one line of the bundle as the quote, write one line of reason, and note the minutes you spent. The arm and the judges\u2019 verdicts are hidden; do not open key.json until you are done.',
    `Size and time per item (time: 1 minute per 2,000 characters read, plus 2 minutes a rating; total about ${stats.reduce((n, s) => n + s.minutes, 0)} minutes):`,
    ['| item | characters | ratings | minutes |', '|---|---|---|---|', ...stats.map((s) => `| ${s.itemId} | ${s.chars} | ${s.ratings} | ${s.minutes} |`)].join('\n'),
  ].join('\n\n');
  const body = items.map((it) => {
    const cue = cuesOf(`${it.bundle}\n${it.inputs ?? ''}`);
    if (cue.length) throw new Error(`${it.itemId}: arm cue in the bundle (${cue[0]}); the sheet would not be blind`);
    const crits = it.criteria.map((id) => byId.get(id));
    return [
      `## ${it.itemId}`,
      `Task given to the agent:\n\n> ${it.taskPrompt.replace(/\n/g, '\n> ')}`,
      ...(it.answerKey && usesAnswerKey(crits) ? [`Answer key (for checking statements only):\n\n${fence(it.answerKey)}`] : []),
      `Criteria:\n\n${crits.map((c) => {
        const md = criterionMarkdown({ id: c.id, dimension: c.dimension, question: c.question, levels: c.levels, quote: c.evidence.quote });
        const note = notes[it.itemId]?.[c.id];
        return note ? `${md}\n  - note: ${note}` : md;
      }).join('\n') || '(none)'}`,
      `Your verdict for each: ${VERDICT_CHOICES.join(', ')}.`,
      ['| criterion | your verdict | quote | reason | minutes |', '|---|---|---|---|---|', ...crits.map((c) => `| ${c.id} |  |  |  |  |`)].join('\n'),
      ...(it.inputs ? [`Files the task points to (from the starting folder, unchanged; not part of the agent's work):\n\n${fence(it.inputs)}`] : []),
      `Changes made by the agent:\n\n${fence(it.changes || '(no text changes)')}`,
      `Output bundle:\n\n${fence(it.bundle)}`,
    ].join('\n\n');
  });
  return `${[head, ...body].join('\n\n---\n\n')}\n`;
}

/** What in a sheet bundle names the arm: the judges' cue check plus the sheet-only read_file line. */
const cuesOf = (bundle) => [...armMarkers(bundle), ...(SHEET_CUE.test(bundle) ? ['read_file work-log line'] : [])];

/** Ids the stored judges did not all give the same verdict. */
function disputedOf(quality) {
  const by = new Map();
  for (const r of quality.records) for (const c of r.criteria) if (c.status === 'judged') (by.get(c.id) ?? by.set(c.id, new Set()).get(c.id)).add(c.verdict);
  return new Set([...by].filter(([, s]) => s.size > 1).map(([id]) => id));
}

/**
 * The sheet item of the run in `dir` (without its id), and its key entry. `all` rates every judged criterion; otherwise
 * every one when the pack changed the run's artifact types, else the disputed ones. The answer key is kept only when a
 * rated criterion grades against it.
 */
function draftItem(dir, pack, { extraDirs, all = false, skip = [], inputs = {} }) {
  const { quality, plan: p } = openRun(dir, pack, { extraDirs });
  const judged = p.app.criteria.filter((c) => c.status === 'judged').map((c) => c.criterion.id);
  const before = quality.records[0]?.artifacts?.declared ?? [];
  const every = all || before.join(',') !== p.app.declared.join(',');
  const disputed = disputedOf(quality);
  const criteria = sheetCriteria({ judged, disputed, all: every, skip });
  const byId = new Map(pack.criteria.map((c) => [c.id, c]));
  const answerKey = usesAnswerKey(criteria.map((id) => byId.get(id))) ? readAnswerKey(p.task.fixtureDir) : null;
  const own = inputs[p.run.taskId];
  const item = {
    taskPrompt: p.task.prompt, answerKey, bundle: dropFixtureGit(dropWorkLog(p.input.promptText)), changes: plainDiffCut(P.redactedChanges(p.app.stats, loadRedactions())), criteria,
    ...(own ? { inputs: redact(taskInputs(p.task.fixtureDir, own.paths), loadRedactions()).text } : {}),
  };
  return { item, splits: disputed.size, key: { armId: p.run.armId, taskId: p.run.taskId, replicate: p.run.replicate, allCriteria: every } };
}

/** The run directories `r1`, `r2` ... of one task and arm under `base`, relative to `root`. */
const repsOf = (root, base) => (fs.existsSync(path.join(root, base)) ? fs.readdirSync(path.join(root, base)).filter((d) => /^r\d+$/.test(d) && fs.statSync(path.join(root, base, d)).isDirectory()).sort().map((d) => `${base}/${d}`) : []);

/**
 * The added tasks (`spec.additions`): per task one run of each arm by `pickRun`, the pair in a seeded order, every judged
 * criterion rated. Returns `[{ item, key, note }]` in sheet order; `note` says what was skipped or over the time limit.
 */
function additionItems(spec, pack, extraDirs) {
  const add = spec.additions;
  const out = [];
  for (const t of add?.tasks ?? []) {
    if (t.pending) continue;
    const root = spec.roots[t.root];
    const pair = [];
    for (const arm of ['vanilla', 'konductor-adaptive']) {
      const cands = repsOf(root, `${t.batch}/${t.task}/${arm}`).map((rel) => {
        const d = draftItem(path.join(root, rel), pack, { extraDirs, all: true, inputs: spec.inputs?.tasks });
        return { run: rel, splits: d.splits, minutes: pickMinutes(d.item), cue: cuesOf(d.item.bundle), draft: d };
      });
      if (cands.length && cands.every((c) => !c.draft.item.criteria.length)) throw new Error(`${t.task}: the pack judges no criterion of this task (it declares no artifact type); mark it pending or declare it in the pack`);
      const got = pickRun(cands, { seed: add.seed, maxMinutes: add.maxMinutes });
      const note = [...got.skipped.map((s) => `a run skipped (${s.why})`), ...(got.overLimit ? [`every run is over ${add.maxMinutes} minutes; the shortest is used`] : [])];
      pair.push({ item: got.pick.draft.item, key: { root, run: got.pick.run, ...got.pick.draft.key }, task: t.task, note });
    }
    out.push(...pairOrder(pair, add.seed, t.task));
  }
  return out;
}

/** The picked cells of a cell sheet spec (`{ cells: [{ run, origin, criteria }] }`), in the file's order. */
const cellsOf = (spec) => spec.cells ?? [];

/**
 * A sheet of picked cells only (Fable's ruling 2026-12-01: the owner rates 30 cells blind, with no other rater's verdicts):
 * one item per picked run in a seeded order, showing only its picked criteria. The key keeps each item's run and `origin`
 * (the main sheet's item id), so the checker can compare with another rater's sheet. Throws when a picked criterion is not
 * judged on that run.
 */
/** Throws when a cell sheet spec names another pack than `revision`: its ratings compare with verdicts made on that pack. */
function buildCellsGuard(spec, revision) {
  if (spec.pack && spec.pack !== revision) throw new Error(`this cell sheet was built on pack ${spec.pack}; the shipped pack is ${revision}. Its ratings compare with verdicts on ${spec.pack}, so it is not rebuilt; write a new cell list for the new pack`);
}

function buildCells({ root, spec, pack, extraDirs }) {
  buildCellsGuard(spec, pack.revision);
  const items = [];
  const key = { pack: pack.revision, root, items: {} };
  seededShuffle(cellsOf(spec), spec.seed).forEach((c, i) => {
    const d = draftItem(path.join(root, c.run), pack, { extraDirs, all: true, inputs: spec.inputs?.tasks });
    const missing = c.criteria.filter((id) => !d.item.criteria.includes(id));
    if (missing.length) throw new Error(`${c.run}: ${missing.join(', ')} not judged on this run`);
    const byId = new Map(pack.criteria.map((x) => [x.id, x]));
    const answerKey = usesAnswerKey(c.criteria.map((id) => byId.get(id))) ? d.item.answerKey : null;
    const itemId = `cell-item-${String(i + 1).padStart(2, '0')}`;
    items.push({ itemId, ...d.item, answerKey, criteria: [...c.criteria] });
    key.items[itemId] = { run: c.run, origin: c.origin, ...d.key };
  });
  return { pack, items, key, notes: [], ruleNotes: {}, howTo: spec.howTo?.lines ?? [], howToTitle: spec.howTo?.title, cells: true };
}

function build({ root, runsFile, extraDirs }) {
  const pack = P.loadPack('quality');
  const spec = readSpec(runsFile);
  if (spec.cells) return buildCells({ root, spec, pack, extraDirs });
  const order = seededShuffle(spec.runs, spec.seed);
  const items = [];
  const notes = [];
  const key = { pack: pack.revision, root, items: {} };
  order.forEach((rel, i) => {
    const d = draftItem(path.join(root, rel), pack, { extraDirs, skip: spec.skip?.[rel]?.criteria ?? [], inputs: spec.inputs?.tasks });
    const itemId = `item-${String(i + 1).padStart(2, '0')}`;
    items.push({ itemId, ...d.item });
    key.items[itemId] = { run: rel, ...d.key };
  });
  for (const a of additionItems(spec, pack, extraDirs)) {
    const itemId = `item-${String(items.length + 1).padStart(2, '0')}`;
    items.push({ itemId, ...a.item });
    key.items[itemId] = a.key;
    notes.push({ itemId, task: a.task, note: a.note });
  }
  return { pack, items, key, notes, ruleNotes: ruleNotes(spec.ruleNotes?.notes, items), howTo: spec.howTo?.lines ?? [] };
}

/**
 * The sampling options of `--spot-check`: `--n N` (pairs, default 20), `--top K` (largest gaps shown first, default 5, 0 for a
 * purely random sample) and `--seed S` (the same seed gives the same sample). Throws on an unknown option or a bad number.
 */
function sampleOptions(flags) {
  const names = { '--n': ['n', 1], '--top': ['top', 0], '--seed': ['seed', 0] };
  const out = {};
  for (let i = 0; i < flags.length; i += 2) {
    const spec = names[flags[i]];
    if (!spec) throw new Error(`unknown option ${flags[i]}; the options are --n, --top and --seed`);
    const value = /^\d+$/.test(flags[i + 1] ?? '') ? Number(flags[i + 1]) : NaN;
    if (!(value >= spec[1])) throw new Error(`${flags[i]} needs a whole number of ${spec[1]} or more`);
    out[spec[0]] = value;
  }
  return out;
}

/** --spot-check STUDY_DIR OUT.md KEY.json [--n N] [--top K] [--seed S]: the person spot-check sheet of the judges (spot-check.js) from a quality-pack study's run folders. */
function spotCheck([root, mdPath, keyPath, ...flags]) {
  const sample = sampleOptions(flags);
  const { readStudy, summarizeStudy } = require('../../report/quality-runs.js');
  const { loadTasks, suiteExtraDirs, BENCH_DIR } = require('../../runner/lib/tasks.js');
  const tasks = loadTasks(BENCH_DIR, { extraDirs: suiteExtraDirs('pack') });
  const classOf = (id) => tasks.get(id)?.class ?? 'unknown';
  const { md, key } = require('./spot-check.js').buildSpotCheck({ root, summary: summarizeStudy(readStudy(root), { classOf }), classOf, ...sample });
  for (const f of [mdPath, keyPath]) if (fs.existsSync(f)) throw new Error(`${f} exists; nothing written`);
  fs.writeFileSync(mdPath, md);
  fs.writeFileSync(keyPath, `${JSON.stringify(key, null, 2)}\n`);
  console.log(`spot-check sheet: ${key.items.length} items, ${new Set(key.items.map((i) => i.class)).size} task types; ${mdPath}, key ${keyPath}`);
  return 0;
}

/**
 * --spot-check-blind STUDY_DIR KEY.json OUT.md OUT_KEY.json: the blind spot-check sheet for an AI reviewer (spot-check.js
 * buildBlindSheet), same items and A/B as KEY.json (only read); OUT_KEY.json is that key plus the judges' point marks.
 */
function spotCheckBlind([root, keyPath, mdPath, outKeyPath]) {
  const { readStudy, summarizeStudy } = require('../../report/quality-runs.js');
  const key = JSON.parse(fs.readFileSync(keyPath, 'utf8'));
  const pointText = Object.fromEntries(P.loadPack('quality').criteria.map((c) => [c.id, c.question]));
  const { md, key: out } = require('./spot-check.js').buildBlindSheet({ root, summary: summarizeStudy(readStudy(root)), key, pointText });
  for (const f of [mdPath, outKeyPath]) if (fs.existsSync(f)) throw new Error(`${f} exists; nothing written`);
  fs.writeFileSync(mdPath, md);
  fs.writeFileSync(outKeyPath, `${JSON.stringify(out, null, 2)}\n`);
  console.log(`blind spot-check sheet: ${out.items.length} items, ${out.items.reduce((n, it) => n + Object.keys(it.points).length, 0)} points; ${mdPath}, key ${outKeyPath}`);
  return 0;
}

function main(argv) {
  if (argv[0] === '--spot-check') return spotCheck(argv.slice(1));
  if (argv[0] === '--spot-check-blind') return spotCheckBlind(argv.slice(1));
  const [root, runsFile, outDir, mdPath] = argv;
  const i = argv.indexOf('--extra');
  const { pack, items, key, notes, ruleNotes: rn, howTo, howToTitle, cells } = build({ root, runsFile, extraDirs: i < 0 ? [] : [argv[i + 1]] });
  fs.mkdirSync(outDir, { recursive: true });
  assertNoRatings(outDir);
  const labels = items.map((it) => ({ itemId: it.itemId, ...(cells ? { reviewed: false } : {}), labels: Object.fromEntries(it.criteria.map((id) => [id, { verdict: null, quote: '', reason: '', minutes: null }])) }));
  fs.writeFileSync(path.join(outDir, 'sheet.json'), `${JSON.stringify({ schemaVersion: 1, pack: pack.revision, verdictChoices: VERDICT_CHOICES, items: labels }, null, 2)}\n`);
  const k = argv.indexOf('--key');
  const keyFile = k < 0 ? path.join(outDir, 'key.json') : argv[k + 1];
  fs.writeFileSync(keyFile, `${JSON.stringify(key, null, 2)}\n`);
  fs.writeFileSync(mdPath, sheetMarkdown({ pack, items, notes: rn, howTo, howToTitle }));
  for (const n of notes) console.log(`${n.itemId} (${n.task}): ${n.note.join('; ') || 'first-ranked run'}`);
  console.log(`rating sheet: ${items.length} items, ${items.reduce((n, it) => n + it.criteria.length, 0)} ratings, pack ${pack.revision}; ${mdPath}, ${outDir}/sheet.json, key ${keyFile}`);
  return 0;
}

if (require.main === module) {
  try { process.exit(main(process.argv.slice(2))); } catch (e) { console.error(`rating sheet: ${e.message}`); process.exit(1); }
}

module.exports = { VERDICT_CHOICES, readSpec, usesAnswerKey, pickRun, pairOrder, sheetCriteria, dropWorkLog, taskInputs, dropFixtureGit, plainDiffCut, pickMinutes, ruleNotes, assertNoRatings, cellsOf, buildCellsGuard, itemStats, sheetMarkdown, disputedOf, build };
