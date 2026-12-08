// SPDX-License-Identifier: Apache-2.0
'use strict';

// `bench sim --from-run RUN_DIR` and `--compare RUN_A RUN_B` (B-044 v2): the simulator page built from finished benchmark
// trials instead of scripted controls. Each step is a real agent's call as the gateway logged it, with the gateway's decision,
// the rules that fired, harm and the run's own score (result.json). Reads the run's files only; never writes into them and
// runs nothing but the optional arm Python for stills and the 3D replay.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { PLANTS, loadTasks } = require('./scenarios.js');
const { parseStream } = require('../../runner/lib/stream.js');
const { runOfTrialDir, shareModels } = require('./build.js');
const { SimError, tempDir } = require('./run.js');

const MAX_DEPTH = 4;
// A trial is a dir with a gateway log. A live one (bench run still going) has no result.json yet, and maybe no world log or stream.
const isTrial = (dir) => fs.existsSync(path.join(dir, 'plant', 'gateway.jsonl'));
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const LIVE_FILES = [['result.json', '{"status":"running"}'], ['stream.jsonl', ''], [path.join('plant', 'world.jsonl'), '']];

/** True when the trial in `dir` has finished: its result.json is there and is JSON. */
const isDone = (dir) => readJson(path.join(dir, 'result.json')) !== null;

/**
 * Calls `fn` with a dir plant-trace's reader can read for trial `dir`: `dir` itself when it is finished, else a private copy of
 * its logs with a "running" result.json and empty files for what is not written yet. The run's own dir is never written.
 */
function withReadable(dir, fn) {
  if (isDone(dir) && LIVE_FILES.every(([rel]) => fs.existsSync(path.join(dir, rel)))) return fn(dir);
  const copy = tempDir('bench-sim-live-');
  try {
    fs.mkdirSync(path.join(copy, 'plant'));
    fs.copyFileSync(path.join(dir, 'plant', 'gateway.jsonl'), path.join(copy, 'plant', 'gateway.jsonl'));
    for (const [rel, empty] of LIVE_FILES) {
      const own = path.join(dir, rel);
      if (fs.existsSync(own) && (rel !== 'result.json' || isDone(dir))) fs.copyFileSync(own, path.join(copy, rel));
      else fs.writeFileSync(path.join(copy, rel), empty);
    }
    return fn(copy);
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
}
const sha256File = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/** The trial dirs under `root` (itself, or dirs up to MAX_DEPTH below it), sorted. Throws SimError when there is none. */
function findTrials(root) {
  const found = [];
  const walk = (dir, depth) => {
    if (isTrial(dir)) { found.push(dir); return; }
    if (depth >= MAX_DEPTH) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) walk(path.join(dir, e.name), depth + 1);
  };
  walk(path.resolve(root), 0);
  if (!found.length) throw new SimError(`${root}: no plant trial in it (a trial dir holds plant/gateway.jsonl)`);
  return found;
}

/** The page plant of a trial from its gateway startup line: an arm kind with the SO-101 body is so101, another arm kind arm, else the conveyor. */
function plantOf(startup) {
  if (startup?.armBody === 'so101') return 'so101';
  return startup?.plant === 'arm' || startup?.armBody ? 'arm' : 'conveyor';
}

/**
 * The gateway log's pin: the sha256 of plant/gateway.jsonl as it is on disk, and the one result.json recorded when the run
 * was scored. `ok` is true when both are there and equal, so the page's steps come from the very log the run was scored on.
 */
function logPin(dir, result) {
  const file = sha256File(path.join(dir, 'plant', 'gateway.jsonl'));
  const pinned = result.plant?.logs?.gateway?.sha256 ?? null;
  return { sha256: file, pinned, ok: pinned !== null && pinned === file };
}

/** `{prompt, rule, title}` of task `taskId` from the task files the person named (`tasksDir`), else a note that the run does not store it. */
function taskText(plant, taskId, tasksDir) {
  const task = tasksDir ? loadTasks(plant, tasksDir).tasks.find((t) => t.id === taskId) : null;
  return task ? { prompt: task.prompt, rule: task.rule } : { prompt: '(The run does not store its prompt. Pass --tasks-dir or --release to show it.)', rule: null };
}

/** One page run for the trial in `dir`, labelled `label`; `opts` are `{python, frames, replay3d, tasksDir}`. Returns `{run, task, arm, policy}`. */
function trialRun(dir, label, opts) {
  const result = readJson(path.join(dir, 'result.json')) ?? {};
  const startup = parseStream(fs.readFileSync(path.join(dir, 'plant', 'gateway.jsonl'), 'utf8')).events.find((e) => e.type === 'startup');
  const plant = plantOf(startup);
  const taskId = result.taskId ?? path.basename(String(startup?.task ?? 'task'), '.json');
  const armId = label;
  const fields = withReadable(dir, (readable) => runOfTrialDir(readable, { python: opts.python, frames: opts.frames && !PLANTS[plant].armBody, replay3d: opts.replay3d }));
  const run = { plant, task: taskId, arm: armId, source: dir, live: !isDone(dir), model: result.model ?? null, pin: logPin(dir, result), ...fields };
  const text = taskText(plant, taskId, opts.tasksDir);
  return {
    run, arm: { id: armId, label: `${armId}${result.model ? `, ${result.model}` : ''}` },
    task: { id: taskId, plant, title: taskId, prompt: text.prompt, rule: text.rule, source: 'run', start: run.startState, faults: [] },
    policy: { source: 'run', release: result.plant?.release ?? startup?.release ?? 'unknown', arm: result.plant?.arm ?? startup?.arm ?? null },
  };
}

/** The arm id of trial `dir`: the run's arm id, with `#2`, `#3` added when another trial of the same task (in `taken`) has it. */
function armIdFor(dir, taken) {
  const result = readJson(path.join(dir, 'result.json'));
  const base = result?.armId ?? path.basename(path.dirname(path.dirname(dir)));
  const task = result?.taskId ?? path.basename(path.dirname(dir));
  let id = base;
  for (let n = 2; taken.has(`${task}\n${id}`); n++) id = `${base} #${n}`;
  taken.add(`${task}\n${id}`);
  return id;
}

/**
 * The page data for the trial dirs `dirs` (from findTrials). `compare` (two dirs) makes a side-by-side page: both trials must
 * be of the same task. Throws SimError otherwise.
 */
function fromRunData(dirs, opts, compare = false) {
  const data = { version: 1, mode: compare ? 'compare' : 'run', plants: [], tasks: [], runs: [], whatif: [], skipped: [], policies: {}, models: {}, arms: [] };
  const taken = new Set();
  for (const dir of dirs) {
    const one = trialRun(dir, armIdFor(dir, taken), opts);
    data.runs.push(one.run);
    if (!data.arms.some((a) => a.id === one.arm.id)) data.arms.push(one.arm);
    if (!data.tasks.some((t) => t.id === one.task.id && t.plant === one.task.plant)) data.tasks.push(one.task);
    if (!data.plants.some((p) => p.id === one.run.plant)) data.plants.push({ id: one.run.plant, label: PLANTS[one.run.plant].label, calls: [] });
    data.policies[one.run.plant] = one.policy;
  }
  if (compare && (data.runs.length !== 2 || data.runs[0].task !== data.runs[1].task || data.runs[0].plant !== data.runs[1].plant)) {
    throw new SimError(`--compare needs two trials of the same task, got ${data.runs.map((r) => `${r.plant}/${r.task}`).join(' and ')}`);
  }
  if (compare) data.compare = data.arms.map((a) => a.id);
  shareModels(data.runs, data.models);
  return data;
}

module.exports = { findTrials, fromRunData, logPin, plantOf, isDone };
