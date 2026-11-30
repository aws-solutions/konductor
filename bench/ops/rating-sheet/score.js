#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// Judge against person on a filled rating sheet (sheet.js): per judge, agreement and Cohen's kappa over the criteria the
// person rated pass, partial or fail. "cannot tell" and blank ratings are counted apart and never paired.
//   node score.js SHEET_DIR [KEY]   reads SHEET_DIR/sheet.json and KEY (default SHEET_DIR/key.json), and each item's judgments-quality.json
// Only records made against the sheet's pack revision are paired; the runs are only read.

const fs = require('node:fs');
const path = require('node:path');
const { percentAgreement, cohenKappa } = require('../../judge/agreement.js');

const RATED = new Set(['pass', 'partial', 'fail']);

/**
 * `sheet`: the filled sheet.json; `records`: item id -> that run's judge records. Returns
 * `{ rated, cannotTell, blank, judges: { judge: { n, agreement, kappa } } }`.
 */
function scoreSheet({ sheet, records }) {
  const out = { rated: 0, cannotTell: 0, blank: 0, judges: {} };
  const pairs = {};
  for (const it of sheet.items) {
    for (const [id, label] of Object.entries(it.labels)) {
      const v = label?.verdict ?? null;
      if (v === 'cannot tell') { out.cannotTell++; continue; }
      if (!RATED.has(v)) { out.blank++; continue; }
      out.rated++;
      for (const rec of records[it.itemId] ?? []) {
        const j = rec.criteria.find((c) => c.id === id && c.status === 'judged');
        if (j) (pairs[rec.judge] ||= []).push([v, j.verdict]);
      }
    }
  }
  for (const [judge, ps] of Object.entries(pairs)) out.judges[judge] = { n: ps.length, agreement: percentAgreement(ps), kappa: cohenKappa(ps) };
  return out;
}

function main([dir, keyFile]) {
  const sheet = JSON.parse(fs.readFileSync(path.join(dir, 'sheet.json'), 'utf8'));
  const key = JSON.parse(fs.readFileSync(keyFile ?? path.join(dir, 'key.json'), 'utf8'));
  const records = {};
  for (const [itemId, k] of Object.entries(key.items)) {
    const q = JSON.parse(fs.readFileSync(path.join(k.root ?? key.root, k.run, 'judgments-quality.json'), 'utf8'));
    records[itemId] = q.records.filter((r) => r.packRevision === sheet.pack && !r.judgeError);
  }
  const s = scoreSheet({ sheet, records });
  console.log(`rated ${s.rated}, cannot tell ${s.cannotTell} (left out), blank ${s.blank}; pack ${sheet.pack}`);
  for (const [j, v] of Object.entries(s.judges)) console.log(`  ${j}: n=${v.n} agreement=${v.agreement?.toFixed(2)} kappa=${v.kappa === null ? 'n/a' : v.kappa.toFixed(2)}`);
  if (!Object.keys(s.judges).length) console.log('  no judge record on this pack revision yet: run the pack rejudge first');
  return 0;
}

if (require.main === module) {
  try { process.exit(main(process.argv.slice(2))); } catch (e) { console.error(`rating score: ${e.message}`); process.exit(1); }
}

module.exports = { scoreSheet };
