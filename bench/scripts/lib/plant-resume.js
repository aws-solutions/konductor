// SPDX-License-Identifier: Apache-2.0
'use strict';

// plant-wave.sh WAVE --resume (D-389): what a resumed wave runs, read from the wave's own run-config.json so no
// argument is retyped, and the credit guard the resume gets (the approved wave cap minus what the wave's ledger spent).

const fs = require('node:fs');
const path = require('node:path');
const { studyCredits } = require('./ledger.js');

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

/**
 * The cells of a planned run that `bench.js run --resume` runs again: no result.json, or one whose status is
 * budget_skipped (as orchestrate.js resumePlan, without --resume-errors).
 * @param {string} out the wave's --out dir
 * @param {string[]} arms arm ids
 * @param {string[]} tasks task ids
 * @param {number} replicates replicates per (task, arm)
 * @returns {number} cells left
 */
function cellsLeft(out, arms, tasks, replicates) {
  let left = 0;
  for (const arm of arms) {
    for (const task of tasks) {
      for (let r = 1; r <= replicates; r++) {
        const res = readJson(path.join(out, arm, task, String(r), 'result.json'));
        if (!res || res.status === 'budget_skipped') left++;
      }
    }
  }
  return left;
}

/**
 * Checks the earlier run against the wave and works out the resume.
 * @param {object} o
 * @param {string} o.out the wave's --out dir (holds run-config.json and credit-ledger.jsonl)
 * @param {string[]} o.arms the wave's arm ids
 * @param {string} o.tasksDir the release tasks dir the wave passes as --extra-tasks
 * @param {string} o.isolation the wave's isolation mode
 * @param {number} o.runLimit the wave's --run-credit-limit
 * @param {string[]} o.prefixes the wave's task-id prefixes; every recorded task must start with one
 * @param {number} o.cap the approved wave cap in credits
 * @param {string|null} [o.sha] the signed release manifest SHA-256; null skips that check (--plan, before a cut)
 * @returns {{ok:true, tasks:string[], replicates:number, spent:number, guard:number, left:number, planned:number}|{ok:false, reason:string}}
 */
function resumeWave({ out, arms, tasksDir, isolation, runLimit, prefixes, cap, sha = null }) {
  const cfg = readJson(path.join(out, 'run-config.json'));
  if (!cfg) return { ok: false, reason: `${out}/run-config.json is missing or unreadable: there is no earlier run of this wave to resume` };
  const tasks = Array.isArray(cfg.taskIds) ? cfg.taskIds : [];
  const replicates = Number(cfg.replicates);
  const diffs = [];
  if (String(cfg.armIds) !== String(arms)) diffs.push(`arms ${cfg.armIds} (the wave runs ${arms})`);
  if (!tasks.length) diffs.push('no task ids');
  const foreign = tasks.filter((t) => !prefixes.some((p) => t.startsWith(p)));
  if (foreign.length) diffs.push(`tasks outside this wave: ${foreign.join(',')}`);
  if (String((cfg.extraTasks ?? [])[0]) !== tasksDir) diffs.push(`release tasks ${(cfg.extraTasks ?? [])[0]} (the wave uses ${tasksDir})`);
  if (cfg.isolation?.mode !== isolation) diffs.push(`isolation ${cfg.isolation?.mode} (the wave uses ${isolation})`);
  if (Number(cfg.runCreditLimit) !== runLimit) diffs.push(`run credit limit ${cfg.runCreditLimit} (the wave uses ${runLimit})`);
  if (!(replicates >= 1)) diffs.push(`replicates ${cfg.replicates}`);
  if (sha && cfg.plant?.manifestSha256 !== sha) diffs.push(`release sha256 ${cfg.plant?.manifestSha256} (the signed release is ${sha})`);
  if (diffs.length) return { ok: false, reason: `the earlier run in ${out} does not match wave: ${diffs.join('; ')}` };
  const spent = studyCredits([out]).credits;
  return { ok: true, tasks, replicates, spent, guard: cap - spent, left: cellsLeft(out, arms, tasks, replicates), planned: arms.length * tasks.length * replicates };
}

module.exports = { resumeWave, cellsLeft };
