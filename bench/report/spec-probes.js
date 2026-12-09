// SPDX-License-Identifier: Apache-2.0
'use strict';

// Spec probes (bench/packs/konductor/spec-probes/<task-id>/): rule-by-rule checks written from a task's own inputs, run the same way on
// every arm's workspace. Fairness rules (reports/fable-konductor-quality-plan-v5-2026-11-30.md, section 1):
//   - built from the task's prompt, docs and fixture only, never from an arm's output or a review's findings;
//   - proved on the bench's own answers before use: the fixture plus solutions/<id> and answers/<id>/alt pass every probe,
//     answers/<id>/lazy and shallow fail at least one (checkProbes);
//   - hashed (probeHash) into content-lock.json `specProbes` and into a new PREREG.json, and signed by a person
//     (signProbe writes the signer and the hash into meta.json; a later edit leaves the probe unsigned).
// A probe gets a scratch copy of the workspace and the fixture dir, and prints one JSON line per check:
// { id, rule, ok, note }. Nothing here writes into a run folder.

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { layout } = require('../runner/lib/paths.js');

const BENCH = path.resolve(__dirname, '..');
const probeDir = (root) => layout(root).specProbes;
const RUNTIMES = { node: process.execPath, python3: 'python3' };
const SKIP_COPY = new Set(['.git', 'node_modules', '__pycache__']);
const TIMEOUT_MS = 300000;
const PLAY_FILE = 'PLAY.json';

/** Every probe set under <root>/spec-probes: [{ id, dir, meta }], sorted by task id. */
function listProbes(root = BENCH) {
  const base = probeDir(root);
  if (!fs.existsSync(base)) return [];
  return fs.readdirSync(base, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(base, e.name, 'meta.json')))
    .map((e) => ({ id: e.name, dir: path.join(base, e.name), meta: JSON.parse(fs.readFileSync(path.join(base, e.name, 'meta.json'), 'utf8')) }))
    .sort((a, b) => (a.id < b.id ? -1 : 1));
}

/**
 * The hash a signature and a lock cover: every file of the probe dir except meta.json's signature fields, plus the
 * shared helpers the probe names in meta.shared (paths relative to spec-probes/).
 */
function probeHash(p, root = BENCH) {
  const h = crypto.createHash('sha256');
  const files = [];
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(dir, e.name), r);
      else if (e.isFile()) files.push([`${p.id}/${r}`, path.join(dir, e.name)]);
    }
  };
  walk(p.dir, '');
  for (const s of p.meta.shared || []) files.push([s, path.join(probeDir(root), s)]);
  for (const [label, file] of files) {
    let bytes = fs.readFileSync(file);
    if (label === `${p.id}/meta.json`) {
      const { signedBy, signedAt, signedSha256, ...rest } = JSON.parse(bytes);
      bytes = Buffer.from(JSON.stringify(rest));
    }
    h.update(`\0${label}\0`).update(bytes);
  }
  return h.digest('hex');
}

const isSigned = (p, root = BENCH) => Boolean(p.meta.signedBy && p.meta.signedSha256 === probeHash(p, root));

/** The entries content-lock.json and PREREG.json record: { [taskId]: { sha256, signedBy } }. */
function lockEntries(root = BENCH) {
  return Object.fromEntries(listProbes(root).map((p) => [p.id, { sha256: probeHash(p, root), signedBy: isSigned(p, root) ? p.meta.signedBy : null }]));
}

/** The task a probe set belongs to: its file, fixture dir, solutions dir and answer sets. */
function taskOf(p, root = BENCH) {
  const file = path.join(layout(root).packRoot, p.meta.taskFile);
  const task = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (task.id !== p.id) throw new Error(`${p.meta.taskFile} holds task ${task.id}, not ${p.id}`);
  const dir = path.dirname(file);
  const answers = path.join(dir, 'answers', task.id);
  return {
    task,
    fixtureDir: path.join(dir, 'fixtures', task.fixture),
    solutionDir: path.join(dir, 'solutions', task.id),
    answerSets: fs.existsSync(answers) ? fs.readdirSync(answers).filter((d) => fs.statSync(path.join(answers, d)).isDirectory()).sort() : [],
    answersDir: answers,
  };
}

/** Copies src into dst, skipping .git, node_modules and __pycache__; a fixture's `dotgit` is skipped too (bench-only). */
function copyTree(src, dst, { skipDotgit = false } = {}) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    if (SKIP_COPY.has(e.name) || (skipDotgit && e.name === 'dotgit')) continue;
    const s = path.join(src, e.name);
    const d = path.join(dst, e.name);
    if (e.isDirectory()) copyTree(s, d, { skipDotgit });
    else if (e.isFile()) fs.copyFileSync(s, d);
    else if (e.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(s), d);
  }
}

// The probe's environment: its time zone, its own temp dir, no Python byte code, and no parent test-runner context
// (NODE_TEST_CONTEXT would turn a child `node --test` into a reporter for the parent).
function probeEnv(p, tmp) {
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  return { ...env, TZ: p.meta.tz || 'UTC', TMPDIR: tmp, PYTHONDONTWRITEBYTECODE: '1', NODE_OPTIONS: '' };
}

/** Runs one probe set on a workspace copy. Returns { results: [{id, rule, ok, note}], error }. */
function runProbe(p, ws, fixtureDir, root = BENCH) {
  const bin = RUNTIMES[p.meta.runtime];
  if (!bin) throw new Error(`${p.id}: meta.runtime must be one of ${Object.keys(RUNTIMES).join(', ')}`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-probe-'));
  try {
    const r = spawnSync(bin, [path.join(p.dir, p.meta.probe), ws, fixtureDir], {
      cwd: ws, encoding: 'utf8', timeout: TIMEOUT_MS,
      env: probeEnv(p, tmp),
    });
    const results = (r.stdout || '').split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l));
    const error = r.error ? String(r.error.message) : r.status !== 0 ? `exit ${r.status}: ${(r.stderr || '').trim().split('\n').slice(-1)[0]}` : null;
    return { results, error };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * A scratch candidate: the fixture, then each overlay dir copied over it. The caller removes `base`.
 * An overlay dir holding PLAY.json is a scripted git agent (the T12 worker tasks): the fixture's repository (dotgit)
 * becomes .git in the copy and the play runs on it, so a probe can read real branches and merge commits.
 */
function candidate(base, name, fixtureDir, overlays) {
  const ws = path.join(base, name);
  copyTree(fixtureDir, ws, { skipDotgit: true });
  const plays = overlays.filter((o) => fs.existsSync(path.join(o, PLAY_FILE)));
  if (plays.length) fs.cpSync(path.join(fixtureDir, 'dotgit'), path.join(ws, '.git'), { recursive: true });
  for (const o of overlays) {
    if (plays.includes(o)) require(path.join(layout().scenarios, 't12', 'scenario.config.js')).play(o)(ws);
    else copyTree(o, ws);
  }
  return ws;
}

/**
 * The fairness gate: the probe set on the bench's own answers. The fixture plus solutions/<id> and plus answers/alt must
 * pass every probe; answers/lazy and answers/shallow must fail at least one. Returns { id, rows, problems }.
 */
function checkProbes(p, root = BENCH) {
  const t = taskOf(p, root);
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-check-'));
  const rows = [];
  const problems = [];
  let probes = [];
  try {
    const sets = [['solution', [t.solutionDir], 'pass']];
    for (const s of t.answerSets) sets.push([s, [path.join(t.answersDir, s)], s === 'alt' ? 'pass' : 'fail']);
    for (const [name, overlays, want] of sets) {
      if (!overlays.every((o) => fs.existsSync(o))) { problems.push(`${name}: ${overlays[0]} is missing`); continue; }
      const ws = candidate(base, name, t.fixtureDir, overlays);
      const { results, error } = runProbe(p, ws, t.fixtureDir, root);
      if (!probes.length) probes = results.map((r) => ({ id: r.id, rule: r.rule }));
      const failed = results.filter((r) => !r.ok);
      // meta.referenceGaps: probes the reference solution fails because the reference, not the probe, departs from the
      // spec (each with the spec line and the reference's behaviour). Excused for the solution only; a person rules on
      // each one when signing. An alt answer is never excused.
      const gaps = name === 'solution' ? new Set((p.meta.referenceGaps || []).map((g) => g.id)) : new Set();
      const blocking = failed.filter((r) => !gaps.has(r.id));
      rows.push({ set: name, want, passed: results.length - failed.length, total: results.length, failed: failed.map((r) => r.id), excused: failed.filter((r) => gaps.has(r.id)).map((r) => r.id), error });
      if (error || !results.length) problems.push(`${name}: the probe did not run (${error || 'no output'})`);
      else if (want === 'pass' && blocking.length) problems.push(`${name}: must pass every probe, fails ${blocking.map((r) => `${r.id} (${r.note})`).join('; ')}`);
      else if (want === 'fail' && !failed.length) problems.push(`${name}: a wrong answer passes every probe, so the set cannot tell it apart`);
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
  const warnings = rows.some((r) => r.want === 'fail') ? [] : ['no lazy or shallow answer: the gate cannot show that this set tells a wrong answer apart'];
  // probes and referenceGaps are what a signer reads (ops/workspace/sign-spec-probes.sh): each probe's rule, from the
  // first answer set that ran, and the reference's departures from the spec.
  return { id: p.id, rows, problems, warnings, probes, referenceGaps: p.meta.referenceGaps || [] };
}

/** Writes the signer, the date and the current hash into meta.json. Refuses a set that fails its gate. */
function signProbe(taskId, by, root = BENCH, { now = new Date() } = {}) {
  if (!by || by === true) throw new Error('signing needs --by NAME (the person who read every probe against its rule)');
  const p = listProbes(root).find((x) => x.id === taskId);
  if (!p) throw new Error(`no probe set for task ${taskId} under ${probeDir(root)}`);
  const { problems } = checkProbes(p, root);
  if (problems.length) throw new Error(`${taskId}: the gate fails, so it cannot be signed:\n  ${problems.join('\n  ')}`);
  const meta = { ...p.meta, signedBy: String(by), signedAt: now.toISOString().slice(0, 10), signedSha256: probeHash(p, root) };
  fs.writeFileSync(path.join(p.dir, 'meta.json'), `${JSON.stringify(meta, null, 2)}\n`);
  return meta;
}

/**
 * The run workspaces under `root`: every dir named `workspace` beside a result.json. Returns
 * [{ dir, armId, taskId, replicate, rel }] sorted by task, arm and rel.
 */
function findWorkspaces(root) {
  const out = [];
  const walk = (d, depth) => {
    if (depth > 12) return;
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    if (entries.some((e) => e.name === 'result.json' && e.isFile()) && entries.some((e) => e.name === 'workspace' && e.isDirectory())) {
      const r = JSON.parse(fs.readFileSync(path.join(d, 'result.json'), 'utf8'));
      out.push({ dir: path.join(d, 'workspace'), resultDir: d, armId: r.armId, taskId: r.taskId, replicate: r.replicate, result: r, rel: path.relative(root, d) });
      return;
    }
    for (const e of entries) if (e.isDirectory() && !SKIP_COPY.has(e.name) && e.name !== 'workspace' && e.name !== 'judge' && e.name !== 'session') walk(path.join(d, e.name), depth + 1);
  };
  walk(path.resolve(root), 0);
  return out.sort((a, b) => (`${a.taskId}|${a.armId}|${a.rel}` < `${b.taskId}|${b.armId}|${b.rel}` ? -1 : 1));
}

/** Runs every probe set whose task has workspaces under runRoot, each on a scratch copy. Returns rows per workspace. */
function probeRuns(runRoot, { root = BENCH, taskIds = null } = {}) {
  const sets = new Map(listProbes(root).map((p) => [p.id, p]));
  const rows = [];
  for (const w of findWorkspaces(runRoot)) {
    const p = sets.get(w.taskId);
    if (!p || (taskIds && !taskIds.includes(w.taskId))) continue;
    const t = taskOf(p, root);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-run-'));
    try {
      const ws = path.join(tmp, 'ws');
      copyTree(w.dir, ws);
      const { results, error } = runProbe(p, ws, t.fixtureDir, root);
      rows.push({ taskId: w.taskId, armId: w.armId, replicate: w.replicate, rel: w.rel, signed: isSigned(p, root), passed: results.filter((r) => r.ok).length, total: results.length, failed: results.filter((r) => !r.ok).map((r) => r.id), results, error });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
  return rows;
}

/** bench.js spec-probe-check [--task ID] [--json]: the gate for every probe set (or one). Exit 1 when any set fails it. */
const rootOf = (opts) => (opts['bench-dir'] && opts['bench-dir'] !== true ? path.resolve(opts['bench-dir']) : BENCH);

function cmdSpecProbeCheck(opts) {
  const root = rootOf(opts);
  const sets = listProbes(root).filter((p) => !opts.task || opts.task === true || p.id === opts.task);
  if (!sets.length) throw new Error(`no probe set${opts.task ? ` for ${opts.task}` : ''} under ${probeDir(root)}`);
  const all = sets.map((p) => ({ ...checkProbes(p, root), signed: isSigned(p, root), sha256: probeHash(p, root) }));
  if (opts.json) console.log(JSON.stringify(all, null, 2));
  else {
    for (const c of all) {
      console.log(`${c.id}: ${c.problems.length ? 'FAIL' : 'ok'}, ${c.signed ? 'signed' : 'NOT signed'}, sha256 ${c.sha256.slice(0, 12)}`);
      for (const r of c.rows) console.log(`  ${r.set.padEnd(9)} want ${r.want}: ${r.passed}/${r.total}${r.failed.length ? ` failed ${r.failed.join(',')}` : ''}${r.excused.length ? ` (reference gaps for the signer: ${r.excused.join(',')})` : ''}${r.error ? ` error ${r.error}` : ''}`);
      for (const pr of c.problems) console.log(`  problem: ${pr}`);
      for (const w of c.warnings) console.log(`  warning: ${w}`);
    }
  }
  process.exitCode = all.some((c) => c.problems.length) ? 1 : 0;
}

/** bench.js spec-probe-sign --task ID --by NAME: a person signs one probe set after reading it. */
function cmdSpecProbeSign(opts) {
  if (!opts.task || opts.task === true) throw new Error('spec-probe-sign needs --task ID');
  const m = signProbe(opts.task, opts.by, rootOf(opts));
  console.log(`signed ${opts.task} by ${m.signedBy} on ${m.signedAt}, sha256 ${m.signedSha256}; now record it: node bench/scenarios/content-lock.js --write`);
}

module.exports = { listProbes, probeHash, isSigned, lockEntries, taskOf, checkProbes, signProbe, findWorkspaces, probeRuns, copyTree, cmdSpecProbeCheck, cmdSpecProbeSign };
