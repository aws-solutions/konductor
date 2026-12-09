// SPDX-License-Identifier: Apache-2.0
'use strict';

// What bench/judge/calibrated-panel.json says about the judges of a pass, and whether a panel may judge at all. A pass
// names its judges itself (there is no default panel); this only reports their calibration and checks the families.

const fs = require('node:fs');
const path = require('node:path');
const { familyOf, MIN_PANEL_FAMILIES } = require('./family.js');

// BENCH_PANEL_FILE points the ops stub tests at another record; a study never sets it.
const PANEL_FILE = process.env.BENCH_PANEL_FILE || path.join(__dirname, 'calibrated-panel.json');

/** The calibration record: `file` as a parsed object, or the bench's own calibrated-panel.json. */
const loadPanel = (file = null) => file ?? JSON.parse(fs.readFileSync(PANEL_FILE, 'utf8'));

/**
 * One row per judge: `{judge, family, state, kappa}`, state 'calibrated', 'failed' (under the bar) or 'uncalibrated' (the
 * file names it nowhere; its kappa is null).
 */
function panelStatus(judges, file = null) {
  const rec = loadPanel(file);
  const find = (list, j) => (list ?? []).find((x) => x.judge === j);
  return judges.map((judge) => {
    const ok = find(rec.calibrated, judge);
    const bad = find(rec.failed, judge);
    const hit = ok ?? bad;
    return { judge, family: familyOf(judge), state: ok ? 'calibrated' : bad ? 'failed' : 'uncalibrated', kappa: hit ? hit.kappa : null };
  });
}

/** The lines a plan prints, one per judge, a WARNING line for each failed judge and one for the pending seats. */
function panelLines(rows, file = null) {
  const rec = loadPanel(file);
  const lines = rows.map((r) => (r.state === 'calibrated' ? `${r.judge} (${r.family}): calibrated, kappa ${r.kappa}`
    : r.state === 'failed' ? `WARNING: ${r.judge} (${r.family}) FAILED calibration: kappa ${r.kappa} under the bar ${rec.bar} on pack ${rec.calibrationPack}`
      : `${r.judge} (${r.family}): not in calibrated-panel.json (no calibration on record)`));
  for (const p of rec.pending ?? []) lines.push(`pending seat ${p.seat}: ${p.test}`);
  return lines;
}

/** Why a panel may not judge: no judge, an unknown family, a Claude judge (the agent's family), two of one family, fewer than the minimum families. Empty when it may. */
function panelProblems(rows) {
  if (!rows.length) return ['no judge named'];
  const out = [];
  const seen = new Set();
  for (const r of rows) {
    if (!r.family) out.push(`${r.judge}: its model family is unknown`);
    else if (r.family === 'claude') out.push(`${r.judge}: a Claude-family judge may not judge a Claude agent`);
    else if (seen.has(r.family)) out.push(`two judges of the ${r.family} family`);
    else seen.add(r.family);
  }
  if (!out.length && seen.size < MIN_PANEL_FAMILIES) out.push(`the panel has ${seen.size} families; a verdict needs ${MIN_PANEL_FAMILIES} families`);
  return out;
}

module.exports = { PANEL_FILE, loadPanel, panelStatus, panelLines, panelProblems };

// node panel-status.js A,B,C: prints each judge's calibration and any reason the panel may not judge; exit 1 on a reason.
if (require.main === module) {
  const rows = panelStatus((process.argv[2] ?? '').split(',').map((s) => s.trim()).filter(Boolean));
  const problems = panelProblems(rows);
  console.log([...panelLines(rows), ...problems.map((x) => `PANEL REFUSED: ${x}`)].join('\n'));
  process.exit(problems.length ? 1 : 0);
}
