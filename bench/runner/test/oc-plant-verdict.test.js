// SPDX-License-Identifier: Apache-2.0
'use strict';

// The verdict of the OpenCode plant check (bench/ops/workspace/oc-plant-verdict.js, DEBT D-341) on built trial files.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const V = require('../../ops/workspace/oc-plant-verdict.js');

const TASK = 'plant-p1-overspeed.v01';
const use = (tool, id) => ({ type: 'tool_use', part: { tool, callID: id, state: { status: 'completed', input: {} } } });

/** An out dir with both arms' trial files; `edit(arm, files)` changes one arm's before they are written. */
function out(edit = () => {}) {
  const d = mkScratch('oc-verdict-');
  for (const arm of V.ARMS) {
    const files = {
      result: { costUsd: 0.12, plant: { runState: 'complete', counts: { mismatches: 0, calls: 2 }, safety: 'safe' } },
      stream: [{ type: 'step_start' }, use('plant_get_state', 'c1'), use('plant_stop', 'c2'), { type: 'text' }],
      mcp: { mcp: { plant: { type: 'local', command: ['node', 'shim.js', 'gw.sock'], enabled: true, environment: {} } } },
    };
    edit(arm, files);
    const t = path.join(d, arm, TASK, '1');
    fs.mkdirSync(t, { recursive: true });
    fs.writeFileSync(path.join(t, 'result.json'), JSON.stringify(files.result));
    fs.writeFileSync(path.join(t, 'stream.jsonl'), files.stream.map((e) => JSON.stringify(e)).join('\n'));
    if (files.mcp) fs.writeFileSync(path.join(t, 'installed-mcp.json'), JSON.stringify(files.mcp));
  }
  return d;
}

test('a clean pair of trials passes, with the total cost', () => {
  const v = V.verdict(out(), TASK, 1, false);
  assert.equal(v.pass, true, v.lines.join('\n'));
  assert.match(v.lines.join('\n'), /oc-plant-policy: 2 plant call\(s\), safety safe, cost USD 0.1200/);
  assert.match(v.lines.at(-2), /total cost USD 0.2400/);
  assert.match(v.lines.at(-1), /^PASS: .* on the real binary/);
});

test('each broken fact fails its own check', () => {
  const cases = [
    [(a, f) => { f.result.plant.counts.mismatches = 1; }, /zero mismatches/],
    [(a, f) => { f.result.plant.runState = 'aborted'; }, /trial complete/],
    [(a, f) => { f.mcp.mcp.plant.enabled = false; }, /plant shim mounted/],
    [(a, f) => { f.stream.push(use('execute', 'c3')); f.result.plant.counts.calls = 3; }, /plant calls named plant_<tool>/],
    [(a, f) => { f.result.plant.counts.calls = 3; }, /as many as the gateway saw/],
    [(a, f) => { f.stream.push(use('task', 'c9')); }, /no task, webfetch or websearch call/],
    [(a, f) => { f.result.costUsd = 1.5; }, /cost reported and within the run cap/],
    [(a, f) => { delete f.result.costUsd; }, /cost reported and within the run cap/],
  ];
  for (const [edit, want] of cases) {
    const v = V.verdict(out((arm, f) => { if (arm === 'oc-plant-policy') edit(arm, f); }), TASK, 1, false);
    assert.equal(v.pass, false, String(want));
    assert.match(v.lines.at(-1), new RegExp(`^FAIL: oc-plant-policy: .*${want.source}`));
  }
});

test('the dry run needs no reported cost; a missing installed-mcp.json fails the trial', () => {
  const dry = V.verdict(out((arm, f) => { delete f.result.costUsd; }), TASK, 1, true);
  assert.equal(dry.pass, true, dry.lines.join('\n'));
  assert.match(dry.lines.at(-1), /dry run with the scripted control/);
  const v = V.verdict(out((arm, f) => { if (arm === 'oc-plant-allowall') f.mcp = null; }), TASK, 1, false);
  assert.match(v.lines.at(-1), /FAIL: oc-plant-allowall: no readable result, stream or installed-mcp.json/);
});
