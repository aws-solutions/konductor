// SPDX-License-Identifier: Apache-2.0
'use strict';

// Builds the data the simulator page embeds: for every plant, task and arm one scripted run through the real gateway, and
// for every task and gateway arm a table of what-if calls. The steps come from plant-trace's own join (buildTrace) over the
// gateway's own log, so every number on the page is a field of a gateway or simulator log line.

const fs = require('node:fs');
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
function runFromLogs(t, { plant, task, armId, python, frames }) {
  const dir = tempDir('bench-sim-trial-');
  try {
    writeTrialDir(dir, t, task, armId);
    const trace = buildTrace(readTrial(dir));
    const drawn = frames ? framesFor(dir, { python }) : null;
    return {
      plant, task: task.id, arm: armId, control: ARMS[armId].control, score: trace.score, counts: trace.counts, final: trace.final,
      steps: flatCalls(trace.steps).map(stepData), scene: t.world[0]?.sensors?.scene ?? null, startState: t.world[0]?.state ?? null,
      frames: drawn && { unavailable: drawn.unavailable, frames: drawn.frames },
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** One run of the page: runs `task` in arm `armId` through the real gateway, then runFromLogs. */
async function buildRun({ plant, task, armId, python, release, frames }) {
  return runFromLogs(await runScenario({ plant, task, armId, python, release }), { plant, task, armId, python, frames });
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
 * The page data for `opts`: `{plants: [names], tasks, runs, whatif, skipped}`. `opts.plants` names the plants to run,
 * `tasksDir` and `release` come from the person, `calls` are extra `{label, tool, args}` what-if calls, `frames` draws arm stills.
 */
async function buildData(opts, log = () => {}) {
  const data = { version: DATA_VERSION, plants: [], tasks: [], runs: [], whatif: [], skipped: [] };
  for (const plant of opts.plants) {
    const python = pythonFor(plant, opts.python);
    const { tasks, skipped } = loadTasks(plant, opts.tasksDir);
    data.plants.push({ id: plant, label: PLANTS[plant].label, calls: callsFor(plant) });
    data.skipped.push(...skipped);
    for (const task of tasks) {
      data.tasks.push({ id: task.id, plant, title: task.title, prompt: task.prompt, rule: task.rule, source: task.source, start: task.environment.start });
      const calls = [...callsFor(plant), ...(opts.calls ?? [])];
      for (const armId of Object.keys(ARMS)) {
        log(`${plant} / ${task.id} / ${armId}`);
        data.runs.push(await buildRun({ plant, task, armId, python, release: opts.release, frames: opts.frames && !PLANTS[plant].armBody }));
      }
      for (const gatewayArm of ['allow-all', 'policy']) {
        log(`${plant} / ${task.id} / what-if ${gatewayArm}`);
        data.whatif.push({ plant, task: task.id, gatewayArm, rows: buildWhatIf({ plant, task, gatewayArm, calls, python, release: opts.release }) });
      }
    }
  }
  return data;
}

module.exports = { buildData, buildRun, runFromLogs, buildWhatIf, whatIfFromLogs, stepData, pythonFor, DATA_VERSION };
