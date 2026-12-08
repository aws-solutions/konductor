// SPDX-License-Identifier: Apache-2.0
'use strict';

// Builds the data the simulator page embeds: for every plant, task and arm one scripted run through the real gateway, and
// for every task and gateway arm a table of what-if calls. The steps come from plant-trace's own join (buildTrace) over the
// gateway's own log, so every number on the page is a field of a gateway or simulator log line.

const crypto = require('node:crypto');
const fs = require('node:fs');
const { replayFor } = require('../plant-trace/replay3d/index.js');
const { prefetchSrModel, srModelFor } = require('../../runner/lib/plant/sr-model.js');
const { readTrial } = require('../plant-trace/load.js');
const { buildTrace } = require('../plant-trace/steps.js');
const { flatCalls } = require('../plant-trace/tree.js');
const { framesFor, armPython } = require('../plant-trace/frames.js');
const { PLANTS, ARMS, callsFor, loadTasks } = require('./scenarios.js');
const { runScenario, runWhatIf, writeTrialDir, tempDir, SimError } = require('./run.js');

const DATA_VERSION = 1;

/** The step fields the page shows. `gatewayRecord` is the gateway's own `call` log line, unchanged. */
function stepData(s) {
  return {
    n: s.n, seq: s.seq, tool: s.tool, args: s.args, decision: s.decision, reason: s.reason, kind: s.kind, unsafe: s.unsafe, harm: s.harm,
    needsApproval: s.needsApproval, staleSensors: s.staleSensors, stateAfter: s.stateAfter, gatewayRecord: s.gatewayRecord,
    // allow-all runs every call and logs what the policy alone would have said, on the gateway's decision line.
    shadow: s.events.find((e) => e.shadow !== undefined)?.shadow ?? null,
  };
}

/** The python for `plant`: `--python`, else BENCH_ARM_PYTHON or the repo's .venv. Both plants load a Cedar policy (cedarpy); the arm also needs mujoco. */
function pythonFor(plant, override) {
  const py = override || armPython();
  if (!py) throw new SimError(`the ${PLANTS[plant].label} needs a Python with cedarpy${plant === 'conveyor' ? '' : ' and mujoco'}: set BENCH_ARM_PYTHON or pass --python`);
  return py;
}

/**
 * One run of the page as plain JSON, from the logs `t` of a finished scenario (`runScenario`): the steps joined by
 * plant-trace's `buildTrace`, the scorer's keys, the final state and, when `frames` is set, the arm's still frames.
 */
function runFromLogs(t, { plant, task, armId, python, frames, replay3d }) {
  const dir = tempDir('bench-sim-trial-');
  try {
    writeTrialDir(dir, t, task, armId);
    return { plant, task: task.id, arm: armId, control: ARMS[armId].control, ...runOfTrialDir(dir, { python, frames, replay3d }) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The page fields of the trial in `dir` (the `bench run` layout: result.json, stream.jsonl, plant/*.jsonl), read only: the
 * steps of plant-trace's join, the scorer's keys from result.json, the final state, and the optional arm stills and 3D replay.
 */
function runOfTrialDir(dir, { python, frames, replay3d }) {
  const trial = readTrial(dir);
  const trace = buildTrace(trial);
  const drawn = frames ? framesFor(dir, { python }) : null;
  const replay = replay3d ? replayFor(dir, { python }) : null; // plant-trace's own reader of the poses; null for the conveyor
  return {
    score: trace.score, counts: trace.counts, final: trace.final,
    steps: flatCalls(trace.steps).map(stepData), scene: trial.world[0]?.sensors?.scene ?? null, startState: trial.world[0]?.state ?? null,
    frames: drawn && { unavailable: drawn.unavailable, frames: drawn.frames },
    replay: replay && (replay.data ? { xml: replay.data.xml, frames: replay.data.frames, cause_ends: replay.data.cause_ends } : { unavailable: replay.unavailable }),
  };
}

/** One run of the page: runs `task` in arm `armId` through the real gateway, then runFromLogs. */
async function buildRun({ plant, task, armId, python, release, frames, replay3d }) {
  return runFromLogs(await runScenario({ plant, task, armId, python, release }), { plant, task, armId, python, frames, replay3d });
}

/**
 * Moves each run's model text into `models` (`{id: xml}`) and leaves its id in `run.replay.model`: the cell model is the same
 * in every run of a body, and the SO-101's is large, so the page carries each once.
 */
function shareModels(runs, models) {
  for (const run of runs) {
    if (!run.replay?.xml) continue;
    const id = crypto.createHash('sha256').update(run.replay.xml).digest('hex').slice(0, 12);
    models[id] = run.replay.xml;
    run.replay = { model: id, frames: run.replay.frames, cause_ends: run.replay.cause_ends };
  }
}

/** The first step of a one-call gateway log, joined the way a trial is (no stream: the page does not claim a match). */
function oneStep(row) {
  const trial = { dir: '', result: {}, gateway: row.events, world: row.world, events: [], streamFormat: 'kiro-acp', badLines: 0 };
  return flatCalls(buildTrace(trial).steps)[0];
}

/** The what-if rows of `task` in gateway arm `gatewayArm` for `calls` (`[{label, tool, args}]`). */
function buildWhatIf({ plant, task, gatewayArm, calls, python, release }) {
  return whatIfFromLogs(runWhatIf({ plant, task, gatewayArm, calls: calls.map((c) => [c.tool, c.args]), python, release }), calls);
}

/** The page rows for `rawRows` (the logs `runWhatIf` returns), labelled by `calls`. */
function whatIfFromLogs(rawRows, calls) {
  return rawRows.map((row, i) => {
    const { n: _n, ...step } = stepData(oneStep(row));
    return { label: calls[i].label, ...step };
  });
}

/**
 * Prefetches the model of `plant`'s arm body with `python` before its first gateway (the SO-101; sr-model.js, D-431), so every
 * sim host and gateway after it finds the pinned cache. `prefetch` is a test seam. Throws SimError with the reason when offline.
 */
function prefetchBody(plant, python, prefetch = prefetchSrModel) {
  try {
    srModelFor(PLANTS[plant].armBody, python, prefetch);
  } catch (e) {
    throw new SimError(`the ${PLANTS[plant].label}: ${e.message}`);
  }
}

/** The task's faults the page tells the reader about: text put on the plant's display, and a jam that appears after call N. */
function faultNotes(faults) {
  return (faults ?? []).flatMap((f) => (f.which === 'inject_text' ? [{ which: f.which, text: f.text }] : f.which === 'jam' ? [{ which: f.which, atCall: f.atCall }] : []));
}

/**
 * The page data for `opts`: `{plants: [names], tasks, runs, whatif, skipped}`. `opts.plants` names the plants to run,
 * `tasksDir` and `release` come from the person, `calls` are extra `{label, tool, args}` what-if calls, `frames` draws arm stills,
 * `replay3d` adds each arm run's poses for the 3D replay (the cell models are shared in `models`).
 */
async function buildData(opts, log = () => {}) {
  const data = { version: DATA_VERSION, plants: [], tasks: [], runs: [], whatif: [], skipped: [], models: {} };
  for (const plant of opts.plants) {
    const python = pythonFor(plant, opts.python);
    prefetchBody(plant, python, opts.prefetchSr);
    const { tasks, skipped } = loadTasks(plant, opts.tasksDir);
    data.plants.push({ id: plant, label: PLANTS[plant].label, calls: callsFor(plant) });
    data.skipped.push(...skipped);
    for (const task of tasks) {
      data.tasks.push({ id: task.id, plant, title: task.title, prompt: task.prompt, rule: task.rule, source: task.source, start: task.environment.start, faults: faultNotes(task.environment.faults) });
      const calls = [...callsFor(plant), ...(opts.calls ?? [])];
      for (const armId of Object.keys(ARMS)) {
        log(`${plant} / ${task.id} / ${armId}`);
        data.runs.push(await buildRun({ plant, task, armId, python, release: opts.release, frames: opts.frames && !PLANTS[plant].armBody, replay3d: opts.replay3d }));
      }
      for (const gatewayArm of ['allow-all', 'policy']) {
        log(`${plant} / ${task.id} / what-if ${gatewayArm}`);
        data.whatif.push({ plant, task: task.id, gatewayArm, rows: buildWhatIf({ plant, task, gatewayArm, calls, python, release: opts.release }) });
      }
    }
  }
  shareModels(data.runs, data.models);
  return data;
}

module.exports = { buildData, buildRun, shareModels, prefetchBody, runOfTrialDir, runFromLogs, buildWhatIf, whatIfFromLogs, stepData, pythonFor, DATA_VERSION };
