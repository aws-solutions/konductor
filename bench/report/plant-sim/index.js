// SPDX-License-Identifier: Apache-2.0
'use strict';

// `bench sim`: one static HTML page that steps a scripted agent through a plant, with the REAL gateway and rules run offline.
// Calls no model and no network and opens no listening port. Writes one file.

const fs = require('node:fs');
const path = require('node:path');
const { PLANTS, callsFor } = require('./scenarios.js');
const { buildData } = require('./build.js');
const { renderPage } = require('./page.js');
const { SimError } = require('./run.js');

const DEFAULT_PLANTS = ['conveyor', 'arm'];
const isText = (v) => typeof v === 'string' && v !== '';

/** `["R=JSON"]`-style `--call TOOL=JSON` values as `{label, tool, args}`. Throws SimError for a value that is not `tool={json object}`. */
function parseCalls(value) {
  return [].concat(value ?? []).map((text) => {
    const at = String(text).indexOf('=');
    const tool = at > 0 ? text.slice(0, at) : '';
    let args;
    try { args = JSON.parse(text.slice(at + 1)); } catch { args = null; }
    if (!tool || args === null || typeof args !== 'object' || Array.isArray(args)) throw new SimError(`--call needs TOOL={"arg":value}, got ${JSON.stringify(text)}`);
    return { label: `yours: ${tool} ${JSON.stringify(args)}`, tool, args };
  });
}

/** The extra calls that belong to `plant` (its tool list has the tool); throws when a call fits no chosen plant. */
function callsByPlant(calls, plants) {
  const known = Object.fromEntries(plants.map((p) => [p, new Set(callsFor(p).map((c) => c.tool))]));
  for (const c of calls) if (!plants.some((p) => known[p].has(c.tool))) throw new SimError(`--call ${c.tool}: no chosen plant has that tool`);
  return Object.fromEntries(plants.map((p) => [p, calls.filter((c) => known[p].has(c.tool))]));
}

/** The plants to run: `--plants` comma list, else conveyor and arm. Throws SimError for an unknown name. */
function plantsOf(value) {
  const names = value === undefined ? DEFAULT_PLANTS : String(value).split(',').filter(Boolean);
  const bad = names.filter((n) => !Object.hasOwn(PLANTS, n));
  if (bad.length || !names.length) throw new SimError(`--plants takes ${Object.keys(PLANTS).join(', ')}; got ${JSON.stringify(String(value))}`);
  return names;
}

/** Throws SimError unless `--out` names a file and every directory flag names a directory. */
function checkOpts(opts) {
  if (!isText(opts.out)) throw new SimError('--out FILE.html is required');
  if (fs.existsSync(opts.out) && fs.statSync(opts.out).isDirectory()) throw new SimError(`--out ${opts.out} is a directory; give a file name`);
  for (const flag of ['tasks-dir', 'release']) {
    if (opts[flag] === undefined) continue;
    if (!isText(opts[flag]) || !fs.existsSync(opts[flag]) || !fs.statSync(opts[flag]).isDirectory()) throw new SimError(`--${flag} ${JSON.stringify(opts[flag])} is not a directory`);
  }
}

/** The page data for the command-line `opts`. Exported for tests; the command only adds the file write. */
async function simData(opts, log) {
  checkOpts(opts);
  const plants = plantsOf(opts.plants);
  const calls = callsByPlant(parseCalls(opts.call), plants);
  const data = { version: 0, plants: [], tasks: [], runs: [], whatif: [], skipped: [] };
  for (const plant of plants) {
    const one = await buildData({
      plants: [plant], tasksDir: opts['tasks-dir'] && path.resolve(opts['tasks-dir']), release: opts.release && path.resolve(opts.release),
      python: isText(opts.python) ? opts.python : undefined, calls: calls[plant], frames: !opts['no-frames'],
    }, log);
    data.version = one.version;
    for (const key of ['plants', 'tasks', 'runs', 'whatif', 'skipped']) data[key].push(...one[key]);
  }
  return data;
}

/** `bench sim --out FILE.html [--plants conveyor,arm,so101] [--tasks-dir DIR] [--release DIR] [--python PY] [--call TOOL=JSON] [--no-frames]`. Exit 2 on bad input. */
async function cmdSim(opts) {
  try {
    const data = await simData(opts, (line) => console.log(`sim: ${line}`));
    const out = path.resolve(opts.out);
    fs.writeFileSync(out, renderPage(data));
    for (const s of data.skipped) console.log(`sim: skipped task file ${s}`);
    console.log(`sim: wrote ${out} (${data.runs.length} runs, ${data.whatif.length} what-if tables)`);
  } catch (e) {
    if (!(e instanceof SimError)) throw e;
    console.error(`sim: ${e.message}`);
    process.exitCode = 2;
  }
}

module.exports = { cmdSim, simData, parseCalls, plantsOf };
