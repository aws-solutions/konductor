// SPDX-License-Identifier: Apache-2.0
'use strict';

// Dry report over a study's finished runs, with STUB judge scores. It proves the report tables render (cost per arm, pass rates, quality
// with its interval, the per-batch table, the unpaired list) before the real judges have run. The study is read only: each finished run
// folder is mirrored under --out as symlinks, plus a made-up judgments.json. The scores come from a hash of the run, so they carry no
// information and a dry table says nothing about the arms. Needs no model, no credit and no AWS.
//   node bench/report/dry-judge.js --study <the rerun folder> --out <a folder outside it> [--bench-dir DIR --extra-tasks DIR,DIR]

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const STUB_JUDGES = ['stub-judge-1', 'stub-judge-2', 'stub-judge-3'];
const NOTE = 'These are not real judgments. Every judge score in this folder is a hash of the run (bench/report/dry-judge.js), made to show the tables render. Read none of its quality numbers.\n';

/** A made-up score in 0.5..1 from a hash of the judge and the run: the same inputs give the same score. */
function stubScore(judge, arm, task, rep) {
  const h = crypto.createHash('sha256').update(`${judge}|${arm}|${task}|${rep}`).digest();
  return 0.5 + (h.readUInt16BE(0) / 65535) * 0.5;
}

const finishedRuns = (study) => {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/^r\d+\.done$/.test(e.name)) out.push(path.relative(study, p).replace(/\.done$/, ''));
    }
  };
  walk(study);
  return out.sort();
};

// Every run in a run folder, at <folder>/<arm>/<task>/<n>/result.json: { at: 'arm/task/n', result }.
function runsOf(folder) {
  const out = [];
  for (const arm of fs.readdirSync(folder, { withFileTypes: true }).filter((e) => e.isDirectory())) {
    const armDir = path.join(folder, arm.name);
    for (const task of fs.readdirSync(armDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name)) {
      for (const n of fs.readdirSync(path.join(armDir, task))) {
        try { out.push({ at: path.join(arm.name, task, n), result: JSON.parse(fs.readFileSync(path.join(armDir, task, n, 'result.json'), 'utf8')) }); } catch { /* not a run folder */ }
      }
    }
  }
  return out;
}

/**
 * Mirrors every finished run of `study` under out/runs and writes a stub judgments.json beside each mirror. `hasRubric(taskId)` says
 * which tasks get rubric records. Returns the mirror folders, to pass to the report as --run. Throws when `out` is inside the study.
 */
function buildOverlay({ study, out, hasRubric }) {
  const rel = path.relative(path.resolve(study), path.resolve(out));
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) throw new Error(`--out ${out} is inside the study ${study}; the study is read only`);
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'STUB-JUDGE-SCORES.txt'), NOTE);
  const dirs = [];
  for (const run of finishedRuns(study)) {
    const src = path.join(study, run);
    const dst = path.join(out, 'runs', run);
    fs.mkdirSync(dst, { recursive: true });
    // The report's loader does not follow a linked folder, so arm, task and run folders are real and what is in a run folder is linked.
    const runs = runsOf(src);
    const arms = new Set(runs.map((x) => x.at.split(path.sep)[0]));
    for (const x of runs) {
      fs.mkdirSync(path.join(dst, x.at), { recursive: true });
      for (const f of fs.readdirSync(path.join(src, x.at))) fs.symlinkSync(path.join(src, x.at, f), path.join(dst, x.at, f));
    }
    for (const name of fs.readdirSync(src)) {
      if (/^judg/.test(name) || arms.has(name)) continue;
      fs.symlinkSync(path.join(src, name), path.join(dst, name));
    }
    const rubric = runs.map((x) => x.result).filter((r) => hasRubric(r.taskId)).flatMap((r) => STUB_JUDGES.map((judge) => {
      const score = stubScore(judge, r.armId, r.taskId, r.replicate);
      return { kind: 'rubric', judge, armId: r.armId, taskId: r.taskId, replicate: r.replicate, score, scoreStrict: score, scoreLenient: score, scoreRaw: score, criteria: [], judgeError: null, parseFailures: 0, calls: [], redactionsFired: {} };
    }));
    fs.writeFileSync(path.join(dst, 'judgments.json'), `${JSON.stringify({ schemaVersion: 1, baseline: 'vanilla', judges: STUB_JUDGES, modes: ['rubric'], rubric, pairwise: [], graded: [], notJudged: [] }, null, 2)}\n`);
    dirs.push(dst);
  }
  return dirs;
}

function main(argv) {
  const opt = (k) => { const i = argv.indexOf(`--${k}`); return i < 0 ? null : argv[i + 1]; };
  const study = opt('study');
  const out = opt('out');
  if (!study || !out) { console.error('usage: node bench/report/dry-judge.js --study <rerun folder> --out <folder outside it> [--bench-dir DIR --extra-tasks DIR,DIR]'); return 64; }
  const benchDir = opt('bench-dir') ? path.resolve(opt('bench-dir')) : path.join(__dirname, '..');
  const { loadTasks } = require('../runner/lib/tasks.js');
  const tasks = loadTasks(benchDir, { extraDirs: (opt('extra-tasks') ?? '').split(',').filter(Boolean) });
  const dirs = buildOverlay({ study, out, hasRubric: (id) => Boolean(tasks.get(id)?.rubric?.length) });
  if (!dirs.length) { console.error(`no finished run (rN.done) under ${study}`); return 1; }
  const args = [path.join(__dirname, '..', 'runner', 'bench.js'), 'report', '--run', dirs.join(','), '--baseline', 'vanilla', '--complete-pairs', '--out', path.join(out, 'report')];
  if (opt('extra-tasks')) args.push('--extra-tasks', opt('extra-tasks'));
  const r = spawnSync(process.execPath, args, { stdio: 'inherit' });
  if (r.status === 0) console.log(`dry report over ${dirs.length} finished runs with STUB judge scores: ${path.join(out, 'report', 'report.md')} (read ${path.join(out, 'STUB-JUDGE-SCORES.txt')})`);
  return r.status ?? 1;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { buildOverlay, stubScore, STUB_JUDGES };
