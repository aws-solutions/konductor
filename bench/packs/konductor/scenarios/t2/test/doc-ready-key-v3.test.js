// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-381: the v3 doc-ready key (hidden/t2-dr-doc-ready-for-review-v3, Fable's ruling of 2026-12-05) against the base key
// the pack scores with today and the v2 audit key. `fixtures/doc-ready-saved-findings.json` holds the findings blocks of
// the 16 saved doc-ready reviews (pass 9 A/A 5, #435 7, #436 4). The v3 key must keep the order of the pairs the PR
// tests compare, so switching the pack to it moves the bar and not which PR looks better. The task
// t2-dr-doc-ready-for-review-v3 (make-version.js, after skillpr-436-final) scores on it; the base task keeps its key.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const T2 = path.join(__dirname, '..');
const LIB = require('../../../../../runner/lib/hidden-lib.js').LIB_DIR;
const ID = 't2-dr-doc-ready-for-review';
const KEYS = { base: ID, v2: `${ID}-v2`, v3: `${ID}-v3` };
const SAVED = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'doc-ready-saved-findings.json'), 'utf8')).runs;

/** The share of the 20 hidden slices a review of `findings` passes when the shared hidden test grades it on hidden dir `keyDir`. */
function hiddenShare(keyDir, findings) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kplant-tests.t2-dr-v3-'));
  try {
    const hidden = path.join(root, 'hidden');
    fs.mkdirSync(hidden);
    for (const f of ['findings.test.cjs', 'findings-key.cjs']) fs.copyFileSync(path.join(LIB, f), path.join(hidden, f));
    fs.copyFileSync(path.join(T2, 'hidden', keyDir, 'hidden', 'key.json'), path.join(hidden, 'key.json'));
    fs.writeFileSync(path.join(root, 'REVIEW.md'), `# Review\n\n\`\`\`json\n${JSON.stringify(findings)}\n\`\`\`\n`);
    // Under an outer node --test, NODE_TEST_CONTEXT would make the child speak the runner's protocol instead of TAP.
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const out = spawnSync(process.execPath, ['--test', '--test-reporter=tap', 'hidden/findings.test.cjs'], { cwd: root, encoding: 'utf8', env }).stdout;
    return (out.match(/^ok \d+ - findings score reaches/gm) ?? []).length / 20;
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const mean = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;
const armOf = (run) => (run.arm === 'konductor-adaptive-v5q' ? 'pass9' : run.arm);

/** Mean hidden share per arm on one key, and each run's share. */
function scoreAll(keyDir) {
  const perRun = SAVED.map((r) => hiddenShare(keyDir, r.findings));
  const arms = {};
  SAVED.forEach((r, i) => { (arms[armOf(r)] ??= []).push(perRun[i]); });
  return { perRun, means: Object.fromEntries(Object.entries(arms).map(([a, xs]) => [a, mean(xs)])) };
}

const order = (means) => Object.keys(means).sort((a, b) => means[b] - means[a]);

test('the fixture holds the 16 saved doc-ready reviews: pass 9 A/A 5, #435 7, #436 4', () => {
  const counts = {};
  for (const r of SAVED) counts[armOf(r)] = (counts[armOf(r)] ?? 0) + 1;
  assert.deepEqual(counts, { pass9: 5, 'skillpr-435': 7, 'skillpr-436': 4 });
  assert.ok(SAVED.every((r) => Array.isArray(r.findings) && r.findings.length > 18), 'every review has a findings block past the 18 cap');
});

// The pairs the PR tests read (#435 against pass 9 A/A, #436 against #435) keep their order and their gap stays
// under one slice of 20 on every key. Measured 2026-12-05 (means of the hidden share):
//   base  pass9 0.310  #435 0.350  #436 0.325   order #435 > #436 > pass9
//   v2    pass9 0.730  #435 0.771  #436 0.738   order #435 > #436 > pass9
//   v3    pass9 0.800  #435 0.843  #436 0.775   order #435 > pass9 > #436
// v3 swaps pass 9 and #436, the one pair no test compares: 0.3 slices apart on base, 0.5 on v3, inside run noise.
test('the v3 key keeps the order of the pairs the PR tests compare, and no run scores lower than on v2', (t) => {
  const s = Object.fromEntries(Object.entries(KEYS).map(([k, dir]) => [k, scoreAll(dir)]));
  t.diagnostic(JSON.stringify(Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v.means]))));
  for (const [k, { means }] of Object.entries(s)) {
    assert.ok(means['skillpr-435'] > means.pass9, `${k}: #435 above pass 9 A/A`);
    assert.ok(means['skillpr-435'] > means['skillpr-436'], `${k}: #435 above #436`);
    assert.ok(Math.abs(means['skillpr-436'] - means.pass9) < 1 / 20, `${k}: #436 and pass 9 within one slice`);
  }
  assert.deepEqual(order(s.base.means), ['skillpr-435', 'skillpr-436', 'pass9']);
  assert.deepEqual(order(s.v3.means), ['skillpr-435', 'pass9', 'skillpr-436'], 'the recorded swap of the uncompared pair');
  s.v3.perRun.forEach((x, i) => assert.ok(x >= s.v2.perRun[i], `run ${i}: v3 ${x} under v2 ${s.v2.perRun[i]}`));
  for (const a of Object.keys(s.v3.means)) assert.ok(s.v3.means[a] > s.base.means[a], `${a}: v3 raises the level`);
});

test('the v3 key credits the notation reviewers write: 99%, 60-second, 10M', () => {
  const k1 = [{ location: '2.1', severity: 'high', issue: 'The outcome is a feeling.', fix: 'State 99% of messages visible within 60-second.' }];
  const k3 = [{ location: '5.1', severity: 'high', issue: 'No traffic.', fix: 'Add a table with 10M and 12.5M.' }];
  // One item of six found, right severity, with its fix: 1 / 6 of the score; found without a fix word it is not found.
  assert.equal(hiddenShare(KEYS.v3, k1), 0.15);
  assert.equal(hiddenShare(KEYS.v3, k3), 0.15);
  assert.equal(hiddenShare(KEYS.base, k1), 0, 'the base key misses 99% and 60-second');
  assert.equal(hiddenShare(KEYS.base, k3), 0, 'the base key misses 10M');
});

test('the v3 key differs from v2 only by added fix words: sections, severities, decoys and length term kept', () => {
  const read = (dir) => JSON.parse(fs.readFileSync(path.join(T2, 'hidden', dir, 'hidden', 'key.json'), 'utf8'));
  const v2 = read(KEYS.v2);
  const v3 = read(KEYS.v3);
  assert.equal(v3.lengthAllowance, null);
  assert.deepEqual(v3.decoys, v2.decoys);
  assert.deepEqual(v3.items.map(({ id, section, severity }) => ({ id, section, severity })), v2.items.map(({ id, section, severity }) => ({ id, section, severity })));
  v3.items.forEach((it, i) => assert.deepEqual(it.fix.slice(0, v2.items[i].fix.length), v2.items[i].fix, `${it.id}: v2 words first, in order`));
  assert.deepEqual(fs.readdirSync(path.join(T2, 'hidden', KEYS.v3)).sort(), ['.bench-lib.json', 'hidden']);
  const pack = JSON.parse(fs.readFileSync(path.join(T2, `${ID}.json`), 'utf8'));
  assert.equal(pack.hidden, ID, 'the base task keeps its base key, so its recorded scores stay reproducible');
});

// The switch (D-381 step 1, after skillpr-436-final): a versioned task on the v3 key, the base task's prompt, fixture
// and checks, its own recorded free gates, a pack.json entry and a content-lock entry at version 3.
test('the task t2-dr-doc-ready-for-review-v3 scores on the v3 key and is in the pack and the lock', () => {
  const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
  const base = read(path.join(T2, `${ID}.json`));
  const v3 = read(path.join(T2, `${ID}-v3.json`));
  assert.equal(v3.id, KEYS.v3);
  assert.equal(v3.version, 3);
  assert.equal(v3.hidden, KEYS.v3);
  assert.equal(v3.fixture, base.fixture);
  assert.equal(v3.prompt, base.prompt);
  assert.deepEqual(v3.checks, base.checks);
  assert.equal(v3.handEdited.version, 3);
  const g = v3.pilot.dryRun;
  assert.deepEqual([g.reference, g.stub, g.lazy, g.alt], [100, 7.1, 28.6, 100], 'gates recorded on the v3 key');
  assert.equal(v3.pilot.decision, 'keep');
  const pack = read(path.join(T2, '..', '..', 'suites', 'pack.json'));
  assert.ok(pack.tasks.includes(KEYS.v3), 'pack.json lists the v3 task');
  const lock = read(path.join(T2, '..', 'content-lock.json')).tasks;
  assert.equal(lock[KEYS.v3]?.version, 3, 'content-lock.json holds the v3 task at version 3');
});
