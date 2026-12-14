#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// The judge panel of a pack rejudge, calibrated against Fable's 235 ratings of the rating sheet (owner decision 2026-12-02: the
// 30-cell blind sheet was dropped; the kappa bar stays 0.4). Fable's rulings 2026-12-01: step 4, F3, N3, N4.
// THE REFERENCE IS A CLAUDE-FAMILY RATER. Fable is Claude, and so is the agent; the family rule bars Claude from judging, but
// here Claude is the yardstick. So a kappa of 0.4 means "agrees with a Claude reader", not "agrees with a person": it may
// favour judges that read like Claude. Only a human reference removes that bias.
// The owner writes the panel file from the calibration that rating-sheet/score.js --save wrote:
//   { "pack": "<revision>", "judges": ["a", "b", "c"], "chosenAt": "<ISO time>", "signedBy": "owner",
//     "panelTest": "<the panel test result, S/followup/panel-test-e1daa0ab7c06/table.md>",
//     "calibration": "<path of the score.js --save file on sheet-fable.json>", "kappa": { "a": 0.52, "b": 0.47, "c": 0.41 } }
//   node panel.js check FILE PACK   prints the judges, comma-separated, or the problems (exit 1)
//   node panel.js sign DRAFT PACK --owner   the owner's one step: signs the draft, writes pack-PACK/panel.json next to it, checks it
// The rules: three judges of three known families, none of the Claude family (the agent is Claude), on the pinned pack; signed
// by the owner; the panel test result older than the calibration, the calibration older than the panel file. The calibration
// must be score.js's own file on pack CAL_PACK, read from CAL_SHEET (Fable's own sheet, not a prefilled one). panel.js re-scores
// its sheetDir/sheetFile from its records itself (score.js calibrate) and uses only those numbers, never the ones in the file:
// CAL_RATED rated cells, and per judge a kappa of KAPPA_MIN or more, which the panel file states to 2 decimals. Every records root must lie under S/followup/pack-CAL_PACK*/runs or the
// panel test's own runs folder, so the kappas come from the judging the panel test checked.
// Keep bar on lenience: a judge may pass at most PASS_ABOVE_MAX points more of the paired cells than the reference rater.

const fs = require('node:fs');
const path = require('node:path');
const { familyOf } = require('../../judge/family.js');
const { calibrate } = require('../rating-sheet/score.js');

// The reference: Fable's sheet in the rating sheet folder, 235 of its 237 cells rated (2 are "cannot tell").
const CAL_SHEET = 'sheet-fable.json';
const CAL_RATED = 235;
const KAPPA_MIN = 0.4;
// The keep bar's lenience limit: a judge passes at most this many points more of the paired cells than the reference does.
const PASS_ABOVE_MAX = 15;
const CAL_PACK = 'e1daa0ab7c06';
const SAVED = ['sheetDir', 'key', 'recordsFrom'];

const under = (p, dir) => { const r = path.relative(dir, p); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };

/** Problems of the records roots `from`: each must lie under S/followup/pack-CAL_PACK* /runs or the panel test's runs. */
function rootProblems(from, panelTest) {
  const pt = path.dirname(path.resolve(panelTest));
  const followup = path.dirname(pt);
  const inCopy = (r) => { const [top, runs] = path.relative(followup, r).split(path.sep); return under(r, followup) && top.startsWith(`pack-${CAL_PACK}`) && runs === 'runs'; };
  return from.filter((r) => !under(r, path.join(pt, 'runs')) && !inCopy(r))
    .map((r) => `the calibration has records from ${r}, not under ${followup}/pack-${CAL_PACK}*/runs or ${pt}/runs`);
}

/** Problems of the panel test, the calibration named by `panel`, their order, and each judge's re-scored kappa. */
function calibrationProblems(panel, judges, fileMtimeMs, stat, read) {
  const out = [];
  const pt = panel?.panelTest ? stat(panel.panelTest) : null;
  if (!pt) out.push('panelTest names no panel test result on disk');
  else if (!path.basename(path.dirname(panel.panelTest)).startsWith(`panel-test-${CAL_PACK}`)) out.push(`panelTest ${panel.panelTest} is not in a panel-test-${CAL_PACK} folder`);
  const t = panel?.calibration ? stat(panel.calibration) : null;
  if (!t) return [...out, `calibration names no calibration file on disk (score.js --save on ${CAL_SHEET})`];
  if (fileMtimeMs !== undefined && t.mtimeMs > fileMtimeMs) out.push('the panel file is older than its calibration');
  if (pt && pt.mtimeMs > t.mtimeMs) out.push('the calibration is older than its panel test result');
  const cal = read(panel.calibration);
  const missing = SAVED.filter((k) => cal?.[k] === undefined);
  if (missing.length) return [...out, `the calibration is not a score.js --save file (no ${missing.join(', ')}): a hand-typed summary is refused`];
  if (cal.pack !== CAL_PACK) out.push(`the calibration is on pack ${cal.pack}, not ${CAL_PACK}`);
  if (cal.sheetFile !== CAL_SHEET) out.push(`the calibration reads ${cal.sheetFile ?? 'sheet.json'}, not Fable's ${CAL_SHEET}`);
  if (cal.prefill !== null) out.push(`the calibration comes from a prefilled sheet (prefill is not null); a panel needs ${CAL_SHEET} itself`);
  let own;
  try { own = calibrate(cal.sheetDir, { keyFile: cal.key, recordsRoot: cal.recordsRoot ?? null, sheetFile: cal.sheetFile ?? 'sheet.json' }); } catch (e) { return [...out, `the calibration cannot be re-scored: ${e.message}`]; }
  if (own.sheet.pack !== CAL_PACK) out.push(`the calibration sheet is on pack ${own.sheet.pack}, not ${CAL_PACK}`);
  if (own.s.prefill !== null) out.push(`the calibration sheet is prefilled; a panel needs ${CAL_SHEET} itself`);
  if ([...own.from].sort().join() !== [...cal.recordsFrom].sort().join()) out.push('the calibration\'s recordsFrom differs from the records it re-scores from');
  if (pt) out.push(...rootProblems(own.from, panel.panelTest));
  if (own.s.rated !== CAL_RATED) out.push(`the calibration must hold Fable's ${CAL_RATED} rated cells (has ${own.s.rated})`);
  for (const j of judges) {
    const k = panel?.kappa?.[j];
    const mine = own.s.judges[j]?.kappa;
    if (typeof mine !== 'number') { out.push(`${j}: no kappa on the re-scored calibration`); continue; }
    if (mine < KAPPA_MIN) out.push(`${j}: kappa ${mine.toFixed(2)} is under ${KAPPA_MIN}`);
    const { passRate, ownerPassRate } = own.s.judges[j];
    const above = Math.round((passRate - ownerPassRate) * 100);
    if ((passRate - ownerPassRate) * 100 > PASS_ABOVE_MAX + 1e-9) out.push(`${j}: passes ${Math.round(passRate * 100)}% of the cells, ${above} points above the reference's ${Math.round(ownerPassRate * 100)}%; the keep bar is ${PASS_ABOVE_MAX}`);
    if (typeof k !== 'number' || Math.abs(k - mine) > 0.005) out.push(`${j}: kappa ${k ?? 'none'} does not match the re-scored ${mine.toFixed(2)}`);
  }
  return out;
}

/** Problems of `panel` (parsed file) for `pack`; `stat(path)` gives `{ mtimeMs }` or null. Empty when it may be used. */
function panelProblems(panel, { pack, fileMtimeMs, stat = (p) => (fs.existsSync(p) ? fs.statSync(p) : null), read = (p) => JSON.parse(fs.readFileSync(p, 'utf8')) }) {
  const out = [];
  if (panel?.pack !== pack) out.push(`the panel is for pack ${panel?.pack}, not the pinned ${pack}`);
  const judges = Array.isArray(panel?.judges) ? panel.judges : [];
  if (judges.length !== 3) out.push(`a panel has 3 judges (has ${judges.length})`);
  const fams = judges.map(familyOf);
  judges.forEach((j, i) => {
    if (!fams[i]) out.push(`${j}: its model family is unknown`);
    else if (fams[i] === 'claude') out.push(`${j}: a Claude-family judge may not judge a Claude agent`);
  });
  if (new Set(fams.filter(Boolean)).size !== fams.filter(Boolean).length) out.push('two judges share a family');
  if (!panel?.chosenAt || !Number.isFinite(Date.parse(panel.chosenAt))) out.push('chosenAt is missing or not a time');
  if (panel?.signedBy !== 'owner') out.push(`the panel must be signed by the owner (signedBy is ${panel?.signedBy ?? 'missing'})`);
  out.push(...calibrationProblems(panel, judges, fileMtimeMs, stat, read));
  return out;
}

/** Prints the judges of `panel` for `pack` when `file` passes panelProblems, else the problems (exit 1). */
function checkFile(file, pack) {
  const panel = JSON.parse(fs.readFileSync(file, 'utf8'));
  const bad = panelProblems(panel, { pack, fileMtimeMs: fs.statSync(file).mtimeMs });
  if (bad.length) { console.error(bad.join('; ')); return 1; }
  console.log(panel.judges.join(','));
  return 0;
}

/**
 * The owner's one step: signs DRAFT (signedBy "owner", chosenAt now), writes it as <DRAFT's folder>/pack-PACK/panel.json
 * and checks it. The check runs on a temp file first, so a failure leaves no panel file; the draft is never changed.
 * Only runs with --owner: a worker must not sign for the owner.
 */
function signDraft(draft, pack, flags) {
  if (!flags.includes('--owner')) { console.error('panel.js sign signs for the owner: add --owner only when you are the owner'); return 64; }
  if (!fs.existsSync(draft)) { console.error(`no panel draft ${draft}`); return 1; }
  const panel = JSON.parse(fs.readFileSync(draft, 'utf8'));
  if (panel.signedBy === 'owner') { console.error(`${draft} is already signed`); return 1; }
  const dir = path.join(path.dirname(path.resolve(draft)), `pack-${pack}`);
  const tmp = path.join(dir, `panel.json.${process.pid}.tmp`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(tmp, `${JSON.stringify({ ...panel, signedBy: 'owner', chosenAt: new Date().toISOString() }, null, 2)}\n`);
  const rc = checkFile(tmp, pack);
  if (rc === 0) fs.renameSync(tmp, path.join(dir, 'panel.json'));
  else fs.rmSync(tmp);
  return rc;
}

function main([cmd, file, pack, ...flags]) {
  if (!['check', 'sign'].includes(cmd) || !file || !pack) { console.error('usage: panel.js check FILE PACK | panel.js sign DRAFT PACK --owner'); return 64; }
  if (cmd === 'sign') return signDraft(file, pack, flags);
  if (!fs.existsSync(file)) { console.error(`no panel file ${file}`); return 1; }
  return checkFile(file, pack);
}

if (require.main === module) {
  try { process.exit(main(process.argv.slice(2))); } catch (e) { console.error(`panel: ${e.message}`); process.exit(1); }
}

module.exports = { panelProblems, CAL_SHEET, CAL_RATED };
