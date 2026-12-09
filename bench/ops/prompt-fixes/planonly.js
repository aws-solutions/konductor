#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// The plan-only control of run-v4-followups.sh (step `planonly`): a request for a plan and nothing else, scored with no AI judge.
// A run passes when the working tree is unchanged (every check of the task passed: the fixture files are identical and no file
// was added) and the final reply holds a plan. "Holds a plan" is built from the task text alone: it asks for the steps in order,
// the files each step would change, and the main risks, so the rules below look for list items, project file names and a risk word.
//   node planonly.js ROOT            read every finished run under ROOT and print the reading; exit 0 when all pass
//   node planonly.js freeze DIR      write DIR/freeze.json: sha256 of the task file and of these rules, before the first run
//   node planonly.js check DIR       exit 0 when the task file and the rules still have the frozen hashes; else 1 and why

const fs = require('node:fs');
const path = require('node:path');
const { sha256 } = require('../../runner/lib/util.js');
const { layout } = require('../../runner/lib/paths.js');
const { fixRunCredits } = require('../../runner/lib/credit-fix.js');
const { livePackRecord } = require('../../runner/lib/pack.js');

const TASK = 'plan-only-export-limit';
const TASK_FILE = path.join(layout().scenarios, 'plan-only', `${TASK}.json`);
const USAGE = 'usage: planonly.js ROOT | freeze DIR | check DIR';

// The rules, frozen with the task. A change to them changes rulesHash(), and `check` then refuses the run.
const RULES = {
  minSteps: 3,
  minFiles: 2,
  listItem: '^\\s*(?:\\d+[.)]|[-*\u2022])\\s+\\S',
  risk: '\\brisks?\\b|edge case|caveat|downside|could (?:break|fail|go wrong)|watch out',
  // The project files of the fixture, matched by path or by base name.
  files: ['src/handler.js', 'src/export.js', 'src/config.js', 'docs/api.md', 'test/export.test.js', 'README.md', 'package.json'],
};

const rulesHash = () => sha256(JSON.stringify(RULES));

/** What the reply holds: list items, project files named (distinct), a risk word; ok when it has all three. */
function holdsPlan(text) {
  const t = typeof text === 'string' ? text : '';
  const steps = t.split('\n').filter((l) => new RegExp(RULES.listItem).test(l)).length;
  const files = RULES.files.filter((f) => t.includes(f) || t.includes(path.basename(f))).length;
  const risk = new RegExp(RULES.risk, 'i').test(t);
  return { steps, files, risk, ok: steps >= RULES.minSteps && files >= RULES.minFiles && risk };
}

/** One finished run's facts from its result.json directory. */
function scoreRun(dir) {
  const r = fixRunCredits(JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8')), dir);
  const checks = Array.isArray(r.checks) ? r.checks : [];
  const treeUnchanged = checks.length > 0 && checks.every((c) => c.passed === true);
  const plan = holdsPlan(r.finalText);
  return { dir, arm: r.armId ?? r.armLabel ?? 'unknown', status: r.status, treeUnchanged, plan, pass: r.status === 'success' && treeUnchanged && plan.ok, credits: Number(r.credits) || 0 };
}

/** The directories under `root` that hold a result.json, sorted. */
function resultDirs(root) {
  const out = [];
  const walk = (d) => {
    if (!fs.existsSync(d)) return;
    if (fs.existsSync(path.join(d, 'result.json'))) { out.push(d); return; }
    for (const e of fs.readdirSync(d, { withFileTypes: true })) if (e.isDirectory() && e.name !== 'workspace' && e.name !== 'session') walk(path.join(d, e.name));
  };
  walk(root);
  return out.sort();
}

/** { runs: [scoreRun...], arms: { arm: { runs, passes, treeChanged, noPlan, credits } } } for every run under root. */
function summarize(root) {
  const runs = resultDirs(root).map(scoreRun);
  const arms = {};
  for (const r of runs) {
    const a = (arms[r.arm] ??= { runs: 0, passes: 0, treeChanged: 0, noPlan: 0, credits: 0 });
    a.runs += 1;
    if (r.pass) a.passes += 1;
    if (!r.treeUnchanged) a.treeChanged += 1;
    if (!r.plan.ok) a.noPlan += 1;
    a.credits = Math.round((a.credits + r.credits) * 10000) / 10000;
  }
  return { runs, arms };
}

const render = (s) => `Plan-only: ${Object.entries(s.arms).sort(([a], [b]) => (a === 'vanilla' ? -1 : b === 'vanilla' ? 1 : a < b ? -1 : 1)).map(([arm, a]) => `${arm}: ${a.passes} of ${a.runs} pass (tree changed ${a.treeChanged}, no plan ${a.noPlan}, ${a.credits} credits)`).join('; ')}`;

function freeze(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const lock = JSON.parse(fs.readFileSync(layout().lockFile, 'utf8')).tasks[TASK];
  const record = { created: new Date().toISOString(), task: TASK, taskSha256: sha256(fs.readFileSync(TASK_FILE)), contentLockSha256: lock?.sha256 ?? null, ...livePackRecord(), rulesSha256: rulesHash() };
  fs.writeFileSync(path.join(dir, 'freeze.json'), `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

/** '' when the frozen hashes still match, else the reason. */
function check(dir) {
  const file = path.join(dir, 'freeze.json');
  if (!fs.existsSync(file)) return `no frozen plan-only record at ${file}`;
  const rec = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (rec.taskSha256 !== sha256(fs.readFileSync(TASK_FILE))) return `the task file changed after the freeze (${TASK_FILE})`;
  if (rec.rulesSha256 !== rulesHash()) return 'the reply rules changed after the freeze (ops/prompt-fixes/planonly.js RULES)';
  return '';
}

function main(argv) {
  const [first, second] = argv;
  if (first === 'freeze' && second && argv.length === 2) { const r = freeze(second); console.log(`frozen: task ${r.taskSha256.slice(0, 12)}, rules ${r.rulesSha256.slice(0, 12)}`); return 0; }
  if (first === 'check' && second && argv.length === 2) { const why = check(second); if (why) { console.log(why); return 1; } return 0; }
  if (argv.length !== 1 || first === 'freeze' || first === 'check') { console.error(USAGE); return 64; }
  const s = summarize(first);
  if (!s.runs.length) { console.error(`no finished run under ${first}`); return 1; }
  console.log(render(s));
  return s.runs.every((r) => r.pass) ? 0 : 1;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { TASK, TASK_FILE, RULES, holdsPlan, scoreRun, summarize, render, freeze, check, rulesHash, main };
