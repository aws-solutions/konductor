// SPDX-License-Identifier: Apache-2.0
// The rules and vote jobs, end to end through job.js with the stub provider on a copy of the fixture repo: dry run,
// both steps, resume, the refusals, and the spend projection.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const job = require('../../../scripts/bench/job');
const { stubJobOptions } = require('../../../scripts/bench/lib/stub-provider');
const writerJob = require('../../../scripts/bench/lib/writer-job');
const { sha256 } = require('../../../scripts/bench/lib/provenance');
const helpers = require('./helpers');

const SKILLS = 'brew-log,pantry-note';
const canTestPermissions =
  process.platform !== 'win32' && process.getuid?.() !== 0;
const permissionSkip = {
  skip: canTestPermissions
    ? false
    : 'a permission test needs a user who cannot write everywhere, and Windows ignores chmod',
};

async function runJob(argv, writerOptions = {}) {
  let out = '';
  let err = '';
  const code = await job.main(
    argv,
    {
      out: (text) => (out += text),
      err: (text) => (err += text),
    },
    { writerOptions },
  );
  const lines = out.trim().split('\n');
  return { code, out, err, last: JSON.parse(lines.at(-1) || '{}') };
}

const args = (name, root, extra = []) => [
  name,
  '--skills',
  SKILLS,
  '--run',
  'stub-writer',
  '--provider',
  'stub',
  '--root',
  root,
  ...extra,
];

test('rules then vote, on the stub: rules.json, every vote, vote.json and rule-list.md; a second run makes no call', () =>
  helpers.withTmpAsync(async (dir) => {
    fs.cpSync(helpers.fixtureRoot(), dir, { recursive: true });
    const dry = await runJob(args('rules', dir, ['--dry-run']));
    assert.equal(dry.code, 0, dry.err);
    assert.equal(dry.last.status, 'dry-run');
    assert.equal(dry.last.pending, 6);
    assert.ok(!fs.existsSync(path.join(dir, 'bench', 'out', 'writer')));

    const rules = await runJob(args('rules', dir));
    assert.equal(rules.code, 0, rules.err);
    assert.deepEqual(rules.last.results.written, ['brew-log', 'pantry-note']);
    const folder = path.join(dir, 'bench', 'out', 'writer', 'brew-log');
    const rulesText = fs.readFileSync(path.join(folder, 'rules.json'), 'utf8');

    const vote = await runJob(args('vote', dir));
    assert.equal(vote.code, 0, vote.err);
    assert.equal(vote.last.results.written, 48);
    assert.equal(vote.last.results.kept, 16);
    const summary = JSON.parse(
      fs.readFileSync(path.join(folder, 'vote.json'), 'utf8'),
    );
    assert.equal(summary.totals.kept, 8);
    assert.ok(
      fs
        .readFileSync(path.join(folder, 'rule-list.md'), 'utf8')
        .includes('## Kept'),
    );

    const rulesAgain = await runJob(args('rules', dir));
    assert.equal(rulesAgain.last.pending, 0);
    assert.deepEqual(rulesAgain.last.results, {});
    assert.equal(
      fs.readFileSync(path.join(folder, 'rules.json'), 'utf8'),
      rulesText,
    );
    const voteAgain = await runJob(args('vote', dir));
    assert.equal(voteAgain.code, 0);
    assert.equal(voteAgain.last.pending, 0);
    // The stub writer is the anthropic seat's model, so that seat is the writer's family.
    const voted = JSON.parse(
      fs.readFileSync(path.join(folder, 'vote.json'), 'utf8'),
    );
    assert.deepEqual(voted.writer_seats, ['anthropic']);
    assert.ok(
      voted.rules.every((rule) => typeof rule.writer_decided === 'boolean'),
    );

    const skillFile = path.join(dir, 'skills', 'brew-log', 'SKILL.md');
    fs.appendFileSync(skillFile, '\nA new line.\n');
    const stale = await runJob(args('rules', dir, ['--dry-run']));
    assert.equal(stale.code, 0, stale.err);
    assert.equal(stale.last.pending, 0);
    assert.match(
      stale.out,
      /brew-log: rules\.json was made from another SKILL\.md/,
    );
  }));

test('vote refuses before any call when rules.json is missing or holds a leak', () =>
  helpers.withTmpAsync(async (dir) => {
    fs.cpSync(helpers.fixtureRoot(), dir, { recursive: true });
    const missing = await runJob(args('vote', dir));
    assert.equal(missing.code, 1);
    assert.match(missing.out, /run the extract step first/);
    await runJob(args('rules', dir));
    const file = path.join(
      dir,
      'bench',
      'out',
      'writer',
      'brew-log',
      'rules.json',
    );
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    data.rules[0].outcome = 'The konductor answer opens with the temperature.';
    fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
    const leak = await runJob(args('vote', dir));
    assert.equal(leak.code, 1);
    assert.match(leak.out, /cannot be voted on/);
    assert.ok(
      !fs.existsSync(
        path.join(dir, 'bench', 'out', 'writer', 'brew-log', 'votes'),
      ),
    );
  }));

test('a control skill is refused, and a projection above max_usd refuses the job', () =>
  helpers.withTmpAsync(async (dir) => {
    fs.cpSync(helpers.fixtureRoot(), dir, { recursive: true });
    // The fixture repo has no control skills; copy one in so --skills accepts the name.
    const controls = path.join(
      'scripts',
      'bench',
      'skills',
      'convention-control',
    );
    fs.cpSync(
      path.join(
        helpers.REPO_ROOT || path.resolve(__dirname, '..', '..', '..'),
        controls,
      ),
      path.join(dir, controls),
      {
        recursive: true,
      },
    );
    const control = await runJob([
      'rules',
      '--skills',
      'convention-control',
      '--run',
      'stub-writer',
      '--provider',
      'stub',
      '--root',
      dir,
    ]);
    assert.equal(control.code, 1);
    assert.match(control.out, /written by hand and committed/);
    const tooDear = await runJob(args('rules', dir, ['--max-usd', '0.01']));
    assert.equal(tooDear.code, 1);
    assert.match(tooDear.out, /above max_usd/);
    assert.ok(!fs.existsSync(path.join(dir, 'bench', 'out', 'writer')));
  }));

const stubCall = stubJobOptions().writerOptions.judgeCall;
/** A judgeCall that fails for `seat` with `error` and otherwise answers as the stub; it records every call's arguments. */
function failingSeat(seat, error) {
  const seen = [];
  const judgeCall = async (callArgs) => {
    seen.push(callArgs);
    if (callArgs.seat === seat) return { ok: false, text: '', error, ms: 1 };
    return stubCall(callArgs);
  };
  return { judgeCall, seen };
}

/** A fixture copy with its rules written by the stub. */
async function withRules(callback) {
  return helpers.withTmpAsync(async (dir) => {
    fs.cpSync(helpers.fixtureRoot(), dir, { recursive: true });
    const rules = await runJob(args('rules', dir));
    assert.equal(rules.code, 0, rules.err);
    await callback(dir);
  });
}

test('a vote that fails every try ends partial (exit 3), names the vote, and keeps the last line', () =>
  withRules(async (dir) => {
    const { judgeCall } = failingSeat(
      'xai',
      'the provider blocked the response',
    );
    const result = await runJob(args('vote', dir), { judgeCall });
    assert.equal(result.code, 3, result.err);
    assert.equal(result.last.status, 'partial');
    assert.equal(result.last.results.failed.length, 16);
    assert.match(result.out, /failed: brew-log brew-log-r01 xai: /);
  }));

test('a seat that is down stops the vote as systemic (exit 9) with the last line printed', () =>
  withRules(async (dir) => {
    const { judgeCall } = failingSeat('xai', 'socket hang up');
    const result = await runJob(args('vote', dir), { judgeCall });
    assert.equal(result.code, 9, result.err);
    assert.equal(result.last.stop.kind, 'systemic');
  }));

test('a credential failure stops the vote (exit 4)', () =>
  withRules(async (dir) => {
    const { judgeCall } = failingSeat(
      'anthropic',
      'ExpiredTokenException: the security token included in the request is expired',
    );
    const result = await runJob(args('vote', dir), { judgeCall });
    assert.equal(result.code, 4, result.err);
    assert.equal(result.last.stop.kind, 'credentials');
  }));

test('a vote call gets its seat timeout and no reasoning effort; an extract call gets at least 10 minutes', () =>
  helpers.withTmpAsync(async (dir) => {
    fs.cpSync(helpers.fixtureRoot(), dir, { recursive: true });
    const settings = path.join(dir, 'timeouts.json');
    fs.writeFileSync(
      settings,
      JSON.stringify(
        helpers.settingsWith({
          judge_timeout_ms: 240000,
          judge_timeout_ms_by_seat: { xai: 720000 },
        }),
      ),
    );
    const { judgeCall, seen } = failingSeat('none', '');
    const extra = ['--config', settings];
    assert.equal(
      (await runJob(args('rules', dir, extra), { judgeCall })).code,
      0,
    );
    assert.ok(
      seen.every(
        (callArgs) => callArgs.timeoutMs === writerJob.EXTRACT_MIN_TIMEOUT_MS,
      ),
    );
    seen.length = 0;
    assert.equal(
      (await runJob(args('vote', dir, extra), { judgeCall })).code,
      0,
    );
    assert.ok(seen.length > 0);
    for (const callArgs of seen) {
      assert.equal(
        callArgs.timeoutMs,
        callArgs.seat === 'xai' ? 720000 : 240000,
      );
      assert.ok(
        !('reasoningEffort' in callArgs) || callArgs.reasoningEffort == null,
      );
    }
  }));

test('vote refuses settings without exactly three judge seats, before any call', () =>
  withRules(async (dir) => {
    for (const [name, judges, extraSettings] of [
      [
        'one',
        { openai: undefined, xai: undefined },
        {
          judge_timeout_ms_by_seat: { xai: undefined },
          judge_max_output_tokens_by_seat: {
            openai: undefined,
            xai: undefined,
          },
          judge_concurrency_by_seat: { xai: undefined },
        },
      ],
      ['four', { extra: 'us.example.model-four' }, {}],
    ]) {
      const settings = path.join(dir, `${name}.json`);
      fs.writeFileSync(
        settings,
        JSON.stringify(
          helpers.settingsWith({ models: { judges }, ...extraSettings }),
        ),
      );
      const { judgeCall, seen } = failingSeat('none', '');
      const result = await runJob(args('vote', dir, ['--config', settings]), {
        judgeCall,
      });
      assert.equal(result.code, 1, `${name}: ${result.err}`);
      assert.match(result.out, /exactly 3 judge seats/);
      assert.equal(seen.length, 0);
    }
  }));

test('rules refuses a SKILL.md too long for the extract prompt before any call', () =>
  helpers.withTmpAsync(async (dir) => {
    fs.cpSync(helpers.fixtureRoot(), dir, { recursive: true });
    const file = path.join(dir, 'skills', 'pantry-note', 'SKILL.md');
    fs.appendFileSync(
      file,
      `\n${'Keep the pantry list tidy and short. '.repeat(3000)}\n`,
    );
    const { judgeCall, seen } = failingSeat('none', '');
    const result = await runJob(args('rules', dir), { judgeCall });
    assert.equal(result.code, 1, result.err);
    assert.match(result.out, /too long for the extract prompt/);
    assert.equal(seen.length, 0);
  }));

test('the README example limits cover the projection of a fixture skill', () =>
  withRules(async (dir) => {
    const rulesDry = await runJob(args('rules', dir, ['--dry-run']));
    const voteDry = await runJob(
      args('vote', dir, ['--dry-run', '--max-usd', '12']),
    );
    assert.equal(voteDry.code, 0, voteDry.err);
    assert.ok(rulesDry.code === 0);
    const projected = Number(
      /reserved at most USD ([0-9.]+)/.exec(voteDry.out)[1],
    );
    // Two fixture skills hold 16 rules; the README example covers one skill of 12.
    assert.ok((projected / 16) * 12 < 12, `16 rules need USD ${projected}`);
  }));

test(
  'a votes folder that cannot be written stops the vote as io (exit 74) and still prints the last line',
  permissionSkip,
  () =>
    withRules(async (dir) => {
      const votes = path.join(
        dir,
        'bench',
        'out',
        'writer',
        'brew-log',
        'votes',
      );
      fs.mkdirSync(votes);
      fs.chmodSync(votes, 0o555);
      try {
        const { judgeCall, seen } = failingSeat('none', '');
        const result = await runJob(args('vote', dir), { judgeCall });
        assert.equal(result.code, 74, result.err);
        assert.equal(result.last.stop.kind, 'io');
        // No new call starts after the failed write; the calls in flight, at most one per worker, finish.
        const settings = JSON.parse(
          fs.readFileSync(path.join(dir, 'bench', 'config.json'), 'utf8'),
        );
        const width = (seat) =>
          settings.judge_concurrency_by_seat[seat] ??
          settings.judge_concurrency;
        const workers = Object.keys(settings.models.judges).reduce(
          (sum, seat) => sum + width(seat),
          0,
        );
        assert.ok(
          seen.length <= workers,
          `${seen.length} calls were made, ${workers} workers`,
        );
      } finally {
        fs.chmodSync(votes, 0o755);
      }
    }),
);

test('a vote.json that cannot be written after the votes still reports what was paid (exit 74)', () =>
  withRules(async (dir) => {
    const summaryPath = path.join(
      dir,
      'bench',
      'out',
      'writer',
      'brew-log',
      'vote.json',
    );
    fs.mkdirSync(summaryPath, { recursive: true });
    const result = await runJob(args('vote', dir));
    assert.equal(result.code, 74, result.err);
    assert.equal(result.last.stop.kind, 'io');
    assert.equal(result.last.results.written, 48);
    assert.ok(result.last.usd > 0);
    assert.equal(result.last.results.kept, null);
    assert.equal(result.last.results.pending, null);
  }));

test('a vote with nothing left to do whose summary cannot be written stops as io, not as an internal error', () =>
  withRules(async (dir) => {
    assert.equal((await runJob(args('vote', dir))).code, 0);
    const summaryPath = path.join(
      dir,
      'bench',
      'out',
      'writer',
      'brew-log',
      'vote.json',
    );
    fs.rmSync(summaryPath);
    fs.mkdirSync(summaryPath);
    const result = await runJob(args('vote', dir));
    assert.equal(result.code, 74, result.err);
    assert.equal(result.last.stop.kind, 'io');
    assert.equal(result.last.pending, 0);
    assert.equal(result.last.results.kept, null);
    assert.deepEqual(result.last.results.failed, []);
  }));

// ---- the tasks job ----------------------------------------------------------------------------------------------

const writerFixture = require('./writer-fixture');

/** A fixture copy with the made-up skill of the writer fixture, whose SKILL.md has enough sections for a set. */
async function withTaskSkill(callback) {
  return helpers.withTmpAsync(async (dir) => {
    fs.cpSync(helpers.fixtureRoot(), dir, { recursive: true });
    fs.mkdirSync(path.join(dir, 'skills', writerFixture.SKILL), {
      recursive: true,
    });
    fs.writeFileSync(
      path.join(dir, 'skills', writerFixture.SKILL, 'SKILL.md'),
      writerFixture.SKILL_MD,
    );
    await callback(dir);
  });
}
const taskArgs = (name, dir, extra = []) => [
  name,
  '--skills',
  writerFixture.SKILL,
  '--run',
  'stub-writer',
  '--provider',
  'stub',
  '--root',
  dir,
  ...extra,
];

test('rules, vote and tasks on the stub write two batches that the baseline emitter accepts; a rerun makes no call', () =>
  withTaskSkill(async (dir) => {
    for (const step of ['rules', 'vote'])
      assert.equal((await runJob(taskArgs(step, dir))).code, 0, step);
    const dry = await runJob(taskArgs('tasks', dir, ['--dry-run']));
    assert.equal(dry.code, 0, dry.err);
    const folder = path.join(
      dir,
      'bench',
      'out',
      'writer',
      writerFixture.SKILL,
    );
    assert.ok(
      !fs.existsSync(path.join(folder, 'approval.json')),
      'a dry run writes no approval',
    );
    const result = await runJob(taskArgs('tasks', dir));
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(
      result.last.results.written.map((entry) => entry.batch),
      ['w1', 'w2'],
    );
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(folder, 'approval.json'), 'utf8'))
        .auto,
      true,
    );
    const {
      emitBaseline,
    } = require('../../../scripts/bench/lib/rules-baseline');
    const read = (name) =>
      JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8'));
    const emitted = emitBaseline({
      skill: writerFixture.SKILL,
      skillMd: writerFixture.SKILL_MD,
      rules: read('rules.json'),
      votes: read('vote.json'),
      batches: ['w1', 'w2'].map((batch) => {
        const written = read(`tasks/${batch}.json`);
        return {
          batch,
          tasks: written.tasks,
          model: written.model,
          skillsVersion: 'test',
          generatedAt: written.generated_at,
        };
      }),
    });
    assert.deepEqual(
      emitted.files.map((file) => file.name),
      [
        'rules.json',
        'tasks-w1.json',
        'tasks-w1.buckets.json',
        'tasks-w2.json',
        'tasks-w2.buckets.json',
      ],
    );
    const again = await runJob(taskArgs('tasks', dir));
    assert.equal(again.code, 0);
    assert.equal(again.last.pending, 0);
  }));

test('tasks waits for the owner when a rule is flagged, and runs once the owner approves', () =>
  withTaskSkill(async (dir) => {
    assert.equal((await runJob(taskArgs('rules', dir))).code, 0);
    // openai rejects r02, so it is kept by 2 of 3 seats and flagged.
    const judgeCall = async (callArgs) =>
      callArgs.seat === 'openai' && callArgs.label.includes('-r02 ')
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
    assert.equal((await runJob(taskArgs('vote', dir), { judgeCall })).code, 0);
    const waiting = await runJob(taskArgs('tasks', dir));
    assert.equal(waiting.code, 1, waiting.err);
    assert.match(waiting.out, /owner must approve/);
    const folder = path.join(
      dir,
      'bench',
      'out',
      'writer',
      writerFixture.SKILL,
    );
    assert.ok(
      fs
        .readFileSync(path.join(folder, 'approval.md'), 'utf8')
        .includes(`${writerFixture.SKILL}-r02`),
    );
    const file = path.join(folder, 'approval.json');
    const record = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...record, approved: true }));
    const unsigned = await runJob(taskArgs('tasks', dir));
    assert.equal(unsigned.code, 1, unsigned.err);
    assert.match(unsigned.out, /no approver or date/);
    fs.writeFileSync(
      file,
      JSON.stringify({
        ...record,
        approved: true,
        approved_by: 'Owner',
        approved_at: '2026-12-15',
      }),
    );
    const approved = await runJob(taskArgs('tasks', dir));
    assert.equal(approved.code, 0, approved.err);
  }));

test('a skill that waits for the owner is left out, and the approved skills of the job run', () =>
  withTaskSkill(async (dir) => {
    // A second skill with the same SKILL.md text under another name.
    const other = 'quill-ledger';
    fs.mkdirSync(path.join(dir, 'skills', other), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'skills', other, 'SKILL.md'),
      writerFixture.SKILL_MD.replaceAll(writerFixture.SKILL, other),
    );
    const both = (name, extra = []) =>
      taskArgs(name, dir, extra).map((value) =>
        value === writerFixture.SKILL
          ? `${writerFixture.SKILL},${other}`
          : value,
      );
    assert.equal((await runJob(both('rules'))).code, 0);
    // openai rejects r02 of the first skill only, so only that skill is flagged.
    const judgeCall = async (callArgs) =>
      callArgs.seat === 'openai' &&
      callArgs.label.includes(`${writerFixture.SKILL}-r02 `)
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
    assert.equal((await runJob(both('vote'), { judgeCall })).code, 0);
    const ran = await runJob(both('tasks'));
    assert.equal(ran.code, 0, ran.err);
    assert.match(
      ran.out,
      new RegExp(
        `warning: left out: ${writerFixture.SKILL}: .*wait for the owner`,
      ),
    );
    const written = ran.last.results.written.map((entry) => entry.skill);
    assert.ok(written.includes(other));
    assert.ok(!written.includes(writerFixture.SKILL));
  }));

test('tasks refuses a skill with no vote, and one with too few sections, before any call', () =>
  withTaskSkill(async (dir) => {
    assert.equal((await runJob(taskArgs('rules', dir))).code, 0);
    const noVote = await runJob(taskArgs('tasks', dir));
    assert.equal(noVote.code, 1);
    assert.match(noVote.out, /cannot get tasks/);
    for (const step of ['rules', 'vote'])
      assert.equal((await runJob(args(step, dir))).code, 0, step);
    const { judgeCall, seen } = failingSeat('none', '');
    const fewSections = await runJob(args('tasks', dir), { judgeCall });
    assert.equal(fewSections.code, 1);
    assert.match(fewSections.out, /section\(s\) to target/);
    assert.equal(seen.length, 0);
  }));

test('w2 records the w1 it avoided, and a w2 written to avoid another w1 refuses the job before any call', () =>
  withTaskSkill(async (dir) => {
    for (const step of ['rules', 'vote', 'tasks'])
      assert.equal((await runJob(taskArgs(step, dir))).code, 0, step);
    const tasksDir = path.join(
      dir,
      'bench',
      'out',
      'writer',
      writerFixture.SKILL,
      'tasks',
    );
    const w1Text = fs.readFileSync(path.join(tasksDir, 'w1.json'), 'utf8');
    const w2 = JSON.parse(
      fs.readFileSync(path.join(tasksDir, 'w2.json'), 'utf8'),
    );
    assert.equal(w2.basis.w1_sha256, sha256(w1Text));
    assert.equal(
      JSON.parse(w1Text).basis.w1_sha256,
      undefined,
      'the first batch avoids nothing',
    );
    // w1 written again (moved aside and replaced): the old w2 avoided other tasks.
    const w1 = JSON.parse(w1Text);
    fs.writeFileSync(
      path.join(tasksDir, 'w1.json'),
      JSON.stringify({ ...w1, generated_at: '2026-01-01T00:00:00.000Z' }),
    );
    const { judgeCall, seen } = failingSeat('none', '');
    const refused = await runJob(taskArgs('tasks', dir), { judgeCall });
    assert.equal(refused.code, 1, refused.err);
    assert.match(refused.out, /w2\.json was written to avoid another w1/);
    assert.equal(seen.length, 0);
  }));

test('tasks refuses a damaged or outdated first batch before any call', () =>
  withTaskSkill(async (dir) => {
    for (const step of ['rules', 'vote', 'tasks'])
      assert.equal((await runJob(taskArgs(step, dir))).code, 0, step);
    const folder = path.join(
      dir,
      'bench',
      'out',
      'writer',
      writerFixture.SKILL,
    );
    fs.renameSync(
      path.join(folder, 'tasks', 'w2.json'),
      path.join(dir, 'w2.json'),
    );
    const w1 = path.join(folder, 'tasks', 'w1.json');
    const good = fs.readFileSync(w1, 'utf8');
    fs.writeFileSync(w1, good.slice(0, 200));
    const { judgeCall, seen } = failingSeat('none', '');
    const damaged = await runJob(taskArgs('tasks', dir), { judgeCall });
    assert.equal(damaged.code, 1, damaged.err);
    assert.match(damaged.out, /cannot read .*w1\.json/);
    const record = JSON.parse(good);
    fs.writeFileSync(
      w1,
      JSON.stringify({
        ...record,
        basis: { ...record.basis, vote_sha256: '0'.repeat(64) },
      }),
    );
    const outdated = await runJob(taskArgs('tasks', dir), { judgeCall });
    assert.equal(outdated.code, 1, outdated.err);
    assert.match(outdated.out, /written from other rules or another vote/);
    fs.writeFileSync(
      w1,
      JSON.stringify({
        ...record,
        basis: { ...record.basis, rules_sha256: '0'.repeat(64) },
      }),
    );
    const otherRules = await runJob(taskArgs('tasks', dir), { judgeCall });
    assert.equal(otherRules.code, 1, otherRules.err);
    assert.match(otherRules.out, /written from other rules or another vote/);
    assert.equal(seen.length, 0);
  }));

test(
  'tasks stops as io (exit 74) with its last line when the approval cannot be written',
  permissionSkip,
  () =>
    withTaskSkill(async (dir) => {
      for (const step of ['rules', 'vote'])
        assert.equal((await runJob(taskArgs(step, dir))).code, 0, step);
      const folder = path.join(
        dir,
        'bench',
        'out',
        'writer',
        writerFixture.SKILL,
      );
      fs.chmodSync(folder, 0o555);
      try {
        const result = await runJob(taskArgs('tasks', dir));
        assert.equal(result.code, 74, result.err);
        assert.equal(result.last.stop.kind, 'io');
      } finally {
        fs.chmodSync(folder, 0o755);
      }
    }),
);

test('a tasks dry run refuses a stale approval and warns about a pending one; the README limit covers the projection', () =>
  withTaskSkill(async (dir) => {
    assert.equal((await runJob(taskArgs('rules', dir))).code, 0);
    const judgeCall = async (callArgs) =>
      callArgs.seat === 'openai' && callArgs.label.includes('-r02 ')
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
    assert.equal((await runJob(taskArgs('vote', dir), { judgeCall })).code, 0);
    const dry = await runJob(
      taskArgs('tasks', dir, ['--dry-run', '--max-usd', '8']),
    );
    assert.equal(dry.code, 0, dry.err);
    assert.match(dry.out, /warning: .*no approval\.json/);
    assert.ok(Number(/reserved at most USD ([0-9.]+)/.exec(dry.out)[1]) < 8);
    assert.equal((await runJob(taskArgs('tasks', dir))).code, 1);
    const pending = await runJob(taskArgs('tasks', dir, ['--dry-run']));
    assert.equal(pending.code, 0, pending.err);
    assert.match(pending.out, /wait for the owner/);
    const folder = path.join(
      dir,
      'bench',
      'out',
      'writer',
      writerFixture.SKILL,
    );
    fs.appendFileSync(path.join(folder, 'vote.json'), '\n');
    const stale = await runJob(taskArgs('tasks', dir, ['--dry-run']));
    assert.equal(stale.code, 1, stale.err);
    assert.match(stale.out, /stale/);
  }));

test('a credential failure stops the tasks job (exit 4) with its last line', () =>
  withTaskSkill(async (dir) => {
    for (const step of ['rules', 'vote'])
      assert.equal((await runJob(taskArgs(step, dir))).code, 0, step);
    const judgeCall = async (callArgs) =>
      callArgs.label.startsWith('rules-tasks ')
        ? {
            ok: false,
            text: '',
            error:
              'ExpiredTokenException: the security token included in the request is expired',
            ms: 1,
          }
        : stubCall(callArgs);
    const result = await runJob(taskArgs('tasks', dir), { judgeCall });
    assert.equal(result.code, 4, result.err);
    assert.equal(result.last.stop.kind, 'credentials');
  }));
