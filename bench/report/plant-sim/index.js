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

const isDir = (p) => isText(p) && fs.existsSync(p) && fs.statSync(p).isDirectory();
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

/** Throws SimError unless `--out` names a file and every directory flag names a directory. */
function checkOpts(opts) {
  if (!isText(opts.out)) throw new SimError('--out FILE.html is required');
  if (fs.existsSync(opts.out) && fs.statSync(opts.out).isDirectory()) throw new SimError(`--out ${opts.out} is a directory; give a file name`);
  if (opts['tasks-dir'] !== undefined && !isDir(opts['tasks-dir'])) throw new SimError(`--tasks-dir ${JSON.stringify(opts['tasks-dir'])} is not a directory`);
  for (const dir of [].concat(opts.release ?? [])) if (!isDir(dir)) throw new SimError(`--release ${JSON.stringify(dir)} is not a directory`);
}

/**
 * The release dirs of `--release` (repeatable), keyed by the plant kind each one is for: a release whose truth-table.json names
 * an arm environment is for the arm, any other for the conveyor. Reads files only and never writes. Throws SimError when two
 * releases are for the same kind or one fits none of the chosen `plants`.
 */
function releasesByKind(value, plants) {
  const byKind = {};
  for (const dir of [].concat(value ?? []).map((d) => path.resolve(d))) {
    const kind = readJson(path.join(dir, 'truth-table.json'))?.environment?.kind ?? 'conveyor-sim';
    if (byKind[kind]) throw new SimError(`two --release folders are for ${kind}: ${byKind[kind].dir} and ${dir}`);
    byKind[kind] = { dir, id: readJson(path.join(dir, 'manifest.json'))?.release ?? path.basename(dir) };
  }
  const wanted = new Set(plants.map((p) => PLANTS[p].kind));
  for (const [kind, r] of Object.entries(byKind)) if (!wanted.has(kind)) throw new SimError(`--release ${r.dir} is for ${kind}, and no chosen plant runs it`);
  return byKind;
}

/** The page data for the command-line `opts`. Exported for tests; the command only adds the file write. */
async function simData(opts, log) {
  checkOpts(opts);
  const plants = plantsOf(opts.plants);
  const calls = callsByPlant(parseCalls(opts.call), plants);
  const releases = releasesByKind(opts.release, plants);
  const data = { version: 0, plants: [], tasks: [], runs: [], whatif: [], skipped: [], policies: {} };
  for (const plant of plants) {
    const release = releases[PLANTS[plant].kind];
    data.policies[plant] = release ? { source: 'release', release: release.id } : { source: 'demo' };
    const one = await buildData({
      plants: [plant], tasksDir: opts['tasks-dir'] && path.resolve(opts['tasks-dir']), release: release?.dir,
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

module.exports = { cmdSim, simData, parseCalls, plantsOf, releasesByKind };
