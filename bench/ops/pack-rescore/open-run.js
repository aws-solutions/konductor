// SPDX-License-Identifier: Apache-2.0
'use strict';

// One finished, judged run read for the free re-score and the rating sheet: its stored quality-pack records and the newer
// pack's plan for it (bundle, applicability), exactly as a pack pass would build them. Reads the run, never writes it.

const fs = require('node:fs');
const path = require('node:path');
const { loadRun } = require('../../report/load.js');
const { loadTasks } = require('../../runner/lib/tasks.js');
const { planPack, readQuality } = require('../../judge/packrun.js');
const { loadRedactions } = require('../../judge/redact.js');
const { DEFAULTS } = require('../../judge/config.js');

const BENCH = path.resolve(__dirname, '..', '..');

/** The task directories a blind v4 run resolves its task from: the scenario pack, plus `extra` (the CardDemo copy). */
function taskDirs(extra = []) {
  const suite = JSON.parse(fs.readFileSync(path.join(BENCH, 'packs', 'konductor', 'suites', 'pack.json'), 'utf8'));
  return [...suite.extraTasks.map((d) => path.join(BENCH, d)), ...extra.filter((d) => fs.existsSync(d))];
}

let tasksCache = null;

/**
 * `{ run, quality, plan }` of the run in `dir`: `quality` is its judgments-quality.json, `plan` the single planPack entry
 * of the newer pack `thePack`, built with the limits the stored pass used.
 */
function openRun(dir, thePack, { extraDirs = [] } = {}) {
  const run = loadRun(dir);
  const quality = readQuality(run.dir);
  if (!quality) throw new Error(`${dir}: no judgments-quality.json`);
  tasksCache ??= loadTasks(BENCH, { extraDirs: taskDirs(extraDirs) });
  const limits = quality.limits ?? DEFAULTS.limits;
  const { plan, notJudged } = planPack({ run, tasks: tasksCache, benchDir: BENCH, limits, redactions: loadRedactions(), thePack, judges: quality.judges });
  if (plan.length !== 1) throw new Error(`${dir}: ${plan.length} planned runs (${notJudged.map((n) => n.reason).join('; ') || 'none'}), want 1`);
  return { run, quality, plan: plan[0] };
}

module.exports = { openRun, taskDirs, BENCH };
