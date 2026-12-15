// SPDX-License-Identifier: Apache-2.0
// The vote step of the rules writer, on a stub call: the blind prompt, the vote parser, the kept rule, binding to the
// exact rules bytes, resume, the stops, and the summary the baseline emitter reads.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const extract = require('../../../scripts/bench/lib/rules-extract');
const vote = require('../../../scripts/bench/lib/rules-vote');
const { createLayout } = require('../../../scripts/bench/lib/layout');
const { bucketTable } = require('../../../scripts/bench/lib/rules-task-checks');
const fixture = require('./writer-fixture');
const helpers = require('./helpers');

const canTestPermissions =
  process.platform !== 'win32' && process.getuid?.() !== 0;
const permissionSkip = {
  skip: canTestPermissions
    ? false
    : 'a permission test needs a user who cannot write everywhere, and Windows ignores chmod',
};

const SEATS = [
  { seat: 'anthropic', model: 'model-a' },
  { seat: 'openai', model: 'model-b' },
  { seat: 'xai', model: 'model-c' },
];
const noSleep = async () => {};
const reply = (endorse, styleOnly = false) => ({
  ok: true,
  text: JSON.stringify({ endorse, style_only: styleOnly, reason: 'Because.' }),
  usd: 0.01,
  ms: 3,
  error: null,
});

/** A layout with the fixture's rules.json written by the extract step. */
function withRules(callback) {
  return helpers.withTmpAsync(async (dir) => {
    const layout = createLayout({ root: dir });
    const paths = extract.writerPaths(layout, fixture.SKILL);
    extract.writeRulesFile({
      paths,
      skill: fixture.SKILL,
      data: fixture.rulesFile(),
      skillMd: fixture.SKILL_MD,
    });
    await callback(layout, paths);
  });
}

const load = (layout) =>
  vote.loadForVote({ layout, skill: fixture.SKILL, skillMd: fixture.SKILL_MD });

/** A call that votes by `decide(job)` and records each job and prompt. */
function votingCall(decide) {
  const seen = [];
  const call = async (job, attempt, prompt) => {
    seen.push({ job, attempt, prompt });
    return decide(job, attempt);
  };
  return { call, seen };
}

test('the vote prompt holds the request context, the hint and the outcome, and no other text of the rules file', () => {
  const rules = fixture.rulesFile();
  const rule = rules.rules[0];
  const prompt = vote.buildPrompt({
    requestContext: rules.request_context,
    scenarioHint: rule.scenario_hint,
    outcome: rule.outcome,
  });
  assert.ok(prompt.includes(rules.request_context));
  assert.ok(prompt.includes(rule.scenario_hint));
  assert.ok(prompt.includes(rule.outcome));
  // The class word is not checked: the fixed question text says "useful" for every rule.
  for (const hidden of [fixture.SKILL, rule.source_quote, rule.id])
    assert.ok(!prompt.includes(hidden), `the prompt shows ${hidden}`);
  if (rule.why) assert.ok(!prompt.includes(rule.why));
});

test('parseVote reads a vote in a code fence and refuses any other shape', () => {
  assert.deepEqual(
    vote.parseVote(
      '```json\n{"endorse": true, "style_only": false, "reason": " ok "}\n```',
    ),
    { endorse: true, style_only: false, reason: 'ok' },
  );
  for (const text of [
    '',
    'yes',
    '{"endorse": "true", "style_only": false, "reason": "x"}',
    '{"endorse": true, "reason": "x"}',
    '{"endorse": true, "endorse": false, "style_only": false, "reason": "x"}',
  ])
    assert.equal(vote.parseVote(text), null, text);
});

test('keptFrom: 2 of 3 endorse and fewer than 2 style only', () => {
  const votes = (endorse, styleOnly) =>
    endorse.map((value, index) => ({
      endorse: value,
      style_only: styleOnly[index],
    }));
  assert.equal(
    vote.keptFrom(votes([true, true, false], [false, false, false])),
    true,
  );
  assert.equal(
    vote.keptFrom(votes([true, false, false], [false, false, false])),
    false,
  );
  assert.equal(
    vote.keptFrom(votes([true, true, true], [true, true, false])),
    false,
  );
  assert.equal(
    vote.keptFrom(votes([true, true, true], [true, false, false])),
    true,
  );
});

test('loadForVote refuses a missing file, a file from another SKILL.md and a file with a leak', () =>
  withRules(async (layout, paths) => {
    assert.equal(load(layout).data.skill, fixture.SKILL);
    assert.throws(
      () =>
        vote.loadForVote({
          layout,
          skill: fixture.SKILL,
          skillMd: `${fixture.SKILL_MD}x`,
        }),
      /another SKILL\.md/,
    );
    const data = fixture.rulesFile();
    data.rules[1].scenario_hint = 'A konductor user lists follow-up actions.';
    fs.writeFileSync(paths.rules, `${JSON.stringify(data, null, 2)}\n`);
    assert.throws(
      () => load(layout),
      (error) => error.name === 'VoteInputError',
    );
    fs.rmSync(paths.rules);
    assert.throws(() => load(layout), /run the extract step first/);
  }));

test('a full vote writes one file per rule and seat, and the summary feeds the bucket table', () =>
  withRules(async (layout, paths) => {
    const loaded = load(layout);
    const jobs = vote.planVotes({
      layout,
      skill: fixture.SKILL,
      loaded,
      seats: SEATS,
    });
    assert.equal(jobs.length, loaded.data.rules.length * SEATS.length);
    const dropped = `${fixture.SKILL}-r08`;
    const { call } = votingCall((job) => reply(job.rule.id !== dropped));
    const results = await vote.runVotes({ jobs, call, sleep: noSleep });
    assert.equal(results.written, jobs.length);
    const summary = vote.writeSummary({
      layout,
      skill: fixture.SKILL,
      loaded,
      seats: SEATS,
    });
    assert.equal(summary.totals.kept, loaded.data.rules.length - 1);
    assert.equal(summary.totals.dropped, 1);
    assert.equal(summary.rules_sha256, loaded.rulesSha256);
    const table = bucketTable({
      skill: fixture.SKILL,
      rules: loaded.data,
      votes: summary,
    });
    assert.equal(table.get(dropped).kept, false);
    const list = fs.readFileSync(vote.listFile(paths), 'utf8');
    assert.ok(list.includes('## Kept'));
    assert.ok(list.includes(`- **${dropped}**`));
    assert.ok(
      JSON.parse(fs.readFileSync(vote.summaryFile(paths), 'utf8')).rules
        .length === 8,
    );
  }));

test('a second run votes only what is missing, and an edit to rules.json voids every vote', () =>
  withRules(async (layout, paths) => {
    let loaded = load(layout);
    const first = votingCall((job) =>
      job.seat === 'xai'
        ? { ok: false, text: '', usd: 0, error: 'socket hang up' }
        : reply(true),
    );
    const firstJobs = vote.planVotes({
      layout,
      skill: fixture.SKILL,
      loaded,
      seats: SEATS,
    });
    const results = await vote.runVotes({
      jobs: firstJobs,
      call: first.call,
      sleep: noSleep,
      systemicAfter: 100,
    });
    assert.equal(results.failed.length, loaded.data.rules.length);
    assert.deepEqual(Object.keys(results.failed[0]).sort(), [
      'reason',
      'rule',
      'seat',
      'skill',
    ]);
    const pending = vote.summarize({
      layout,
      skill: fixture.SKILL,
      loaded,
      seats: SEATS,
    });
    assert.equal(pending.totals.pending, loaded.data.rules.length);
    assert.deepEqual(pending.rules[0].pending, ['xai']);
    assert.equal(pending.rules[0].kept, null);

    const second = votingCall(() => reply(true));
    const secondJobs = vote.planVotes({
      layout,
      skill: fixture.SKILL,
      loaded,
      seats: SEATS,
    });
    await vote.runVotes({
      jobs: secondJobs,
      call: second.call,
      sleep: noSleep,
    });
    assert.ok(second.seen.every(({ job }) => job.seat === 'xai'));
    assert.equal(second.seen.length, loaded.data.rules.length);

    // Same rules, other bytes: the hash changes, so no earlier vote counts.
    fs.writeFileSync(paths.rules, `${JSON.stringify(loaded.data)}\n`);
    loaded = load(layout);
    const afterEdit = vote.planVotes({
      layout,
      skill: fixture.SKILL,
      loaded,
      seats: SEATS,
    });
    assert.ok(afterEdit.every((job) => !job.done));
  }));

test('an unreadable reply is tried again, and three of them leave the vote failed with the reply kept', () =>
  withRules(async (layout) => {
    const loaded = load(layout);
    const jobs = vote
      .planVotes({ layout, skill: fixture.SKILL, loaded, seats: SEATS })
      .slice(0, 1);
    const { call, seen } = votingCall(() => ({
      ok: true,
      text: 'maybe',
      usd: 0.01,
      error: null,
    }));
    const results = await vote.runVotes({ jobs, call, sleep: noSleep });
    assert.equal(seen.length, vote.ATTEMPTS);
    assert.equal(results.failed.length, 1);
    const record = JSON.parse(fs.readFileSync(jobs[0].file, 'utf8'));
    assert.equal(record.error, 'the reply is not a vote');
    assert.equal(record.raw_text, 'maybe');
    assert.equal(record.usd, 0.03, 'the record holds the cost of all 3 tries');
    assert.equal(vote.readVote(jobs[0].file, loaded.rulesSha256), null);
  }));

test('a credential failure is fatal and writes no vote for that call', () =>
  withRules(async (layout) => {
    const loaded = load(layout);
    const jobs = vote.planVotes({
      layout,
      skill: fixture.SKILL,
      loaded,
      seats: SEATS,
    });
    const { call } = votingCall(() => ({
      ok: false,
      text: '',
      usd: 0,
      error:
        'ExpiredTokenException: the security token included in the request is expired',
    }));
    await assert.rejects(
      vote.runVotes({ jobs, call, sleep: noSleep }),
      (error) =>
        error.kind === 'credential' &&
        error.fatal === true &&
        Boolean(error.partial),
    );
    assert.ok(jobs.every((job) => !fs.existsSync(job.file)));
  }));

test('votes that fail every try trip the breaker', () =>
  withRules(async (layout) => {
    const loaded = load(layout);
    const jobs = vote.planVotes({
      layout,
      skill: fixture.SKILL,
      loaded,
      seats: SEATS,
    });
    const { call } = votingCall(() => ({
      ok: false,
      text: '',
      usd: 0,
      error: 'socket hang up',
    }));
    await assert.rejects(
      vote.runVotes({ jobs, call, sleep: noSleep, systemicAfter: 3 }),
      (error) => error.name === 'SystemicFailureError',
    );
  }));

test('each seat runs inside its own width', () =>
  withRules(async (layout) => {
    const loaded = load(layout);
    const jobs = vote.planVotes({
      layout,
      skill: fixture.SKILL,
      loaded,
      seats: SEATS,
    });
    const running = { anthropic: 0, openai: 0, xai: 0 };
    const most = { anthropic: 0, openai: 0, xai: 0 };
    const call = async (job) => {
      running[job.seat] += 1;
      most[job.seat] = Math.max(most[job.seat], running[job.seat]);
      await new Promise((resolve) => setImmediate(resolve));
      running[job.seat] -= 1;
      return reply(true);
    };
    await vote.runVotes({
      jobs,
      call,
      sleep: noSleep,
      widths: { xai: 4 },
      defaultWidth: 2,
    });
    assert.deepEqual(most, { anthropic: 2, openai: 2, xai: 4 });
  }));

test('seatsOf lists the judge seats of the settings in order', () => {
  assert.deepEqual(
    vote.seatsOf({
      models: { judges: { anthropic: 'a', openai: 'b', xai: 'c' } },
    }),
    [
      { seat: 'anthropic', model: 'a' },
      { seat: 'openai', model: 'b' },
      { seat: 'xai', model: 'c' },
    ],
  );
});

test('a fatal error on one seat is thrown only after the other seats finish their calls, and those votes count', () =>
  withRules(async (layout) => {
    const loaded = load(layout);
    const jobs = vote
      .planVotes({ layout, skill: fixture.SKILL, loaded, seats: SEATS })
      .filter((job) => job.rule.id === `${fixture.SKILL}-r01`);
    const call = async (job) => {
      if (job.seat === 'anthropic')
        return {
          ok: false,
          text: '',
          usd: 0,
          error:
            'ExpiredTokenException: the security token included in the request is expired',
        };
      await new Promise((resolve) => setTimeout(resolve, 150));
      return reply(true);
    };
    await assert.rejects(
      vote.runVotes({ jobs, call, sleep: noSleep }),
      (error) => {
        assert.equal(error.kind, 'credential');
        assert.equal(error.partial.written, 2);
        return true;
      },
    );
    const slow = jobs.find((job) => job.seat === 'xai');
    assert.ok(
      fs.existsSync(slow.file),
      'the slow seat wrote its vote before the error was thrown',
    );
  }));

test('one seat that is down trips its own breaker even while the other seats answer', () =>
  withRules(async (layout) => {
    const loaded = load(layout);
    const jobs = vote.planVotes({
      layout,
      skill: fixture.SKILL,
      loaded,
      seats: SEATS,
    });
    const { call, seen } = votingCall((job) =>
      job.seat === 'xai'
        ? { ok: false, text: '', usd: 0, error: 'socket hang up' }
        : reply(true),
    );
    await assert.rejects(
      vote.runVotes({ jobs, call, sleep: noSleep, systemicAfter: 3 }),
      (error) =>
        error.name === 'SystemicFailureError' && /xai/.test(error.message),
    );
    const xaiCalls = seen.filter(({ job }) => job.seat === 'xai').length;
    assert.ok(
      xaiCalls <= 3 * vote.ATTEMPTS,
      `the dead seat made ${xaiCalls} calls`,
    );
  }));

test('loadVoteSummary returns a finished vote of the current rules and refuses one made from other bytes or with a pending rule', () =>
  withRules(async (layout, paths) => {
    const loaded = load(layout);
    assert.throws(
      () =>
        vote.loadVoteSummary({
          layout,
          skill: fixture.SKILL,
          skillMd: fixture.SKILL_MD,
        }),
      /run the rules and vote jobs first/,
    );
    const jobs = vote.planVotes({
      layout,
      skill: fixture.SKILL,
      loaded,
      seats: SEATS,
    });
    const partial = votingCall((job) =>
      job.seat === 'xai'
        ? { ok: false, text: '', usd: 0, error: 'socket hang up' }
        : reply(true),
    );
    await vote.runVotes({
      jobs,
      call: partial.call,
      sleep: noSleep,
      systemicAfter: 100,
    });
    vote.writeSummary({ layout, skill: fixture.SKILL, loaded, seats: SEATS });
    assert.throws(
      () =>
        vote.loadVoteSummary({
          layout,
          skill: fixture.SKILL,
          skillMd: fixture.SKILL_MD,
        }),
      /no finished vote/,
    );
    const rest = votingCall(() => reply(true));
    await vote.runVotes({
      jobs: vote.planVotes({
        layout,
        skill: fixture.SKILL,
        loaded,
        seats: SEATS,
      }),
      call: rest.call,
      sleep: noSleep,
    });
    vote.writeSummary({ layout, skill: fixture.SKILL, loaded, seats: SEATS });
    const summary = vote.loadVoteSummary({
      layout,
      skill: fixture.SKILL,
      skillMd: fixture.SKILL_MD,
    });
    assert.equal(summary.totals.kept, 8);
    fs.writeFileSync(paths.rules, `${JSON.stringify(loaded.data)}\n`);
    assert.throws(
      () =>
        vote.loadVoteSummary({
          layout,
          skill: fixture.SKILL,
          skillMd: fixture.SKILL_MD,
        }),
      /other rules\.json bytes/,
    );
  }));

test('a blocked vote makes one call; a reason that holds a secret is redacted', () =>
  withRules(async (layout) => {
    const loaded = load(layout);
    const [first, second] = vote.planVotes({
      layout,
      skill: fixture.SKILL,
      loaded,
      seats: SEATS,
    });
    const blocked = votingCall(() => ({
      ok: false,
      text: '',
      usd: 0,
      error: 'the provider blocked the response',
    }));
    await vote.runVotes({ jobs: [first], call: blocked.call, sleep: noSleep });
    assert.equal(blocked.seen.length, 1);
    const secret = 'AKIAIOSFODNN7EXAMPLE';
    const leaky = votingCall(() => ({
      ok: true,
      text: JSON.stringify({
        endorse: true,
        style_only: false,
        reason: `key ${secret}`,
      }),
      usd: 0,
      error: null,
    }));
    await vote.runVotes({ jobs: [second], call: leaky.call, sleep: noSleep });
    assert.ok(!fs.readFileSync(second.file, 'utf8').includes(secret));
  }));

test(
  'a votes folder that cannot be written stops the step with a fatal WriterWriteError',
  permissionSkip,
  () =>
    withRules(async (layout, paths) => {
      const loaded = load(layout);
      const jobs = vote.planVotes({
        layout,
        skill: fixture.SKILL,
        loaded,
        seats: SEATS,
      });
      const votes = require('node:path').join(paths.dir, 'votes');
      fs.mkdirSync(votes);
      fs.chmodSync(votes, 0o555);
      try {
        const { call, seen } = votingCall(() => reply(true));
        await assert.rejects(
          vote.runVotes({ jobs, call, sleep: noSleep }),
          (error) =>
            error.name === 'WriterWriteError' && Boolean(error.partial),
        );
        assert.ok(
          seen.length <= SEATS.length,
          `${seen.length} calls were made`,
        );
      } finally {
        fs.chmodSync(votes, 0o755);
      }
    }),
);

test('loadVoteSummary refuses a vote.json that is not a summary', () =>
  withRules(async (layout, paths) => {
    fs.writeFileSync(vote.summaryFile(paths), '{"rules_sha256": "x"}\n');
    assert.throws(
      () =>
        vote.loadVoteSummary({
          layout,
          skill: fixture.SKILL,
          skillMd: fixture.SKILL_MD,
        }),
      /not a vote summary/,
    );
  }));

test('a burst of failed first tries on a wide seat does not trip its breaker; the retries finish the votes', () =>
  withRules(async (layout) => {
    const loaded = load(layout);
    const jobs = vote.planVotes({
      layout,
      skill: fixture.SKILL,
      loaded,
      seats: SEATS,
    });
    const { call } = votingCall((job, attempt) =>
      job.seat === 'xai' && attempt === 1
        ? {
            ok: false,
            text: '',
            usd: 0,
            error: 'ThrottlingException: Rate exceeded',
          }
        : reply(true),
    );
    const results = await vote.runVotes({
      jobs,
      call,
      sleep: noSleep,
      widths: { xai: 8 },
      systemicAfter: 2,
    });
    assert.equal(results.written, jobs.length);
    assert.deepEqual(results.failed, []);
  }));

test('a vote counts only for the model the seat has now', () =>
  withRules(async (layout) => {
    const loaded = load(layout);
    const jobs = vote.planVotes({
      layout,
      skill: fixture.SKILL,
      loaded,
      seats: SEATS,
    });
    await vote.runVotes({
      jobs,
      call: votingCall(() => reply(true)).call,
      sleep: noSleep,
    });
    const changed = SEATS.map((entry) =>
      entry.seat === 'openai' ? { ...entry, model: 'model-b2' } : entry,
    );
    const again = vote.planVotes({
      layout,
      skill: fixture.SKILL,
      loaded,
      seats: changed,
    });
    assert.deepEqual(
      [...new Set(again.filter((job) => !job.done).map((job) => job.seat))],
      ['openai'],
    );
    const summary = vote.summarize({
      layout,
      skill: fixture.SKILL,
      loaded,
      seats: changed,
    });
    assert.equal(summary.totals.pending, loaded.data.rules.length);
  }));

test('a rules.json that is not an object is refused with a message that says what to do', () =>
  withRules(async (layout, paths) => {
    fs.writeFileSync(paths.rules, '[]\n');
    assert.throws(() => load(layout), /not a rules object; move it aside/);
  }));

test('an outage that lasts past the first retry still lets the third try finish every vote', () =>
  withRules(async (layout) => {
    const loaded = load(layout);
    const jobs = vote.planVotes({
      layout,
      skill: fixture.SKILL,
      loaded,
      seats: SEATS,
    });
    const { call } = votingCall((job, attempt) =>
      job.seat === 'xai' && attempt < 3
        ? { ok: false, text: '', usd: 0, error: 'socket hang up' }
        : reply(true),
    );
    const results = await vote.runVotes({
      jobs,
      call,
      sleep: noSleep,
      widths: { xai: 8 },
      systemicAfter: 2,
    });
    assert.equal(results.written, jobs.length);
  }));

test('a call that can never work on one seat stops the step after one try per vote', () =>
  withRules(async (layout) => {
    const loaded = load(layout);
    const jobs = vote.planVotes({
      layout,
      skill: fixture.SKILL,
      loaded,
      seats: SEATS,
    });
    const { call, seen } = votingCall((job) =>
      job.seat === 'openai'
        ? {
            ok: false,
            text: '',
            usd: 0,
            error: 'AccessDeniedException: no access to the model',
          }
        : reply(true),
    );
    await assert.rejects(
      vote.runVotes({ jobs, call, sleep: noSleep, systemicAfter: 3 }),
      (error) =>
        error.name === 'SystemicFailureError' &&
        /votes on seat openai/.test(error.message) &&
        error.partial.failed.length === 3,
    );
    assert.equal(seen.filter(({ job }) => job.seat === 'openai').length, 3);
  }));

/** The jobs of one seat, in rule order, and a call that answers each rule's vote with `byRule[rule number]`. */
function seatScript(layout, byRule) {
  const loaded = load(layout);
  const jobs = vote
    .planVotes({ layout, skill: fixture.SKILL, loaded, seats: SEATS })
    .filter((job) => job.seat === 'openai');
  const call = async (job) =>
    byRule[Number(job.rule.id.slice(-2)) - 1] || reply(true);
  return { jobs, call };
}
const down = { ok: false, text: '', usd: 0, error: 'socket hang up' };
const block = {
  ok: false,
  text: '',
  usd: 0,
  error: 'the provider blocked the response',
};
const notAVote = { ok: true, text: 'maybe', usd: 0, error: null };

test("the writer's family: its seats are named, and a rule its vote decides is marked", () => {
  assert.equal(vote.familyOf('us.anthropic.claude-opus-5-5'), 'anthropic');
  assert.equal(
    vote.familyOf('global.anthropic.claude-sonnet-5-5'),
    'anthropic',
  );
  assert.equal(vote.familyOf('openai.gpt-6'), 'openai');
  const seats = [
    { seat: 'anthropic', model: 'us.anthropic.claude-opus-5-5' },
    { seat: 'openai', model: 'us.openai.gpt-6.1-terra' },
    { seat: 'xai', model: 'us.xai.grok-4.7' },
  ];
  assert.deepEqual(
    vote.writerSeatsOf(seats, 'us.anthropic.claude-sonnet-5-5'),
    ['anthropic'],
  );
  assert.deepEqual(vote.writerSeatsOf(seats, 'us.meta.llama-5'), []);
  assert.deepEqual(vote.writerSeatsOf(seats, null), []);
  const votes = (anthropic, openai, xai) => ({
    anthropic: { endorse: anthropic, style_only: false },
    openai: { endorse: openai, style_only: false },
    xai: { endorse: xai, style_only: false },
  });
  // 2 of 3 with the writer's seat: it decides the keep.
  assert.equal(
    vote.writerDecided(votes(true, true, false), ['anthropic']),
    true,
  );
  // 1 of 3 and the writer's seat said no: its yes would have kept the rule.
  assert.equal(
    vote.writerDecided(votes(false, true, false), ['anthropic']),
    true,
  );
  // Unanimous, or a 2 of 3 the writer's seat did not join: the others decide.
  assert.equal(
    vote.writerDecided(votes(true, true, true), ['anthropic']),
    false,
  );
  assert.equal(
    vote.writerDecided(votes(false, true, true), ['anthropic']),
    false,
  );
  assert.equal(vote.writerDecided(votes(true, true, false), []), false);
});

test('vote.json records the writer seats and writer_decided per rule; rule-list.md marks the rule', () =>
  withRules(async (layout) => {
    const loaded = vote.loadForVote({
      layout,
      skill: fixture.SKILL,
      skillMd: fixture.SKILL_MD,
    });
    const jobs = vote.planVotes({
      layout,
      skill: fixture.SKILL,
      loaded,
      seats: SEATS,
    });
    const decided = `${fixture.SKILL}-r02`;
    // On r02 only anthropic and openai endorse; every other rule is unanimous.
    const { call } = votingCall((job) =>
      reply(job.rule.id !== decided || job.seat !== 'xai'),
    );
    await vote.runVotes({ jobs, call, sleep: noSleep });
    const summary = vote.writeSummary({
      layout,
      skill: fixture.SKILL,
      loaded,
      seats: SEATS,
      writerModel: 'model-a',
    });
    assert.equal(summary.writer_model, 'model-a');
    assert.deepEqual(summary.writer_seats, ['anthropic']);
    assert.deepEqual(
      summary.rules
        .filter((rule) => rule.writer_decided)
        .map((rule) => rule.id),
      [decided],
    );
    const list = fs.readFileSync(
      vote.listFile(extract.writerPaths(layout, fixture.SKILL)),
      'utf8',
    );
    assert.match(list, /decided by the writer's family/);
  }));

test('a provider block between failed votes neither counts nor resets the streak', () =>
  withRules(async (layout) => {
    const { jobs, call } = seatScript(layout, [down, block, down]);
    await assert.rejects(
      vote.runVotes({ jobs, call, sleep: noSleep, systemicAfter: 2 }),
      (error) => error.name === 'SystemicFailureError',
    );
  }));

test('a reply that is not a vote between failed votes resets the streak', () =>
  withRules(async (layout) => {
    const { jobs, call } = seatScript(layout, [down, notAVote, down]);
    const results = await vote.runVotes({
      jobs,
      call,
      sleep: noSleep,
      systemicAfter: 2,
    });
    assert.equal(results.failed.length, 3);
  }));
