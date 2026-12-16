// SPDX-License-Identifier: Apache-2.0
'use strict';

// The owner's sign-off of a draft skill baseline and its move into the frozen folder (D-306), free:
//   cap baseline-sign    shows one draft skill folder's files and their digest; with --by NAME --yes it records the
//                        sign-off of those exact bytes in bench/cap/baseline-signoffs.json (the sha-pinned pattern of
//                        the prompt-fix study's CardDemo key sign-off)
//   cap baseline-freeze  copies a signed draft folder into bench/baselines (replacing an old baseline of the same
//                        skill) and merges its MANIFEST.json entries; it refuses unless the sign-off names the folder's
//                        current digest, and puts everything back when the frozen folder then fails the verifier
// The paid keep-prune run (kppaid.js) checks the same sign-off against the frozen bytes. The draft folder is left as
// the author tool wrote it; a change means: edit the source, rebuild the draft, sign again, freeze again.

const fs = require('node:fs');
const path = require('node:path');
const { sha256 } = require('../runner/lib/util.js');
const { textFlag: val } = require('../runner/lib/flag-values.js');
const { verifyBaselines, MANIFEST_NAME } = require('./baselineverify.js');
const { BASELINES_DIR, baselineStatus } = require('./frozen.js');
const { skillsDirOf } = require('./against.js');
const { readJsonFile } = require('./checkedjson.js');

const SIGNOFFS_FILE = path.join(__dirname, 'baseline-signoffs.json');

/**
 * The digest of one skill folder: sha256 over a "<file> <sha256 of its bytes>" line per file, in name order. It covers
 * the bytes on disk, not the manifest, so it is the same in the draft folder and once frozen.
 * @returns {{ sha256: string, files: { file: string, sha256: string }[] }}
 */
function folderDigest(dir, skill) {
  const folder = path.join(dir, skill);
  if (!fs.existsSync(folder)) throw new Error(`no baseline folder for ${skill} in ${dir}`);
  const files = fs.readdirSync(folder).sort().map((f) => ({ file: f, sha256: sha256(fs.readFileSync(path.join(folder, f))) }));
  return { sha256: sha256(files.map((f) => `${f.file} ${f.sha256}\n`).join('')), files };
}

/** The recorded sign-offs, { <skill>: { sha256, by, date, from } }; empty when the file does not exist. */
function readSignoffs(file = SIGNOFFS_FILE) {
  if (!fs.existsSync(file)) return {};
  const data = readJsonFile(file);
  if (data?.format_version !== 1 || typeof data.signoffs !== 'object') throw new Error(`${file}: not a sign-off file (format_version 1, signoffs)`);
  return data.signoffs;
}

/** Adds or replaces the sign-off `entry` under `key` in `signoffsFile` (keys sorted). A unit baseline uses the same file (unitbaselines.js). */
function writeSignoff({ signoffsFile = SIGNOFFS_FILE, key, entry }) {
  const all = { ...readSignoffs(signoffsFile), [key]: entry };
  const sorted = Object.fromEntries(Object.keys(all).sort().map((k) => [k, all[k]]));
  fs.writeFileSync(signoffsFile, `${JSON.stringify({ format_version: 1, signoffs: sorted }, null, 2)}\n`);
}

/** Null when `skill` in `dir` is signed off for its current bytes; otherwise the reason it is not. */
function signoffWhy({ dir, skill, signoffsFile = SIGNOFFS_FILE }) {
  const entry = readSignoffs(signoffsFile)[skill];
  if (!entry) return `the baseline of ${skill} is not signed off: the owner reads it and runs cap baseline-sign --from DIR --skill ${skill} --by NAME --yes`;
  const now = folderDigest(dir, skill).sha256;
  if (entry.sha256 !== now) return `the baseline of ${skill} was signed off for other bytes (signed ${entry.sha256.slice(0, 12)} by ${entry.by}, now ${now.slice(0, 12)}): sign it again`;
  return null;
}

/** Throws unless the baselines folder `dir` passes the verifier with no problem. */
function assertVerified(dir, skillsDir, what) {
  const v = verifyBaselines({ dir, skillsDir });
  if (v.problems.length) throw new Error(`${what} ${dir} fails the baseline verifier: ${v.problems.slice(0, 5).join('; ')}${v.problems.length > 5 ? `; and ${v.problems.length - 5} more` : ''}`);
  return v;
}

/**
 * Records the owner's sign-off of `skill` in the draft folder `from`, for its current bytes. Returns the entry.
 * @param {object} o { from, skill, by, skillsDir, signoffsFile, date, fromLabel } `fromLabel`, when given, is recorded as
 *   the entry's `from` instead of the draft folder's relative path (use it when the folder is temporary).
 */
function signBaseline({ from, skill, by, skillsDir, signoffsFile = SIGNOFFS_FILE, date = new Date().toISOString().slice(0, 10), fromLabel }) {
  if (!by || !String(by).trim()) throw new Error('--by NAME is required: the person who read the baseline and signs it off');
  const v = assertVerified(from, skillsDir, 'the draft folder');
  if (!v.skills.has(skill)) throw new Error(`no baseline folder for ${skill} in ${from}`);
  // `at`: the signer's name goes with the time, not only the day (the owner's signed approval).
  const entry = { sha256: folderDigest(from, skill).sha256, by: String(by).trim(), date, at: new Date().toISOString(), from: fromLabel || path.relative(path.dirname(signoffsFile), from) || '.' };
  writeSignoff({ signoffsFile, key: skill, entry });
  return entry;
}

const sortedKeys = (o) => Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]));

/** `manifest` with `skill`'s entries taken from `draft` in place of its own. */
function mergedManifest(manifest, draft, skill) {
  const mine = (k) => k.split('/')[0] === skill;
  const files = sortedKeys({ ...Object.fromEntries(Object.entries(manifest.files).filter(([k]) => !mine(k))), ...Object.fromEntries(Object.entries(draft.files).filter(([k]) => mine(k))) });
  const sources = { ...(manifest.sources ?? {}) };
  if (draft.sources?.[skill]) sources[skill] = draft.sources[skill]; else delete sources[skill];
  const out = { ...manifest, files };
  if (Object.keys(sources).length) out.sources = sortedKeys(sources); else delete out.sources;
  return out;
}

/**
 * The files of the frozen folder `to` whose bytes do not match its manifest, or that it does not list, leaving out the
 * skill `skip` (the one being replaced). Checked before any write, so a freeze never builds on a hand-edited folder
 * (konductor #676 by michaelin-96, finish-baseline.js).
 */
function manifestMismatch(to, manifest, skip) {
  const mine = (k) => k.split('/')[0] === skip;
  const out = [];
  for (const [key, want] of Object.entries(manifest.files)) {
    if (mine(key)) continue;
    const file = path.join(to, key);
    if (!fs.existsSync(file)) out.push(`${key} (missing)`);
    else if (sha256(fs.readFileSync(file)) !== want) out.push(`${key} (other bytes)`);
  }
  for (const d of fs.readdirSync(to, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name !== skip)) {
    for (const f of fs.readdirSync(path.join(to, d.name))) if (!Object.hasOwn(manifest.files, `${d.name}/${f}`)) out.push(`${d.name}/${f} (not listed)`);
  }
  return out;
}

/** The provenance of a frozen skill folder: the SHA-256 of its SKILL.md, rules, task files and (if given) vote file. */
function provenanceOf({ to, skill, skillsDir, voteFile }) {
  const folder = path.join(to, skill);
  const hash = (f) => sha256(fs.readFileSync(f));
  const tasks = Object.fromEntries(fs.readdirSync(folder).filter((f) => f.startsWith('tasks-')).sort().map((f) => [f, hash(path.join(folder, f))]));
  return { at: new Date().toISOString(), skill_md_sha256: hash(path.join(skillsDir, skill, 'SKILL.md')), rules_sha256: hash(path.join(folder, 'rules.json')), tasks, vote_sha256: voteFile ? hash(voteFile) : null };
}

/**
 * Copies the signed draft `skill` from `from` into `to` and merges its manifest entries. Throws, with `to` unchanged,
 * when the draft folder fails the verifier, the sign-off is missing or for other bytes, the frozen folder maps `skill`
 * as an old identity, or the frozen manifest does not match its files; and puts `to` back when the write fails half way
 * or the frozen folder then fails the verifier. On success the sign-off entry gets `frozen`, the provenance hashes.
 * @param {object} o { from, skill, to, skillsDir, signoffsFile, voteFile (cap skill-author's vote.json, optional),
 *   dryRun (every check, no write), copy (the folder copy; a test fails it half way) }
 * @returns {{ files: number, replaced: boolean, dryRun: boolean }}
 */
function freezeBaseline({ from, skill, to = BASELINES_DIR, skillsDir, signoffsFile = SIGNOFFS_FILE, voteFile = null, dryRun = false, copy = (a, b) => fs.cpSync(a, b, { recursive: true }) }) {
  const draft = assertVerified(from, skillsDir, 'the draft folder');
  if (!draft.skills.has(skill)) throw new Error(`no baseline folder for ${skill} in ${from}`);
  const why = signoffWhy({ dir: from, skill, signoffsFile });
  if (why) throw new Error(`not frozen: ${why}`);
  const manifestFile = path.join(to, MANIFEST_NAME);
  const oldManifest = fs.readFileSync(manifestFile);
  const manifest = JSON.parse(oldManifest);
  if (manifest.identities?.[skill]) throw new Error(`not frozen: ${MANIFEST_NAME} in ${to} maps ${skill} as an old identity; a person settles that entry first`);
  const off = manifestMismatch(to, manifest, skill);
  if (off.length) throw new Error(`not frozen: the frozen ${MANIFEST_NAME} does not match its files in ${to}: ${off.slice(0, 5).join(', ')}${off.length > 5 ? `, and ${off.length - 5} more` : ''}`);
  if (voteFile && readJsonFile(voteFile)?.skill !== skill) throw new Error(`not frozen: the vote file is for ${readJsonFile(voteFile)?.skill}, not ${skill}`);
  const target = path.join(to, skill);
  const replaced = fs.existsSync(target);
  if (dryRun) return { files: fs.readdirSync(path.join(from, skill)).length, replaced, dryRun: true };
  const backup = replaced ? fs.readdirSync(target).map((f) => [f, fs.readFileSync(path.join(target, f))]) : null;
  try {
    fs.rmSync(target, { recursive: true, force: true });
    copy(path.join(from, skill), target);
    fs.writeFileSync(manifestFile, `${JSON.stringify(mergedManifest(manifest, draft.manifest, skill), null, 2)}\n`);
    assertVerified(to, skillsDir, 'the frozen folder');
  } catch (e) {
    fs.rmSync(target, { recursive: true, force: true });
    if (backup) { fs.mkdirSync(target); for (const [f, bytes] of backup) fs.writeFileSync(path.join(target, f), bytes); }
    fs.writeFileSync(manifestFile, oldManifest);
    throw new Error(`not frozen, ${to} put back: ${e.message}`);
  }
  writeSignoff({ signoffsFile, key: skill, entry: { ...readSignoffs(signoffsFile)[skill], frozen: provenanceOf({ to, skill, skillsDir, voteFile }) } });
  return { files: fs.readdirSync(target).length, replaced, dryRun: false };
}

/** The folder and sign-off flags shared by both commands. */
function flagsOf(opts) {
  const skill = val(opts.skill);
  const from = val(opts.from);
  if (!skill || !from) throw new Error('--from DIR and --skill NAME are required');
  const tree = skillsDirOf(opts);
  return { skill, from: path.resolve(from), skillsDir: tree.skillsDir, dispose: tree.dispose, signoffsFile: val(opts.signoffs) ? path.resolve(val(opts.signoffs)) : SIGNOFFS_FILE };
}

/** `cap baseline-sign`: prints the folder's files and digest; with --by NAME --yes records the sign-off. */
function cmdBaselineSign(opts) {
  const f = flagsOf(opts);
  let e;
  try {
    const d = folderDigest(f.from, f.skill);
    console.log([`${f.skill} in ${f.from}: ${d.files.length} files, digest ${d.sha256}`, ...d.files.map((x) => `  ${x.sha256.slice(0, 12)}  ${x.file}`)].join('\n'));
    if (!opts.yes) { console.log(`read the baseline (rules, tasks, selection requests); to sign it off: cap baseline-sign --from ${val(opts.from)} --skill ${f.skill} --by NAME --yes`); return; }
    e = signBaseline({ from: f.from, skill: f.skill, by: val(opts.by), skillsDir: f.skillsDir, signoffsFile: f.signoffsFile, fromLabel: val(opts['from-label']) || undefined });
  } finally { f.dispose(); }
  console.log(`sign-off recorded in ${f.signoffsFile}: ${f.skill} ${e.sha256.slice(0, 12)} by ${e.by} on ${e.date}; cap baseline-freeze may move it`);
}

/** `cap baseline-freeze`: moves a signed draft into the frozen folder (or --to DIR). */
function cmdBaselineFreeze(opts) {
  const f = flagsOf(opts);
  const to = val(opts.to) ? path.resolve(val(opts.to)) : BASELINES_DIR;
  let r;
  // --vote-file, not --vote: `vote` is a switch of cap skill-author in the shared flag parser, so it takes no value.
  const voteFile = val(opts['vote-file']) ? path.resolve(val(opts['vote-file'])) : null;
  try { r = freezeBaseline({ from: f.from, skill: f.skill, to, skillsDir: f.skillsDir, signoffsFile: f.signoffsFile, voteFile, dryRun: Boolean(opts['dry-run']) }); } finally { f.dispose(); }
  if (r.dryRun) { console.log(`dry run: would freeze ${f.skill}: ${r.files} files, ${r.replaced ? 'replacing the old baseline' : 'a new baseline'} in ${to}; every check passed, nothing written`); return; }
  console.log(`froze ${f.skill}: ${r.files} files, ${r.replaced ? 'replaced the old baseline' : 'a new baseline'} in ${to}; ${MANIFEST_NAME} merged and the verifier passes; provenance recorded with the sign-off`);
}

/**
 * `cap baseline-status [--against REF] [--dir DIR] [--json]`: how many frozen skill baselines are fresh against the
 * skills/ of REF (default: the checkout's own). Free.
 */
function cmdBaselineStatus(opts) {
  const tree = skillsDirOf(opts);
  try {
    const dir = val(opts.dir) ? path.resolve(val(opts.dir)) : BASELINES_DIR;
    const rows = baselineStatus({ skillsDir: tree.skillsDir, dir });
    if (opts.json) { console.log(JSON.stringify({ against: tree.label, rows }, null, 2)); return; }
    const by = {};
    for (const r of rows) (by[r.status] ??= []).push(r.skill);
    console.log(`against ${tree.label}: ${(by.fresh ?? []).length} of ${rows.length} fresh (${Object.entries(by).map(([k, v]) => `${v.length} ${k}`).join(', ')})`);
    for (const [k, v] of Object.entries(by)) if (k !== 'fresh') console.log(`${k}: ${v.sort().join(', ')}`);
  } finally { tree.dispose(); }
}

module.exports = { cmdBaselineStatus, SIGNOFFS_FILE, folderDigest, readSignoffs, writeSignoff, signoffWhy, signBaseline, mergedManifest, freezeBaseline, cmdBaselineSign, cmdBaselineFreeze };
