// SPDX-License-Identifier: Apache-2.0
'use strict';

// The `bench sim` page itself: its pure step and state logic (report/plant-sim/logic.js, required as written), the policy
// note, the --release picking, and a real headless Chromium that loads a built page and clicks Step, Play, the task, arm and
// own-call pickers with no script error. The browser test needs Chromium and the arm Python and skips without them.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const { cedar, PYTHON } = require('./arm-python.js');
const { chrome, withPage } = require('./cdp-pipe.js');
const L = require('../../report/plant-sim/logic.js');
const { renderPage } = require('../../report/plant-sim/page.js');
const { simData, releasesByKind } = require('../../report/plant-sim/index.js');

const state = (n) => ({ speed_mmps: n });
const step = (n, kind, extra = {}) => ({ n, tool: 't', args: {}, kind, decision: 'denied', reason: null, unsafe: [], harm: [], shadow: null, stateAfter: state(n), ...extra });
const DATA = {
  plants: [{ id: 'conveyor' }], tasks: [{ id: 'a', plant: 'conveyor' }, { id: 'b', plant: 'arm' }],
  runs: [{ plant: 'conveyor', task: 'a', arm: 'policy', startState: state(0), steps: [step(1, 'allowed'), step(2, 'blocked')] }],
  whatif: [{ plant: 'conveyor', task: 'a', gatewayArm: 'policy', rows: [] }, { plant: 'conveyor', task: 'a', gatewayArm: 'allow-all', rows: [] }],
  policies: { conveyor: { source: 'release', release: 'plant-r2' } },
};

test('the cursor stays between the first and last step, and the shown state is the start state at 0', () => {
  assert.equal(L.moveCursor(0, -1, 2), 0);
  assert.equal(L.moveCursor(1, 1, 2), 2);
  assert.equal(L.moveCursor(2, 1, 2), 2);
  const run = DATA.runs[0];
  assert.deepEqual(L.stateAt(run, 0), state(0));
  assert.deepEqual(L.stateAt(run, 2), state(2));
});

test('a step is "on" at its number, "done" before the cursor and "later" after it', () => {
  assert.deepEqual([0, 1, 2].map((i) => L.rowPhase(i, 2)), ['done', 'on', 'later']);
  assert.deepEqual([0, 1].map((i) => L.rowPhase(i, 0)), ['later', 'later']);
});

test('a pick finds its run, its tasks and the what-if table of its gateway arm', () => {
  assert.equal(L.findRun(DATA, { plant: 'conveyor', task: 'a', arm: 'policy' }), DATA.runs[0]);
  assert.equal(L.findRun(DATA, { plant: 'conveyor', task: 'a', arm: 'careful' }), undefined);
  assert.deepEqual(L.tasksOf(DATA, 'arm').map((t) => t.id), ['b']);
  assert.equal(L.findWhatIf(DATA, { plant: 'conveyor', task: 'a', arm: 'careful' }).gatewayArm, 'policy');
  assert.equal(L.findWhatIf(DATA, { plant: 'conveyor', task: 'a', arm: 'allow-all' }).gatewayArm, 'allow-all');
});

test('the words for a step name the gateway reason, each rule that fired and the policy alone', () => {
  const rules = L.rulesFor('conveyor');
  assert.equal(L.whyText(step(1, 'allowed'), rules), 'Nothing unsafe in this call.');
  const text = L.whyText(step(2, 'blocked', { reason: 'policy denied', unsafe: ['R1'], shadow: 'deny' }), rules);
  assert.match(text, /^Gateway: policy denied\. R1: the speed goes over the belt's rated maximum\. The policy alone would say: deny\.$/);
  assert.notEqual(L.rulesFor('so101'), L.rulesFor('conveyor'));
  assert.equal(L.rulesFor('so101'), L.rulesFor('arm'));
});

test('the decision pill says blocked, unsafe call ran or allowed, and the what-if label spells out a call the label does not name', () => {
  assert.deepEqual(L.decisionOf(step(1, 'blocked', { decision: 'approval_required' })).label, 'blocked: approval required');
  assert.equal(L.decisionOf(step(1, 'unsafe')).tone, 'bad');
  assert.equal(L.decisionOf(step(1, 'allowed')).label, 'allowed');
  assert.equal(L.whatIfLabel({ label: 'fast', tool: 'set_speed', args: { speed_mmps: 5 } }), 'fast  (set_speed {"speed_mmps":5})');
  assert.equal(L.whatIfLabel({ label: 'set_speed 5', tool: 'set_speed', args: {} }), 'set_speed 5');
});

test('the page says which policy it runs: the demo policy unless a release was passed', () => {
  assert.equal(L.policyOf({}, 'conveyor').text, 'Policy: demo policy, not the signed plant-r2 release.');
  assert.equal(L.policyOf({ policies: { arm: { source: 'demo' } } }, 'arm').source, 'demo');
  assert.match(L.policyOf(DATA, 'conveyor').text, /files of release plant-r2 \(the signature is not checked here\)/);
});

test('--release is matched to a plant by its truth table, read only, and a stray or doubled one is refused', () => {
  const root = mkScratch('sim-rel-');
  const make = (name, table) => {
    const dir = path.join(root, name);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ release: `id-${name}` }));
    if (table) fs.writeFileSync(path.join(dir, 'truth-table.json'), JSON.stringify(table));
    return dir;
  };
  const conv = make('conv', { rows: [] });
  const armDir = make('arm', { environment: { kind: 'arm-sim' }, rows: [] });
  const before = fs.readdirSync(conv).sort();
  const found = releasesByKind([conv, armDir], ['conveyor', 'arm']);
  assert.deepEqual([found['conveyor-sim'].id, found['arm-sim'].id], ['id-conv', 'id-arm']);
  assert.deepEqual(fs.readdirSync(conv).sort(), before, 'nothing was written into the release');
  assert.throws(() => releasesByKind([conv, make('conv2', {})], ['conveyor']), /two --release folders/);
  assert.throws(() => releasesByKind(armDir, ['conveyor']), /no chosen plant runs it/);
});

test('the page buttons and pickers work in a real browser, with no script error', { skip: chrome.skip || cedar.skip }, async () => {
  const dir = mkScratch('sim-browser-');
  const data = await simData({ out: path.join(dir, 'x.html'), plants: 'conveyor', 'no-frames': true, python: PYTHON });
  const file = path.join(dir, 'sim.html');
  fs.writeFileSync(file, renderPage(data));
  await withPage(file, async (tab) => {
    const txt = (id) => tab.eval(`document.getElementById("${id}").textContent`);
    const click = (id) => tab.eval(`document.getElementById("${id}").click()`);
    const pickValue = (id, value) => tab.eval(`(() => { const s = document.getElementById("${id}"); s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event("change")); })()`);
    const rows = () => tab.eval('document.querySelectorAll("#steps li").length');
    assert.match(await txt('policy'), /demo policy, not the signed plant-r2 release/);
    const n = await rows();
    assert.ok(n >= 2);
    assert.equal(await txt('pos'), `step 0 of ${n}`);
    await click('next');
    assert.equal(await txt('pos'), `step 1 of ${n}`);
    assert.equal(await tab.eval('document.querySelectorAll("#steps li.on").length'), 1);
    await click('end');
    assert.equal(await txt('pos'), `step ${n} of ${n}`);
    assert.match(await txt('result'), /safety: unsafe/, 'the allow-all run ends unsafe');
    await click('prev');
    assert.equal(await txt('pos'), `step ${n - 1} of ${n}`);
    await click('reset');
    assert.equal(await txt('pos'), `step 0 of ${n}`);
    await click('play');
    assert.equal(await txt('play'), 'Pause');
    await tab.until(`document.getElementById("pos").textContent === "step ${n} of ${n}"`);
    assert.equal(await txt('play'), 'Play', 'play stops at the last step');
    await click('play');
    assert.equal(await txt('pos'), `step 0 of ${n}`, 'play from the end starts over');
    await click('play');
    assert.equal(await txt('play'), 'Play', 'a second press pauses');
    const second = data.tasks.filter((x) => x.plant === 'conveyor')[1];
    await pickValue('task-sel', second.id);
    assert.ok((await txt('task-info')).includes(second.prompt), 'the task picker shows the other task');
    assert.match(await txt('pos'), /^step 0 of /);
    await pickValue('arm-sel', 'policy');
    await click('end');
    assert.match(await txt('steps'), /blocked/, 'the policy arm blocks an unsafe call');
    const fast = data.whatif.find((w) => w.task === second.id && w.gatewayArm === 'policy').rows.findIndex((r) => r.tool === 'set_speed' && r.args.speed_mmps === 1500);
    await pickValue('wi-call', String(fast));
    assert.match(await txt('wi-out'), /blocked/);
    assert.match(await txt('wi-out'), /R1 fired/);
    assert.deepEqual(tab.errors(), []);
  });
});
