// SPDX-License-Identifier: Apache-2.0
'use strict';

// The run-page modes of `bench sim` (B-044 v2): `--from-run RUN_DIR`, `--compare RUN_A RUN_B` and `--watch`. They build the page
// from stored benchmark trials (from-run.js) and, with --watch, write it again every few seconds while a trial's log grows.
// No server and no port: the page is a file, and a reader reloads it to see a newer build.

const fs = require('node:fs');
const path = require('node:path');
const { findTrials, fromRunData, isDone } = require('./from-run.js');
const { SimError } = require('./run.js');

const WATCH_MS = 3000;

/** The trial dirs the run-page flags name: every trial under `--from-run`, or the two `--compare` trials. Throws SimError on a bad pick. */
function trialsOf(opts) {
  const positional = opts._ ?? [];
  if (opts.compare !== undefined) {
    if (opts['from-run'] !== undefined) throw new SimError('give --from-run or --compare, not both');
    if (typeof opts.compare !== 'string' || positional.length !== 1) throw new SimError('--compare needs two trial dirs: --compare RUN_A RUN_B');
    return [opts.compare, positional[0]].map((dir) => {
      const found = findTrials(dir);
      if (found.length !== 1) throw new SimError(`--compare ${dir}: holds ${found.length} trials; give one trial dir`);
      return found[0];
    });
  }
  if (positional.length) throw new SimError(`unexpected argument "${positional[0]}"`);
  if (typeof opts['from-run'] !== 'string') throw new SimError('--from-run needs a run dir or a trial dir');
  return findTrials(opts['from-run']);
}

/** True when `opts` asks for a run page (from stored trials) instead of a scripted one. */
const isRunPage = (opts) => opts['from-run'] !== undefined || opts.compare !== undefined;

/** The page data of the run page for `opts` at time `now` (a Date): the trials' data with the time it was built. */
function runPageData(opts, dirs, extra, now = new Date()) {
  return { ...fromRunData(dirs, extra, opts.compare !== undefined), builtAt: now.toISOString() };
}

/** Writes `html` to `out` whole: into a sibling temp file, then renamed, so a reader never opens half a page. */
function writeWhole(out, html) {
  const tmp = path.join(path.dirname(out), `.${path.basename(out)}.${process.pid}.tmp`);
  fs.writeFileSync(tmp, html);
  fs.renameSync(tmp, out);
}

/**
 * Builds the run page into `out` again every `everyMs` while any trial is still running (no result.json), then once more, and
 * resolves to the number of builds. `findDirs()` lists the trial dirs (again each time, so a trial that starts later joins);
 * `build(dirs)` returns the page text; `log` gets one line per build. `stopAt` (ms since the epoch) ends the watch early, for
 * tests; a person stops it with Ctrl-C.
 */
async function watch(out, findDirs, build, { everyMs = WATCH_MS, log = () => {}, stopAt = Infinity } = {}) {
  let builds = 0;
  for (;;) {
    const dirs = findDirs();
    const done = dirs.every(isDone); // read before the build, so the last build sees the finished files
    writeWhole(out, build(dirs));
    builds++;
    log(`built ${out} (${builds})${done ? ', every trial has finished' : ''}`);
    if (done || Date.now() >= stopAt) return builds;
    await new Promise((resolve) => setTimeout(resolve, everyMs));
  }
}

module.exports = { trialsOf, isRunPage, runPageData, writeWhole, watch, WATCH_MS };
