#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// The judge panel of a pack rejudge, chosen after the panel test (Fable's ruling 2026-12-01, step 4: calibration of the
// candidate judges against the owner's ratings). The panel file is written by hand or by the calibration step:
//   { "pack": "<revision>", "judges": ["a", "b", "c"], "chosenAt": "<ISO time>", "panelTest": "<path of the panel test result>" }
//   node panel.js check FILE PACK   prints the judges, comma-separated, or the problems (exit 1)
// The rules: three judges of three known families, none of the Claude family (the agent is Claude), on the pinned pack, and
// a panel test result that exists and is older than the panel file, so the panel cannot be written before its test.

const fs = require('node:fs');
const { familyOf } = require('../../judge/family.js');

/** Problems of `panel` (parsed file) for `pack`; `stat(path)` gives `{ mtimeMs }` or null. Empty when it may be used. */
function panelProblems(panel, { pack, fileMtimeMs, stat = (p) => (fs.existsSync(p) ? fs.statSync(p) : null) }) {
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
  const t = panel?.panelTest ? stat(panel.panelTest) : null;
  if (!t) out.push('panelTest names no panel test result on disk');
  else if (fileMtimeMs !== undefined && t.mtimeMs > fileMtimeMs) out.push('the panel file is older than its panel test result');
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
