#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// Free: records the results of a debt-paid recheck job in each task's review.recheck. No model call.
//   node apply-recheck.js REPO JOBS JOB RESULTS_DIR [--write] [--date YYYY-MM-DD]
//   node apply-recheck.js families REPO JOBS JOB   the reviewer's family against each task's author and editor family (exit 1 on a clash)
// Reads the job's recheck calls from JOBS (lines `JOB NAME recheck MODEL FROM ID...`) and RESULTS_DIR/NAME.json
// ({tasks: {id: {items: [{check, verdict, note}]}}}). Default is a plan: it prints what --write would do and changes nothing.
// A task whose four items all pass gets review.recheck = {family, model, date, items, version}, also kept in review.rechecks[family] (version = the task's current
// version, which is what `scenarios ready` asks for). A task with any fail item is NOT recorded and NOT ruled on: its fails go
// into the scenario's HAND-EDITS.md under "Recheck fails for Fable" and wait for a ruling. A result with a missing task, a
// wrong item set or a Claude model is refused, task by task. Only review.recheck of the task file and HAND-EDITS.md change, so the
// content lock hash stays as it was (review is bookkeeping).

const fs = require('node:fs');
const path = require('node:path');
const { inCheckout } = require('../../../runner/lib/paths.js');

const CHECKS = ['no-method-or-decoy', 'fixture-lists-no-answer', 'key-matches-fixture', 'solvable-from-fixture'];

/** The recheck calls of `job` in the jobs file: [{ name, model, ids }]. */
function callsOf(jobsFile, job) {
  return fs.readFileSync(jobsFile, 'utf8').split('\n').map((l) => l.trim().split(/\s+/))
    .filter((p) => p[0] === job && p[2] === 'recheck').map((p) => ({ name: p[1], model: p[3], ids: p.slice(5) }));
}

/** Why `items` is not a complete four-check result, or ''. */
function itemsProblem(items) {
  if (!Array.isArray(items) || items.length !== CHECKS.length) return `needs ${CHECKS.length} items`;
  for (const c of CHECKS) if (items.filter((i) => i.check === c).length !== 1) return `check ${c} is missing or repeated`;
  if (items.some((i) => i.verdict !== 'pass' && i.verdict !== 'fail')) return 'a verdict is not pass or fail';
  return '';
}

/** Free family check: [{ id, call, author, editor, reviewer, ok }]; ok is false when the reviewer is Claude or shares the author's or the editor's family. */
function families(repo, jobsFile, job) {
  const FAMILY = require(path.join(repo, 'bench/scenarios/lib/stage.js')).FAMILY;
  const norm = (f) => (f === 'gpt' ? 'openai' : f);
  // Complex tasks (cx-) are not scenario files and carry no authorship here; they are left out.
  return callsOf(jobsFile, job).flatMap((call) => call.ids.filter((id) => !id.startsWith('cx-')).map((id) => {
    const task = JSON.parse(fs.readFileSync(inCheckout(repo, 'scenarios', id.split('-')[0], `${id}.json`), 'utf8'));
    const author = norm(task.authorship?.family) ?? '-';
    const editor = norm(task.handEdited?.family) ?? '-';
    const reviewer = FAMILY[call.model] ?? 'unknown';
    return { id, call: call.name, author, editor, reviewer, ok: reviewer !== 'unknown' && reviewer !== 'claude' && reviewer !== author && reviewer !== editor };
  }));
}

function apply(repo, jobsFile, job, resultsDir, { write = false, date = new Date().toISOString().slice(0, 10) } = {}) {
  const FAMILY = require(path.join(repo, 'bench/scenarios/lib/stage.js')).FAMILY;
  const out = [];
  for (const call of callsOf(jobsFile, job)) {
    const file = path.join(resultsDir, `${call.name}.json`);
    const family = FAMILY[call.model];
    if (/claude|anthropic/i.test(call.model) || !family) { for (const id of call.ids) out.push({ id, call: call.name, status: 'refused', why: `model ${call.model} is Claude or has no known family` }); continue; }
    const got = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).tasks || {} : null;
    for (const id of call.ids) {
      const row = { id, call: call.name, model: call.model };
      const items = got?.[id]?.items;
      const bad = got === null ? `no result ${path.basename(file)}` : !items ? 'the result has no entry for this task' : itemsProblem(items);
      if (bad) { out.push({ ...row, status: 'refused', why: bad }); continue; }
      const taskFile = inCheckout(repo, 'scenarios', id.split('-')[0], `${id}.json`);
      const task = JSON.parse(fs.readFileSync(taskFile, 'utf8'));
      const fails = items.filter((i) => i.verdict === 'fail');
      if (fails.length) {
        out.push({ ...row, status: 'fail', version: task.version, fails: fails.map((f) => ({ check: f.check, note: f.note })) });
        continue;
      }
      out.push({ ...row, status: 'pass', version: task.version });
      if (write) {
        // review.recheck keeps the shape its readers use (the last recheck); review.rechecks keeps every family's, so a
        // second family's recheck of the same task (D-378) does not drop the first.
        const entry = { family, model: call.model, date, items: items.map(({ check, verdict, note }) => ({ check, verdict, note })), version: task.version };
        task.review = { ...(task.review || {}), recheck: entry, rechecks: { ...(task.review?.rechecks || {}), [family]: entry } };
        fs.writeFileSync(taskFile, `${JSON.stringify(task, null, 2)}\n`);
      }
    }
  }
  const failed = out.filter((r) => r.status === 'fail');
  if (write && failed.length) {
    for (const batch of [...new Set(failed.map((r) => r.id.split('-')[0]))]) {
      const lines = failed.filter((r) => r.id.startsWith(`${batch}-`)).flatMap((r) => r.fails.map((f) => `- \`${r.id}\` v${r.version} (${r.model}, call ${r.call}): ${f.check}: ${f.note}`));
      fs.appendFileSync(inCheckout(repo, 'scenarios', batch, 'HAND-EDITS.md'), `\n## Recheck fails for Fable (${job}, ${date}): not ruled, not recorded in review.recheck\n\n${lines.join('\n')}\n`);
    }
  }
  return out;
}

function main(argv) {
  if (argv[0] === 'families') {
    const rows = families(path.resolve(argv[1]), argv[2], argv[3]);
    for (const r of rows) console.log(`${r.id} ${r.call}: author ${r.author}, editor ${r.editor}, reviewer ${r.reviewer}: ${r.ok ? 'ok' : 'CLASH'}`);
    return rows.every((r) => r.ok) ? 0 : 1;
  }
  const [repo, jobs, job, results, ...flags] = argv;
  if (!repo || !jobs || !job || !results) { console.error('usage: apply-recheck.js REPO JOBS JOB RESULTS_DIR [--write] [--date YYYY-MM-DD] | families REPO JOBS JOB'); return 64; }
  const write = flags.includes('--write');
  const di = flags.indexOf('--date');
  const rows = apply(path.resolve(repo), jobs, job, results, { write, ...(di >= 0 ? { date: flags[di + 1] } : {}) });
  for (const r of rows) console.log(`${r.id} v${r.version ?? '?'} ${r.call} ${r.model ?? ''}: ${r.status}${r.why ? ` (${r.why})` : ''}${r.fails ? ` (${r.fails.map((f) => f.check).join(', ')}: for Fable)` : ''}`);
  const n = (s) => rows.filter((r) => r.status === s).length;
  console.log(`${write ? 'written' : 'plan only, nothing written'}: ${n('pass')} pass${write ? ' recorded' : ''}, ${n('fail')} fail for Fable, ${n('refused')} refused`);
  return rows.some((r) => r.status === 'refused') ? 1 : 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { apply, families, callsOf, itemsProblem, CHECKS };
