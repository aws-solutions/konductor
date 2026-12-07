// SPDX-License-Identifier: Apache-2.0
'use strict';

// buildReferenceRuns lays each scenario task's reference solution over its fixture as a run folder (arm `reference`) the
// judge can read, so a judge pass can score the reference against the task's expert key (D-141). Free: no model call.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { buildReferenceRuns } = require('../../judge/reference-run.js');
const { validateResult } = require('../../runner/lib/result.js');

const write = (p, t) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t); };

function scenarios() {
  const dir = fs.mkdtempSync(path.join(process.env.KIROCREW_SCRATCH || os.tmpdir(), 'mate-refrun-'));
  const s = path.join(dir, 'scenarios');
  write(path.join(s, 't9', 't9-x.json'), JSON.stringify({ id: 't9-x', fixture: 'fx-x', prompt: 'p' }));
  write(path.join(s, 't9', 'fixtures', 'fx-x', 'a.txt'), 'fixture a');
  write(path.join(s, 't9', 'fixtures', 'fx-x', 'b.txt'), 'fixture b');
  write(path.join(s, 't9', 'solutions', 't9-x', 'b.txt'), 'reference b');
  write(path.join(s, 't9', 'solutions', 't9-x', 'docs', 'c.md'), 'reference c');
  write(path.join(s, 't9', 't9-nosol.json'), JSON.stringify({ id: 't9-nosol', prompt: 'p' }));
  return { dir, s };
}

test('the reference overlays the fixture and the folder has what the judge reads', () => {
  const { dir, s } = scenarios();
  const out = path.join(dir, 'run');
  const r = buildReferenceRuns({ scenariosDir: s, tasks: ['t9-x'], out });
  assert.deepEqual(r.tasks, ['t9-x']);
  const ws = path.join(out, 'reference', 't9-x', '1', 'workspace');
  assert.equal(fs.readFileSync(path.join(ws, 'a.txt'), 'utf8'), 'fixture a');
  assert.equal(fs.readFileSync(path.join(ws, 'b.txt'), 'utf8'), 'reference b');
  assert.equal(fs.readFileSync(path.join(ws, 'docs', 'c.md'), 'utf8'), 'reference c');
  const res = JSON.parse(fs.readFileSync(path.join(out, 'reference', 't9-x', '1', 'result.json'), 'utf8'));
  assert.deepEqual([res.armId, res.taskId, res.replicate, res.status], ['reference', 't9-x', 1, 'success']);
  assert.deepEqual(validateResult(res), []);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, 'run-config.json'), 'utf8')).taskIds, ['t9-x']);
  assert.match(fs.readFileSync(path.join(out, 'reference', 't9-x', '1', 'stream.jsonl'), 'utf8'), /runFinished/);
  fs.rmSync(dir, { recursive: true });
});

test('a task with no solution, an unknown task or an existing folder is refused with the task named', () => {
  const { dir, s } = scenarios();
  assert.throws(() => buildReferenceRuns({ scenariosDir: s, tasks: ['t9-nosol'], out: path.join(dir, 'r1') }), /t9-nosol: no solutions\/t9-nosol/);
  assert.throws(() => buildReferenceRuns({ scenariosDir: s, tasks: ['t9-nope'], out: path.join(dir, 'r2') }), /t9-nope: no scenario task/);
  fs.mkdirSync(path.join(dir, 'r3'));
  assert.throws(() => buildReferenceRuns({ scenariosDir: s, tasks: ['t9-x'], out: path.join(dir, 'r3') }), /already exists/);
  assert.throws(() => buildReferenceRuns({ scenariosDir: s, tasks: [], out: path.join(dir, 'r4') }), /no task/);
  fs.rmSync(dir, { recursive: true });
});
