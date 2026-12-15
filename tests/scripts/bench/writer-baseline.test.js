// SPDX-License-Identifier: Apache-2.0
// The last step of the rules writer: from the writer files of a stub run to bench/baselines/<skill>/ and the
// manifest, with its refusals.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const job = require('../../../scripts/bench/job');
const finish = require('../../../scripts/bench/finish-baseline');
const manifest = require('../../../scripts/bench/baseline-manifest');
const writerFixture = require('./writer-fixture');
const helpers = require('./helpers');

const SKILL = writerFixture.SKILL;

async function run(main, argv, extra) {
  let out = '';
  let err = '';
  const io = { out: (text) => (out += text), err: (text) => (err += text) };
  const code = await main(argv, io, process.env, extra);
  return { code, out, err };
}
const lastJson = (out) => JSON.parse(out.trim().split('\n').at(-1));
const finishArgs = (dir, extra = []) => [
  '--skills',
  SKILL,
  '--root',
  dir,
  ...extra,
];
const noVersion = { readVersion: async () => null };

/** A fixture copy with the writer fixture's skill, a manifest, and the writer files of a stub run of all three steps. */
async function withWriterFiles(callback) {
  return helpers.withTmpAsync(async (dir) => {
    fs.cpSync(helpers.fixtureRoot(), dir, { recursive: true });
    fs.mkdirSync(path.join(dir, 'skills', SKILL), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'skills', SKILL, 'SKILL.md'),
      writerFixture.SKILL_MD,
    );
    assert.equal(
      manifest.main(['write', '--root', dir], { out: () => {}, err: () => {} }),
      0,
    );
    for (const step of ['rules', 'vote', 'tasks']) {
      const ran = await run(job.main, [
        step,
        '--skills',
        SKILL,
        '--run',
        'stub-writer',
        '--provider',
        'stub',
        '--root',
        dir,
      ]);
      assert.equal(ran.code, 0, `${step}: ${ran.err}`);
    }
    await callback(dir);
  });
}

test('a dry run writes nothing; a run writes the baseline and the manifest, which then pass the check', () =>
  withWriterFiles(async (dir) => {
    const folder = path.join(dir, 'bench', 'baselines', SKILL);
    const dry = await run(
      finish.main,
      finishArgs(dir, ['--dry-run']),
      noVersion,
    );
    assert.equal(dry.code, 0, dry.err);
    assert.equal(lastJson(dry.out).manifest, 'not written');
    assert.ok(!fs.existsSync(folder));
    const written = await run(finish.main, finishArgs(dir), noVersion);
    assert.equal(written.code, 0, written.err);
    assert.deepEqual(fs.readdirSync(folder).sort(), [
      'rules.json',
      'tasks-rules-w1.buckets.json',
      'tasks-rules-w1.json',
      'tasks-rules-w2.buckets.json',
      'tasks-rules-w2.json',
    ]);
    const tasksFile = JSON.parse(
      fs.readFileSync(path.join(folder, 'tasks-rules-w1.json'), 'utf8'),
    );
    assert.equal(tasksFile.batch, 'rules-w1');
    assert.equal(tasksFile.skills_version, 'uncommitted');
    assert.equal(tasksFile.scenarios.length, 8);
    assert.equal(
      manifest.main(['check', '--root', dir], { out: () => {}, err: () => {} }),
      0,
    );
  }));

test('an existing baseline is refused without --replace; --replace removes its old batches', () =>
  withWriterFiles(async (dir) => {
    const folder = path.join(dir, 'bench', 'baselines', SKILL);
    assert.equal((await run(finish.main, finishArgs(dir), noVersion)).code, 0);
    // An old batch of the skill, put on record in the manifest, as a baseline from an earlier writer would be.
    fs.copyFileSync(
      path.join(folder, 'tasks-rules-w1.json'),
      path.join(folder, 'tasks-old.json'),
    );
    const old = JSON.parse(
      fs.readFileSync(path.join(folder, 'tasks-old.json'), 'utf8'),
    );
    fs.writeFileSync(
      path.join(folder, 'tasks-old.json'),
      `${JSON.stringify({ ...old, batch: 'old' }, null, 2)}\n`,
    );
    fs.copyFileSync(
      path.join(folder, 'tasks-rules-w1.buckets.json'),
      path.join(folder, 'tasks-old.buckets.json'),
    );
    const buckets = JSON.parse(
      fs.readFileSync(path.join(folder, 'tasks-old.buckets.json'), 'utf8'),
    );
    fs.writeFileSync(
      path.join(folder, 'tasks-old.buckets.json'),
      `${JSON.stringify({ ...buckets, batch: 'old' }, null, 2)}\n`,
    );
    assert.equal(
      manifest.main(['write', '--root', dir], { out: () => {}, err: () => {} }),
      0,
    );
    const refused = await run(finish.main, finishArgs(dir), noVersion);
    assert.equal(refused.code, 1);
    assert.match(refused.err, /already has a baseline/);
    const replaced = await run(
      finish.main,
      finishArgs(dir, ['--replace']),
      noVersion,
    );
    assert.equal(replaced.code, 0, replaced.err);
    const result = lastJson(replaced.out).skills[0];
    assert.equal(result.replaced, true);
    assert.deepEqual(result.removed, [
      'tasks-old.buckets.json',
      'tasks-old.json',
    ]);
    assert.ok(!fs.existsSync(path.join(folder, 'tasks-old.json')));
    assert.equal(
      manifest.main(['check', '--root', dir], { out: () => {}, err: () => {} }),
      0,
    );
  }));

test('nothing is written when the baselines do not match the manifest, or when a batch is missing or outdated', () =>
  withWriterFiles(async (dir) => {
    const folder = path.join(dir, 'bench', 'baselines', SKILL);
    const brewRules = path.join(
      dir,
      'bench',
      'baselines',
      'brew-log',
      'rules.json',
    );
    const original = fs.readFileSync(brewRules, 'utf8');
    fs.writeFileSync(brewRules, `${original}\n`);
    const edited = await run(finish.main, finishArgs(dir), noVersion);
    assert.equal(edited.code, 1);
    assert.match(edited.err, /do not match MANIFEST\.json before this step/);
    fs.writeFileSync(brewRules, original);
    const writer = path.join(dir, 'bench', 'out', 'writer', SKILL, 'tasks');
    fs.renameSync(path.join(writer, 'w2.json'), path.join(dir, 'w2.json'));
    const missing = await run(finish.main, finishArgs(dir), noVersion);
    assert.equal(missing.code, 1);
    assert.match(missing.err, /w2\.json is not written/);
    const record = JSON.parse(
      fs.readFileSync(path.join(dir, 'w2.json'), 'utf8'),
    );
    fs.writeFileSync(
      path.join(writer, 'w2.json'),
      JSON.stringify({
        ...record,
        basis: { ...record.basis, rules_sha256: '0'.repeat(64) },
      }),
    );
    const outdated = await run(finish.main, finishArgs(dir), noVersion);
    assert.equal(outdated.code, 1);
    assert.match(outdated.err, /written from other rules or another vote/);
    assert.ok(!fs.existsSync(folder));
  }));

test('a control skill and a skill without an approved list are refused', () =>
  withWriterFiles(async (dir) => {
    const approvalFile = path.join(
      dir,
      'bench',
      'out',
      'writer',
      SKILL,
      'approval.json',
    );
    const record = JSON.parse(fs.readFileSync(approvalFile, 'utf8'));
    fs.writeFileSync(
      approvalFile,
      JSON.stringify({ ...record, approved: false, auto: false }),
    );
    const unapproved = await run(finish.main, finishArgs(dir), noVersion);
    assert.equal(unapproved.code, 1);
    assert.match(unapproved.err, /wait for the owner/);
    const control = await run(
      finish.main,
      ['--skills', 'convention-control', '--root', dir],
      noVersion,
    );
    assert.equal(control.code, 1);
    assert.match(control.err, /control skill/);
  }));

test('--skills is required', async () => {
  const result = await run(finish.main, [], noVersion);
  assert.equal(result.code, 64);
  assert.match(result.err, /--skills is required/);
});
