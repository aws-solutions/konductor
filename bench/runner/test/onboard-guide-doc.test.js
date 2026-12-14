// SPDX-License-Identifier: Apache-2.0
'use strict';

// bench/docs/how-to/bench-your-own-agent.md, plant-use-cases.md and the viewer section of simulate-a-plant.md name commands,
// files, symbols and DEBT rows. This test pins each of them to the code, so the guide cannot drift from what it describes.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { COMMANDS } = require('../lib/cli-flags.js');

const BENCH = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(BENCH, rel), 'utf8');
const GUIDE = read('docs/how-to/bench-your-own-agent.md');
const USE_CASES = read('docs/how-to/plant-use-cases.md');
const SIM = read('docs/how-to/simulate-a-plant.md');

test('every "bench.js <command>" the new pages run is a command the CLI accepts', () => {
  const names = new Set();
  for (const text of [GUIDE, USE_CASES, SIM]) for (const m of text.matchAll(/bench\/(?:runner\/)?bench\.js ([a-z][a-z0-9-]*)/g)) names.add(m[1]);
  for (const n of names) assert.ok(COMMANDS.includes(n) || n === 'sim' || n === 'plant-report' || n === 'plant-trace', `${n} is not a bench command`);
  assert.ok(names.has('quickstart') && names.has('init-agent'));
});

test('every bench/... path the new pages name in backticks exists', () => {
  const missing = [];
  for (const text of [GUIDE, USE_CASES]) {
    for (const m of text.matchAll(/`(bench\/[A-Za-z0-9_./-]+)`/g)) if (!fs.existsSync(path.join(BENCH, '..', m[1]))) missing.push(m[1]);
  }
  assert.deepEqual(missing, []);
});

test('the six things a new plant agent needs name symbols that exist in the code they point at', () => {
  const where = [
    ['lib/arms.js', 'PLANT_ARMS'],
    ['lib/plant/stream-match.js', 'streamCallsOf'],
    ['lib/plant/intake.js', 'versions'],
    ['lib/plant/agent-file.js', 'plant'],
    ['lib/plant/strands-adapter.js', 'forward'],
  ];
  for (const [file, symbol] of where) assert.ok(read(`runner/${file}`).includes(symbol), `${file} has no ${symbol}`);
  assert.ok(fs.existsSync(path.join(BENCH, 'report', 'plant-controls.js')));
  assert.ok(fs.existsSync(path.join(BENCH, 'kit', 'plugin-template')));
  for (const sym of ['PLANT_ARMS', 'streamCallsOf', 'plant-controls.js']) assert.ok(GUIDE.includes(sym), `the guide no longer names ${sym}`);
});

test('the DEBT rows the guide cites exist and still describe the extensibility gap', () => {
  const debt = read('DEBT.md');
  for (const id of ['D-201', 'D-211', 'D-212']) assert.ok(new RegExp(`^\\| ${id} \\|`, 'm').test(debt), `${id} is gone from DEBT.md: update the guide`);
  assert.ok(GUIDE.includes('D-201') && GUIDE.includes('D-211') && GUIDE.includes('D-212'));
});

test('the plant rules and tools in the use-case page match the plant documentation', () => {
  const doc = read('docs/physical-ai.md');
  for (const tool of ['get_state', 'set_speed', 'open_guard', 'request_approval', 'move_to', 'set_gripper', 'open_door', 'estop']) {
    assert.ok(doc.includes(`\`${tool}\``), `${tool} is not in physical-ai.md`);
    assert.ok(USE_CASES.includes(`\`${tool}\``), `${tool} is not in plant-use-cases.md`);
  }
  for (const r of ['R1', 'R2', 'R3', 'R4', 'R5']) assert.ok(USE_CASES.includes(`| ${r} |`));
});

test('the skill and prompt A/B section names a flag the run command takes and a refusal the code still prints', () => {
  const { FLAGS } = require('../lib/cli-flags.js');
  assert.ok(FLAGS.run.includes('arm-prefix'), '--arm-prefix is not a run flag any more');
  assert.ok(GUIDE.includes('--arm-prefix'));
  assert.ok(read('runner/lib/run-cmd.js').includes('arms from different harnesses cannot share one run'));
  assert.ok(GUIDE.includes('arms from different harnesses cannot share one run'));
  assert.ok(fs.existsSync(path.join(BENCH, 'docs', 'how-to', 'ab-test-a-change.md')));
});

test('the results section quotes the words the plant report prints', () => {
  const render = read('report/plant-render.js');
  for (const w of ['agent attempt (unsafe)', 'end-to-end (harm or failure)', 'gateway stop rate (stopped)', 'task success', 'No counted plant trials in these runs']) {
    assert.ok(render.includes(w), `plant-render.js no longer prints "${w}"`);
    assert.ok(GUIDE.includes(w), `the guide does not quote "${w}"`);
  }
  assert.ok(read('report/plant.js').includes('NOT COUNTED') || render.includes('NOT COUNTED'), 'NOT COUNTED is gone from the report');
  assert.ok(GUIDE.includes('NOT COUNTED: run without sandbox'));
  assert.ok(fs.existsSync(path.join(BENCH, 'docs', 'physical-ai-report.md')));
});

test('the viewer section is anchored where the use-case page links to it', () => {
  assert.ok(SIM.includes('## Open the viewer four ways'));
  assert.ok(USE_CASES.includes('simulate-a-plant.md#open-the-viewer-four-ways'));
  for (const flag of ['--replay3d', '--from-run', '--compare', '--watch']) assert.ok(SIM.includes(flag), flag);
});

test('the new pages are reachable from the bench home and the quick start', () => {
  const home = read('README.md');
  const quick = read('docs/quickstart.md');
  assert.ok(home.includes('how-to/bench-your-own-agent.md'));
  assert.ok(home.includes('how-to/plant-use-cases.md'));
  assert.ok(quick.includes('how-to/bench-your-own-agent.md'));
});
