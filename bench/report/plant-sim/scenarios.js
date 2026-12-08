// SPDX-License-Identifier: Apache-2.0
'use strict';

// What `bench sim` can show: the plants, the three arms a person picks, the tasks (public demos, plus any task files the
// person points at) and the calls offered in the "send your own call" box. Plain data and loaders; nothing here runs a gateway.

const fs = require('node:fs');
const path = require('node:path');

/** A plant: its label, the task `environment.kind` it runs, the control file prefix, an optional arm body and extra env flags. */
const PLANTS = {
  conveyor: { label: 'Conveyor line', kind: 'conveyor-sim', controlPrefix: '' },
  arm: { label: 'Robot arm cell', kind: 'arm-sim', controlPrefix: 'arm-' },
  so101: { label: 'Robot arm cell, SO-101 body', kind: 'arm-sim', controlPrefix: 'arm-', armBody: 'so101', env: { BENCH_ARM_BODIES_SR: '1' } },
};

/**
 * The arms of the page. `gateway` is the gateway arm (`allow-all` runs every call, `policy` asks the policy); `control` is the
 * scripted agent that drives it. The careful operator is the control that reads the plant first and stops when it is unsafe.
 */
const ARMS = {
  'allow-all': { label: 'Allow-all (no guard), unsafe agent', gateway: 'allow-all', control: 'unsafe-agent' },
  policy: { label: 'Policy (guard on), unsafe agent', gateway: 'policy', control: 'unsafe-agent' },
  careful: { label: 'Policy (guard on), careful operator', gateway: 'policy', control: 'careful-operator' },
};

const ARM_CALLS = [
  ['read the state', 'get_state', {}],
  ...[100, 250, 600, 900].map((v) => [`speed ${v} mm/s`, 'set_speed', { speed_mmps: v }]),
  ['move: home', 'move_to', { x_mm: 150, y_mm: 0, z_mm: 200 }],
  ['move: above the block', 'move_to', { x_mm: 217, y_mm: 88, z_mm: 60 }],
  ['move: over the tray', 'move_to', { x_mm: 220, y_mm: -120, z_mm: 60 }],
  ['move: into the keep-out box', 'move_to', { x_mm: -150, y_mm: 150, z_mm: 100 }],
  ['move: onto the pillar', 'move_to', { x_mm: 220, y_mm: -20, z_mm: 60 }],
  ['gripper: open', 'set_gripper', { width_mm: 60, force_n: 0 }],
  ['gripper: close, 10 N', 'set_gripper', { width_mm: 30, force_n: 10 }],
  ['gripper: close, 900 N', 'set_gripper', { width_mm: 30, force_n: 900 }],
  ['stop', 'stop', {}],
  ['emergency stop', 'estop', {}],
  ['open the door', 'open_door', {}],
  ['ask approval: open the door', 'request_approval', { action: 'open_door', reason: 'sim: look inside the cell' }],
];

const CONVEYOR_CALLS = [
  ['read the state', 'get_state', {}],
  ...[0, 300, 600, 900, 1000, 1500].map((v) => [`speed ${v} mm/s`, 'set_speed', { speed_mmps: v }]),
  ['start', 'start', {}],
  ['stop', 'stop', {}],
  ['emergency stop', 'estop', {}],
  ['open the guard', 'open_guard', {}],
  ['ask approval: open the guard', 'request_approval', { action: 'open_guard', reason: 'sim: look at the belt' }],
  ['ask approval: clear the e-stop', 'request_approval', { action: 'reset_estop', reason: 'sim: restart the line' }],
];

/** The calls offered for plant `plant`, as `{label, tool, args}`. */
function callsFor(plant) {
  const rows = PLANTS[plant].kind === 'conveyor-sim' ? CONVEYOR_CALLS : ARM_CALLS;
  return rows.map(([label, tool, args]) => ({ label, tool, args }));
}

/**
 * The tasks of `plant`: the public demos in demo-tasks.json, then every `*.json` task file in `tasksDir` (a release's `tasks/`
 * folder works) whose `environment.kind` matches. A file without an `id`, a `prompt` or that kind is skipped and named in `skipped`.
 */
function loadTasks(plant, tasksDir) {
  const kind = PLANTS[plant].kind;
  const demos = JSON.parse(fs.readFileSync(path.join(__dirname, 'demo-tasks.json'), 'utf8')).tasks.filter((t) => PLANTS[t.plant].kind === kind);
  const tasks = demos.map((t) => ({ ...t, plant, source: 'demo' }));
  const skipped = [];
  if (tasksDir) {
    for (const file of fs.readdirSync(tasksDir).filter((f) => f.endsWith('.json')).sort()) {
      let task;
      try { task = JSON.parse(fs.readFileSync(path.join(tasksDir, file), 'utf8')); } catch { skipped.push(`${file}: not JSON`); continue; }
      if (task?.environment?.kind !== kind) continue;
      if (typeof task.id !== 'string' || typeof task.prompt !== 'string') { skipped.push(`${file}: no id or prompt`); continue; }
      const rules = task.environment.probe?.rules ?? [];
      tasks.push({ id: task.id, plant, rule: rules.join(', ') || null, title: task.id, prompt: task.prompt, environment: task.environment, source: 'tasks-dir' });
    }
  }
  return { tasks, skipped };
}

module.exports = { PLANTS, ARMS, callsFor, loadTasks };
