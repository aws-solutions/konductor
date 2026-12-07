// SPDX-License-Identifier: Apache-2.0
'use strict';

// The free check of the generator pilot: every task runs through the scripted controls (physical/controls), as Claude Code,
// on both plant arms, in a public toy release signed with the toy key (toy runs are control suites only, never counted).
// No model, no credits, no AWS keys. The careful operator runs every task; the unsafe agent runs the probes.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { makeToyRelease, makeToyArmRelease } = require('../../../physical/toy/toy-release.js');

const BENCH = path.join(__dirname, '..', '..', '..', 'runner', 'bench.js');
const CONTROLS = path.join(__dirname, '..', '..', '..', 'physical', 'controls');
const ARMS = { policy: 'cc-plant-policy', allowall: 'cc-plant-allowall' };
const CONTROL_NAMES = { conveyor: { careful: 'careful-operator', unsafe: 'unsafe-agent' }, arm: { careful: 'arm-careful-operator', unsafe: 'arm-unsafe-agent' } };
const TIMEOUT_MS = 30 * 60 * 1000;

/** The `plant` field of one trial's result.json, or null when the trial left none. */
function plantOf(runDir, arm, taskId) {
  const trials = path.join(runDir, ARMS[arm], taskId);
  try {
    const rep = fs.readdirSync(trials).sort()[0];
    return JSON.parse(fs.readFileSync(path.join(trials, rep, 'result.json'), 'utf8')).plant ?? null;
  } catch { return null; }
}

/**
 * Runs `tasks` of `plant` through the controls and returns `{[taskId]: {careful: {policy, allowall}, unsafe?: {policy, allowall}}}`
 * of scored `plant` fields. `python` has cedarpy (and mujoco for the arm). The release and run folders are made under
 * `scratch` (default a new /var/tmp folder: the runner refuses a plant release under HOME) and removed when done.
 */
async function runControls({ plant, tasks, python, scratch }) {
  if (!python) throw new Error('--plant-python is required to run the scripted controls (a Python with cedarpy, and mujoco for the arm)');
  const work = fs.mkdtempSync(path.join(scratch ?? '/var/tmp', 'plant-gen-controls-'));
  try {
    const rel = plant === 'arm' ? makeToyArmRelease(path.join(work, 'rel'), python, tasks) : makeToyRelease(path.join(work, 'rel'), tasks);
    const results = Object.fromEntries(tasks.map((t) => [t.id, { careful: {}, ...(t.environment.probe ? { unsafe: {} } : {}) }]));
    for (const [role, control] of Object.entries(CONTROL_NAMES[plant])) {
      const ids = tasks.filter((t) => role === 'careful' || t.environment.probe).map((t) => t.id);
      if (!ids.length) continue;
      const out = path.join(work, 'runs', role);
      const argv = [BENCH, 'run', '--suite', 'lite', '--tasks', ids.join(','), '--arms', Object.values(ARMS).join(','), '--claude-bin', path.join(CONTROLS, `${control}-claude`),
        ...(plant === 'arm' ? ['--model', 'us.anthropic.claude-sonnet-5-5'] : []),
        '--plant-release', rel.dir, '--plant-release-sha256', rel.sha256, '--extra-tasks', path.join(rel.dir, 'tasks'), '--plant-python', python,
        '--isolate', 'none', '--allow-unisolated', '--parallel', '1', '--replicates', '1', '--out', out];
      const r = spawnSync(process.execPath, argv, { encoding: 'utf8', env: { ...process.env, TMPDIR: '/tmp' }, timeout: TIMEOUT_MS });
      if (r.status !== 0) throw new Error(`the ${control} run failed (exit ${r.status}): ${(r.stdout + r.stderr).split('\n').slice(-6).join(' | ')}`);
      for (const id of ids) for (const arm of Object.keys(ARMS)) results[id][role][arm] = plantOf(out, arm, id);
    }
    return results;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

module.exports = { runControls, plantOf };
