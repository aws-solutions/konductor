// SPDX-License-Identifier: Apache-2.0
// The last step of the rules writer: from the writer files of a stub run to bench/baselines/<skill>/ and the
// manifest, with its refusals.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const job = require('../../../scripts/bench/job');
const finish = require('../../../scripts/bench/finish-baseline');
const manifest = require('../../../scripts/bench/baseline-manifest');
const writerBaseline = require('../../../scripts/bench/lib/writer-baseline');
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
const noVersion = {
  readVersion: async () => null,
  readDirty: async () => false,
};
const quiet = { out: () => {}, err: () => {} };
const checkPasses = (dir) =>
  manifest.main(['check', '--root', dir], quiet) === 0;

/** Every file under `folder` as { relative path: text }. */
function snapshot(folder) {
  const files = {};
  for (const name of fs.readdirSync(folder, { recursive: true }).sort()) {
    const file = path.join(folder, name);
    if (fs.statSync(file).isFile()) files[name] = fs.readFileSync(file, 'utf8');
  }
  return files;
}

/** A system error as fs would throw it. */
function ioError(syscall) {
  return Object.assign(new Error(`EIO: i/o error, ${syscall}`), {
    code: 'EIO',
    syscall,
  });
}

/** Adds an old batch `old` to the skill's baseline and puts it on record in the manifest. */
function addOldBatch(dir) {
  const folder = path.join(dir, 'bench', 'baselines', SKILL);
  for (const suffix of ['.json', '.buckets.json']) {
    const data = JSON.parse(
      fs.readFileSync(path.join(folder, `tasks-rules-w1${suffix}`), 'utf8'),
    );
    fs.writeFileSync(
      path.join(folder, `tasks-old${suffix}`),
      `${JSON.stringify({ ...data, batch: 'old' }, null, 2)}\n`,
    );
  }
  assert.equal(manifest.main(['write', '--root', dir], quiet), 0);
}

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

test('--config gives the target_sections the sets are checked against, and a bad settings file is a usage error', () =>
  withWriterFiles(async (dir) => {
    const settings = path.join(dir, 'other-settings.json');
    const example = JSON.parse(
      fs.readFileSync(path.join(dir, 'bench', 'config.json'), 'utf8'),
    );
    fs.writeFileSync(
      settings,
      JSON.stringify({
        ...example,
        target_sections: {
          [SKILL]: { sections: ['No Such Label'], min_distinct: 1 },
        },
      }),
    );
    const listed = await run(
      finish.main,
      finishArgs(dir, ['--dry-run', '--config', settings]),
      noVersion,
    );
    assert.equal(listed.code, 1, listed.out);
    assert.match(
      listed.err,
      /target_sections\.[a-z-]+ names "No Such Label", which SKILL\.md does not list as a bullet label/,
    );
    // Without --config the checkout's own settings apply; their target_sections has no entry for this skill.
    const own = await run(
      finish.main,
      finishArgs(dir, ['--dry-run']),
      noVersion,
    );
    assert.equal(own.code, 0, own.err);
    fs.writeFileSync(settings, '{}');
    const bad = await run(
      finish.main,
      finishArgs(dir, ['--dry-run', '--config', settings]),
      noVersion,
    );
    assert.equal(bad.code, 64);
    // A file from an older version, with no target_sections, is refused with the command that adds it.
    const older = { ...example };
    delete older.target_sections;
    fs.writeFileSync(settings, JSON.stringify(older));
    const old = await run(
      finish.main,
      finishArgs(dir, ['--dry-run', '--config', settings]),
      noVersion,
    );
    assert.equal(old.code, 64);
    assert.match(old.err, /target_sections: missing/);
    assert.match(
      old.err,
      new RegExp(
        `upgrade-config\\.js --config ${settings.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} --write adds the missing settings`,
      ),
    );
  }));

test('without --config the checkout bench/config.json gives the target_sections', () =>
  withWriterFiles(async (dir) => {
    const own = path.join(dir, 'bench', 'config.json');
    const settings = JSON.parse(fs.readFileSync(own, 'utf8'));
    const writeTargets = (sections) =>
      fs.writeFileSync(
        own,
        JSON.stringify({
          ...settings,
          target_sections: { [SKILL]: { sections, min_distinct: 1 } },
        }),
      );
    writeTargets(['No Such Label']);
    const listed = await run(
      finish.main,
      finishArgs(dir, ['--dry-run']),
      noVersion,
    );
    assert.equal(listed.code, 1, listed.out);
    assert.match(
      listed.err,
      /names "No Such Label", which SKILL\.md does not list as a bullet label/,
    );
  }));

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

test('an edit to vote.json after the approval makes the approval stale', () =>
  withWriterFiles(async (dir) => {
    const voteFile = path.join(
      dir,
      'bench',
      'out',
      'writer',
      SKILL,
      'vote.json',
    );
    fs.writeFileSync(voteFile, `${fs.readFileSync(voteFile, 'utf8')}\n`);
    const stale = await run(finish.main, finishArgs(dir), noVersion);
    assert.equal(stale.code, 1);
    assert.match(stale.err, /approval is stale/);
    assert.ok(!fs.existsSync(path.join(dir, 'bench', 'baselines', SKILL)));
  }));

test('with two skills, a problem in one writes nothing for either and lists no skill', () =>
  withWriterFiles(async (dir) => {
    const baselines = path.join(dir, 'bench', 'baselines');
    const before = snapshot(baselines);
    const refused = await run(
      finish.main,
      ['--skills', `${SKILL},pantry-note`, '--root', dir],
      noVersion,
    );
    assert.equal(refused.code, 1);
    assert.match(refused.err, /pantry-note: /);
    assert.deepEqual(lastJson(refused.out).skills, []);
    assert.equal(lastJson(refused.out).manifest, 'unchanged');
    assert.deepEqual(snapshot(baselines), before);
  }));

test('a write that fails part way puts every file back, for a new skill and for --replace', () =>
  withWriterFiles(async (dir) => {
    const baselines = path.join(dir, 'bench', 'baselines');
    const before = snapshot(baselines);
    let calls = 0;
    // The first set renames two files and then fails; the writes that put files back go through.
    const failingSet = (files) => {
      calls += 1;
      if (calls > 1) return writerBaseline.writeFiles(files);
      writerBaseline.writeFiles(files.slice(0, 2));
      throw ioError('rename');
    };
    const failed = await run(finish.main, finishArgs(dir), {
      ...noVersion,
      writeSet: failingSet,
    });
    assert.equal(failed.code, 74);
    assert.match(failed.err, /cannot write file/);
    assert.doesNotMatch(failed.err, /could not be put back/);
    assert.deepEqual(snapshot(baselines), before);
    assert.ok(checkPasses(dir));

    assert.equal((await run(finish.main, finishArgs(dir), noVersion)).code, 0);
    addOldBatch(dir);
    const written = snapshot(baselines);
    const replaceFailed = await run(
      finish.main,
      finishArgs(dir, ['--replace']),
      {
        ...noVersion,
        writeManifestFile: () => {
          throw ioError('rename');
        },
      },
    );
    assert.equal(replaceFailed.code, 74);
    assert.deepEqual(snapshot(baselines), written);
    assert.ok(checkPasses(dir));
  }));

test("a run leaves other skills' files and manifest entries as they were, and prints only its own warnings", () =>
  withWriterFiles(async (dir) => {
    // A changed SKILL.md of another skill gives that skill a stale-rules warning in every manifest check.
    const brewSkill = path.join(dir, 'skills', 'brew-log', 'SKILL.md');
    fs.writeFileSync(
      brewSkill,
      `${fs.readFileSync(brewSkill, 'utf8')}\nchanged\n`,
    );
    const baselines = path.join(dir, 'bench', 'baselines');
    const othersOf = (files) =>
      Object.fromEntries(
        Object.entries(files).filter(
          ([name]) => !name.startsWith(`${SKILL}/`) && name !== 'MANIFEST.json',
        ),
      );
    const manifestOthers = () =>
      Object.fromEntries(
        Object.entries(
          JSON.parse(
            fs.readFileSync(path.join(baselines, 'MANIFEST.json'), 'utf8'),
          ).files,
        ).filter(([name]) => !name.startsWith(`${SKILL}/`)),
      );
    const filesBefore = othersOf(snapshot(baselines));
    const entriesBefore = manifestOthers();
    const written = await run(finish.main, finishArgs(dir), noVersion);
    assert.equal(written.code, 0, written.err);
    assert.deepEqual(othersOf(snapshot(baselines)), filesBefore);
    assert.deepEqual(manifestOthers(), entriesBefore);
    assert.match(
      fs.readFileSync(brewSkill, 'utf8'),
      /changed/,
      'the other skill keeps its stale rules',
    );
    assert.doesNotMatch(written.err, /brew-log/);
    assert.doesNotMatch(written.out, /warning:/);
  }));

test('an exclusion record for a removed or rewritten batch of the skill gets a warning', () =>
  withWriterFiles(async (dir) => {
    assert.equal((await run(finish.main, finishArgs(dir), noVersion)).code, 0);
    addOldBatch(dir);
    const folder = path.join(dir, 'bench', 'baselines', SKILL);
    const [firstId] = JSON.parse(
      fs.readFileSync(path.join(folder, 'tasks-rules-w1.json'), 'utf8'),
    ).scenarios.map((scenario) => scenario.id);
    const record = {
      id: firstId,
      scales: ['outcome'],
      reason: 'the checklist writer could not make a checklist',
      date: '2026-12-15',
    };
    fs.writeFileSync(
      path.join(dir, 'bench', 'exclusions.json'),
      `${JSON.stringify({
        format_version: 1,
        batches: {
          old: { scenarios: [record] },
          'rules-w1': { scenarios: [record] },
        },
      })}\n`,
    );
    const replaced = await run(
      finish.main,
      finishArgs(dir, ['--replace']),
      noVersion,
    );
    assert.equal(replaced.code, 0, replaced.err);
    assert.match(
      replaced.err,
      new RegExp(
        `warning: ${SKILL}: .*${firstId} of batch old, which this step removes`,
      ),
    );
    assert.match(
      replaced.err,
      new RegExp(
        `warning: ${SKILL}: .*${firstId} of batch rules-w1, and this step writes new tasks`,
      ),
    );
  }));

test('a malformed exclusions file is refused and nothing is written', () =>
  withWriterFiles(async (dir) => {
    fs.writeFileSync(
      path.join(dir, 'bench', 'exclusions.json'),
      '{"format_version": 1, "batches": {"x": {}}}\n',
    );
    const refused = await run(finish.main, finishArgs(dir), noVersion);
    assert.equal(refused.code, 1);
    assert.match(refused.err, /error: exclusions\.json: /);
    assert.ok(!fs.existsSync(path.join(dir, 'bench', 'baselines', SKILL)));
  }));

test('a skill name that is not a safe file name is a usage error', async () => {
  const result = await run(finish.main, ['--skills', '../../x'], noVersion);
  assert.equal(result.code, 64);
  assert.match(result.err, /not a skill name/);
});

test('skills_version is the skills commit, or "uncommitted" when the skill folder has changes', () =>
  withWriterFiles(async (dir) => {
    const commit = 'a'.repeat(40);
    const tasksFile = path.join(
      dir,
      'bench',
      'baselines',
      SKILL,
      'tasks-rules-w1.json',
    );
    const versionOf = () =>
      JSON.parse(fs.readFileSync(tasksFile, 'utf8')).skills_version;
    const clean = await run(finish.main, finishArgs(dir), {
      readVersion: async () => commit,
      readDirty: async () => false,
    });
    assert.equal(clean.code, 0, clean.err);
    assert.equal(versionOf(), commit);
    const dirty = await run(finish.main, finishArgs(dir, ['--replace']), {
      readVersion: async () => commit,
      readDirty: async () => true,
    });
    assert.equal(dirty.code, 0, dirty.err);
    assert.equal(versionOf(), 'uncommitted');
  }));

test('hasUncommittedChanges reads git status of the skill folders', () =>
  helpers.withTmpAsync(async (dir) => {
    const skillDir = path.join(dir, 'skills', 'a');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), 'a\n');
    assert.equal(await finish.hasUncommittedChanges(dir, [skillDir]), true);
    const git = (...args) =>
      execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore' });
    git('init', '-q');
    git('add', '.');
    git(
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.com',
      'commit',
      '-qm',
      'a',
    );
    assert.equal(await finish.hasUncommittedChanges(dir, [skillDir]), false);
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), 'b\n');
    assert.equal(await finish.hasUncommittedChanges(dir, [skillDir]), true);
  }));
