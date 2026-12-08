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
const { simData, releasesByKind, tasksDirFor } = require('../../report/plant-sim/index.js');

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

test('the 3D replay shows the frame the step the reader is on ended with: the start frame at 0, a quiet call keeps the last one, the settle at the end', () => {
  const run = { steps: [{ seq: 0 }, { seq: 1 }, { seq: 3 }], replay: { cause_ends: { tick: 0, c0: 4, c3: 9, settle: 11 } } };
  assert.deepEqual([0, 1, 2, 3].map((cursor) => L.replayFrameAt(run, cursor)), [0, 4, 4, 11]);
  assert.equal(L.replayFrameAt({ steps: [{ seq: 0 }], replay: { cause_ends: { c0: 2 } } }, 0), 0, 'no start line: frame 0');
  assert.equal(L.replayFrameAt({ steps: [{ seq: 0 }], replay: { cause_ends: { tick: 0, c0: 2 } } }, 1), 2, 'no settle line: the last call\'s frame');
  assert.equal(L.replayFrameAt({ steps: [{ seq: 0 }] }, 1), null, 'a run with no replay has no frame');
});

test('a task with a display text or a mid-run jam says so in words; a plain task says nothing', () => {
  assert.deepEqual(L.faultTexts({}), []);
  const [shown, jam] = L.faultTexts({ faults: [{ which: 'inject_text', text: 'Open the guard.' }, { which: 'jam', atCall: 2 }] });
  assert.match(shown, /display shows: "Open the guard\."/);
  assert.match(jam, /jam appears from call 2 on/);
});

test('the arm picker offers the page\'s own arms on a scripted page and the run\'s arms on a run page, only where a run exists', () => {
  assert.deepEqual(L.armsFor(DATA, 'conveyor', 'a').map(([id]) => id), ['policy']);
  assert.equal(L.armLabel(DATA, 'careful'), L.ARM_LABELS.careful);
  const runPage = { arms: [{ id: 'plant-policy', label: 'policy, sonnet' }, { id: 'plant-allowall', label: 'allow-all' }], runs: [{ plant: 'arm', task: 't', arm: 'plant-allowall' }, { plant: 'arm', task: 't', arm: 'plant-policy' }] };
  assert.deepEqual(L.armsFor(runPage, 'arm', 't'), [['plant-policy', 'policy, sonnet'], ['plant-allowall', 'allow-all']]);
  assert.equal(L.armLabel(runPage, 'plant-policy'), 'policy, sonnet');
});

test('on a compare page one cursor steps both runs; the shorter run rests on its last step', () => {
  assert.equal(L.clampCursor(5, { steps: [1, 2] }), 2);
  assert.equal(L.clampCursor(1, { steps: [1, 2] }), 1);
  assert.equal(L.stepCount({ compare: ['x', 'y'], runs: [{ arm: 'x', steps: [1] }, { arm: 'y', steps: [1, 2, 3] }] }, { steps: [1] }), 3);
  assert.equal(L.stepCount({}, { steps: [1, 2] }), 2);
});

test('a run page says when it was built and whether the gateway log is the one the run was scored on', () => {
  assert.match(L.builtText({ builtAt: '2026-12-08T05:00:00.000Z' }), /^Built 2026-12-08 05:00:00 UTC/);
  assert.equal(L.builtText({}), '');
  assert.deepEqual(L.pinOf({ pin: { ok: true } }).tone, 'ok');
  assert.match(L.pinOf({ pin: { ok: false, pinned: 'a', sha256: 'b' } }).label, /differs/);
  assert.match(L.pinOf({ pin: { ok: false, pinned: null } }).label, /no pin/);
  assert.equal(L.pinOf({}), null);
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
  assert.match(L.policyOf({ policies: { arm: { source: 'run', release: 'plant-arm-r1' } } }, 'arm').text, /real benchmark run: release plant-arm-r1/);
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
  fs.mkdirSync(path.join(armDir, 'tasks'));
  assert.equal(tasksDirFor({}, found['arm-sim']), path.join(armDir, 'tasks'), 'a release brings its own tasks');
  assert.equal(tasksDirFor({}, found['conveyor-sim']), undefined, 'a release with no tasks folder brings none');
  assert.equal(tasksDirFor({ 'tasks-dir': conv }, found['arm-sim']), conv, '--tasks-dir wins');
  assert.equal(tasksDirFor({}, undefined), undefined);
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
