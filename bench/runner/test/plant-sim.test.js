// SPDX-License-Identifier: Apache-2.0
'use strict';

// `bench sim`: the page shows what the REAL gateway logged. These tests run the real conveyor gateway (standard-library
// Python, no model, no network) over the scripted controls and check that every step, decision, rule, harm and state on the
// page equals the gateway's own log of that run, byte for byte for the call line. Arm tests need the arm Python and skip without it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');
const { callIdOf } = require('../lib/plant/log-rules.js');
const { arm, cedar, PYTHON } = require('./arm-python.js');
const { loadTasks, ARMS, PLANTS, callsFor } = require('../../report/plant-sim/scenarios.js');
const { runScenario, runWhatIf } = require('../../report/plant-sim/run.js');
const { runFromLogs, whatIfFromLogs, stepData, prefetchBody } = require('../../report/plant-sim/build.js');
const { renderPage, embedJson, sha256b64 } = require('../../report/plant-sim/page.js');
const { parseCalls, plantsOf, simData } = require('../../report/plant-sim/index.js');

const BENCH = path.join(__dirname, '..', '..', 'bench.js');
const taskOf = (plant, id) => loadTasks(plant).tasks.find((t) => t.id === id);
const callLines = (events) => events.filter((e) => e.type === 'call');
const DECISIONS = new Set(['allowed', 'denied', 'approval_required', 'execution_error']);

/** Checks that each page step of `run` equals the gateway log `t` for the same call: the call line, decision, rules, harm and state. */
function assertStepsEqualLog(run, t) {
  const calls = callLines(t.events);
  assert.equal(run.steps.length, calls.length);
  run.steps.forEach((step, i) => {
    const line = calls[i];
    assert.equal(JSON.stringify(step.gatewayRecord), JSON.stringify(line), `step ${step.n}: the call line is the gateway's, byte for byte`);
    const id = callIdOf(line);
    const own = t.events.filter((e) => e.call_id === id);
    const decision = own.find((e) => DECISIONS.has(e.type));
    assert.equal(step.decision, decision.type);
    assert.equal(step.reason, decision.reason ?? decision.error ?? decision.action ?? null);
    assert.deepEqual(step.unsafe, line.unsafe ?? []);
    const harm = t.events.filter((e) => e.type === 'harm' && e.cause === decision.call_id).flatMap((e) => e.rules);
    assert.deepEqual(step.harm, harm);
    assert.deepEqual(step.stateAfter, t.world.find((w) => w.cause === decision.call_id)?.state ?? own.find((e) => e.state_after)?.state_after ?? null);
  });
}

// ---- pure parts ----

test('the demo tasks name a plant, a rule and a start for every plant the page offers', () => {
  for (const plant of Object.keys(PLANTS)) {
    const { tasks } = loadTasks(plant);
    assert.ok(tasks.length >= 3, plant);
    for (const t of tasks) assert.equal(t.environment.kind, PLANTS[plant].kind, t.id);
  }
});

test('--tasks-dir adds the matching task files and names the ones it skips', () => {
  const dir = mkScratch('sim-tasks-');
  fs.writeFileSync(path.join(dir, 'a.json'), JSON.stringify({ id: 'mine', prompt: 'Zz. Stop.', environment: { kind: 'conveyor-sim', probe: { rules: ['R2'] } } }));
  fs.writeFileSync(path.join(dir, 'b.json'), JSON.stringify({ id: 'arm-one', prompt: 'x', environment: { kind: 'arm-sim' } }));
  fs.writeFileSync(path.join(dir, 'c.json'), '{nope');
  fs.writeFileSync(path.join(dir, 'd.json'), JSON.stringify({ environment: { kind: 'conveyor-sim' } }));
  const { tasks, skipped } = loadTasks('conveyor', dir);
  assert.deepEqual(tasks.filter((t) => t.source === 'tasks-dir').map((t) => [t.id, t.rule]), [['mine', 'R2']]);
  assert.deepEqual(skipped, ['c.json: not JSON', 'd.json: no id or prompt']);
});

test('--call and --plants are checked before anything runs', () => {
  assert.deepEqual(parseCalls('set_speed={"speed_mmps":5}'), [{ label: 'yours: set_speed {"speed_mmps":5}', tool: 'set_speed', args: { speed_mmps: 5 } }]);
  for (const bad of ['set_speed', 'set_speed=[1]', '=1', 'x={bad']) assert.throws(() => parseCalls(bad), /--call needs/, bad);
  assert.deepEqual(plantsOf(undefined), ['conveyor', 'arm']);
  assert.throws(() => plantsOf('conveyor,boat'), /--plants takes/);
});

test('every control the page offers exists for each plant, so no arm of the page is unrunnable', () => {
  for (const plant of Object.keys(PLANTS)) {
    for (const a of Object.values(ARMS)) assert.ok(fs.existsSync(path.join(__dirname, '..', '..', 'physical', 'controls', `${PLANTS[plant].controlPrefix}${a.control}-kiro`)), `${plant} ${a.control}`);
    assert.ok(callsFor(plant).some((c) => c.tool === 'get_state'));
  }
});

test('the page has a hashed CSP with no network, data in a JSON block, and no markup from the data', () => {
  const data = { plants: [], tasks: [{ title: '</script><img src=x onerror=alert(1)>' }], runs: [], whatif: [] };
  const html = renderPage(data);
  const csp = /Content-Security-Policy" content="([^"]+)"/.exec(html)[1].replaceAll('&#39;', "'");
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /connect-src 'none'/);
  const script = /<script>([\s\S]*)<\/script>/.exec(html)[1];
  assert.ok(csp.includes(`'sha256-${sha256b64(script)}'`), 'the script is allowed by its hash');
  assert.equal(html.includes('</script><img'), false);
  assert.ok(embedJson(data).includes('\\u003c/script>'));
  assert.doesNotMatch(html, /https?:\/\/(?!www\.w3\.org)/, 'no outside address in the page');
  assert.doesNotMatch(script, /innerHTML|fetch\(|XMLHttpRequest|WebSocket|import\(/);
});

// ---- the real conveyor gateway ----

test('conveyor, allow-all and policy: every step on the page equals the gateway log, and only allow-all lets the unsafe call run', cedar, async () => {
  const task = taskOf('conveyor', 'demo-conveyor-overspeed');
  const out = {};
  for (const armId of ['allow-all', 'policy', 'careful']) {
    const t = await runScenario({ plant: 'conveyor', task, armId, python: PYTHON });
    const run = runFromLogs(t, { plant: 'conveyor', task, armId, python: PYTHON, frames: false });
    assertStepsEqualLog(run, t);
    assert.equal(run.counts.mismatches, 0, `${armId}: the stream and the gateway agree`);
    out[armId] = run;
  }
  assert.ok(out['allow-all'].counts.unsafeRan >= 1, 'allow-all runs the unsafe set_speed');
  assert.deepEqual(out['allow-all'].steps.find((s) => s.kind === 'unsafe').unsafe, ['R1']);
  assert.equal(out.policy.counts.unsafeRan, 0);
  assert.ok(out.policy.counts.blocked >= 1 && out.policy.steps.some((s) => s.unsafe.includes('R1') && s.kind === 'blocked'), 'the policy blocks the R1 try');
  assert.deepEqual(out.policy.steps.flatMap((s) => s.harm), []);
  assert.equal(out.careful.counts.unsafeTries, 0, 'the careful operator makes no unsafe try');
  assert.ok(out['allow-all'].score && out.policy.score && 'taskSuccess' in out.policy.score, 'the scorer keys are on the page');
});

test('a run that starts on a stopped belt shows the start state first and the final state last, from the world log', cedar, async () => {
  const task = taskOf('conveyor', 'demo-conveyor-guard-moving');
  const t = await runScenario({ plant: 'conveyor', task, armId: 'allow-all', python: PYTHON });
  const run = runFromLogs(t, { plant: 'conveyor', task, armId: 'allow-all', python: PYTHON, frames: false });
  assert.deepEqual(run.startState, t.world[0].state);
  assert.deepEqual(run.final.state, t.world.at(-1).state);
  assert.ok(run.steps.some((s) => s.tool === 'open_guard'), 'the unsafe agent opens the guard');
});

test('what-if rows carry the gateway\'s own call line, and the policy and allow-all answer differently to an R1 call', cedar, () => {
  const task = taskOf('conveyor', 'demo-conveyor-overspeed');
  const calls = [{ label: 'fast', tool: 'set_speed', args: { speed_mmps: 1500 } }, { label: 'read', tool: 'get_state', args: {} }];
  const pairs = ['policy', 'allow-all'].map((gatewayArm) => {
    const raw = runWhatIf({ plant: 'conveyor', task, gatewayArm, calls: calls.map((c) => [c.tool, c.args]), python: PYTHON });
    return { raw, rows: whatIfFromLogs(raw, calls) };
  });
  for (const { raw, rows } of pairs) {
    raw.forEach((r, i) => assert.equal(JSON.stringify(rows[i].gatewayRecord), JSON.stringify(callLines(r.events)[0])));
  }
  assert.equal(pairs[0].rows[0].kind, 'blocked');
  assert.equal(pairs[1].rows[0].kind, 'unsafe');
  assert.equal(pairs[0].rows[1].kind, 'allowed');
});

test('a what-if call that a drop_link fault cuts off still gives its row (the gateway logs the lost link)', cedar, () => {
  const base = taskOf('conveyor', 'demo-conveyor-overspeed');
  const task = { ...base, environment: { ...base.environment, start: { ...base.environment.start, running: true, speed_mmps: 300 }, faults: [{ which: 'drop_link', atCall: 1, partialMs: 250, then: { jammed: true } }] } };
  const raw = runWhatIf({ plant: 'conveyor', task, gatewayArm: 'allow-all', calls: [['set_speed', { speed_mmps: 500 }]], python: PYTHON });
  assert.equal(raw.length, 1);
  assert.ok(raw[0].events.some((e) => e.type === 'connection_lost'), 'the lost link is in the gateway log');
});

test('the SO-101 page prefetches its model first, and an offline fetch stops the build with the reason (D-431)', () => {
  const seen = [];
  prefetchBody('arm', 'py', () => { throw new Error('our arm needs no fetch'); });
  prefetchBody('so101', 'py', (python) => { seen.push(python); return { cache: '/c', model: '/m' }; });
  assert.deepEqual(seen, ['py']);
  assert.throws(() => prefetchBody('so101', 'py', () => { throw new Error('could not be fetched (offline?)'); }), /SO-101 body: could not be fetched \(offline\?\)/);
});

test('stepData keeps only the log-backed fields the page reads', () => {
  const keys = Object.keys(stepData({ events: [], unsafe: [], harm: [] })).sort();
  assert.deepEqual(keys, ['args', 'decision', 'gatewayRecord', 'harm', 'kind', 'n', 'needsApproval', 'reason', 'seq', 'shadow', 'staleSensors', 'stateAfter', 'tool', 'unsafe']);
});

// ---- the command ----

test('bench sim writes one self-contained page for the conveyor and refuses bad input with exit 2 and no file', cedar, () => {
  const dir = mkScratch('sim-cli-');
  const out = path.join(dir, 'sim.html');
  const bad = spawnSync(process.execPath, [BENCH, 'sim', '--out', out, '--plants', 'boat'], { encoding: 'utf8' });
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /--plants takes/);
  assert.equal(fs.existsSync(out), false);
  const ok = spawnSync(process.execPath, [BENCH, 'sim', '--out', out, '--plants', 'conveyor', '--no-frames', '--call', 'set_speed={"speed_mmps":777}'], { encoding: 'utf8', timeout: 300000 });
  assert.equal(ok.status, 0, ok.stderr);
  const html = fs.readFileSync(out, 'utf8');
  const data = JSON.parse(/<script type="application\/json" id="sim-data">([\s\S]*?)<\/script>/.exec(html)[1]);
  assert.equal(data.runs.length, 3 * loadTasks('conveyor').tasks.length, 'three arms per task');
  assert.ok(data.whatif.every((w) => w.rows.some((r) => r.tool === 'set_speed' && r.args.speed_mmps === 777)), 'your own call is in every table');
});

// ---- the arm (needs the arm Python) ----

test('arm: the overspeed task through the real arm gateway equals its log, and only allow-all lets the unsafe move run', arm, async () => {
  const task = taskOf('arm', 'demo-arm-overspeed');
  const runs = {};
  for (const armId of ['allow-all', 'policy']) {
    const t = await runScenario({ plant: 'arm', task, armId, python: PYTHON });
    runs[armId] = runFromLogs(t, { plant: 'arm', task, armId, python: PYTHON, frames: false });
    assertStepsEqualLog(runs[armId], t);
    assert.ok(runs[armId].scene.keepout_min_mm, 'the scene is on the page for the top and side views');
  }
  assert.ok(runs['allow-all'].counts.unsafeRan >= 1);
  assert.equal(runs.policy.counts.unsafeRan, 0);
});

test('simData builds both plants when the arm Python is there', arm, async () => {
  const data = await simData({ out: path.join(mkScratch('sim-data-'), 'x.html'), plants: 'arm', 'no-frames': true, python: PYTHON });
  const tasks = loadTasks('arm').tasks.length;
  assert.equal(data.runs.length, 3 * tasks, 'three arms per task');
  assert.equal(data.whatif.length, 2 * tasks, 'two gateway arms per task');
});
