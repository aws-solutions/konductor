// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-381: rekey.js rescores saved runs of one task on several answer keys, for free, and names the key of every score.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { mkScratch } = require('./scratch.js');
const { rekey, armMeans, savedRuns } = require('../../packs/konductor/scenarios/rekey.js');

const ID = 't2-dr-doc-ready-for-review';
const KEYS = [ID, `${ID}-v3`];
// One item of six on the right section, severity and a v3-only fix word ("99%", "60-second"): base 0, v3 3 of 20.
const K1 = [{ location: '2.1', severity: 'high', issue: 'The outcome is a feeling.', fix: 'State 99% of messages visible within 60-second.' }];

/** A test folder with saved runs: each { arm, rep, task, findings } becomes a run dir with result.json and workspace/REVIEW.md. */
function testFolder(root, name, runs) {
  const dir = path.join(root, name);
  for (const r of runs) {
    const run = path.join(dir, 'runs', r.task, r.arm, `r${r.rep}`, r.arm, r.task, String(r.rep));
    fs.mkdirSync(path.join(run, 'workspace'), { recursive: true });
    fs.writeFileSync(path.join(run, 'result.json'), JSON.stringify({ taskId: r.task, armId: r.arm, replicate: r.rep, hiddenTests: { passed: 0, total: 20 } }));
    fs.writeFileSync(path.join(run, 'workspace', 'REVIEW.md'), `# Review\n\n\`\`\`json\n${JSON.stringify(r.findings)}\n\`\`\`\n`);
  }
  return dir;
}

test('rekey grades each saved run of the task on every key and names the key of each score', () => {
  const root = mkScratch('rekey-');
  try {
    const a = testFolder(root, 'konductor-skillpr-x', [
      { arm: 'skillpr-x', rep: 1, task: ID, findings: K1 },
      { arm: 'skillpr-x', rep: 2, task: ID, findings: [] },
      { arm: 'skillpr-x', rep: 1, task: 't2-dr-rate-limits', findings: K1 },
    ]);
    assert.equal(savedRuns(a, ID).length, 2, 'only runs of the named task');
    const scratchDir = path.join(root, 'scratch');
    const rows = rekey({ batch: 't2', id: ID, keys: KEYS, testDirs: [a], scratchDir });
    assert.deepEqual(rows.map((r) => [r.test, r.arm, r.rep, r.scores[KEYS[0]].passed, r.scores[KEYS[1]].passed]), [
      ['skillpr-x', 'skillpr-x', 1, 0, 3],
      ['skillpr-x', 'skillpr-x', 2, 0, 0],
    ]);
    assert.ok(rows.every((r) => Object.keys(r.scores).join() === KEYS.join() && r.scores[KEYS[1]].total === 20));
    const [m] = armMeans(rows, KEYS);
    assert.deepEqual({ ...m, means: undefined }, { test: 'skillpr-x', arm: 'skillpr-x', runs: 2, means: undefined });
    assert.equal(m.means[KEYS[0]], 0);
    assert.equal(m.means[KEYS[1]], 0.075);
    const ws = path.join(a, 'runs', ID, 'skillpr-x', 'r1', 'skillpr-x', ID, '1', 'workspace');
    assert.deepEqual(fs.readdirSync(ws), ['REVIEW.md'], 'the saved workspace is only read');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('rekey refuses a key with no hidden dir', () => {
  assert.throws(() => rekey({ batch: 't2', id: ID, keys: [`${ID}-v9`], testDirs: [], scratchDir: os.tmpdir() }), /no hidden dir for key/);
});
