// SPDX-License-Identifier: Apache-2.0
'use strict';

// Reads a folder of Harbor jobs (<jobs>/<job>/<trial>/result.json, with the agent's ATIF trajectory and the verifier's reward
// beside it) into run records, one per trial. Only the named fields are read. A trial's config and URIs hold host paths and
// settings, so they are never copied. shortcut: the arm is the job name without its task prefix (fix-git-vanilla is arm
// vanilla); a job named another way keeps its whole name as the arm.

const fs = require('node:fs');
const path = require('node:path');
const { readJson, exists, isDir, int, num, trajectoryTurns } = require('./read.js');
const rec = require('./record.js');

/** The reward of a trial: the verifier's number, from the trial result or its reward file. Null when there is none. */
function rewardOf(trial, dir) {
  const fromResult = trial.verifier_result && trial.verifier_result.rewards && num(trial.verifier_result.rewards.reward);
  if (fromResult !== null && fromResult !== undefined) return fromResult;
  try { return num(Number(fs.readFileSync(path.join(dir, 'verifier', 'reward.txt'), 'utf8').trim())); } catch { return null; }
}

/** Wall time of a trial in milliseconds, from its start and end stamps. */
function wallMs(t) {
  const ms = Date.parse(t.finished_at) - Date.parse(t.started_at);
  return Number.isFinite(ms) && ms >= 0 ? Math.round(ms) : null;
}

/** Model requests and tool calls of a trial, from its ATIF trajectory. Nulls when there is none. */
function trajectoryFacts(file) {
  const t = readJson(file);
  if (!t || !Array.isArray(t.steps)) return { modelCalls: null, toolCalls: null };
  const extra = (t.final_metrics && t.final_metrics.extra) || {};
  return { modelCalls: int(extra.llm_request_count), toolCalls: t.steps.reduce((n, s) => n + ((s.tool_calls || []).length), 0) };
}

function recordOf(trial, job, ctx) {
  const base = `${job}/${trial.trial_name}`;
  const dir = path.join(ctx.root, base);
  const reward = rewardOf(trial, dir);
  const credits = num(trial.agent_result && trial.agent_result.metadata && trial.agent_result.metadata.kiro_credits);
  const usd = num(trial.agent_result && trial.agent_result.cost_usd);
  const traj = exists(path.join(dir, 'agent', 'trajectory.json')) ? `${base}/agent/trajectory.json` : null;
  const facts = traj ? trajectoryFacts(path.join(ctx.root, traj)) : { modelCalls: null, toolCalls: null };
  const task = String(trial.task_name);
  const shortName = task.split('/').pop(); // a dataset task is named org/task; the job is named task-arm
  return rec.newRecord({
    id: `${ctx.study}:${base}`, study: ctx.study, source: 'harbor', task: { id: task, group: trial.source ?? null },
    arm: job.startsWith(`${shortName}-`) ? job.slice(shortName.length + 1) : job,
    status: trial.exception_info ? 'failed' : reward === null ? 'unknown' : 'ok', model: (trial.agent_info && trial.agent_info.model_info && trial.agent_info.model_info.name) || null,
    time_ms: wallMs(trial), turns: traj ? trajectoryTurns(path.join(ctx.root, traj)) : null, model_calls: facts.modelCalls, cost: { credits: rec.round(credits), usd: rec.round(usd), usd_source: usd === null ? 'not-recorded' : 'reported' },
    tools: { calls: traj ? facts.toolCalls : null, errors: null }, outcome: { pass: reward === null ? null : reward >= 1, score: reward, label: null, checks_passed: null, checks_total: null },
    files: { result: `${base}/result.json`, ...(traj ? { trajectory: traj } : {}), ...(exists(path.join(dir, 'verifier', 'reward.txt')) ? { verifier: `${base}/verifier/reward.txt` } : {}) },
    notes: trial.exception_info ? [`trial error: ${rec.scrubText(JSON.stringify(trial.exception_info), 300)}`] : [],
  });
}

/** The run records of a Harbor jobs folder. `info` has no study-level facts (a Harbor job keeps none we use). */
function readHarborJobs(root, { study }) {
  const records = [];
  for (const job of fs.readdirSync(root).sort().filter((n) => isDir(path.join(root, n)))) {
    for (const name of fs.readdirSync(path.join(root, job)).sort().filter((n) => isDir(path.join(root, job, n)))) {
      const trial = readJson(path.join(root, job, name, 'result.json'));
      if (trial && trial.trial_name && trial.task_name) records.push(recordOf(trial, job, { root, study }));
    }
  }
  return { records: records.sort(rec.byId), info: { controls: null, trusted: null, labels_published: null, spend: null, panel: [] } };
}

module.exports = { readHarborJobs };
