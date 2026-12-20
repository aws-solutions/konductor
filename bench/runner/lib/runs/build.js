// SPDX-License-Identifier: Apache-2.0
'use strict';

// Builds the run index from a studies file (bench/ops/run-studies.json) and writes it: index.json, and runs/<id>.json for
// each run. Everything is read-only on the sources. The same records give the same bytes, so a rebuild changes only what
// changed. A study whose folder is missing stops the build, so an index never silently lacks a study.

const fs = require('node:fs');
const path = require('node:path');
const rec = require('./record.js');
const { isDir } = require('./read.js');
const { readSkillStudy } = require('./skill-study.js');
const { readRunnerOut } = require('./runner-out.js');
const { readHarborJobs } = require('./harbor-jobs.js');
const { summarizeLedger, sumSpend } = require('./ledger.js');
const { rowFacts, studyFacts, loadEntries } = require('./rows.js');
const { pairUp } = require('./pairs.js');

const READERS = {
  'skill-study': (dir, study, d) => readSkillStudy(dir, { study: study.id, rep: d.rep ?? null, skills: study.skills ?? null }),
  runner: (dir, study) => readRunnerOut(dir, { study: study.id }),
  harbor: (dir, study) => readHarborJobs(dir, { study: study.id }),
};

/** A manifest path with {WS} replaced. Throws, naming the study, when it needs a workspace that was not given. */
function resolvePath(p, study, ws) {
  if (!String(p).includes('{WS}')) return p;
  if (!ws) throw new Error(`study ${study.id} needs --ws (or KONDUCTOR_WS): its folder is ${p}`);
  return p.replace('{WS}', ws);
}

/** All-equal values collapse to that value; unequal ones give `mixed`; no values give null. */
const agree = (values, mixed) => { const v = [...new Set(values.filter((x) => x !== null && x !== undefined))]; return v.length === 0 ? null : v.length === 1 ? v[0] : mixed; };

/** The folder-level facts of several run folders of one study (the repeats of a skill study) as one. */
function mergeInfo(infos) {
  const spends = infos.map((i) => i.spend).filter(Boolean);
  return {
    controls: agree(infos.map((i) => i.controls), 'MIXED'), trusted: agree(infos.map((i) => i.trusted), false), labels_published: agree(infos.map((i) => i.labels_published), false),
    spend: spends.length ? { usd: rec.round(spends.reduce((n, s) => n + (s.usd || 0), 0)), calls: spends.reduce((n, s) => n + (s.calls || 0), 0), credits: null, open_reserves: null } : null,
    panel: (infos.find((i) => i.panel.length) || { panel: [] }).panel,
  };
}

/** The records and folder facts of one study, read from its folders. */
function readStudy(study, ws) {
  const read = READERS[study.source];
  if (!read) throw new Error(`study ${study.id}: unknown source "${study.source}" (use ${Object.keys(READERS).join(', ')})`);
  const parts = (study.dirs || []).map((d) => {
    const dir = resolvePath(d.path, study, ws);
    if (!isDir(dir)) throw new Error(`study ${study.id}: folder not found: ${d.path}`);
    return read(dir, study, d);
  });
  const records = parts.flatMap((p) => p.records);
  const seen = new Set();
  for (const r of records) { if (seen.has(r.id)) throw new Error(`study ${study.id}: two runs have the id ${r.id}`); seen.add(r.id); }
  return { records, info: mergeInfo(parts.map((p) => p.info)) };
}

/** The spend of a study: its ledgers when it names any, else what its report said. */
function spendOf(study, info, ws) {
  if (!(study.ledgers || []).length) return info.spend;
  return sumSpend(study.ledgers.map((l) => summarizeLedger(resolvePath(l, study, ws))));
}

function studyEntry(study, read, ctx) {
  const facts = (study.rows || []).map((id) => rowFacts(id, { rowsDir: ctx.rowsDir, entries: ctx.entries }));
  const f = studyFacts(facts);
  return {
    id: study.id, source: study.source, rows: study.rows || [], title: study.title ?? f.title, state: f.state, started: f.started, ended: f.ended, exit: f.exit,
    caps: f.caps, approved: f.approved, controls: read.info.controls, trusted: read.info.trusted, labels_published: read.info.labels_published,
    spend: spendOf(study, read.info, ctx.ws), panel: read.info.panel, run_count: read.records.length, problems: [],
  };
}

/** The slim index row of a record, and the file its full record is written to. */
function runRow(r) {
  const spreads = r.agreement.map((a) => a.spread).filter((s) => s !== null);
  return {
    id: r.id, file: `runs/${rec.fileNameOf(r.id)}`, study: r.study, task: r.task.id, arm: r.arm, rep: r.rep, status: r.status, pass: r.outcome.pass,
    credits: r.cost.credits, usd: r.cost.usd, turns: r.turns, time_ms: r.time_ms, judged: r.judgments.length, spread: spreads.length ? Math.max(...spreads) : null,
    pair: r.pair ? r.pair.id : null,
  };
}

/**
 * The index and the records of every study in `manifest`.
 * @param {{version: number, studies: object[]}} manifest
 * @param {{ws?: string|null, rowsDir?: string|null, rowsFile?: string|null, only?: string|null, now?: () => string|null}} opts
 * @returns {{index: object, records: {file: string, record: object}[]}}
 */
function buildIndex(manifest, { ws = null, rowsDir = null, rowsFile = null, only = null, now = () => new Date().toISOString() } = {}) {
  if (!manifest || manifest.version !== 1 || !Array.isArray(manifest.studies)) throw new Error('the studies file needs "version": 1 and a "studies" list');
  const picked = manifest.studies.filter((s) => !only || s.id === only);
  if (only && !picked.length) throw new Error(`no study ${only} in the studies file`);
  const ctx = { ws, rowsDir, entries: loadEntries(rowsFile) };
  const studies = [];
  const records = [];
  for (const study of picked) {
    const read = readStudy(study, ws);
    studies.push(studyEntry(study, read, ctx));
    records.push(...read.records);
  }
  records.sort(rec.byId);
  const pairs = pairUp(records);
  const index = { schema: 'bench-run-index', version: rec.INDEX_VERSION, generated_at: now(), studies, runs: records.map(runRow), pairs };
  return { index, records: records.map((record, i) => ({ file: index.runs[i].file, record })) };
}

/** Writes `text` to `file` by way of a temporary file, so a reader never sees half a file. */
function writeAtomic(file, text) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

/** Refuses a folder that holds other things: only an empty folder, or one with this tool's own index.json, may be written. */
function checkOutDir(out) {
  if (!fs.existsSync(out) || fs.readdirSync(out).length === 0) return;
  let own = false;
  try { own = JSON.parse(fs.readFileSync(path.join(out, 'index.json'), 'utf8')).schema === 'bench-run-index'; } catch { /* not ours */ }
  if (!own) throw new Error(`output folder ${out} is not empty and does not hold a run index; give an empty folder`);
}

/** Checks every record and the index, then writes them. Nothing is written when a check fails. Records no longer in the index are removed. */
function writeBuilt(out, { index, records }) {
  const problems = [...rec.checkIndex(index), ...records.flatMap(({ record }) => [...rec.checkRecord(record), ...rec.leaks(record).map((p) => `${record.id}: host path, key or forbidden key at ${p}`)])];
  if (problems.length) throw new Error(`the run records are not valid: ${problems.slice(0, 5).join('; ')}`);
  checkOutDir(out);
  const runsDir = path.join(out, 'runs');
  fs.mkdirSync(runsDir, { recursive: true });
  const keep = new Set(records.map((r) => path.basename(r.file)));
  for (const f of fs.readdirSync(runsDir)) if (/-[0-9a-f]{8}\.json$/.test(f) && !keep.has(f)) fs.unlinkSync(path.join(runsDir, f));
  for (const { file, record } of records) writeAtomic(path.join(out, file), `${JSON.stringify(record, null, 2)}\n`);
  writeAtomic(path.join(out, 'index.json'), `${JSON.stringify(index, null, 2)}\n`);
}

module.exports = { buildIndex, writeBuilt };
