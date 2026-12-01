#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// The judge panel of a pack rejudge, drawn from the owner's 30 blind cells (Fable's rulings 2026-12-01: step 4, and F3 of
// AGREE WITH A LIMIT). The owner writes the panel file from the calibration that rating-sheet/score.js --save wrote:
//   { "pack": "<revision>", "judges": ["a", "b", "c"], "chosenAt": "<ISO time>", "signedBy": "owner",
//     "calibration": "<path of the blind30 score file>", "kappa": { "a": 0.52, "b": 0.47, "c": 0.41 } }
//   node panel.js check FILE PACK   prints the judges, comma-separated, or the problems (exit 1)
// The rules: three judges of three known families, none of the Claude family (the agent is Claude), on the pinned pack; signed
// by the owner; a calibration file of the owner's 30 cells, older than the panel file (so the panel cannot come first); and per
// judge a kappa of KAPPA_MIN or more that matches the calibration.

const fs = require('node:fs');
const { familyOf } = require('../../judge/family.js');

const CELLS = 30;
const KAPPA_MIN = 0.4;

/** Problems of the calibration file named by `panel`, and of each judge's kappa against it. */
function calibrationProblems(panel, judges, fileMtimeMs, stat, read) {
  const t = panel?.calibration ? stat(panel.calibration) : null;
  if (!t) return ['calibration names no calibration file on disk (the owner\'s blind30 score file)'];
  const out = [];
  if (fileMtimeMs !== undefined && t.mtimeMs > fileMtimeMs) out.push('the panel file is older than its calibration');
  const cal = read(panel.calibration);
  if (cal?.cells !== CELLS) out.push(`the calibration must hold the owner's ${CELLS} cells (has ${cal?.cells ?? 'none'})`);
  for (const j of judges) {
    const k = panel?.kappa?.[j];
    const c = cal?.judges?.[j]?.kappa;
    if (typeof k !== 'number') { out.push(`${j}: no kappa in the panel file`); continue; }
    if (k < KAPPA_MIN) out.push(`${j}: kappa ${k} is under ${KAPPA_MIN}`);
    if (c !== k) out.push(`${j}: kappa ${k} does not match the calibration (${c ?? 'none'})`);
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

function main([cmd, file, pack]) {
  if (cmd !== 'check' || !file || !pack) { console.error('usage: panel.js check FILE PACK'); return 64; }
  if (!fs.existsSync(file)) { console.error(`no panel file ${file}`); return 1; }
  const panel = JSON.parse(fs.readFileSync(file, 'utf8'));
  const bad = panelProblems(panel, { pack, fileMtimeMs: fs.statSync(file).mtimeMs });
  if (bad.length) { console.error(bad.join('; ')); return 1; }
  console.log(panel.judges.join(','));
  return 0;
}

if (require.main === module) {
  try { process.exit(main(process.argv.slice(2))); } catch (e) { console.error(`panel: ${e.message}`); process.exit(1); }
}

module.exports = { panelProblems };
