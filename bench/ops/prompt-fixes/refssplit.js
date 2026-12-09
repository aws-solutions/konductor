#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// Free helper of study R (bench/ops/workspace/run-refs-split.sh, bench/docs/studies/references-read-split.md). No model call; reads git and
// files, and writes only under the folder it is given.
//   node refssplit.js cells                 one "task arm rep" line per run, in run order
//   node refssplit.js forecast              runs, mid and high credits, the worst case at the hard run limit, and the cap
//   node refssplit.js skill-of TASK         the skill whose forced-load prefix the task takes
//   node refssplit.js limits                "CAP LIMIT": the approved cap and the hard limit of one run, in credits
//   node refssplit.js entry                 the entry agent every run uses
//   node refssplit.js check-base DIR | frozen-arm DIR       the frozen v5q plan (DIR/plan.json): '' or why its hash is not the approved one; its arm spec
//   node refssplit.js build-arms --repo R --frozen SPEC --out DIR [--no-edits]   builds the arms under DIR (prints the tree hashes); --no-edits leaves out
//                                           the manifest's source.edits (study T's arms); check-arms DIR; spec DIR ARM
//   node refssplit.js prefixes DIR | prefix-of DIR TASK     the forced-load prefix files; the file of a task's skill
//   node refssplit.js refused RUNS          one line per refused reference read under RUNS (exit 1 when there is one)
// The arms are the frozen v5q arm plus the five split skills (buildArms). The frozen tree is only read: each arm is a copy. The fs arm
// keeps the arm's own skills server, which knows no reference form, so a model can reach a reference only through the file-read tool;
// the get arm adds the server files of the bottom PR, so get_skill reads `<skill>/references/<file>.md` too. The readable control shares
// the fs tree: its reference is in the workspace and it reads it with the file tool (routeGap checks each arm against its route). The manifest's source.edits are laid on the split skills of both trees.

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { treeHash } = require('./carddemo-git.js');
const { forcedPrefix } = require('../../cap/forced.js');

// REFS_SPLIT_MANIFEST (set by run-refs-split.sh, which a test points at a stub manifest) names another manifest file.
const MANIFEST = process.env.REFS_SPLIT_MANIFEST || path.join(__dirname, '..', '..', 'packs', 'konductor', 'suites', 'references-read-split.manifest.json');
const loadManifest = (file = MANIFEST) => JSON.parse(fs.readFileSync(file, 'utf8'));
// The order inside one rep: get, fs, the baseline (when the manifest has one), then the readable control; rep 2 follows. A cap stop
// then leaves the arms even (Fable, 2026-12-02). The get arm goes first because it tests the route.
const RUN_ORDER = ['refs-split-get', 'refs-split-fs', 'refs-split-base', 'refs-split-readable'];
const round1 = (x) => Math.round(x * 10) / 10;

/** The runs, in order: for each rep, for each arm of RUN_ORDER that has that rep, each of its tasks. */
function cells(m = loadManifest()) {
  const unknown = Object.keys(m.arms).filter((a) => !RUN_ORDER.includes(a));
  if (unknown.length) throw new Error(`arm ${unknown[0]} has no place in the run order`);
  const out = [];
  const most = Math.max(...Object.values(m.cells.reps));
  for (let rep = 1; rep <= most; rep++) {
    for (const arm of RUN_ORDER) {
      if (!m.cells.reps[arm] || rep > m.cells.reps[arm]) continue;
      for (const task of m.cells.tasks[arm]) out.push({ task, arm, rep });
    }
  }
  return out;
}

/** Credits: the mid and high estimates, and the worst case where every run costs its hard limit. */
function forecast(m = loadManifest()) {
  const runs = cells(m).length;
  const e = m.creditEstimate;
  return { runs, mid: round1(runs * e.perRun), high: round1(runs * e.perRun * e.highFactor), worst: runs * m.limits.runLimitCredits, limit: m.limits.runLimitCredits, cap: m.limits.capCredits };
}

const skillOf = (task, m = loadManifest()) => m.tasks[task]?.skill ?? null;
const armDir = (spec) => spec.slice(spec.indexOf('=dir:') + 5);
const rename = (spec, name) => `${name}=dir:${armDir(spec)}`;

const git = (repo, args, opts = {}) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 1 << 28, ...opts }).trim();
const has = (repo, rev) => { try { execFileSync('git', ['-C', repo, 'cat-file', '-e', rev], { stdio: 'ignore' }); return true; } catch { return false; } };

/** Extracts `paths` of commit `sha` into `dest` (git archive, never the working tree). */
function extract(repo, sha, paths, dest) {
  const tar = execFileSync('git', ['-C', repo, 'archive', '--format=tar', sha, '--', ...paths], { maxBuffer: 1 << 30 });
  execFileSync('tar', ['-x', '-C', dest], { input: tar });
}

/** `text` with `edit.find` replaced by `edit.replace`; the find must appear exactly once. */
function applyEdit(text, edit) {
  const n = text.split(edit.find).length - 1;
  if (n !== 1) throw new Error(`the edit of ${edit.file}: its anchor appears ${n} times, not once`);
  return text.replace(edit.find, () => edit.replace);
}
const applyEdits = (text, edits) => edits.reduce(applyEdit, text);

const HANDLERS = path.join('mcp', 'servers', 'skill-lookup', 'src', 'handlers.rs');
/** '' when each arm meant to read through get_skill (route both) has the reference route in its server and no other arm has it, else the first gap. */
function routeGap(specs, arms = loadManifest().arms) {
  for (const [name, arm] of Object.entries(arms)) {
    if (!specs[name]) continue;
    const file = path.join(armDir(specs[name]), HANDLERS);
    const route = fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes('get_skill_reference');
    if (arm.route === 'both' && !route) return `${name} is meant to read through get_skill but its server has no reference route (${file})`;
    if (arm.route !== 'both' && route) return `${name} is meant to read only through the file-read tool but its server has the reference route (${file})`;
  }
  return '';
}

/**
 * Builds the arms under `out/arms` from the frozen arm (NAME=dir:TREE) and the konductor commits of `source`, writes `out/arms.json`
 * (the specs, the tree hashes and where each came from) and returns it. The frozen tree is copied, never written.
 */
function buildArms({ repo, frozenArm, out, source = loadManifest().source, arms: armRoles = loadManifest().arms }) {
  for (const [label, sha] of [['main', source.mainSha], ['skills', source.skillsSha], ['server', source.serverSha]]) {
    if (!has(repo, `${sha}^{commit}`)) throw new Error(`the ${label} commit ${sha} is not in ${repo}; fetch the branch first`);
  }
  for (const s of source.skills) if (!has(repo, `${source.skillsSha}:skills/${s}/SKILL.md`)) throw new Error(`skill ${s} is not at the skills commit ${source.skillsSha}`);
  const serverFiles = git(repo, ['diff', '--name-only', source.mainSha, source.serverSha, '--', 'mcp']).split('\n').filter(Boolean);
  if (!serverFiles.length) throw new Error(`the server commit ${source.serverSha} changes no file under mcp/ against ${source.mainSha}`);
  const base = armDir(frozenArm);
  if (!fs.existsSync(base)) throw new Error(`the frozen arm tree ${base} is missing`);

  const arms = path.join(out, 'arms');
  fs.rmSync(arms, { recursive: true, force: true });
  const fsTree = path.join(arms, 'refs-split-fs', 'tree');
  const getTree = path.join(arms, 'refs-split-get', 'tree');
  fs.mkdirSync(fsTree, { recursive: true });
  fs.cpSync(base, fsTree, { recursive: true });
  for (const s of source.skills) fs.rmSync(path.join(fsTree, 'skills', s), { recursive: true, force: true });
  extract(repo, source.skillsSha, source.skills.map((s) => `skills/${s}`), fsTree);
  // The manifest edits (the step pointer and the planted codes) go on the split skills, so both reference arms carry them.
  for (const e of source.edits || []) { const f = path.join(fsTree, e.file); fs.writeFileSync(f, applyEdit(fs.readFileSync(f, 'utf8'), e)); }
  fs.mkdirSync(getTree, { recursive: true });
  fs.cpSync(fsTree, getTree, { recursive: true });
  extract(repo, source.serverSha, serverFiles, getTree);

  const specs = {
    'refs-split-fs': `refs-split-fs=dir:${fsTree}`,
    'refs-split-get': `refs-split-get=dir:${getTree}`,
    'refs-split-readable': `refs-split-readable=dir:${fsTree}`,
    'refs-split-base': rename(frozenArm, 'refs-split-base'),
  };
  const gap = routeGap(specs, armRoles);
  if (gap) throw new Error(gap);
  const treeHashes = Object.fromEntries(Object.entries(specs).map(([name, spec]) => [name, treeHash(armDir(spec))]));
  const record = { schemaVersion: 1, builtAt: new Date().toISOString(), frozenArm, source, serverFiles, specs, treeHashes };
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'arms.json'), `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

/** '' when every arm tree is intact (the frozen base included), else the first reason. */
function checkArms(out) {
  const file = path.join(out, 'arms.json');
  if (!fs.existsSync(file)) return `no arms record at ${file}`;
  const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const [name, spec] of Object.entries(rec.specs)) {
    const dir = armDir(spec);
    if (!fs.existsSync(dir)) return `${name} tree ${dir} is missing`;
    if (treeHash(dir) !== rec.treeHashes[name]) return `${name} tree changed after it was frozen (${dir})`;
  }
  return '';
}

/** '' when the frozen v5q plan carries the approved variant hash, else why not. */
function checkBase(plan, source = loadManifest().source) {
  if (!plan) return 'no frozen v5q plan; the owner queue freezes it with its free v5q --plan';
  if (plan.variantHash !== source.baseArmHash) return `the frozen v5q arm is ${String(plan.variantHash).slice(0, 12)}, not ${source.baseArmHash.slice(0, 12)}; no run started`;
  return '';
}

/** One forced-load prefix file per skill the tasks use, under dir/prefix. Returns { skill: file }. */
function writePrefixes(dir, m = loadManifest()) {
  const out = {};
  for (const skill of new Set(Object.values(m.tasks).map((t) => t.skill))) {
    const file = path.join(dir, 'prefix', `${skill}.txt`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${forcedPrefix({ name: skill })}\n`);
    out[skill] = file;
  }
  return out;
}

/** Refused reference reads under a runs folder: { arm, task, rep, path, message } each. A missing folder has none. */
function refused(runsDir, m = loadManifest()) {
  if (!fs.existsSync(runsDir)) return [];
  const { analyze } = require('../../report/refs.js');
  const { rows } = analyze([runsDir], { manifest: m });
  return rows.flatMap((r) => (r.refusals || []).map((x) => ({ arm: r.arm, task: r.task, rep: r.rep, path: x.path, message: x.message })));
}

/** The value of `--name` in argv, or null. */
const flag = (argv, name) => { const i = argv.indexOf(`--${name}`); return i < 0 ? null : argv[i + 1]; };
const readPlan = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'plan.json'), 'utf8')); } catch { return null; } };

function main(argv) {
  const [cmd, ...a] = argv;
  const m = loadManifest();
  if (cmd === 'cells' && !a.length) for (const c of cells(m)) console.log(`${c.task} ${c.arm} ${c.rep}`);
  else if (cmd === 'forecast' && !a.length) { const f = forecast(m); console.log(`${f.runs} runs, mid ${f.mid}, high ${f.high}, worst case ${f.worst} of the cap ${f.cap} (limit ${f.limit} a run)`); }
  else if (cmd === 'skill-of' && a.length === 1) console.log(skillOf(a[0], m) ?? '');
  else if (cmd === 'limits' && !a.length) console.log(`${m.limits.capCredits} ${m.limits.runLimitCredits}`);
  else if (cmd === 'entry' && !a.length) console.log(m.entry);
  else if (cmd === 'check-base' && a.length === 1) { const why = checkBase(readPlan(a[0]), m.source); if (why) { console.log(why); return 1; } }
  else if (cmd === 'frozen-arm' && a.length === 1) console.log(readPlan(a[0])?.arm ?? '');
  else if (cmd === 'build-arms') {
    const source = { ...m.source, ...(flag(a, 'main') && { mainSha: flag(a, 'main') }), ...(flag(a, 'skills') && { skillsSha: flag(a, 'skills') }), ...(flag(a, 'server') && { serverSha: flag(a, 'server') }), ...(a.includes('--no-edits') && { edits: [] }) };
    const rec = buildArms({ repo: flag(a, 'repo'), frozenArm: flag(a, 'frozen'), out: flag(a, 'out'), source });
    console.log(Object.entries(rec.treeHashes).map(([k, v]) => `${k} ${v.slice(0, 12)}`).join('\n'));
  } else if (cmd === 'check-arms' && a.length === 1) { const why = checkArms(a[0]); if (why) { console.log(why); return 1; } }
  else if (cmd === 'spec' && a.length === 2) { const spec = JSON.parse(fs.readFileSync(path.join(a[0], 'arms.json'), 'utf8')).specs[a[1]]; if (!spec) return 1; console.log(spec); }
  else if (cmd === 'prefixes' && a.length === 1) for (const f of Object.values(writePrefixes(a[0], m))) console.log(f);
  else if (cmd === 'prefix-of' && a.length === 2) console.log(path.join(a[0], 'prefix', `${skillOf(a[1], m)}.txt`));
  else if (cmd === 'refused' && a.length === 1) {
    const hits = refused(a[0], m);
    for (const h of hits) console.log(`${h.arm} ${h.task} r${h.rep}: ${h.path}: ${String(h.message).replace(/\s+/g, ' ')}`);
    if (hits.length) return 1;
  } else { console.error('usage: refssplit.js cells | forecast | skill-of TASK | limits | entry | check-base DIR | frozen-arm DIR | build-arms --repo R --frozen SPEC --out DIR [--main S --skills S --server S] [--no-edits] | check-arms DIR | spec DIR ARM | prefixes DIR | prefix-of DIR TASK | refused RUNS'); return 64; }
  return 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { loadManifest, cells, forecast, skillOf, armDir, applyEdit, applyEdits, routeGap, buildArms, checkArms, checkBase, writePrefixes, refused, RUN_ORDER };
