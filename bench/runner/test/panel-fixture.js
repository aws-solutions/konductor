// SPDX-License-Identifier: Apache-2.0
'use strict';

// Test helper: a real calibration for ops/pack-rescore/panel.js (Fable's N3, N4, 2026-12-01; the reference is Fable's own
// sheet since 2026-12-02). It writes the panel test result, a sheet-fable.json of 235 rated cells on pack e1daa0ab7c06, its key,
// the judge records under the re-scored copy, then runs rating-sheet/score.js --sheet sheet-fable.json --save, so the
// calibration file is score.js's own. Times: panel test, then calibration, then panel.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const CAL_PACK = 'e1daa0ab7c06';
// amazon-ergo and grok-4.7: the calibrated kiro-cli seats (judge/calibrated-panel.json), so a routed panel can be drawn too.
const JUDGES = ['gpt-5.6-luna', 'deepseek-3.2', 'qwen3-coder-next', 'glm-5', 'minimax-m2.5', 'amazon-ergo', 'grok-4.7'];
const SCORE = path.join(__dirname, '..', '..', 'ops', 'rating-sheet', 'score.js');
const IDS = ['c1', 'c2', 'c3', 'c4', 'c5'];
// 47 items of 5 cells: Fable's 235 rated cells.
const ITEMS = 47;
const ago = (file, s) => { const d = new Date(Date.now() - s * 1000); fs.utimesSync(file, d, d); };

/**
 * Writes the calibration under `t`. `cells`: how many of the 235 cells the reference rated (the rest blank); `low`: judges that
 * give the opposite verdict on every cell; `lenient`: judge -> how many reference fails it passes instead; `remembered`: how many first cells carry a "remembered" reason; `root`: the
 * folder name under S/followup that holds the judge records. Returns `{ cal, table, root }`.
 */
function calibrationFixture(t, { cells = 235, low = [], lenient = {}, remembered = 0, root = `pack-${CAL_PACK}-q2` } = {}) {
  const passed = Object.fromEntries(Object.keys(lenient).map((j) => [j, 0]));
  const fu = path.join(t, 'S', 'followup');
  const table = path.join(fu, `panel-test-${CAL_PACK}`, 'table.md');
  fs.mkdirSync(path.dirname(table), { recursive: true });
  fs.writeFileSync(table, '| judge | kappa |\n');
  const runs = path.join(fu, root, 'runs');
  const dir = path.join(t, 'reference');
  fs.mkdirSync(dir, { recursive: true });
  const items = [];
  const key = { root: path.join(t, 'blind-root'), items: {} };
  for (let i = 0; i < ITEMS; i++) {
    const itemId = `cell-item-${String(i + 1).padStart(2, '0')}`;
    const labels = {};
    IDS.forEach((id, c) => {
      const k = i * IDS.length + c;
      labels[id] = { verdict: k < cells ? (k % 2 ? 'pass' : 'fail') : null, reason: k < remembered ? 'remembered: Fable said so' : 'read the diff' };
    });
    items.push({ itemId, labels });
    const run = `A/t${i + 1}/vanilla/r1`;
    key.items[itemId] = { run };
    const flip = (v) => (v === 'pass' ? 'fail' : 'pass');
    // A lenient judge passes its first lenient[judge] cells that the owner failed.
    const verdictOf = (judge, v) => {
      if (low.includes(judge)) return flip(v);
      if (v === 'fail' && passed[judge] < (lenient[judge] ?? 0)) { passed[judge]++; return 'pass'; }
      return v ?? 'pass';
    };
    const records = JUDGES.map((judge) => ({ judge, packRevision: CAL_PACK, criteria: IDS.map((id) => ({ id, status: 'judged', verdict: verdictOf(judge, labels[id].verdict) })) }));
    fs.mkdirSync(path.join(runs, run), { recursive: true });
    fs.writeFileSync(path.join(runs, run, 'judgments-quality.json'), JSON.stringify({ records }));
  }
  fs.writeFileSync(path.join(dir, 'sheet-fable.json'), JSON.stringify({ schemaVersion: 1, pack: CAL_PACK, rater: 'fable (AI, not a person)', items }));
  fs.writeFileSync(path.join(dir, 'key.json'), JSON.stringify(key));
  const cal = path.join(t, 'calibration-fable.json');
  const r = spawnSync(process.execPath, [SCORE, dir, '--sheet', 'sheet-fable.json', '--records-root', runs, '--save', cal], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`score.js --save failed: ${r.stderr}`);
  ago(table, 180);
  ago(cal, 120);
  return { cal, table, root: runs, stdout: r.stdout };
}

/** Writes the panel `file` drawn from the fixture: each judge's kappa from the calibration unless `kappa` names it. */
function writePanelFile(file, fx, { judges, pack, signedBy = 'owner', kappa = {} }) {
  const own = JSON.parse(fs.readFileSync(fx.cal, 'utf8')).judges;
  const k = Object.fromEntries(judges.map((j) => [j, kappa[j] ?? own[j]?.kappa]));
  fs.writeFileSync(file, JSON.stringify({ pack, judges, chosenAt: new Date().toISOString(), signedBy, panelTest: fx.table, calibration: fx.cal, kappa: k }));
}

module.exports = { calibrationFixture, writePanelFile, ago, CAL_PACK };
