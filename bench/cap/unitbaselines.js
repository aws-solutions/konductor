// SPDX-License-Identifier: Apache-2.0
'use strict';

// `bench.js cap unit-baselines`: the free checks of the stage 2 to 4 unit baseline folders (`cap/unit-baselines/<kind>-<name>/`,
// DEBT D-172), the counterpart of stage 1's baseline verifier for skills. It reuses the stage 1 code and adds only what a
// unit folder has that a skill folder has not:
//   briefs      loadBriefs (unitauthor.js): 2 batches of 8, plus unique ids and the fields a task is written from
//   delegation  an agent folder's request set: requestProblems (delegation.js); a set with no reviewer is a warning
//   baseline    baselineProblems (unitstage.js): 2 batches of 8, a dropped task recorded; and each task is a brief's, in
//               its batch, with 3 to 5 rubric items and a prompt that does not name the unit; baseline.json is signed off
//   scan        scanText (baselineverify.js) over every file: credentials, home paths, 12-digit numbers
//   pin         `--sign` records folderDigest (baselinefreeze.js) of the folder in baseline-signoffs.json, key `kind:name`,
//               the file stage 1 uses; the check then fails when any file of the folder changed after it
// A finding names the file and the kind of text, never the matched value. No model is called.

const fs = require('node:fs');
const path = require('node:path');
const { textFlag: val, repoRootOf } = require('../runner/lib/flag-values.js');
const { unitManifest, UNIT_BASELINES_DIR, UNIT_STAGE_KINDS } = require('./units.js');
const { loadBriefs } = require('./unitauthor.js');
const { baselineProblems } = require('./unitstage.js');
const { requestProblems } = require('./delegation.js');
const { scanText } = require('./baselineverify.js');
const { SIGNOFFS_FILE, folderDigest, readSignoffs, writeSignoff } = require('./baselinefreeze.js');
const { readJsonFile } = require('./checkedjson.js');

const FOLDER = /^([a-z]+)-([a-z0-9][a-z0-9.-]*)$/;
const EXTRA_FILE = /^(briefs|rewrite)(-[a-z0-9]+)*\.json$/;
const FIXED_FILES = new Set(['briefs.json', 'delegation.json', 'baseline.json', 'baseline.draft.json', 'review.json']);
const RUBRIC_MIN = 3;
const RUBRIC_MAX = 5;

/** The briefs file's problems: loadBriefs' two-batches rule, unique ids, and a non-empty batch, section, situation and good. */
function briefsProblems(file, unitId) {
  let b;
  try {
    b = loadBriefs(file, unitId, { allowExtra: path.basename(file) !== 'briefs.json' });
  } catch (e) {
    return { problems: [String(e.message).replace(`${file} needs`, 'needs').replace(`${file}: `, '').replace(`${file} is for`, 'is for')], briefs: [] };
  }
  const problems = [];
  const seen = new Set();
  for (const x of b.briefs) {
    if (seen.has(x.id)) problems.push(`${x.id} is given twice`);
    seen.add(x.id);
    for (const k of ['id', 'section', 'situation', 'good']) if (typeof x[k] !== 'string' || !x[k].trim()) problems.push(`${x.id ?? '?'} needs "${k}"`);
  }
  return { problems, briefs: b.briefs };
}

/** Problems of a baseline's tasks against the briefs they were written from. */
function taskProblems(baseline, briefs, name) {
  const p = [];
  const byId = new Map(briefs.map((b) => [b.id, b]));
  const dropped = new Set((baseline.source?.dropped ?? []).map((d) => d.id));
  const have = new Set();
  for (const batch of baseline.batches ?? []) {
    for (const t of batch.tasks ?? []) {
      have.add(t.id);
      const brief = byId.get(t.id);
      if (!brief) p.push(`${t.id} is not a brief of briefs.json`);
      else if (brief.batch !== batch.batch) p.push(`${t.id} is in batch ${batch.batch}, its brief is in ${brief.batch}`);
      const n = Array.isArray(t.rubric) ? t.rubric.length : 0;
      if (n < RUBRIC_MIN || n > RUBRIC_MAX) p.push(`${t.id} has ${n} rubric item${n === 1 ? '' : 's'}; ${RUBRIC_MIN} to ${RUBRIC_MAX} are needed`);
      else if (!t.rubric.every((x) => typeof x === 'string' && x.trim())) p.push(`${t.id} has an empty rubric item`);
      if (typeof t.prompt === 'string' && t.prompt.toLowerCase().includes(name.toLowerCase())) p.push(`${t.id} names the unit (${name}), so its prompt hints at the file`);
    }
  }
  for (const b of briefs) if (!have.has(b.id) && !dropped.has(b.id)) p.push(`${b.id} has no task and is not recorded as dropped`);
  return p;
}

/**
 * Checks one unit folder. Returns { problems, warnings, summary } with every finding prefixed by the folder name.
 * `signoffs` is the stage 1 sign-off file's entries by key.
 */
function verifyUnitFolder({ dir, folderName, repo, signoffs }) {
  const folder = path.join(dir, folderName);
  const problems = [];
  const warnings = [];
  const add = (list, file, msg) => list.push(`${folderName}/${file}: ${msg}`.replace('/: ', ': '));
  const m = FOLDER.exec(folderName);
  const kind = m?.[1];
  const name = m?.[2];
  if (!m || !UNIT_STAGE_KINDS[kind]) { add(problems, '', `not a unit folder: <kind>-<name> with kind ${Object.keys(UNIT_STAGE_KINDS).join(', ')}`); return { problems, warnings, summary: null }; }
  let unit;
  try { unit = unitManifest({ repo, kind, name }); } catch (e) { add(problems, '', e.message); return { problems, warnings, summary: null }; }
  const files = fs.readdirSync(folder).sort();
  for (const f of files) {
    if (!FIXED_FILES.has(f) && !EXTRA_FILE.test(f)) add(problems, f, 'not a unit baseline file (briefs.json, delegation.json, baseline.json, baseline.draft.json, review.json, briefs-*.json, rewrite-*.json)');
    else for (const s of scanText(`${folderName}/${f}`, fs.readFileSync(path.join(folder, f), 'utf8'))) problems.push(s);
  }
  let briefs = [];
  for (const f of files.filter((x) => /^briefs(-[a-z0-9]+)*\.json$/.test(x))) {
    const r = briefsProblems(path.join(folder, f), unit.id);
    for (const msg of r.problems) add(problems, f, msg);
    if (f === 'briefs.json') briefs = r.briefs;
  }
  if (!files.includes('briefs.json')) add(problems, 'briefs.json', 'missing: the 16 briefs the tasks are written from');
  if (kind === 'agent') {
    if (!files.includes('delegation.json')) add(problems, 'delegation.json', 'missing: stage 2 needs the request set of its selection test');
    else {
      const set = readJsonFile(path.join(folder, 'delegation.json'));
      for (const msg of requestProblems(set, name)) add(problems, 'delegation.json', msg);
      if (!set.reviewedBy) add(warnings, 'delegation.json', "draft request set: no second-family review and no person's sign-off yet");
    }
  }
  for (const f of ['baseline.json', 'baseline.draft.json'].filter((x) => files.includes(x))) {
    const b = readJsonFile(path.join(folder, f));
    for (const msg of [...baselineProblems(b), ...(briefs.length ? taskProblems(b, briefs, name) : [])]) add(problems, f, msg);
    if (b.unit_sha256 !== unit.sha256) add(warnings, f, `the unit changed since this baseline was written (baseline ${String(b.unit_sha256).slice(0, 12)}, now ${unit.sha256.slice(0, 12)}); a person reads the tasks against the new text`);
    if (f !== 'baseline.json') continue;
    if (!b.source?.signedOffBy) add(problems, f, 'not signed off: source.signedOffBy is empty (cap unit-author --sign-off NAME freezes a draft)');
    const pin = signoffs[`${kind}:${name}`];
    if (!pin) add(warnings, f, 'no sign-off pin in baseline-signoffs.json (cap unit-baselines --sign)');
    else if (pin.sha256 !== folderDigest(dir, folderName).sha256) add(problems, f, `signed off for other bytes (pinned ${pin.sha256.slice(0, 12)} by ${pin.by}): a file of the folder changed after the sign-off; sign it again`);
  }
  const baseline = files.includes('baseline.json') ? 'frozen' : files.includes('baseline.draft.json') ? 'draft' : 'none';
  return { problems, warnings, summary: { id: unit.id, briefs: briefs.length, delegation: kind === 'agent' ? files.includes('delegation.json') : null, baseline, pinned: Boolean(signoffs[`${kind}:${name}`]) } };
}

/**
 * Checks every unit folder in `dir` (default cap/unit-baselines) against the tree `repo`. Returns { problems, warnings,
 * units }; a problem stops a paid run, a warning does not.
 */
function verifyUnitBaselines({ dir = UNIT_BASELINES_DIR, repo, signoffsFile = SIGNOFFS_FILE }) {
  const signoffs = readSignoffs(signoffsFile);
  const problems = [];
  const warnings = [];
  const units = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    if (e.isFile() && e.name === 'README.md') continue;
    if (!e.isDirectory()) { problems.push(`${e.name}: only unit folders and README.md belong in ${path.basename(dir)}`); continue; }
    const r = verifyUnitFolder({ dir, folderName: e.name, repo, signoffs });
    problems.push(...r.problems);
    warnings.push(...r.warnings);
    if (r.summary) units.push(r.summary);
  }
  return { problems, warnings, units };
}

/**
 * Records a person's sign-off of one unit folder, for its current bytes, in the stage 1 sign-off file (key `kind:name`).
 * Needs a frozen baseline.json and a folder with no problem. Returns the entry.
 */
function signUnitBaseline({ dir = UNIT_BASELINES_DIR, repo, kind, name, by, signoffsFile = SIGNOFFS_FILE, date = new Date().toISOString().slice(0, 10) }) {
  if (!by || !String(by).trim()) throw new Error('--by NAME is required: the person who read the tasks and signs them off');
  const folderName = `${kind}-${name}`;
  if (!fs.existsSync(path.join(dir, folderName, 'baseline.json'))) throw new Error(`${folderName} has no baseline.json: a draft is frozen first (cap unit-author --sign-off NAME)`);
  const found = verifyUnitFolder({ dir, folderName, repo, signoffs: {} }).problems;
  if (found.length) throw new Error(`${folderName} is not ready to sign: ${found.slice(0, 5).join('; ')}${found.length > 5 ? `; and ${found.length - 5} more` : ''}`);
  const entry = { sha256: folderDigest(dir, folderName).sha256, by: String(by).trim(), date, from: path.relative(path.dirname(signoffsFile), path.join(dir, folderName)) };
  writeSignoff({ signoffsFile, key: `${kind}:${name}`, entry });
  return entry;
}

/** The command: `cap unit-baselines [--dir DIR] [--signoffs FILE] [--json]`, or `--sign --kind K --unit NAME --by NAME --yes`. */
function cmdUnitBaselines(opts) {
  const repo = repoRootOf(opts);
  const dir = val(opts.dir) ? path.resolve(val(opts.dir)) : UNIT_BASELINES_DIR;
  const signoffsFile = val(opts.signoffs) ? path.resolve(val(opts.signoffs)) : SIGNOFFS_FILE;
  if (opts.sign) {
    const kind = val(opts.kind);
    const name = val(opts.unit);
    if (!kind || !name) throw new Error('--sign needs --kind agent|sop|context and --unit NAME');
    if (!opts.yes) {
      const d = folderDigest(dir, `${kind}-${name}`);
      console.log([`${kind}-${name}: ${d.files.length} files, digest ${d.sha256}`, ...d.files.map((x) => `  ${x.sha256.slice(0, 12)}  ${x.file}`), `read the tasks; to sign them off: cap unit-baselines --sign --kind ${kind} --unit ${name} --by NAME --yes`].join('\n'));
      return;
    }
    const e = signUnitBaseline({ dir, repo, kind, name, by: val(opts.by), signoffsFile });
    console.log(`sign-off recorded in ${signoffsFile}: ${kind}:${name} ${e.sha256.slice(0, 12)} by ${e.by} on ${e.date}`);
    return;
  }
  const r = verifyUnitBaselines({ dir, repo, signoffsFile });
  if (opts.json) console.log(JSON.stringify(r, null, 2));
  else {
    console.log(['unit', 'briefs', 'request set', 'baseline', 'pinned'].join('\t'));
    for (const u of r.units) console.log([u.id, u.briefs, u.delegation === null ? 'n/a' : u.delegation ? 'yes' : 'MISSING', u.baseline, u.pinned ? 'yes' : 'no'].join('\t'));
    for (const w of r.warnings) console.log(`warning: ${w}`);
    for (const p of r.problems) console.log(`PROBLEM: ${p}`);
    console.log(`${r.units.length} unit folder(s), ${r.problems.length} problem(s), ${r.warnings.length} warning(s); no model call was made`);
  }
  if (r.problems.length) process.exitCode = 1;
}

module.exports = { verifyUnitBaselines, signUnitBaseline, cmdUnitBaselines };
