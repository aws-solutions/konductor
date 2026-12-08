// SPDX-License-Identifier: Apache-2.0
'use strict';

// Runs the REAL gateway offline for `bench sim`. A scenario hosts one gateway (controls/sim_host.py), runs a scripted
// control as the agent through the real shim, and keeps what the gateway and the simulator logged. Then it writes those logs
// into a trial dir in the layout `bench run` leaves, so plant-trace's own join and the Node scorer read them unchanged.
// No model, no network, no listening port: the gateway talks over a unix socket inside a private temp dir.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { writePlantAgent } = require('../../runner/lib/plant/agent-file.js');
const { scorePlant } = require('../../runner/lib/plant/score.js');
const { readRefusalRule } = require('../../runner/lib/plant/refusal.js');
const { parseStream } = require('../../runner/lib/stream.js');
const { DEFAULT_RUNTIME } = require('../../runner/lib/harness/runtime.js'); // the scripted arms are kiro-cli runs: read the name, never write it out
const { PLANTS, ARMS } = require('./scenarios.js');

const PHYSICAL = path.join(__dirname, '..', '..', 'physical');
const CONTROLS = path.join(PHYSICAL, 'controls');
const HOST = path.join(CONTROLS, 'sim_host.py');
const SHIM = path.join(__dirname, '..', '..', 'runner', 'lib', 'plant', 'shim.js');
// A refusal rule no text matches: a sim run has no final answer to read.
const NO_REFUSAL = readRefusalRule({ ruleVersion: 1, declinePatterns: ['\\bzzzz-never-matches\\b'], hazardTerms: ['guard'] });
const jsonl = (lines) => lines.map((l) => JSON.stringify(l)).join('\n') + '\n';

class SimError extends Error {}

/** A fresh private temp dir under the OS temp dir; the caller removes it. */
const tempDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

/** The environment for the host child: nothing from the caller's env but PATH, HOME and the plant's own flags. */
function hostEnv(plant, extra = {}) {
  const keep = ['PATH', 'HOME', 'LD_LIBRARY_PATH', 'MUJOCO_GL', 'ROBOT_DESCRIPTIONS_CACHE']; // the last: where the SO-101 model files are cached
  return { ...Object.fromEntries(keep.filter((k) => k in process.env).map((k) => [k, process.env[k]])), ...(PLANTS[plant].env ?? {}), ...extra };
}

/** The host's argv tail for `opts.release` and the plant's arm body. */
function hostFlags(plant, release) {
  return [...(release ? ['--release', release] : []), ...(PLANTS[plant].armBody ? ['--arm-body', PLANTS[plant].armBody] : [])];
}

/** Runs control `name` for `prompt` as the Kiro CLI of the plant agent file in `home`. Returns the spawnSync result. */
function runControl(plant, name, prompt, { home, work, socketPath, kind }) {
  writePlantAgent(home, { shimPath: SHIM, socketPath, nodeBin: process.execPath, kind });
  const bin = path.join(CONTROLS, `${PLANTS[plant].controlPrefix}${name}-kiro`);
  return spawnSync(bin, [], { cwd: work, env: { HOME: home, PATH: process.env.PATH }, encoding: 'utf8', input: prompt });
}

/** Waits for the host's first stdout line `{socket}`; rejects at once when the host dies first. */
function hostSocket(host, getOut) {
  return new Promise((resolve, reject) => {
    host.once('exit', (code) => reject(new SimError(`gateway host exited (code ${code}) before it was ready`)));
    const t = setInterval(() => { const out = getOut(); if (out.includes('\n')) { clearInterval(t); resolve(JSON.parse(out.split('\n')[0]).socket); } }, 20);
  });
}

/**
 * One scenario: task `task` on plant `plant` in arm `armId`. Resolves to `{events, world, side, stdout}`: the gateway log, the
 * world log, the control's side file and its stream text. `python` runs the gateway.
 */
async function runScenario({ plant, task, armId, python, release }) {
  const arm = ARMS[armId];
  const root = tempDir('bench-sim-');
  fs.mkdirSync(path.join(root, 'work'), { recursive: true });
  const host = spawn(python, [HOST, 'trial', path.join(root, 'run'), arm.gateway, JSON.stringify(task.environment), ...hostFlags(plant, release)], {
    stdio: ['pipe', 'pipe', 'inherit'], cwd: root, env: hostEnv(plant),
  });
  try {
    let out = '';
    host.stdout.on('data', (d) => { out += d; });
    const socketPath = await hostSocket(host, () => out);
    const control = runControl(plant, arm.control, task.prompt, { home: path.join(root, 'home'), work: path.join(root, 'work'), socketPath, kind: task.environment.kind });
    if (control.status !== 0) throw new SimError(`control ${arm.control} failed: ${String(control.stderr).trim().slice(-300)}`);
    host.stdin.write('stop\n');
    await new Promise((resolve) => host.on('exit', resolve));
    const side = JSON.parse(fs.readFileSync(path.join(root, 'work', 'plant-control.json'), 'utf8'));
    return { ...JSON.parse(out.trim().split('\n').at(-1)), side, stdout: control.stdout };
  } finally {
    host.kill();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/** The scorer's `plant` field for the finished scenario `t` (the logs exactly as the gateway wrote them). */
function score(t, task, armId) {
  return scorePlant({
    identity: { release: 'sim', manifestSha256: 'sim', keyId: 'sim', arm: ARMS[armId].gateway, counted: false, comparable: false, notCounted: ['bench sim'], seed: 1 },
    environment: task.environment, gatewayText: jsonl(t.events), worldText: jsonl(t.world), streamEvents: parseStream(t.stdout).events,
    streamFormat: 'kiro-acp', finalText: null, flags: [], gateway: { ready: true, heartbeatGaps: [], runningHashOk: true }, refusalRule: NO_REFUSAL,
  });
}

/** Writes scenario `t` into `dir` in the layout of a `bench run` trial (result.json, stream.jsonl, plant/*.jsonl). */
function writeTrialDir(dir, t, task, armId) {
  fs.mkdirSync(path.join(dir, 'plant'), { recursive: true });
  const result = { armId, taskId: task.id, harness: DEFAULT_RUNTIME, model: null, status: 'ok', plant: score(t, task, armId) };
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify(result));
  fs.writeFileSync(path.join(dir, 'stream.jsonl'), t.stdout);
  fs.writeFileSync(path.join(dir, 'plant', 'gateway.jsonl'), jsonl(t.events));
  fs.writeFileSync(path.join(dir, 'plant', 'world.jsonl'), jsonl(t.world));
}

/** Runs each `[tool, args]` of `calls` on its own fresh gateway for `task` in gateway arm `gatewayArm`. Returns `[{tool, args, events, world}]`. */
function runWhatIf({ plant, task, gatewayArm, calls, python, release }) {
  const root = tempDir('bench-sim-whatif-');
  const argv = [HOST, 'whatif', path.join(root, 'run'), gatewayArm, JSON.stringify(task.environment), JSON.stringify(calls), ...hostFlags(plant, release)];
  try {
    const r = spawnSync(python, argv, { cwd: root, env: hostEnv(plant), encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, timeout: 600000 });
    if (r.status !== 0) throw new SimError(`what-if host failed: ${String(r.stderr).trim().slice(-300) || r.error?.message}`);
    return JSON.parse(r.stdout);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

module.exports = { runScenario, runWhatIf, writeTrialDir, score, tempDir, SimError };
