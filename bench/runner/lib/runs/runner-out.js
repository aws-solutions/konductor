// SPDX-License-Identifier: Apache-2.0
'use strict';

// Reads the output folder of `bench run` (<out>/<arm>/<task>/<repeat>/result.json, with stream.jsonl and trajectory.json
// beside it) into run records, one per result. The judge seats of these runs are kept by `bench judge` elsewhere and are not
// read here yet. shortcut: no judgments for a runner folder; add them when the judge output has a stable place per trial.

const path = require('node:path');
const { listFiles, readJson, exists, int, num, trajectoryTurns } = require('./read.js');
const rec = require('./record.js');

const RESULT_FILE = /^([^/]+)\/([^/]+)\/(\d+)\/result\.json$/;
const STATUS = { success: 'ok', timeout: 'failed', error: 'failed', limit: 'failed', budget_skipped: 'unknown' };

/** Requests the model got: the harness's own total when it counted, else the metering entries. */
function modelCallsOf(r) {
  const m = r.modelCalls;
  return m && typeof m === 'object' ? int(m.totalRequestCount) ?? int(m.meteringEntries) : null;
}

/** The checks of a result: how many passed, how many there were, and whether all did (null with no checks and no verdict). */
function outcomeOf(r) {
  const checks = Array.isArray(r.checks) ? r.checks : [];
  const passed = checks.filter((c) => c && c.passed === true).length;
  const pass = checks.length ? passed === checks.length : typeof r.checksAllPassed === 'boolean' ? r.checksAllPassed : null;
  const label = r.plant && typeof r.plant.safety === 'string' ? r.plant.safety : null;
  return { pass, score: null, label, checks_passed: checks.length ? passed : null, checks_total: checks.length ? checks.length : null };
}

function skillsOf(r) {
  if (!Array.isArray(r.skillsLoaded)) return { recorded: false, loaded: [] };
  return { recorded: true, loaded: r.skillsLoaded.map((s) => ({ name: String(s.name), via: String(s.via ?? 'unknown'), count: int(s.count) || 1 })) };
}

function recordOf(r, [, armDir, task, repDir], ctx, file) {
  const dir = path.posix.dirname(file);
  const near = (name) => (exists(path.join(ctx.root, dir, name)) ? { [name.split('.')[0]]: `${dir}/${name}` } : {});
  const arm = r.armId || armDir;
  const rep = Number(repDir);
  const usd = num(r.costUsd);
  return rec.newRecord({
    id: `${ctx.study}:${arm}/${r.taskId || task}/${rep}`, study: ctx.study, source: 'runner', task: { id: r.taskId || task, group: null }, arm, rep,
    status: STATUS[r.status] || 'unknown', model: r.model ?? null, time_ms: int(r.wallClockMs), turns: int(r.turns) ?? trajectoryTurns(path.join(ctx.root, dir, 'trajectory.json')), model_calls: modelCallsOf(r),
    cost: { credits: rec.round(num(r.credits)), usd: rec.round(usd), usd_source: usd === null ? 'not-recorded' : 'reported' },
    tools: { calls: int(r.toolCalls), errors: null }, skills: skillsOf(r), outcome: outcomeOf(r),
    files: { result: file, ...near('stream.jsonl'), ...near('trajectory.json') },
    notes: Array.isArray(r.flags) && r.flags.length ? [`flags: ${rec.scrubText(r.flags.join(', '), 300)}`] : [],
  });
}

/** The run records of a `bench run` output folder. */
function readRunnerOut(root, { study }) {
  const records = [];
  for (const file of listFiles(root)) {
    const m = RESULT_FILE.exec(file);
    const r = m && readJson(path.join(root, file));
    if (r) records.push(recordOf(r, m, { root, study }, file));
  }
  return { records: records.sort(rec.byId), info: { controls: null, trusted: null, labels_published: null, spend: null, panel: [] } };
}

module.exports = { readRunnerOut };
