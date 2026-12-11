#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// Judge against person on a filled rating sheet (sheet.js): per judge, agreement and Cohen's kappa over the criteria the
// person rated pass, partial or fail. "cannot tell" and blank ratings are counted apart and never paired.
//   node score.js SHEET_DIR [KEY]               reads SHEET_DIR/sheet.json and KEY (default SHEET_DIR/key.json), and each item's
//                                               judgments-quality.json; a prefilled sheet must have every item reviewed first
//   node score.js --spot-check SHEET.md KEY.json   the owner's filled spot-check sheet (sheet.js --spot-check) against the panel and each judge;
//                                               a blind sheet with its key (--spot-check-blind) also scores the point marks
//   node score.js SHEET_DIR --status            free, no key: items reviewed, ratings changed from the prefill, items left
//   node score.js SHEET_DIR --prefill FILE      writes sheet.json from another rater's filled sheet (FILE, only read), after
//                                               keeping the empty one as sheet.empty.json; refused when sheet.json holds ratings
// Flags of the agreement table: --records-root DIR reads each run's judgments-quality.json under DIR (a re-scored copy);
// --versus-sheet FILE adds another rater's filled sheet as one more "judge" (the key's `origin` maps a cell item to that
// sheet's item); --sheet NAME reads SHEET_DIR/NAME instead of sheet.json (sheet-fable.json: Fable's own ratings, the panel's
// calibration source since 2026-12-02); --save FILE writes { source, pack, judges, cells, rated, remembered, prefill, sheetDir,
// sheetFile, key, recordsRoot, recordsFrom } for report --judge-calibration and pack-rescore/panel.js, which re-scores
// sheetDir/sheetFile from recordsFrom itself.
// A cell whose reason starts with "remembered" (the owner recalled Fable's verdict) is left out of the kappa and counted.
// Only records made against the sheet's pack revision are paired; the runs are only read. A pack rejudge writes its records
// into a copy of the runs beside the blind root (run-pack-rejudge.sh: <S>/followup/pack-<rev>/runs), so that copy is read
// first when it exists, else the key's root.
// Prefill (owner decision 2026-12-01): the owner reviews Fable's blind ratings instead of rating from blank. Each item gets
// prefilled_from and reviewed (false); each rating keeps the prefill's own value in fable_value, so a changed verdict shows.

const fs = require('node:fs');
const path = require('node:path');
const { percentAgreement, cohenKappa } = require('../../judge/agreement.js');

const RATED = new Set(['pass', 'partial', 'fail']);
const PREFILL_NOTE = 'prefilled from an AI (Fable), reviewed by the owner';
const REMEMBERED = /^remembered/i;

/**
 * The owner's sheet from the empty `sheet` and Fable's filled `fable` sheet (same pack, items and criteria). Owner minutes start
 * blank: Fable's minutes stay in fable_value. Throws on any mismatch, and when `sheet` already holds a rating.
 */
function prefillSheet(sheet, fable) {
  if (fable.pack !== sheet.pack) throw new Error(`the Fable sheet is on pack ${fable.pack}, not the sheet's ${sheet.pack}`);
  if (sheet.items.some((it) => Object.values(it.labels).some((l) => l.verdict !== null))) throw new Error('sheet.json already holds ratings; nothing written');
  const items = sheet.items.map((it) => {
    const f = fable.items.find((x) => x.itemId === it.itemId);
    if (!f) throw new Error(`${it.itemId} is not rated in the Fable sheet`);
    if (Object.keys(f.labels).sort().join() !== Object.keys(it.labels).sort().join()) throw new Error(`${it.itemId}: criteria differ from the Fable sheet`);
    const labels = Object.fromEntries(Object.keys(it.labels).map((id) => {
      const { verdict, quote, reason, minutes } = f.labels[id];
      return [id, { verdict, quote, reason, minutes: null, fable_value: { verdict, quote, reason, minutes } }];
    }));
    return { itemId: it.itemId, prefilled_from: 'fable', reviewed: false, labels };
  });
  return { ...sheet, rater: PREFILL_NOTE, items };
}

/** `{ reviewed, total, unreviewed, ratings, changed: [{ itemId, criterion, fable, owner }] }` of a prefilled sheet. */
function reviewStatus(sheet) {
  const changed = [];
  let ratings = 0;
  for (const it of sheet.items) {
    for (const [id, l] of Object.entries(it.labels)) {
      ratings++;
      if (l.fable_value && l.verdict !== l.fable_value.verdict) changed.push({ itemId: it.itemId, criterion: id, fable: l.fable_value.verdict, owner: l.verdict });
    }
  }
  const unreviewed = sheet.items.filter((it) => it.reviewed !== true).map((it) => it.itemId);
  return { reviewed: sheet.items.length - unreviewed.length, total: sheet.items.length, unreviewed, ratings, changed };
}

const isPrefilled = (sheet) => sheet.items.some((it) => it.prefilled_from);
// A sheet whose items carry a reviewed flag (prefilled, or the blind cell sheet) is scored only when every item is reviewed.
const needsReview = (sheet) => sheet.items.some((it) => Object.hasOwn(it, 'reviewed'));

/**
 * The judgments-quality.json to read for key item `k` on pack `pack`: the pack rejudge's copy
 * (`<root>/../../pack-<pack>/runs/<run>`) when it exists, else the run under the key's root.
 */
function recordsFile(key, k, pack, recordsRoot = null) {
  if (recordsRoot) return path.join(recordsRoot, k.run, 'judgments-quality.json');
  const root = k.root ?? key.root;
  const copy = path.join(root, '..', '..', `pack-${pack}`, 'runs', k.run, 'judgments-quality.json');
  return fs.existsSync(copy) ? copy : path.join(root, k.run, 'judgments-quality.json');
}

/**
 * `sheet`: the filled sheet.json; `records`: item id -> that run's judge records. A rated cell whose reason starts with
 * "remembered" (the owner recalled Fable's verdict) is counted in `remembered` and never paired. Returns
 * `{ rated, cannotTell, blank, remembered, judges: { judge: { n, agreement, kappa, passRate, ownerPassRate } }, prefill }`;
 * ownerPassRate is the person's pass share on the same paired cells; passRate is the share of the
 * judge's paired verdicts that are pass; `prefill` is `{ from, changed, ratings }` for a prefilled sheet (how many ratings the person changed), else null.
 */
function scoreSheet({ sheet, records }) {
  const out = { rated: 0, cannotTell: 0, blank: 0, remembered: 0, judges: {}, prefill: null };
  const pairs = {};
  for (const it of sheet.items) {
    for (const [id, label] of Object.entries(it.labels)) {
      const v = label?.verdict ?? null;
      if (v !== null && REMEMBERED.test(String(label.reason ?? '').trim())) { out.remembered++; continue; }
      if (v === 'cannot tell') { out.cannotTell++; continue; }
      if (!RATED.has(v)) { out.blank++; continue; }
      out.rated++;
      for (const rec of records[it.itemId] ?? []) {
        const j = rec.criteria.find((c) => c.id === id && c.status === 'judged');
        if (j) (pairs[rec.judge] ||= []).push([v, j.verdict]);
      }
    }
  }
  for (const [judge, ps] of Object.entries(pairs)) {
    const share = (i) => ps.filter((p) => p[i] === 'pass').length / ps.length;
    out.judges[judge] = { n: ps.length, agreement: percentAgreement(ps), kappa: cohenKappa(ps), passRate: share(1), ownerPassRate: share(0) };
  }
  if (isPrefilled(sheet)) {
    const r = reviewStatus(sheet);
    out.prefill = { from: sheet.items.find((it) => it.prefilled_from).prefilled_from, changed: r.changed.length, ratings: r.ratings };
  }
  return out;
}

const { readJson } = require('../../runner/lib/util.js');
const writeJson = (file, v) => fs.writeFileSync(file, `${JSON.stringify(v, null, 2)}\n`);

/**
 * Scores the sheet in `dir` against the judge records its key `keyFile` names: under `recordsRoot` when given, else each
 * item's run (the pack rejudge's copy first, see recordsFile). `versusSheet` adds another rater's filled sheet as a judge.
 * Throws while a reviewed-flag sheet has an item not reviewed. Returns `{ sheet, s: scoreSheet(...), from }`, `from` the
 * resolved roots the records came from. Used by main and by pack-rescore/panel.js, which re-scores a saved calibration.
 */
function calibrate(dir, { keyFile, recordsRoot = null, versusSheet = null, sheetFile = 'sheet.json' }) {
  const sheet = readJson(path.join(dir, sheetFile));
  if (needsReview(sheet)) {
    const { unreviewed, total } = reviewStatus(sheet);
    if (unreviewed.length) throw new Error(`${unreviewed.length} of ${total} items are not reviewed yet (${unreviewed.join(', ')}): no agreement table until every item has "reviewed": true`);
  }
  const key = readJson(keyFile);
  const other = versusSheet ? readJson(versusSheet) : null;
  if (other && other.pack !== sheet.pack) throw new Error(`the other sheet is on pack ${other.pack}, not ${sheet.pack}`);
  const records = {};
  const from = new Set();
  for (const [itemId, k] of Object.entries(key.items)) {
    const f = recordsFile(key, k, sheet.pack, recordsRoot);
    from.add(path.resolve(f, '..', '..', '..', '..', '..'));
    records[itemId] = readJson(f).records.filter((r) => r.packRevision === sheet.pack && !r.judgeError);
    const o = other?.items.find((it) => it.itemId === (k.origin ?? itemId));
    if (o) records[itemId].push({ judge: `sheet:${other.rater ?? 'other'}`.split(' ')[0], criteria: Object.entries(o.labels).filter(([, l]) => RATED.has(l.verdict)).map(([id, l]) => ({ id, status: 'judged', verdict: l.verdict })) });
  }
  return { sheet, s: scoreSheet({ sheet, records }), from: [...from] };
}

function printStatus(sheet) {
  const r = reviewStatus(sheet);
  console.log(`items reviewed: ${r.reviewed} of ${r.total}`);
  if (isPrefilled(sheet)) {
    console.log(`ratings changed from Fable's: ${r.changed.length} of ${r.ratings}`);
    for (const c of r.changed) console.log(`  ${c.itemId} ${c.criterion}: ${c.fable} -> ${c.owner ?? '(blank)'}`);
  }
  console.log(`still unreviewed: ${r.unreviewed.join(', ') || 'none'}`);
}

/** --spot-check SHEET.md KEY.json: the owner's picks in a filled spot-check sheet (spot-check.js) against the panel and each judge. */
function spotCheck([sheetFile, keyFile]) {
  const sc = require('./spot-check.js');
  const r = sc.scoreSpotCheck(sc.parseSheet(fs.readFileSync(sheetFile, 'utf8')), readJson(keyFile));
  console.log(`rated ${r.rated}, blank ${r.blank}`);
  const line = (name, v) => console.log(`  ${name}: agrees with you on ${v.agree} of ${v.n}`);
  line('panel', r.panel);
  for (const [j, v] of Object.entries(r.byJudge)) line(j, v);
  console.log(`  items where you and the panel pick differently: ${r.disagree.join(', ') || 'none'}`);
  for (const [j, v] of Object.entries(r.byJudge)) console.log(`    ${j}: ${v.disagree.join(', ') || 'none'}`);
  if (r.scoreMae.n) console.log(`  your scores vs the panel's: mean difference ${r.scoreMae.value.toFixed(1)} points over ${r.scoreMae.n} scores`);
  if (r.points) {
    console.log('point marks (pass / partial / fail):');
    line('panel', r.points.panel);
    for (const [j, v] of Object.entries(r.points.byJudge)) line(j, v);
    for (const [id, v] of Object.entries(r.points.byPoint)) line(`point ${id}`, v);
  }
  return 0;
}

function main(argv) {
  if (argv[0] === '--spot-check') return spotCheck(argv.slice(1));
  const [dir] = argv;
  const file = path.join(dir, 'sheet.json');
  if (argv[1] === '--prefill') {
    const backup = path.join(dir, 'sheet.empty.json');
    if (fs.existsSync(backup)) throw new Error(`${backup} exists: the sheet was prefilled before; nothing written`);
    const sheet = readJson(file);
    const out = prefillSheet(sheet, readJson(argv[2]));
    writeJson(backup, sheet);
    writeJson(file, out);
    console.log(`prefilled ${out.items.length} items from ${argv[2]}; the empty sheet is kept as ${backup}`);
    return 0;
  }
  if (argv[1] === '--status') { printStatus(readJson(file)); return 0; }
  const flag = (name) => { const i = argv.indexOf(name); return i < 0 ? null : argv[i + 1]; };
  const keyFile = argv[1] && !argv[1].startsWith('--') ? argv[1] : path.join(dir, 'key.json');
  const sheetFile = flag('--sheet') ?? 'sheet.json';
  if (path.basename(sheetFile) !== sheetFile) throw new Error(`--sheet takes a file name in ${dir}, not a path: ${sheetFile}`);
  const { sheet, s, from } = calibrate(dir, { keyFile, recordsRoot: flag('--records-root'), versusSheet: flag('--versus-sheet'), sheetFile });
  console.log(`judge records from: ${from.join(', ')}`);
  if (flag('--save')) {
    writeJson(flag('--save'), {
      source: `${sheet.rater ?? 'the owner'}'s rating sheet ${path.resolve(dir)}`, pack: sheet.pack, judges: s.judges,
      cells: s.rated + s.cannotTell + s.remembered, rated: s.rated, remembered: s.remembered, prefill: s.prefill,
      sheetDir: path.resolve(dir), sheetFile, key: path.resolve(keyFile), recordsRoot: flag('--records-root') && path.resolve(flag('--records-root')), recordsFrom: from,
    });
  }
  console.log(`rated ${s.rated}, cannot tell ${s.cannotTell} (left out), remembered ${s.remembered} (left out of the kappa), blank ${s.blank}; pack ${sheet.pack}`);
  if (s.prefill) console.log(`prefilled from ${s.prefill.from}: the owner changed ${s.prefill.changed} of ${s.prefill.ratings} ratings (read the agreement with that in mind)`);
  for (const [j, v] of Object.entries(s.judges)) console.log(`  ${j}: n=${v.n} agreement=${v.agreement?.toFixed(2)} kappa=${v.kappa === null ? 'n/a' : v.kappa.toFixed(2)}`);
  if (!Object.keys(s.judges).length) console.log('  no judge record on this pack revision yet: run the pack rejudge first');
  return 0;
}

if (require.main === module) {
  try { process.exit(main(process.argv.slice(2))); } catch (e) { console.error(`rating score: ${e.message}`); process.exit(1); }
}

module.exports = { scoreSheet, calibrate, prefillSheet, reviewStatus, recordsFile, PREFILL_NOTE, REMEMBERED };
