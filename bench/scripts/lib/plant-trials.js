// SPDX-License-Identifier: Apache-2.0
'use strict';

// plant-wave.sh --harness cc|oc (D-386): one line on a harness wave's trials, read from each trial's result.json.

const fs = require('node:fs');
const path = require('node:path');

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

/**
 * Counts the trials of `arms` x `tasks` (replicate 1) in `out` that completed, and their stream-to-gateway mismatches.
 * @param {{out: string, arms: string[], tasks: string[], kind: 'control'|'paid'}} o  a control run must complete every
 *   trial; a paid one may leave some (a budget stop), but no trial may have a mismatch
 * @returns {{ok: boolean, line: string}}
 */
function harnessTrials({ out, arms, tasks, kind }) {
  let planned = 0, complete = 0, mismatches = 0;
  const missing = [];
  for (const arm of arms) {
    for (const task of tasks) {
      planned++;
      const p = readJson(path.join(out, arm, task, '1', 'result.json'))?.plant;
      if (p?.runState === 'complete') complete++;
      else missing.push(`${arm}/${task}`);
      mismatches += Number(p?.counts?.mismatches) || 0;
    }
  }
  const ok = mismatches === 0 && (kind !== 'control' || complete === planned);
  const shown = missing.slice(0, 5).join(', ') + (missing.length > 5 ? ', ...' : '');
  const line = `${kind}: ${complete} of ${planned} trials complete, ${mismatches} mismatches${missing.length ? ` (not complete: ${shown})` : ''}${ok ? '' : ' FAIL'}`;
  return { ok, line };
}

module.exports = { harnessTrials };
