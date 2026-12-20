// SPDX-License-Identifier: Apache-2.0
'use strict';

// What the bench knows about a run-sheet row, read from the row's own record (<rows dir>/<id>.json, which `bench run-row`
// keeps) and its entry in bench/ops/rows.json (title, caps, who approved them). The record's process ids are not kept.

const path = require('node:path');
const { readJson, int } = require('./read.js');

/** The run-sheet entries by id, from a rows.json file; an empty map when the file is missing. */
function loadEntries(rowsFile) {
  const doc = rowsFile ? readJson(rowsFile) : null;
  return new Map(((doc && doc.rows) || []).map((r) => [r.id, r]));
}

/** `done` (ended with exit 0), `stopped` (ended otherwise), `running` (started, not ended) or `unknown` (no record). */
function stateOf(r) {
  if (!r) return 'unknown';
  if (r.ended) return r.exit === 0 ? 'done' : 'stopped';
  return r.started ? 'running' : 'unknown';
}

/**
 * The facts of one row. `entries` (from loadEntries) saves reading rows.json again for each row.
 * @param {string} id the row id (`56-b2`)
 * @param {{rowsDir?: string|null, rowsFile?: string|null, entries?: Map}} opts
 */
function rowFacts(id, { rowsDir = null, rowsFile = null, entries = null } = {}) {
  const entry = (entries || loadEntries(rowsFile)).get(id) || {};
  const r = rowsDir ? readJson(path.join(rowsDir, `${id}.json`)) : null;
  return {
    id, title: entry.title ?? null, started: (r && r.started) || null, ended: (r && r.ended) || null, exit: r ? int(r.exit) : null, state: stateOf(r),
    caps: (entry.caps || []).map((c) => ({ value: c.value, unit: String(c.unit ?? '') })), approved: entry.approved ?? null,
  };
}

/**
 * The study-level facts of its rows. The latest-ending row says how the study ended (state, exit, end time); any row still
 * running makes the study running; the start is the earliest start; caps and approvals are all the rows'.
 */
function studyFacts(facts) {
  const ended = facts.filter((f) => f.ended).sort((a, b) => (a.ended < b.ended ? 1 : -1));
  const latest = ended[0] || null;
  const starts = facts.map((f) => f.started).filter(Boolean).sort();
  const state = facts.some((f) => f.state === 'running') ? 'running' : latest ? latest.state : 'unknown';
  const approved = facts.map((f) => f.approved).filter(Boolean);
  return {
    state, started: starts[0] || null, ended: latest ? latest.ended : null, exit: latest ? latest.exit : null,
    caps: facts.flatMap((f) => f.caps), approved: approved.length ? approved.join(' | ') : null, title: (facts.find((f) => f.title) || {}).title ?? null,
  };
}

module.exports = { rowFacts, studyFacts, loadEntries };
