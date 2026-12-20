// SPDX-License-Identifier: Apache-2.0
'use strict';

// `bench runs index`: reads the studies file and the records it names, and writes the run index (docs/run-record.md).
// Free: it reads files and writes only into --out. It never starts a run and never calls a model.

const fs = require('node:fs');
const path = require('node:path');
const { buildIndex, writeBuilt } = require('./build.js');

const BENCH_DIR = path.join(__dirname, '..', '..', '..');
const DEFAULT_STUDIES = path.join(BENCH_DIR, 'ops', 'run-studies.json');
const DEFAULT_ROWS = path.join(BENCH_DIR, 'ops', 'rows.json');
const flag = (v) => (v && v !== true ? String(v) : null);

/** One line a study: its id, how many runs, its state and its rows. */
function studyLine(s) {
  const n = `${s.run_count} run${s.run_count === 1 ? '' : 's'}`;
  return `${s.id.padEnd(14)} ${n.padEnd(9)} ${s.state.padEnd(8)} rows: ${s.rows.join(', ') || '-'}`;
}

function readManifest(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { throw new Error(`cannot read the studies file ${file}: ${e.code || e.message}`); }
  try { return JSON.parse(text); } catch (e) { throw new Error(`the studies file ${file} is not JSON: ${e.message}`); }
}

/** `bench runs index [--studies FILE] [--ws DIR] [--rows DIR] [--out DIR] [--study ID] [--json]`. Returns the exit code: 0, or 2 on a bad call. */
function cmdRuns(opts) {
  const fail = (msg) => { console.error(`runs index: ${msg}`); return 2; };
  if (opts._[0] !== 'index') return fail('expected: runs index [--studies FILE] [--ws DIR] [--rows DIR] [--out DIR] [--study ID] [--json]');
  const ws = flag(opts.ws) || process.env.KONDUCTOR_WS || null;
  const rowsDir = flag(opts.rows) || (ws ? path.join(ws, 'reports', 'rows') : null);
  const out = path.resolve(flag(opts.out) || (ws ? path.join(ws, 'reports', 'run-index') : 'run-index'));
  try {
    const built = buildIndex(readManifest(flag(opts.studies) || DEFAULT_STUDIES), { ws, rowsDir, rowsFile: DEFAULT_ROWS, only: flag(opts.study) });
    writeBuilt(out, built);
    if (opts.json) console.log(JSON.stringify({ out, studies: built.index.studies.map((s) => ({ id: s.id, runs: s.run_count, state: s.state })) }));
    else console.log([...built.index.studies.map(studyLine), `wrote ${built.index.runs.length} runs and index.json to ${out}`].join('\n'));
    return 0;
  } catch (e) {
    return fail(e.message);
  }
}

module.exports = { cmdRuns };
