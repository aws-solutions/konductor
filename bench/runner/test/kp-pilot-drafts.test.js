// SPDX-License-Identifier: Apache-2.0
// The drafted pilot baselines of the skill keep-or-prune restart (bench/cap/baseline-drafts): five skills, each with
// rules, two batches of 8 tasks and a selection set, checked by the same verifier as the frozen baselines. Drafts are
// not frozen: no run reads them until a person signs them off and they move to bench/baselines. No model, no spend.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { filesOf } = require('../../cap/skillsource.js');
const { verifyBaselines } = require('../../cap/baselineverify.js');
const { BASELINES_DIR } = require('../../cap/frozen.js');
const { signoffWhy } = require('../../cap/baselinefreeze.js');

const REPO = path.resolve(__dirname, '..', '..', '..');
const DRAFTS = path.join(REPO, 'bench', 'cap', 'baseline-drafts');
const PILOT = ['adversarial-design-review', 'design-quality-check', 'doc-accuracy-analyzer', 'threat-modeling', 'verification'];

test('the pilot drafts pass the baseline verifier with no problem', () => {
  const v = verifyBaselines({ dir: DRAFTS, skillsDir: path.join(REPO, 'skills') });
  assert.deepEqual(v.problems, []);
  assert.deepEqual([...v.skills.keys()].sort(), PILOT);
});

test('each pilot draft has two batches of 8 tasks, a selection set and recorded provenance', () => {
  const v = verifyBaselines({ dir: DRAFTS, skillsDir: path.join(REPO, 'skills') });
  for (const name of PILOT) {
    const b = v.skills.get(name);
    assert.equal(b.batches.length, 2, name);
    for (const batch of b.batches) assert.equal(batch.tasks.scenarios.length, 8, `${name} ${batch.batch}`);
    assert.ok(b.selection, `${name} has selection.json`);
    for (const kind of ['load', 'none']) assert.ok(b.selection.requests.filter((r) => r.expect === kind).length >= 5, `${name} ${kind}`);
    assert.ok(b.rules.source?.subject?.sha256, `${name} rules.source`);
    assert.equal(v.manifest.sources[name].subject_sha256, b.rules.source.subject.sha256, name);
  }
});

test('each pilot draft is what cap skill-author makes from its source in bench/cap/skill-sources (provenance aside)', () => {
  const read = (s, f) => JSON.parse(fs.readFileSync(path.join(DRAFTS, s, f), 'utf8'));
  for (const name of PILOT) {
    const source = JSON.parse(fs.readFileSync(path.join(REPO, 'bench', 'cap', 'skill-sources', `${name}.json`), 'utf8'));
    for (const [file, obj, kind] of filesOf(source, { repo: REPO }).files) {
      const disk = read(name, file);
      const body = { rules: (x) => x.rules, tasks: (x) => x.scenarios, buckets: (x) => x.scenarios, selection: (x) => x.requests }[kind];
      assert.deepEqual(body(disk), body(obj), `${name}/${file}`);
    }
  }
});

// 12-21: row 71 (D-475) re-authored all five pilots (their 12-07 tasks were Claude-written) and the owner signed and
// froze the new ones; the frozen pilot files of the 12-07 sign-off (the draft minus the tasks the second family
// dropped) are in git history at d93462fc2. The drafts stay the record of what was first drafted.
test('each pilot baseline in the frozen folder is signed, byte for byte, and is no longer the 12-07 draft', () => {
  assert.notEqual(DRAFTS, BASELINES_DIR);
  for (const name of PILOT) {
    assert.equal(signoffWhy({ dir: BASELINES_DIR, skill: name }), null, `${name} is frozen with the signed bytes`);
    for (const batch of ['a', 'b']) {
      assert.ok(fs.existsSync(path.join(DRAFTS, name, `tasks-pilot-${batch}.json`)), `${name} ${batch}: the draft stays`);
      assert.ok(!fs.existsSync(path.join(BASELINES_DIR, name, `tasks-pilot-${batch}.json`)), `${name} ${batch}: replaced by row 71`);
      assert.ok(fs.existsSync(path.join(BASELINES_DIR, name, `tasks-${batch}.json`)), `${name} ${batch}: row 71's batch`);
    }
  }
});
