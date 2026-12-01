#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// Marks a bench report folder PARTIAL (Fable's N2, 2026-12-01): a pack rejudge step that ended on its cap or a bench budget
// exit reports only the tasks whose every arm and rep is judged, and every file a reader may open says so.
//   node partial.js DIR IN_REPORT TOTAL UNJUDGED_FILE
// report.md gets a "> PARTIAL" first line, report.json a top-level `partial` field, report.html a line after <body>, and each
// charts/*.svg a visible PARTIAL text and a PARTIAL title. A file that is not there is left out.

const fs = require('node:fs');
const path = require('node:path');

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Marks the report in `dir` as holding `inReport` of `total` runs, the rest listed in `unjudged`. */
function markPartial(dir, { inReport, total, unjudged }) {
  const note = `PARTIAL: ${inReport} of ${total} runs in this report (only tasks with every arm and rep judged); the rest are listed in ${unjudged}`;
  const edit = (file, fn) => { const f = path.join(dir, file); if (fs.existsSync(f)) fs.writeFileSync(f, fn(fs.readFileSync(f, 'utf8'))); };
  edit('report.md', (s) => `> ${note}\n\n${s}`);
  edit('report.json', (s) => `${JSON.stringify({ partial: { inReport, total, unjudged }, ...JSON.parse(s) }, null, 2)}\n`);
  edit('report.html', (s) => s.replace(/<body[^>]*>/, (b) => `${b}<p style="color:#b00000;font-weight:bold">${esc(note)}</p>`));
  const charts = path.join(dir, 'charts');
  for (const f of fs.existsSync(charts) ? fs.readdirSync(charts).filter((n) => n.endsWith('.svg')) : []) {
    edit(path.join('charts', f), (s) => s
      .replace(/<svg[^>]*>/, (b) => `${b}<text x="4" y="12" fill="#b00000" font-weight="bold">PARTIAL</text>`)
      .replace(/<title([^>]*)>/, '<title$1>PARTIAL: '));
  }
}

if (require.main === module) {
  const [dir, inReport, total, unjudged] = process.argv.slice(2);
  if (!dir || !unjudged) { console.error('usage: partial.js DIR IN_REPORT TOTAL UNJUDGED_FILE'); process.exit(64); }
  try { markPartial(dir, { inReport: Number(inReport), total: Number(total), unjudged }); } catch (e) { console.error(`partial: ${e.message}`); process.exit(1); }
}

module.exports = { markPartial };
