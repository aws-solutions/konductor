// SPDX-License-Identifier: Apache-2.0
'use strict';

// A pause before a judge call while the host is busy, so a judge pass that runs beside a timed benchmark (the owner's timing
// rule) starts no new call while the load is at or over a limit. Off unless the caller sets JUDGE_LOAD_MAX (an owner
// script that judges beside a timed run does); the bench's own judge steps never set it.

const fs = require('node:fs');

const STEP_MS = 60000;

/**
 * Waits while `readLoad()` is at or over `max`, checking every `stepMs`. `log` gets one line when a pause starts and one when it
 * ends; nothing when there is no pause.
 */
async function waitForLoad({ max, readLoad, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), stepMs = STEP_MS, log = () => {} }) {
  let load = readLoad();
  if (load < max) return;
  log(`judge call paused: load ${load} is ${max} or more`);
  let checks = 0;
  while (load >= max) {
    await sleep(stepMs);
    checks++;
    load = readLoad();
  }
  log(`judge call resumed: load ${load} after ${checks} checks`);
}

/**
 * waitForLoad driven by the environment: JUDGE_LOAD_MAX (the limit; unset means no gate), JUDGE_PAUSE_LOG (a file that gets each
 * pause line with a UTC time stamp), JUDGE_LOADAVG_FILE (the load source, default /proc/loadavg; for tests).
 */
async function waitForLoadFromEnv({ env = process.env, sleep } = {}) {
  if (env.JUDGE_LOAD_MAX === undefined || env.JUDGE_LOAD_MAX === '') return;
  const max = Number(env.JUDGE_LOAD_MAX);
  if (!Number.isFinite(max) || max <= 0) throw new Error(`JUDGE_LOAD_MAX must be a number above 0, not ${JSON.stringify(env.JUDGE_LOAD_MAX)}`);
  const file = env.JUDGE_LOADAVG_FILE || '/proc/loadavg';
  const readLoad = () => Number(fs.readFileSync(file, 'utf8').split(/\s+/)[0]);
  const log = (line) => {
    if (!env.JUDGE_PAUSE_LOG) return;
    fs.appendFileSync(env.JUDGE_PAUSE_LOG, `[${new Date().toISOString().slice(0, 16)}] ${line}\n`);
  };
  await waitForLoad({ max, readLoad, sleep, log });
}

module.exports = { waitForLoad, waitForLoadFromEnv, STEP_MS };
