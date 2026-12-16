// SPDX-License-Identifier: Apache-2.0
// D-306, free: reading skill baselines from a draft folder (cap select and cap keep-prune with --baselines DIR, always
// labelled draft), the owner's sha-pinned sign-off of a draft skill folder (cap baseline-sign), and the move of a
// signed draft into the frozen folder with its MANIFEST entries merged (cap baseline-freeze). No model, no spend.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp } = require('./helpers.js');
const { verifyBaselines } = require('../../cap/baselineverify.js');
const { runSelect, cmdSelect } = require('../../cap/selectrun.js');
const { runKeepPrune, cmdKeepPrune } = require('../../cap/kprun.js');
const { folderDigest, readSignoffs, signBaseline, signoffWhy, freezeBaseline, cmdBaselineSign, cmdBaselineFreeze } = require('../../cap/baselinefreeze.js');

const REPO = path.resolve(__dirname, '..', '..', '..');
const SKILLS = path.join(REPO, 'skills');
const CAP = path.join(REPO, 'bench', 'cap');
const SKILL = 'design-quality-check';

/** Copies `skills` of the folder `from` (a baselines or drafts folder) into `to`, with the matching MANIFEST entries. */
function copyFolder(from, to, skills) {
  const m = JSON.parse(fs.readFileSync(path.join(from, 'MANIFEST.json'), 'utf8'));
  const files = Object.fromEntries(Object.entries(m.files).filter(([k]) => skills.includes(k.split('/')[0])));
  const sources = Object.fromEntries(Object.entries(m.sources ?? {}).filter(([k]) => skills.includes(k)));
  for (const s of skills) fs.cpSync(path.join(from, s), path.join(to, s), { recursive: true });
  fs.writeFileSync(path.join(to, 'MANIFEST.json'), `${JSON.stringify({ format_version: 1, files, ...(Object.keys(sources).length ? { sources } : {}) }, null, 2)}\n`);
  return to;
}

/** Replaces `skill` in the baselines folder `dir` by a stale one: one old batch file, listed in the manifest. */
function makeStale(dir, skill) {
  const m = path.join(dir, 'MANIFEST.json');
  const man = JSON.parse(fs.readFileSync(m, 'utf8'));
  for (const k of Object.keys(man.files)) if (k.startsWith(`${skill}/`)) delete man.files[k];
  fs.rmSync(path.join(dir, skill), { recursive: true });
  fs.mkdirSync(path.join(dir, skill));
  fs.writeFileSync(path.join(dir, skill, 'tasks-rules-b5.json'), '{}');
  man.files[`${skill}/tasks-rules-b5.json`] = require('node:crypto').createHash('sha256').update('{}').digest('hex');
  fs.writeFileSync(m, JSON.stringify(man));
}

/** A scratch rig: a drafts copy of two pilot drafts, a frozen copy holding a fresh baseline and the stale one the draft replaces. */
function rig() {
  const root = tmp();
  const drafts = copyFolder(path.join(CAP, 'baseline-drafts'), path.join(root, 'drafts'), [SKILL, 'verification']);
  const frozen = copyFolder(path.join(CAP, '..', 'baselines'), path.join(root, 'frozen'), ['frontend-review', SKILL]);
  makeStale(frozen, SKILL);
  return { root, drafts, frozen, signoffs: path.join(root, 'signoffs.json'), out: path.join(root, 'out') };
}

/** Changes one byte of `key` in the baselines folder `dir` and updates its manifest hash, so only the sign-off differs. */
function touch(dir, key) {
  fs.appendFileSync(path.join(dir, key), ' ');
  const m = path.join(dir, 'MANIFEST.json');
  const man = JSON.parse(fs.readFileSync(m, 'utf8'));
  man.files[key] = require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(dir, key))).digest('hex');
  fs.writeFileSync(m, JSON.stringify(man));
}

/** Runs `fn` with console.log captured; returns the printed text. */
function printed(fn) {
  const lines = [];
  const old = console.log;
  console.log = (...a) => lines.push(a.join(' '));
  try { fn(); } finally { console.log = old; }
  return lines.join('\n');
}

test('cap select reads a draft folder: the result is a draft, and it keeps the whole-skill call NO DATA', (t) => {
  const r = rig();
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }));
  const sel = runSelect({ name: SKILL, repo: REPO, outDir: r.out, runId: 'stub-sel', baselinesDir: r.drafts, draft: true, measuredAt: '2026-11-28' });
  assert.equal(sel.result.frozen, false, 'requests read from a draft folder are never the frozen ones');
  assert.equal(sel.result.triggerRecall, 1, 'the oracle stub loads on every should-load request');
  const kp = runKeepPrune({ name: SKILL, repo: REPO, baselinesDir: r.drafts, draft: true, outDir: r.out, depth: 'quick', runId: 'stub-kp', selection: sel.result }).record;
  assert.equal(kp.wholeSkill.status, 'NO DATA');
  assert.ok(kp.wholeSkill.why.some((w) => /draft folder/.test(w)), kp.wholeSkill.why.join('; '));
});

test('the commands label any --baselines folder other than bench/baselines as draft, and --write-tasks reads it', (t) => {
  const r = rig();
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }));
  const opts = { skill: SKILL, 'repo-root': REPO, baselines: r.drafts, out: r.out };
  const sel = printed(() => cmdSelect({ ...opts, run: 'stub-sel' }));
  assert.match(sel, /draft requests/);
  const tasks = path.join(r.root, 'tasks');
  assert.match(printed(() => cmdSelect({ ...opts, 'write-tasks': tasks })), /wrote 10 selection task\(s\)/);
  const selFile = path.join(r.out, 'stub-sel', 'selection', `${SKILL}.json`);
  printed(() => cmdKeepPrune({ ...opts, run: 'stub-kp', depth: 'quick', selection: selFile }));
  const record = JSON.parse(fs.readFileSync(path.join(r.out, 'stub-kp', 'records', `${SKILL}.json`), 'utf8'));
  assert.equal(record.wholeSkill.status, 'NO DATA');
  assert.ok(record.wholeSkill.why.some((w) => /draft folder/.test(w)));
});

test('cap baseline-sign shows the digest without --yes, needs --by, and records the exact bytes', (t) => {
  const r = rig();
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }));
  const base = { from: r.drafts, skill: SKILL, 'repo-root': REPO, signoffs: r.signoffs };
  const digest = folderDigest(r.drafts, SKILL);
  assert.equal(digest.files.length, 6);
  assert.match(printed(() => cmdBaselineSign(base)), new RegExp(`${digest.sha256.slice(0, 12)}[\\s\\S]*--yes`));
  assert.equal(fs.existsSync(r.signoffs), false, 'no --yes writes nothing');
  assert.throws(() => cmdBaselineSign({ ...base, yes: true }), /--by NAME/);
  printed(() => cmdBaselineSign({ ...base, yes: true, by: 'owner' }));
  const entry = readSignoffs(r.signoffs)[SKILL];
  assert.equal(entry.sha256, digest.sha256);
  assert.equal(entry.by, 'owner');
  assert.equal(signoffWhy({ dir: r.drafts, skill: SKILL, signoffsFile: r.signoffs }), null);
  assert.match(signoffWhy({ dir: r.drafts, skill: 'verification', signoffsFile: r.signoffs }), /not signed off/);
});

test('cap baseline-sign --from-label records the label as `from`, not the (temporary) draft folder path', (t) => {
  const r = rig();
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }));
  printed(() => cmdBaselineSign({ from: r.drafts, skill: SKILL, 'repo-root': REPO, signoffs: r.signoffs, yes: true, by: 'owner', 'from-label': `abc123:bench/baselines/${SKILL}` }));
  assert.equal(readSignoffs(r.signoffs)[SKILL].from, `abc123:bench/baselines/${SKILL}`);
});

test('cap baseline-freeze refuses with no sign-off, or a sign-off of other bytes, and changes nothing', (t) => {
  const r = rig();
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }));
  const before = fs.readFileSync(path.join(r.frozen, 'MANIFEST.json'), 'utf8');
  const args = { from: r.drafts, skill: SKILL, to: r.frozen, skillsDir: SKILLS, signoffsFile: r.signoffs };
  assert.throws(() => freezeBaseline(args), /not signed off/);
  signBaseline({ from: r.drafts, skill: SKILL, by: 'owner', skillsDir: SKILLS, signoffsFile: r.signoffs, date: '2026-11-28' });
  // A byte changed after the sign-off (a struck task, a fixed check) needs a new sign-off.
  touch(r.drafts, `${SKILL}/selection.json`);
  assert.throws(() => freezeBaseline(args), /signed off for other bytes/);
  assert.equal(fs.readFileSync(path.join(r.frozen, 'MANIFEST.json'), 'utf8'), before);
  assert.ok(fs.existsSync(path.join(r.frozen, SKILL, 'tasks-rules-b5.json')), 'the old baseline is still there');
});

test('cap baseline-freeze refuses a draft folder the verifier rejects, even when signed', (t) => {
  const r = rig();
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }));
  const m = path.join(r.drafts, 'MANIFEST.json');
  const bad = JSON.parse(fs.readFileSync(m, 'utf8'));
  delete bad.files[`${SKILL}/selection.json`];
  fs.writeFileSync(m, JSON.stringify(bad));
  assert.throws(() => signBaseline({ from: r.drafts, skill: SKILL, by: 'owner', skillsDir: SKILLS, signoffsFile: r.signoffs }), /fails the baseline verifier/);
});

test('cap baseline-freeze moves a signed draft in, replaces the stale one, merges the MANIFEST, and the verifier passes', (t) => {
  const r = rig();
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }));
  printed(() => cmdBaselineSign({ from: r.drafts, skill: SKILL, 'repo-root': REPO, signoffs: r.signoffs, yes: true, by: 'owner' }));
  const out = printed(() => cmdBaselineFreeze({ from: r.drafts, skill: SKILL, to: r.frozen, 'repo-root': REPO, signoffs: r.signoffs }));
  assert.match(out, /froze design-quality-check: 6 files, replaced the old baseline/);
  assert.deepEqual(fs.readdirSync(path.join(r.frozen, SKILL)).sort(), fs.readdirSync(path.join(r.drafts, SKILL)).sort(), 'the old batch files are gone');
  const m = JSON.parse(fs.readFileSync(path.join(r.frozen, 'MANIFEST.json'), 'utf8'));
  assert.ok(Object.keys(m.files).some((k) => k.startsWith('frontend-review/')), 'the other baseline is kept');
  assert.ok(!Object.keys(m.files).some((k) => k.includes('rules-b5')), 'the old entries are dropped');
  assert.deepEqual(m.sources[SKILL], JSON.parse(fs.readFileSync(path.join(r.drafts, 'MANIFEST.json'), 'utf8')).sources[SKILL]);
  assert.deepEqual(Object.keys(m.files), [...Object.keys(m.files)].sort(), 'manifest keys stay sorted');
  assert.deepEqual(verifyBaselines({ dir: r.frozen, skillsDir: SKILLS }).problems, []);
  assert.equal(signoffWhy({ dir: r.frozen, skill: SKILL, signoffsFile: r.signoffs }), null, 'the frozen bytes are the signed ones');
  assert.ok(fs.existsSync(path.join(r.drafts, SKILL, 'rules.json')), 'the draft stays as the author tool wrote it');
});

// The freeze step's manifest-first check, --dry-run, provenance and rollback, from konductor #676 by michaelin-96
// (finish-baseline.js), on our sign-off: nothing is frozen without the owner's signed approval.
const sha = (file) => require('node:crypto').createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const snapshot = (r) => [fs.readFileSync(path.join(r.frozen, 'MANIFEST.json'), 'utf8'), fs.readdirSync(path.join(r.frozen, SKILL)).sort().join(','), fs.readFileSync(r.signoffs, 'utf8')];

test('cap baseline-sign records the signer\'s name and the time, not only the day', (t) => {
  const r = rig();
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }));
  const e = signBaseline({ from: r.drafts, skill: SKILL, by: 'owner', skillsDir: SKILLS, signoffsFile: r.signoffs });
  assert.equal(e.by, 'owner');
  assert.match(e.at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/);
});

test('cap baseline-freeze --dry-run runs every check, says what it would do, and writes nothing', (t) => {
  const r = rig();
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }));
  printed(() => cmdBaselineSign({ from: r.drafts, skill: SKILL, 'repo-root': REPO, signoffs: r.signoffs, yes: true, by: 'owner' }));
  const before = snapshot(r);
  const out = printed(() => cmdBaselineFreeze({ from: r.drafts, skill: SKILL, to: r.frozen, 'repo-root': REPO, signoffs: r.signoffs, 'dry-run': true }));
  assert.match(out, /dry run: would freeze design-quality-check: 6 files, replacing the old baseline/);
  assert.deepEqual(snapshot(r), before);
});

test('cap baseline-freeze refuses before any write when the frozen MANIFEST does not match its files', (t) => {
  const r = rig();
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }));
  signBaseline({ from: r.drafts, skill: SKILL, by: 'owner', skillsDir: SKILLS, signoffsFile: r.signoffs });
  fs.appendFileSync(path.join(r.frozen, 'frontend-review', 'rules.json'), ' ');
  const before = snapshot(r);
  assert.throws(() => freezeBaseline({ from: r.drafts, skill: SKILL, to: r.frozen, skillsDir: SKILLS, signoffsFile: r.signoffs }), /frozen MANIFEST\.json does not match.*frontend-review\/rules\.json/);
  assert.deepEqual(snapshot(r), before);
});

test('cap baseline-freeze records the provenance hashes (SKILL.md, rules, tasks, vote) with the sign-off it froze', (t) => {
  const r = rig();
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }));
  signBaseline({ from: r.drafts, skill: SKILL, by: 'owner', skillsDir: SKILLS, signoffsFile: r.signoffs });
  const vote = path.join(r.root, 'vote.json');
  fs.writeFileSync(vote, JSON.stringify({ skill: 'verification', rules: [] }));
  assert.throws(() => freezeBaseline({ from: r.drafts, skill: SKILL, to: r.frozen, skillsDir: SKILLS, signoffsFile: r.signoffs, voteFile: vote }), /vote file is for verification/);
  fs.writeFileSync(vote, JSON.stringify({ skill: SKILL, rules: [] }));
  freezeBaseline({ from: r.drafts, skill: SKILL, to: r.frozen, skillsDir: SKILLS, signoffsFile: r.signoffs, voteFile: vote });
  const p = readSignoffs(r.signoffs)[SKILL].frozen;
  assert.equal(p.skill_md_sha256, sha(path.join(SKILLS, SKILL, 'SKILL.md')));
  assert.equal(p.rules_sha256, sha(path.join(r.frozen, SKILL, 'rules.json')));
  assert.deepEqual(Object.keys(p.tasks).sort(), fs.readdirSync(path.join(r.frozen, SKILL)).filter((f) => f.startsWith('tasks-')).sort());
  assert.equal(p.vote_sha256, sha(vote));
  assert.match(p.at, /^\d{4}-\d\d-\d\dT/);
});

test('cap baseline-freeze puts the frozen folder back when the write itself fails half way', (t) => {
  const r = rig();
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }));
  signBaseline({ from: r.drafts, skill: SKILL, by: 'owner', skillsDir: SKILLS, signoffsFile: r.signoffs });
  const before = snapshot(r);
  const copy = (from, to) => { fs.mkdirSync(to); fs.copyFileSync(path.join(from, 'rules.json'), path.join(to, 'rules.json')); throw new Error('disk full'); };
  assert.throws(() => freezeBaseline({ from: r.drafts, skill: SKILL, to: r.frozen, skillsDir: SKILLS, signoffsFile: r.signoffs, copy }), /not frozen, .* put back: disk full/);
  assert.deepEqual(snapshot(r), before);
});

// 12-16, the row 46c pilot plan: `--vote` is a switch of cap skill-author, so `cap baseline-freeze --vote FILE` was refused
// by the parser ("unexpected argument") and the vote file could never reach the freeze. The freeze takes --vote-file FILE.
test('cap baseline-freeze takes the vote file as --vote-file FILE from the command line and records its hash', (t) => {
  const r = rig();
  t.after(() => fs.rmSync(r.root, { recursive: true, force: true }));
  signBaseline({ from: r.drafts, skill: SKILL, by: 'owner', skillsDir: SKILLS, signoffsFile: r.signoffs });
  const vote = path.join(r.root, 'vote.json');
  fs.writeFileSync(vote, JSON.stringify({ skill: SKILL, rules: [] }));
  const run = require('node:child_process').spawnSync(process.execPath, [path.join(REPO, 'bench', 'runner', 'bench.js'), 'cap', 'baseline-freeze',
    '--skill', SKILL, '--from', r.drafts, '--to', r.frozen, '--signoffs', r.signoffs, '--vote-file', vote], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(readSignoffs(r.signoffs)[SKILL].frozen.vote_sha256, require('node:crypto').createHash('sha256').update(fs.readFileSync(vote)).digest('hex'));
});
