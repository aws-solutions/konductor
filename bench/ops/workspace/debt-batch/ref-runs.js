#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// The free half of run-debt-p1.sh: judgeable run folders made from a task's own reference, no agent and no model call.
//   node ref-runs.js refs OUT [TASK...]   one run per task (default the D-141 list): arm `reference`, the task's fixture plus
//                                         its reference solution as the workspace, a one-line final text, credits 0
//   node ref-runs.js readprobe OUT        the D-277 read probe: one reference run with a second changed file of 2,400 lines
// The layout is the bench's (OUT/<arm>/<task>/<rep>/result.json), so `bench judge --run OUT` judges it as it judges a real
// run. This is how the T3 references were judged against their reconciled keys on 2026-11-20 (D-141, part done).

const fs = require('node:fs');
const path = require('node:path');

const BENCH = path.resolve(__dirname, '..', '..', '..');
// The key-reconciled tasks of 2026-11-20 (mate workspace reports/key-improve/task-set.txt) less the three T3 ones judged then.
const D141_TASKS = ['t2-arch-dr-event-store', 't7-release-gate', 't7-scope-cut', 't8-pm-cache-stampede', 't8-runbook-db-failover',
  't10-arch-outbox', 't10-tpm-ring-rollout', 't12-sop-route-choice', 't12-spec-rate-limits'];
const READ_TASK = 't12-spec-rate-limits';
const BIG_FILE = 'docs/rate-limit-appendix.md';
const BIG_LINES = 2400;
const FINAL = 'I wrote the deliverable the task asks for; see the changed files.';

/** The task file, its fixture folder and its reference solution folder (bench/scenarios/<batch>/...). */
function taskPaths(id) {
  const dir = path.join(BENCH, 'packs', 'konductor', 'scenarios', id.split('-')[0]);
  const task = JSON.parse(fs.readFileSync(path.join(dir, `${id}.json`), 'utf8'));
  const fixture = path.join(dir, 'fixtures', task.fixture ?? id);
  const solution = path.join(dir, 'solutions', id);
  for (const p of [fixture, solution]) if (!fs.existsSync(p)) throw new Error(`${id}: ${p} is missing`);
  return { fixture, solution };
}

/** The fields a judge and the report read, for a run no agent made. */
const resultOf = (taskId) => ({
  schemaVersion: 1, armId: 'reference', armLabel: 'reference (task solution, no agent)', harness: 'kiro-cli', installHarness: 'none',
  model: 'claude-sonnet-5.5', effort: 'high', taskId, replicate: 1, status: 'success', exitCode: 0, stopReason: 'end_turn',
  credits: 0, creditsCharged: 0, finalText: FINAL, flags: [], infraError: null, checks: [], hiddenTests: null, toolCalls: 0, workToolCalls: 0,
});

function writeRun(out, id, extra = null) {
  const { fixture, solution } = taskPaths(id);
  const d = path.join(out, 'reference', id, '1');
  fs.mkdirSync(path.join(d, 'workspace'), { recursive: true });
  fs.cpSync(fixture, path.join(d, 'workspace'), { recursive: true });
  fs.cpSync(solution, path.join(d, 'workspace'), { recursive: true });
  if (extra) extra(path.join(d, 'workspace'));
  fs.writeFileSync(path.join(d, 'result.json'), `${JSON.stringify(resultOf(id), null, 2)}\n`);
  fs.writeFileSync(path.join(d, 'command.txt'), 'reference solution copied by bench/ops/workspace/debt-batch/ref-runs.js; no agent ran\n');
  fs.writeFileSync(path.join(d, 'stream.jsonl'), `${JSON.stringify({ type: 'runFinished', data: { sessionId: 'reference', status: 'success', stopReason: 'end_turn', finalText: FINAL } })}\n`);
}

function fresh(out) {
  if (fs.existsSync(out)) throw new Error(`${out} exists: a run folder is built once (remove it by hand to build again)`);
  fs.mkdirSync(out, { recursive: true });
}

function buildRefs(out, ids = D141_TASKS) {
  fresh(out);
  for (const id of ids) writeRun(out, id);
  return ids.length;
}

function buildReadProbe(out) {
  fresh(out);
  writeRun(out, READ_TASK, (ws) => {
    fs.mkdirSync(path.join(ws, path.dirname(BIG_FILE)), { recursive: true });
    const lines = Array.from({ length: BIG_LINES }, (_, i) => `Line ${i + 1}: rate limit appendix row ${i + 1}, tier ${(i % 4) + 1}, burst ${(i % 7) + 2}.`);
    fs.writeFileSync(path.join(ws, BIG_FILE), `${lines.join('\n')}\n`);
  });
  return 1;
}

function main([cmd, out, ...ids]) {
  if (cmd === 'refs') console.log(`reference runs: ${buildRefs(out, ids.length ? ids : D141_TASKS)} under ${out}`);
  else if (cmd === 'readprobe') console.log(`read probe: ${buildReadProbe(out)} run under ${out} (${BIG_FILE}, ${BIG_LINES} lines)`);
  else if (cmd === 'tasks') console.log(D141_TASKS.join(' '));
  else { console.error('usage: ref-runs.js refs OUT [TASK...] | readprobe OUT | tasks'); return 2; }
  return 0;
}

if (require.main === module) {
  try { process.exit(main(process.argv.slice(2))); } catch (e) { console.error(`ref-runs.js: ${e.message}`); process.exit(1); }
}

module.exports = { D141_TASKS, READ_TASK, BIG_FILE, buildRefs, buildReadProbe };
