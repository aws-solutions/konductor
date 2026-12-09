#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// The per-artifact report of the e2e suite (Fable's change C8): one row per artifact with its code points, the
// documents and build sub-scores (35 and 55 with the judges; 23 and 49 of them are code) and the hidden spec beside
// the total, per arm, every gap marked "one task". Free: it reads files and calls no model.
//   node bench/packs/konductor/e2e/report.js score WORKSPACE [--conversation FILE] [--json]   score one workspace with the task's checks
//   node bench/packs/konductor/e2e/report.js runs DIR [--json]                                 every result.json under DIR, per arm
// A check's `tests` count quarter points (hidden/e2e/points.js), so an artifact's points are its passed tests / 4.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { evalCheck } = require('../../../runner/lib/check-matcher.js');
const K = require('./hidden/coffee-shop/hidden/e2e/key.js');

const TASK = path.join(__dirname, 'e2e-coffee-shop.json');
const UNITS = 4;
const ARTIFACTS = Object.keys(K.POINTS);
const CODE_TOTAL = Object.values(K.POINTS).reduce((a, b) => a + b, 0);
const CDK_VERSION = require('./cdk/package.json').dependencies['aws-cdk-lib'];

const artifactOf = (cmd) => (/hidden\/([a-z]+)\.test\.js/.exec(String(cmd)) || [])[1] ?? null;
const round = (n) => Math.round(n * 100) / 100;

/** { artifact: points } from a list of check results (result.json `checks`, or evalCheck results with cmd). */
function pointsOf(checks) {
  const out = Object.fromEntries(ARTIFACTS.map((a) => [a, 0]));
  for (const c of checks || []) {
    const a = artifactOf(c.cmd);
    if (a && c.tests) out[a] = Math.min(K.POINTS[a], c.tests.passed / UNITS);
  }
  return out;
}

/** The sub-scores of one run's points: docs, build, spec and the code total (points), plus the total as a share of 100. */
function subScores(points) {
  const sum = (g) => ARTIFACTS.filter((a) => K.GROUP[a] === g).reduce((n, a) => n + points[a], 0);
  const total = ARTIFACTS.reduce((n, a) => n + points[a], 0);
  return { docs: sum('docs'), build: sum('build'), spec: sum('spec'), code: total, score: (total / CODE_TOTAL) * 100 };
}

/** Scores one workspace with the task's own checks, the way the runner does. */
function scoreWorkspace(ws, { conversation = null } = {}) {
  const task = JSON.parse(fs.readFileSync(TASK, 'utf8'));
  const hiddenDir = path.join(__dirname, 'hidden', task.hidden);
  const scratch = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'e2e-score-'));
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  if (conversation) env.BENCH_CONVERSATION = path.resolve(conversation);
  try {
    return task.checks.map((c) => ({ cmd: c.cmd, ...evalCheck(path.resolve(ws), c, { hiddenDir, scratchDir: scratch, env, pristineDir: path.join(__dirname, 'fixtures', task.fixture) }) }));
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function resultFiles(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory() && e.name !== 'workspace' && e.name !== 'node_modules') walk(p);
      else if (e.name === 'result.json') out.push(p);
    }
  };
  walk(dir);
  return out.sort();
}

/** Per arm: mean points of each artifact, mean sub-scores, the run count and mean wall time. */
function byArm(dir) {
  const arms = new Map();
  for (const f of resultFiles(dir)) {
    const r = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (r.task !== 'e2e-coffee-shop' && r.taskId !== 'e2e-coffee-shop') continue;
    const arm = r.arm?.name ?? r.arm ?? 'unknown';
    if (!arms.has(arm)) arms.set(arm, []);
    arms.get(arm).push({ points: pointsOf(r.checks), wallSec: r.wallSec ?? r.durationSec ?? null, outcome: r.outcome ?? null });
  }
  const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  return [...arms.entries()].map(([arm, runs]) => {
    const points = Object.fromEntries(ARTIFACTS.map((a) => [a, mean(runs.map((x) => x.points[a]))]));
    const subs = runs.map((x) => subScores(x.points));
    const wall = runs.map((x) => x.wallSec).filter((x) => typeof x === 'number');
    return { arm, runs: runs.length, points, docs: mean(subs.map((s) => s.docs)), build: mean(subs.map((s) => s.build)), spec: mean(subs.map((s) => s.spec)), score: mean(subs.map((s) => s.score)), wallSec: mean(wall) };
  });
}

function table(rows) {
  const head = `| Artifact | Code points | ${rows.map((r) => `${r.arm} (n=${r.runs})`).join(' | ')} |`;
  const sep = `| --- | --- | ${rows.map(() => '---').join(' | ')} |`;
  const line = (label, max, get) => `| ${label} | ${max} | ${rows.map((r) => round(get(r))).join(' | ')} |`;
  const docsMax = ARTIFACTS.filter((a) => K.GROUP[a] === 'docs').reduce((n, a) => n + K.POINTS[a], 0);
  const buildMax = ARTIFACTS.filter((a) => K.GROUP[a] === 'build').reduce((n, a) => n + K.POINTS[a], 0);
  return [
    head, sep,
    ...ARTIFACTS.map((a) => line(a, K.POINTS[a], (r) => r.points[a])),
    line('**documents**', `${docsMax} of 35`, (r) => r.docs),
    line('**build**', `${buildMax} of 55`, (r) => r.build),
    line('**hidden spec**', `${K.POINTS.spec} of 10`, (r) => r.spec),
    line('**code score /100**', '', (r) => r.score),
    `| wall time (s) | | ${rows.map((r) => (r.wallSec === null ? 'n/a' : Math.round(r.wallSec))).join(' | ')} |`,
  ].join('\n');
}

function main(argv) {
  const [cmd, target] = argv;
  const json = argv.includes('--json');
  const at = (f) => (argv.includes(f) ? argv[argv.indexOf(f) + 1] : null);
  if (cmd === 'score' && target) {
    const checks = scoreWorkspace(target, { conversation: at('--conversation') });
    const row = { arm: path.basename(path.resolve(target)), runs: 1, points: pointsOf(checks), ...subScores(pointsOf(checks)), wallSec: null };
    if (json) console.log(JSON.stringify({ ...row, checks: checks.map((c) => ({ cmd: c.cmd, detail: c.detail })) }, null, 2));
    else console.log(table([row]));
    return 0;
  }
  if (cmd === 'runs' && target) {
    const rows = byArm(target);
    if (json) { console.log(JSON.stringify(rows, null, 2)); return 0; }
    console.log(`e2e-coffee-shop, one task: every gap below is indicative, never a verdict. Code checks only (wave 1): the judges' 18 points are not in it. Pinned aws-cdk-lib ${CDK_VERSION}.\n`);
    console.log(rows.length ? table(rows) : 'no e2e-coffee-shop results under this folder');
    return 0;
  }
  console.error('usage: report.js score WORKSPACE [--conversation FILE] [--json] | runs DIR [--json]');
  return 64;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { pointsOf, subScores, byArm, scoreWorkspace, table, artifactOf };
