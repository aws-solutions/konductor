// SPDX-License-Identifier: Apache-2.0
'use strict';

// A run folder for a judge pass over scenario references (D-141): each task's reference solution laid over its fixture as
// arm `reference`, so `bench judge` scores it against the task's expert key like any agent's answer. Free: it reads the
// scenario tree and writes files, no model call. The result.json is a stand-in (status success, no checks, no cost): only
// the judge reads this folder, never a report.

const fs = require('node:fs');
const path = require('node:path');
const { DEFAULT_RUNTIME } = require('../runner/lib/harness/runtime.js');

const ARM = 'reference';
const FINAL_TEXT = 'The reference solution is in the workspace.';

/** The tier folder of a task id: t9-x is under scenarios/t9. */
const tierOf = (id) => id.split('-')[0];

/** Copies the folder `from` into `to` (created), files over files. */
function copyTree(from, to) {
  fs.cpSync(from, to, { recursive: true });
}

/** The stand-in result.json of one reference run. */
const standInResult = (taskId) => ({
  armId: ARM, armLabel: ARM, ref: null, commitSha: null, harness: DEFAULT_RUNTIME, model: 'claude-sonnet-5.5', effort: 'high', taskId, replicate: 1,
  status: 'success', exitCode: 0, runFinishedStatus: 'success', wallClockMs: 1000, turnDurationMs: 900, credits: 0,
  modelCalls: { meteringEntries: 0, totalRequestCount: 0 }, toolCalls: 0, subagentCalls: 0, contextUsagePercentage: 0, transcriptBytes: 0,
  estTokens: { value: 0, isEstimate: true }, checks: [], kiroCliVersion: 'kiro-cli 3.7.0', modelListSnapshotPath: null, isolation: 'unshare', comparable: true,
});

/**
 * Writes the folder `out` (it must not exist) with one run of arm `reference` per task and a run-config.json, and returns
 * `{out, tasks}`. Throws, naming the task, when a task is unknown or has no `solutions/<id>` folder.
 */
function buildReferenceRuns({ scenariosDir, tasks, out }) {
  if (!tasks?.length) throw new Error('no task named');
  if (fs.existsSync(out)) throw new Error(`${out} already exists`);
  const plan = tasks.map((id) => {
    const tier = path.join(scenariosDir, tierOf(id));
    const file = path.join(tier, `${id}.json`);
    if (!fs.existsSync(file)) throw new Error(`${id}: no scenario task ${file}`);
    const task = JSON.parse(fs.readFileSync(file, 'utf8'));
    const solution = path.join(tier, 'solutions', id);
    if (!fs.existsSync(solution)) throw new Error(`${id}: no solutions/${id} in ${tier}`);
    return { id, task, solution, fixture: path.join(tier, 'fixtures', task.fixture ?? id) };
  });
  for (const { id, task, solution, fixture } of plan) {
    const dir = path.join(out, ARM, id, '1');
    fs.mkdirSync(path.join(dir, 'workspace'), { recursive: true });
    if (fs.existsSync(fixture)) copyTree(fixture, path.join(dir, 'workspace'));
    copyTree(solution, path.join(dir, 'workspace'));
    fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(standInResult(id)));
    fs.writeFileSync(path.join(dir, 'command.txt'), `${task.prompt ?? ''}\n`);
    fs.writeFileSync(path.join(dir, 'stream.jsonl'), `${JSON.stringify({ type: 'runFinished', data: { sessionId: 'reference', status: 'success', stopReason: 'end_turn', finalText: FINAL_TEXT } })}\n`);
  }
  fs.writeFileSync(path.join(out, 'run-config.json'), JSON.stringify({ suite: 'reference', model: 'claude-sonnet-5.5', effort: 'high', taskIds: plan.map((p) => p.id) }));
  return { out, tasks: plan.map((p) => p.id) };
}

module.exports = { ARM, buildReferenceRuns };
