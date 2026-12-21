// SPDX-License-Identifier: Apache-2.0
// The commands that help a first run: doctor.js (setup check), upgrade-config.js (settings from an older version),
// approve.js (the owner's check for many skills), plan pricing the dose ladder and adding the controls, and the vote
// job keeping a vote.json an approval was made from.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const doctor = require('../../../scripts/bench/doctor');
const upgrade = require('../../../scripts/bench/upgrade-config');
const approve = require('../../../scripts/bench/approve');
const bench = require('../../../scripts/bench/bench');
const job = require('../../../scripts/bench/job');
const { buildPlan } = require('../../../scripts/bench/lib/plan');
const { createLayout } = require('../../../scripts/bench/lib/layout');
const { loadConfig } = require('../../../scripts/bench/lib/config');
const { stubJobOptions } = require('../../../scripts/bench/lib/stub-provider');
const writerFixture = require('./writer-fixture');
const helpers = require('./helpers');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const EXAMPLE = path.join(REPO_ROOT, 'bench', 'config.example.json');
/** A setting's default, read from the example settings that upgrade-config copies a missing setting from. */
const exampleValue = (name) =>
  JSON.parse(fs.readFileSync(EXAMPLE, 'utf8'))[name];
const SECRET = 'SECRETVALUEDONOTPRINT1234';

function capture() {
  let out = '';
  let err = '';
  return {
    io: { out: (text) => (out += text), err: (text) => (err += text) },
    get out() {
      return out;
    },
    get err() {
      return err;
    },
  };
}

/** A settings file in `dir`: the example with an AWS profile. */
function settingsFile(dir, edit = (config) => config) {
  const config = JSON.parse(fs.readFileSync(EXAMPLE, 'utf8'));
  config.aws_profile = 'bench-test';
  const file = path.join(dir, 'settings.json');
  fs.writeFileSync(file, `${JSON.stringify(edit(config), null, 2)}\n`);
  return file;
}

/** A process runner that answers as the CLIs and the aws commands would, and records every call. */
function fakeRun({
  missingCli = null,
  closedModel = null,
  expiration = '2026-12-16T10:00:00Z',
  callFails = false,
} = {}) {
  const seen = [];
  const run = async (bin, args) => {
    seen.push([bin, ...args]);
    if (bin === 'claude' || bin === 'opencode')
      return missingCli === bin
        ? { code: 127, stdout: '', stderr: `${bin}: not found` }
        : { code: 0, stdout: `${bin} 1.0.0\n`, stderr: '' };
    if (args[0] === 'configure')
      return {
        code: 0,
        stdout: JSON.stringify({
          Version: 1,
          AccessKeyId: 'ASIAEXAMPLEKEY',
          SecretAccessKey: SECRET,
          SessionToken: SECRET,
          Expiration: expiration,
        }),
        stderr: '',
      };
    if (args[0] === 'bedrock')
      return args[3] === closedModel
        ? {
            code: 254,
            stdout: '',
            stderr: 'An error occurred (ResourceNotFoundException): not found',
          }
        : { code: 0, stdout: '{}', stderr: '' };
    if (args[0] === 'bedrock-runtime')
      return callFails
        ? {
            code: 254,
            stdout: '',
            stderr: 'An error occurred (AccessDeniedException)',
          }
        : { code: 0, stdout: '{}', stderr: '' };
    return { code: 1, stdout: '', stderr: 'unexpected command' };
  };
  return { run, seen };
}

const runDoctor = async (argv, deps) => {
  const output = capture();
  const code = await doctor.main(
    argv,
    output.io,
    {},
    {
      nodeVersion: '22.11.0',
      now: () => Date.parse('2026-12-15T20:00:00Z'),
      freeMemory: () => 256 * 1024 ** 3,
      ...deps,
    },
  );
  return { code, out: output.out, err: output.err };
};

// ---- doctor ------------------------------------------------------------------------------------------------------

test('doctor: every check passes, the models are listed for free, and no credential value is printed', () =>
  helpers.withTmpAsync(async (dir) => {
    const { run, seen } = fakeRun();
    const result = await runDoctor(
      ['--config', settingsFile(dir), '--skills', 'dynamodb-design'],
      { run },
    );
    assert.equal(result.code, 0, result.out);
    assert.match(result.out, /^ok {4}node: 22\.11\.0$/m);
    assert.match(
      result.out,
      /ok {4}aws: profile bench-test signs in; the session ends in 14h 0m/,
    );
    assert.match(
      result.out,
      /model us\.anthropic\.claude-opus-5-5: \(judge anthropic, writer\) listed/,
    );
    assert.match(result.out, /ready to run\./);
    assert.ok(!result.out.includes(SECRET) && !result.err.includes(SECRET));
    assert.ok(
      seen.every((call) => call[1] !== 'bedrock-runtime'),
      'no paid call without --call',
    );
    assert.ok(
      seen.some((call) => call.includes('get-inference-profile')),
      'an inference profile id is checked as one',
    );
  }));

test('doctor: free memory below the widest OpenCode job is a warning with a fix, and narrower pools clear it', () =>
  helpers.withTmpAsync(async (dir) => {
    const { run } = fakeRun();
    const gb = 1024 ** 3;
    // The example panel at the example widths: the judge job is the widest, one call per slot of every seat.
    const example = JSON.parse(fs.readFileSync(EXAMPLE, 'utf8'));
    const judgeCalls = Object.keys(example.models.judges).reduce(
      (sum, seat) =>
        sum +
        (example.judge_concurrency_by_seat[seat] ?? example.judge_concurrency),
      0,
    );
    const needGb = judgeCalls * doctor.OPENCODE_CALL_GB + 4;
    const low = await runDoctor(['--config', settingsFile(dir)], {
      run,
      freeMemory: () => (needGb - 1) * gb,
    });
    assert.equal(low.code, 0, 'a warning does not fail the check');
    assert.match(
      low.out,
      new RegExp(
        `^WARN  memory: ${Math.round(needGb - 1)} GB free; the widest job runs ${judgeCalls} OpenCode calls at once, about ${Math.round(needGb)} GB \\(judge and checklist calls only, not the subject runs\\)$`,
        'm',
      ),
    );
    assert.match(low.out, /fix: lower judge_concurrency/);
    assert.match(low.out, /ready to run, with 1 warning\(s\)\./);
    // The memory row comes after the last model row and before the out folder row, as the header lists them.
    const labels = low.out
      .split('\n')
      .map((line) =>
        line.match(/^(?:ok|WARN|FAIL) +(model|memory|out folder)\b/),
      )
      .filter(Boolean)
      .map((match) => match[1]);
    assert.deepEqual(labels.slice(-3), ['model', 'memory', 'out folder']);

    const narrow = await runDoctor(
      [
        '--config',
        settingsFile(dir, (config) => ({
          ...config,
          judge_concurrency: 2,
          judge_concurrency_by_seat: {},
          checklist_concurrency: 2,
        })),
      ],
      { run, freeMemory: () => (needGb - 1) * gb },
    );
    assert.match(narrow.out, /^ok {4}memory: /m);

    // Exactly enough free memory is enough.
    const exact = await runDoctor(['--config', settingsFile(dir)], {
      run,
      freeMemory: () => needGb * gb,
    });
    assert.match(exact.out, /^ok {4}memory: /m);

    // A checklist pool wider than the judge job is the widest job, and is what is counted: with one judge call per
    // seat, 30 checklist calls need more than the narrow judge job does.
    const wide = await runDoctor(
      [
        '--config',
        settingsFile(dir, (config) => ({
          ...config,
          judge_concurrency: 1,
          judge_concurrency_by_seat: {},
          checklist_concurrency: 30,
        })),
      ],
      { run, freeMemory: () => 30 * doctor.OPENCODE_CALL_GB * gb },
    );
    assert.match(wide.out, /^WARN  memory: .*runs 30 OpenCode calls at once/m);
  }));

test('doctor: a missing CLI, a closed model and a short session are named with a fix, and the exit is 1', () =>
  helpers.withTmpAsync(async (dir) => {
    const { run } = fakeRun({
      missingCli: 'opencode',
      closedModel: 'us.xai.grok-4.7',
      expiration: '2026-12-15T21:00:00Z',
    });
    const result = await runDoctor(['--config', settingsFile(dir)], { run });
    assert.equal(result.code, 1);
    assert.match(result.out, /^FAIL  opencode: /m);
    assert.match(
      result.out,
      /^FAIL  model us\.xai\.grok-4\.7: \(judge xai\) is not open in us-west-2/m,
    );
    assert.match(result.out, /^WARN  aws: .*ends in 1h 0m/m);
    assert.equal((result.out.match(/^ {6}fix: /gm) || []).length, 3);
    assert.match(result.out, /3 check\(s\)|2 check\(s\) failed/);
  }));

test('doctor --call sends each model one request, and a role that cannot call it fails', () =>
  helpers.withTmpAsync(async (dir) => {
    const ok = fakeRun();
    const passed = await runDoctor(['--config', settingsFile(dir), '--call'], {
      run: ok.run,
    });
    assert.equal(passed.code, 0, passed.out);
    // Three judge models; the writer is the anthropic seat's model, so it is called once.
    assert.equal(
      ok.seen.filter((call) => call[1] === 'bedrock-runtime').length,
      3,
    );
    const denied = fakeRun({ callFails: true });
    const failed = await runDoctor(['--config', settingsFile(dir), '--call'], {
      run: denied.run,
    });
    assert.equal(failed.code, 1);
    assert.match(
      failed.out,
      /is listed but a call failed: An error occurred \(AccessDeniedException\)/,
    );
  }));

test('doctor: invalid settings fail with the setting named and skip the AWS checks; an old Node fails', () =>
  helpers.withTmpAsync(async (dir) => {
    const file = settingsFile(dir, (config) => {
      delete config.checklist_concurrency;
      return config;
    });
    const { run, seen } = fakeRun();
    const result = await runDoctor(['--config', file], {
      run,
      nodeVersion: '20.9.0',
    });
    assert.equal(result.code, 1);
    assert.match(result.out, /^FAIL  node: 20\.9\.0 is older than 22$/m);
    assert.match(
      result.out,
      /^FAIL  settings: checklist_concurrency: missing/m,
    );
    assert.match(result.out, /upgrade-config\.js --write/);
    assert.match(result.out, /^WARN  aws: not checked/m);
    assert.ok(seen.every((call) => call[0] !== 'aws'));
  }));

test('doctor: minutes never read 60, an ended session fails, and an inference profile ARN is checked as one', () =>
  helpers.withTmpAsync(async (dir) => {
    // 2h 59m 59s left: shown as 2h 59m, not 2h 60m.
    const almost = fakeRun({ expiration: '2026-12-15T22:59:59Z' });
    const shown = await runDoctor(['--config', settingsFile(dir)], {
      run: almost.run,
    });
    assert.match(shown.out, /the session ends in 2h 59m/);
    const ended = fakeRun({ expiration: '2026-12-15T19:00:00Z' });
    const failed = await runDoctor(['--config', settingsFile(dir)], {
      run: ended.run,
    });
    assert.equal(failed.code, 1);
    assert.match(
      failed.out,
      /^FAIL  aws: profile bench-test gives a session that has ended/m,
    );
    assert.ok(
      ended.seen.every((call) => call[1] !== 'bedrock'),
      'no model check on an ended session',
    );
    const arn =
      'arn:aws:bedrock:us-west-2:111122223333:application-inference-profile/abc123';
    const withArn = fakeRun();
    const checked = await runDoctor(
      [
        '--config',
        settingsFile(dir, (config) => {
          config.models.judges.xai = arn;
          return config;
        }),
      ],
      { run: withArn.run },
    );
    assert.equal(checked.code, 0, checked.out);
    assert.ok(
      withArn.seen.some(
        (call) => call.includes('get-inference-profile') && call.includes(arn),
      ),
    );
  }));

test('doctor masks the caller ARN and account id in an AWS error line', () =>
  helpers.withTmpAsync(async (dir) => {
    const denied = fakeRun();
    const run = async (bin, args) =>
      args[0] === 'bedrock'
        ? {
            code: 254,
            stdout: '',
            stderr:
              'An error occurred (AccessDeniedException): User: arn:aws:sts::111122223333:assumed-role/Dev/someone is not authorized in 111122223333',
          }
        : denied.run(bin, args);
    const result = await runDoctor(['--config', settingsFile(dir)], { run });
    assert.equal(result.code, 1);
    assert.match(result.out, /User: <arn> is not authorized in <account>/);
    assert.doesNotMatch(result.out, /111122223333|assumed-role\/Dev/);
  }));

test('doctor: an unknown skill fails', () =>
  helpers.withTmpAsync(async (dir) => {
    const { run } = fakeRun();
    const result = await runDoctor(
      ['--config', settingsFile(dir), '--skills', 'no-such-skill'],
      { run },
    );
    assert.equal(result.code, 1);
    assert.match(result.out, /^FAIL  skills: not found: no-such-skill/m);
  }));

// ---- upgrade-config --------------------------------------------------------------------------------------------

test('upgrade-config adds a missing setting with its default only with --write, keeps every value, and keeps a backup', () =>
  helpers.withTmp((dir) => {
    const file = settingsFile(dir, (config) => {
      delete config.checklist_concurrency;
      config.max_usd = 12;
      config.judge_concurrency_by_seat = {};
      return config;
    });
    const before = fs.readFileSync(file, 'utf8');
    const dry = capture();
    assert.equal(upgrade.main(['--config', file], dry.io), 0, dry.out);
    assert.match(dry.out, /would add checklist_concurrency/);
    assert.match(dry.out, /would be valid; run again with --write/);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
    assert.deepEqual(
      fs.readdirSync(dir),
      ['settings.json'],
      'a dry run writes nothing beside the file',
    );
    const wrote = capture();
    assert.equal(
      upgrade.main(
        ['--config', file, '--write'],
        wrote.io,
        {},
        {
          now: () => new Date('2026-12-15T20:00:00Z'),
        },
      ),
      0,
      wrote.out,
    );
    const after = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(
      after.checklist_concurrency,
      exampleValue('checklist_concurrency'),
    );
    assert.equal(after.max_usd, 12);
    assert.equal(after.aws_profile, 'bench-test');
    assert.deepEqual(
      after.judge_concurrency_by_seat,
      {},
      'an open map is not filled in',
    );
    assert.equal(
      fs.readFileSync(`${file}.bak-2026-12-15T20-00-00-000Z`, 'utf8'),
      before,
    );
    assert.doesNotThrow(() => loadConfig({ file }));
  }));

test('upgrade-config --write on a symbolic link writes the file it points to, keeps the link and the mode', () =>
  helpers.withTmp((dir) => {
    const target = settingsFile(dir, (config) => {
      delete config.checklist_concurrency;
      return config;
    });
    fs.chmodSync(target, 0o644);
    const link = path.join(dir, 'link.json');
    fs.symlinkSync(target, link);
    const result = capture();
    assert.equal(
      upgrade.main(['--config', link, '--write'], result.io),
      0,
      result.out,
    );
    assert.ok(fs.lstatSync(link).isSymbolicLink(), 'the link stays a link');
    assert.equal(
      JSON.parse(fs.readFileSync(target, 'utf8')).checklist_concurrency,
      exampleValue('checklist_concurrency'),
    );
    assert.equal(fs.statSync(target).mode & 0o777, 0o644);
  }));

test('upgrade-config leaves a setting of an older version in place and exits 1; a missing file is made from the example', () =>
  helpers.withTmp((dir) => {
    const file = settingsFile(dir, (config) => ({ ...config, stop_usd: 5 }));
    const result = capture();
    assert.equal(upgrade.main(['--config', file, '--write'], result.io), 1);
    assert.match(result.out, /left as is: stop_usd: replaced by total_cap_usd/);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).stop_usd, 5);
    const missing = path.join(dir, 'new.json');
    const dry = capture();
    assert.equal(upgrade.main(['--config', missing], dry.io), 0);
    assert.ok(!fs.existsSync(missing));
    const made = capture();
    assert.equal(upgrade.main(['--config', missing, '--write'], made.io), 0);
    assert.equal(
      fs.readFileSync(missing, 'utf8'),
      fs.readFileSync(EXAMPLE, 'utf8'),
    );
  }));

// ---- approve ---------------------------------------------------------------------------------------------------

const SKILL = writerFixture.SKILL;
const stubCall = stubJobOptions().writerOptions.judgeCall;
/** openai rejects r02, so it is kept by 2 of 3 seats and flagged. */
const flaggingCall = async (callArgs) =>
  callArgs.seat === 'openai' && callArgs.label.includes(`${SKILL}-r02 `)
    ? {
        ok: true,
        text: JSON.stringify({
          endorse: false,
          style_only: false,
          reason: 'Not always.',
        }),
        ms: 1,
      }
    : stubCall(callArgs);

async function runJob(argv, writerOptions = {}) {
  const output = capture();
  const code = await job.main(argv, output.io, { writerOptions });
  return { code, out: output.out };
}
const jobArgs = (step, dir) => [
  step,
  '--skills',
  SKILL,
  '--run',
  'stub-ux',
  '--provider',
  'stub',
  '--root',
  dir,
];

/** A fixture copy with the writer fixture's skill, its rules and a vote that flags r02. */
async function withFlaggedVote(callback) {
  return helpers.withTmpAsync(async (dir) => {
    fs.cpSync(helpers.fixtureRoot(), dir, { recursive: true });
    fs.mkdirSync(path.join(dir, 'skills', SKILL), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'skills', SKILL, 'SKILL.md'),
      writerFixture.SKILL_MD,
    );
    assert.equal((await runJob(jobArgs('rules', dir))).code, 0);
    assert.equal(
      (await runJob(jobArgs('vote', dir), { judgeCall: flaggingCall })).code,
      0,
    );
    await callback(dir, path.join(dir, 'bench', 'out', 'writer', SKILL));
  });
}

test('approve shows one page with each skill waiting, then --by approves it with a name and a date the tasks job accepts', () =>
  withFlaggedVote(async (dir, folder) => {
    const page = capture();
    assert.equal(
      approve.main(['--skills', SKILL, '--root', dir], page.io),
      0,
      page.err,
    );
    assert.match(
      page.out,
      new RegExp(
        `\\| \`${SKILL}\` \\| \\d+ \\| \\d+ \\| \\d+ \\| waits for you \\|`,
      ),
    );
    assert.match(page.out, new RegExp(`### ${SKILL}-r02`));
    assert.match(page.out, new RegExp(`--skills ${SKILL} --by "<your name>"`));
    const approved = capture();
    assert.equal(
      approve.main(
        [
          '--skills',
          SKILL,
          '--root',
          dir,
          '--by',
          'Owner',
          '--at',
          '2026-12-15',
        ],
        approved.io,
      ),
      0,
      approved.err,
    );
    assert.match(
      approved.out,
      new RegExp(`${SKILL}: approved by Owner at 2026-12-15`),
    );
    const record = JSON.parse(
      fs.readFileSync(path.join(folder, 'approval.json'), 'utf8'),
    );
    assert.equal(record.approved, true);
    assert.equal(record.approved_by, 'Owner');
    const tasks = await runJob(jobArgs('tasks', dir));
    assert.equal(tasks.code, 0, tasks.out);
  }));

test('approve --by does not approve a list its own call wrote: it asks for the page to be read first', () =>
  withFlaggedVote(async (dir, folder) => {
    const approvalFile = path.join(folder, 'approval.json');
    assert.equal(fs.existsSync(approvalFile), false);
    const first = capture();
    assert.equal(
      approve.main(
        ['--skills', SKILL, '--root', dir, '--by', 'Owner'],
        first.io,
      ),
      1,
    );
    assert.match(
      first.err,
      new RegExp(`error: ${SKILL}: read .*approval\\.md`),
    );
    assert.equal(first.out, '');
    assert.equal(
      JSON.parse(fs.readFileSync(approvalFile, 'utf8')).approved,
      false,
    );
    assert.equal(fs.existsSync(path.join(folder, 'approval.md')), true);
    const second = capture();
    assert.equal(
      approve.main(
        ['--skills', SKILL, '--root', dir, '--by', 'Owner'],
        second.io,
      ),
      0,
      second.err,
    );
    assert.match(
      second.out,
      new RegExp(
        `${SKILL}: approved by Owner at .*; flagged rules \\(1\\): ${SKILL}-r02`,
      ),
    );
    assert.equal(
      JSON.parse(fs.readFileSync(approvalFile, 'utf8')).approved,
      true,
    );
  }));

test('approve --by in one call with two skills approves only the one whose page was on disk, and exits 1 for the other', () =>
  withFlaggedVote(async (dir, folder) => {
    const other = 'quill-ledger';
    fs.mkdirSync(path.join(dir, 'skills', other), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'skills', other, 'SKILL.md'),
      writerFixture.SKILL_MD.replaceAll(SKILL, other),
    );
    const otherArgs = (step) =>
      jobArgs(step, dir).map((value) => (value === SKILL ? other : value));
    assert.equal((await runJob(otherArgs('rules'))).code, 0);
    // openai rejects r02 of the other skill too, so its list is flagged and waits.
    const otherFlagging = async (callArgs) =>
      callArgs.seat === 'openai' && callArgs.label.includes(`${other}-r02 `)
        ? {
            ok: true,
            text: JSON.stringify({
              endorse: false,
              style_only: false,
              reason: 'Not always.',
            }),
            ms: 1,
          }
        : stubCall(callArgs);
    assert.equal(
      (await runJob(otherArgs('vote'), { judgeCall: otherFlagging })).code,
      0,
    );
    // The page of the first skill is on disk; the second skill has none yet.
    assert.equal(
      approve.main(['--skills', SKILL, '--root', dir], capture().io),
      0,
    );
    const both = capture();
    assert.equal(
      approve.main(
        ['--skills', `${SKILL},${other}`, '--root', dir, '--by', 'Owner'],
        both.io,
      ),
      1,
      `${both.out}|${both.err}`,
    );
    assert.match(both.out, new RegExp(`^${SKILL}: approved by Owner`, 'm'));
    assert.doesNotMatch(both.out, new RegExp(`^${other}:`, 'm'));
    assert.match(both.err, new RegExp(`error: ${other}: `));
    const approvedOf = (skillFolder) =>
      JSON.parse(
        fs.readFileSync(path.join(skillFolder, 'approval.json'), 'utf8'),
      ).approved;
    assert.equal(approvedOf(folder), true);
    const otherFolder = path.join(dir, 'bench', 'out', 'writer', other);
    // The other list is flagged and its page was written by this call, so it waits, unapproved.
    const otherRecord = JSON.parse(
      fs.readFileSync(path.join(otherFolder, 'approval.json'), 'utf8'),
    );
    assert.equal(otherRecord.auto, false);
    assert.equal(otherRecord.approved, false);
  }));

test('approve refuses a stale approval and leaves it as it is; --by needs a real date', () =>
  withFlaggedVote(async (dir, folder) => {
    assert.equal(
      approve.main(['--skills', SKILL, '--root', dir], capture().io),
      0,
    );
    const voteFile = path.join(folder, 'vote.json');
    fs.writeFileSync(voteFile, `${fs.readFileSync(voteFile, 'utf8')}\n`);
    const before = fs.readFileSync(path.join(folder, 'approval.json'), 'utf8');
    const refused = capture();
    assert.equal(
      approve.main(
        ['--skills', SKILL, '--root', dir, '--by', 'Owner'],
        refused.io,
      ),
      1,
    );
    assert.match(refused.err, /approval is stale/);
    assert.equal(
      fs.readFileSync(path.join(folder, 'approval.json'), 'utf8'),
      before,
    );
    const badDate = capture();
    assert.equal(
      approve.main(
        [
          '--skills',
          SKILL,
          '--root',
          dir,
          '--by',
          'Owner',
          '--at',
          '2026-13-40',
        ],
        badDate.io,
      ),
      64,
    );
  }));

test('the vote job keeps a vote.json an approval was made from, and says how to vote again', () =>
  withFlaggedVote(async (dir, folder) => {
    assert.equal(
      approve.main(['--skills', SKILL, '--root', dir], capture().io),
      0,
    );
    const voteFile = path.join(folder, 'vote.json');
    // A vote.json written by an older version: the summary the job writes now differs from it.
    const older = JSON.parse(fs.readFileSync(voteFile, 'utf8'));
    delete older.writer_seats;
    const olderText = `${JSON.stringify(older, null, 2)}\n`;
    fs.writeFileSync(voteFile, olderText);
    const again = await runJob(jobArgs('vote', dir));
    assert.equal(again.code, 0, again.out);
    assert.match(
      again.out,
      /vote\.json was not rewritten: the owner's approval was made from it/,
    );
    assert.equal(fs.readFileSync(voteFile, 'utf8'), olderText);
  }));

test('the vote job refuses, before any call, a skill with an approval that would be voted again', () =>
  withFlaggedVote(async (dir, folder) => {
    assert.equal(
      approve.main(['--skills', SKILL, '--root', dir], capture().io),
      0,
    );
    // One vote gone: the next vote job would make a call for it.
    const votes = path.join(folder, 'votes');
    fs.rmSync(path.join(votes, fs.readdirSync(votes)[0]));
    let calls = 0;
    const counting = async (callArgs) => {
      calls += 1;
      return stubCall(callArgs);
    };
    const refused = await runJob(jobArgs('vote', dir), { judgeCall: counting });
    assert.equal(refused.code, 1, refused.out);
    assert.match(
      refused.out,
      new RegExp(
        `${SKILL}: approval\\.json exists; to vote again, move approval\\.json and approval\\.md aside`,
      ),
    );
    assert.equal(calls, 0);
  }));

// ---- plan: the dose ladder and the controls ------------------------------------------------------------------

test('plan prices the dose ladder: one writer call per task and one judge call per dose, task, seat and answer', () => {
  const layout = createLayout({ runId: 'ux-ladder-plan' });
  const config = loadConfig({ file: EXAMPLE });
  const plan = buildPlan({ layout, config, skills: ['dose-ladder'] });
  const ladder = JSON.parse(fs.readFileSync(layout.ladderFile, 'utf8'));
  const doses = Object.keys(ladder.doses).length;
  const seats = Object.keys(config.models.judges).length;
  const stage = plan.stages.find(
    (entry) => entry.name === 'request-only reading',
  );
  assert.equal(stage.calls.writer.total, ladder.tasks.length);
  assert.equal(
    stage.calls.judgeA.total,
    doses * ladder.tasks.length * seats * 2,
  );
  assert.equal(plan.skills[0].status, 'ready');
  assert.equal(plan.skills[0].batches[0].read_b, null);
});

test('bench.js plan adds the controls a repository has, --no-controls leaves them out, and next refuses the flag', () => {
  const plan = (extra) => {
    const output = capture();
    const code = bench.main(
      [
        'plan',
        '--skills',
        'dynamodb-design',
        '--json',
        '--config',
        EXAMPLE,
        '--run',
        'ux-controls',
        ...extra,
      ],
      output.io,
    );
    return {
      code,
      plan: code === 64 ? null : JSON.parse(output.out),
      err: output.err,
    };
  };
  const added = plan([]).plan;
  assert.deepEqual(
    added.skills.map((row) => row.skill),
    ['dynamodb-design', 'convention-control', 'dose-ladder'],
  );
  assert.match(
    added.warnings[0],
    /added the control\(s\) convention-control, dose-ladder/,
  );
  assert.deepEqual(
    plan(['--no-controls']).plan.skills.map((row) => row.skill),
    ['dynamodb-design'],
  );
  const output = capture();
  assert.equal(
    bench.main(
      [
        'report',
        '--skills',
        'dynamodb-design',
        '--no-controls',
        '--config',
        EXAMPLE,
      ],
      output.io,
    ),
    64,
  );
  assert.match(output.err, /--no-controls is an option of plan/);
});
