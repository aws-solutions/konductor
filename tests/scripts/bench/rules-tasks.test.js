// SPDX-License-Identifier: Apache-2.0
// The task step of the rules writer and the owner's approval before it, on a stub call: the prompt, the checks of
// this step, the approval files, the batch loop and its refusals.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const approval = require('../../../scripts/bench/lib/rules-approval');
const extract = require('../../../scripts/bench/lib/rules-extract');
const tasks = require('../../../scripts/bench/lib/rules-tasks');
const vote = require('../../../scripts/bench/lib/rules-vote');
const { createLayout } = require('../../../scripts/bench/lib/layout');
const fixture = require('./writer-fixture');
const helpers = require('./helpers');

const SEATS = [
  { seat: 'anthropic', model: 'model-a' },
  { seat: 'openai', model: 'model-b' },
  { seat: 'xai', model: 'model-c' },
];
const DROPPED = `${fixture.SKILL}-r08`;
const noSleep = async () => {};
const ok = (text) => ({ ok: true, text, usd: 0.03, ms: 5, error: null });
const failed = (error) => ({ ok: false, text: '', usd: 0, ms: 5, error });
const voteReply = (endorse) => ({
  ok: true,
  text: JSON.stringify({ endorse, style_only: false, reason: 'Because.' }),
  usd: 0,
  error: null,
});

/**
 * A layout with the fixture's rules.json, a finished vote and vote.json. `decide(job)` is each seat's endorse; the
 * default drops r08 on every seat, as the fixture's own votes do.
 */
async function voted(layout, decide = (job) => job.rule.id !== DROPPED) {
  const paths = extract.writerPaths(layout, fixture.SKILL);
  extract.writeRulesFile({
    paths,
    skill: fixture.SKILL,
    data: fixture.rulesFile(),
    skillMd: fixture.SKILL_MD,
  });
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
  await vote.runVotes({
    jobs,
    call: async (job) => voteReply(decide(job)),
    sleep: noSleep,
  });
  vote.writeSummary({ layout, skill: fixture.SKILL, loaded, seats: SEATS });
  return paths;
}

const inputOf = (layout) =>
  tasks.loadForTasks({
    layout,
    skill: fixture.SKILL,
    skillMd: fixture.SKILL_MD,
  });
const goodReply = () => fixture.render(fixture.tasksData());

/** A call that answers from `replies` in order (the last one repeats) and records each prompt. */
function scriptedCall(replies) {
  const seen = [];
  const call = async (job, attempt, prompt, meta) => {
    seen.push({ batch: job.batch, attempt, prompt, meta });
    const next = replies[Math.min(seen.length - 1, replies.length - 1)];
    return typeof next === 'function' ? next(job) : next;
  };
  return { call, seen };
}

// ---- approval ------------------------------------------------------------------------------------------------

test('flagReasons: a kept style rule, a 2 of 3 keep and a 1 of 3 drop are flagged; a unanimous result is not', () => {
  assert.equal(
    approval.flagReasons({ kept: true, class: 'useful', endorse: 3 }).length,
    0,
  );
  assert.equal(
    approval.flagReasons({ kept: false, class: 'useful', endorse: 0 }).length,
    0,
  );
  assert.match(
    approval.flagReasons({ kept: true, class: 'style', endorse: 3 })[0],
    /style/,
  );
  assert.match(
    approval.flagReasons({ kept: true, class: 'useful', endorse: 2 })[0],
    /2 of 3/,
  );
  assert.match(
    approval.flagReasons({ kept: false, class: 'useful', endorse: 1 })[0],
    /1 of 3/,
  );
  // A rule the writer's family decided says so, beside the split that makes it a close call.
  assert.deepEqual(
    approval
      .flagReasons({
        kept: true,
        class: 'useful',
        endorse: 2,
        writer_decided: true,
      })
      .map((reason) => reason.split(':')[0]),
    ['kept by 2 of 3 seats', "decided by the writer's family"],
  );
});

test('an approval with nothing flagged is approved on its own, with no approver and the time it was written', () =>
  helpers.withTmpAsync(async (dir) => {
    const layout = createLayout({ root: dir });
    // Every seat drops r08 and the style rule r07, and keeps the rest: nothing is flagged.
    const style = `${fixture.SKILL}-r07`;
    const paths = await voted(
      layout,
      (job) => job.rule.id !== DROPPED && job.rule.id !== style,
    );
    const input = inputOf(layout);
    const written = approval.ensureApproval({
      layout,
      skill: fixture.SKILL,
      summary: input.votes,
      now: () => new Date('2026-12-15T10:00:00.000Z'),
    });
    assert.equal(written.auto, true);
    const record = JSON.parse(
      fs.readFileSync(approval.approvalFiles(paths).json, 'utf8'),
    );
    assert.equal(record.approved_by, null);
    assert.equal(record.approved_at, '2026-12-15T10:00:00.000Z');
  }));

test('an approval with flagged rules waits for the owner, is written once, and goes stale when the vote changes', () =>
  helpers.withTmpAsync(async (dir) => {
    const layout = createLayout({ root: dir });
    // openai rejects r02, so r02 is kept by 2 of 3 and flagged; the style rule r07 is flagged too.
    const paths = await voted(layout, (job) =>
      job.rule.id === DROPPED
        ? false
        : !(job.seat === 'openai' && job.rule.id === `${fixture.SKILL}-r02`),
    );
    const input = inputOf(layout);
    const first = approval.ensureApproval({
      layout,
      skill: fixture.SKILL,
      summary: input.votes,
    });
    assert.equal(first.written, true);
    assert.equal(first.approved, false);
    assert.deepEqual(first.flagged.map((rule) => rule.id).sort(), [
      `${fixture.SKILL}-r02`,
      `${fixture.SKILL}-r07`,
    ]);
    const files = approval.approvalFiles(paths);
    const md = fs.readFileSync(files.md, 'utf8');
    assert.ok(md.includes(`## ${fixture.SKILL}-r02`));
    assert.ok(md.includes('- openai: reject'));
    assert.throws(
      () =>
        approval.assertApproved({
          layout,
          skill: fixture.SKILL,
          summary: inputOf(layout).votes,
        }),
      (error) => error.name === 'ApprovalError' && error.pending === true,
    );
    const again = approval.ensureApproval({
      layout,
      skill: fixture.SKILL,
      summary: input.votes,
    });
    assert.equal(again.written, false);

    const record = JSON.parse(fs.readFileSync(files.json, 'utf8'));
    assert.equal(record.approved_by, null);
    assert.equal(record.approved_at, null);
    // Approved with no name or date is not used, and neither is a name with a date that is not one.
    for (const incomplete of [
      { approved: true },
      { approved: true, approved_by: 'Owner' },
      { approved: true, approved_by: ' ', approved_at: '2026-12-15' },
      { approved: true, approved_by: 'Owner', approved_at: 'yesterday' },
      { approved: true, approved_by: 'Owner', approved_at: '2026-13-45' },
      { approved: true, approved_by: 'Owner', approved_at: '2026-02-30' },
      {
        approved: true,
        approved_by: 'Owner\nAdmin',
        approved_at: '2026-12-15',
      },
    ]) {
      fs.writeFileSync(
        files.json,
        JSON.stringify({ ...record, ...incomplete }),
      );
      assert.throws(
        () =>
          approval.assertApproved({
            layout,
            skill: fixture.SKILL,
            summary: inputOf(layout).votes,
          }),
        (error) =>
          error.name === 'ApprovalError' &&
          error.pending === true &&
          /no approver or date/.test(error.message),
      );
    }
    fs.writeFileSync(
      files.json,
      JSON.stringify({
        ...record,
        approved: true,
        approved_by: 'Owner',
        approved_at: '2026-12-15',
      }),
    );
    assert.equal(
      approval.assertApproved({
        layout,
        skill: fixture.SKILL,
        summary: inputOf(layout).votes,
      }).approved,
      true,
    );

    fs.appendFileSync(vote.summaryFile(paths), '\n');
    assert.throws(
      () =>
        approval.assertApproved({
          layout,
          skill: fixture.SKILL,
          summary: inputOf(layout).votes,
        }),
      (error) => /stale/.test(error.message) && error.pending === false,
    );
  }));

test('a vote with no flagged rule is approved on its own', () =>
  helpers.withTmpAsync(async (dir) => {
    const layout = createLayout({ root: dir });
    // Every seat keeps every rule but the style rule, which every seat drops: nothing is flagged.
    await voted(
      layout,
      (job) => job.rule.class !== 'style' && job.rule.id !== DROPPED,
    );
    const result = approval.ensureApproval({
      layout,
      skill: fixture.SKILL,
      summary: inputOf(layout).votes,
    });
    assert.equal(result.approved, true);
    assert.equal(result.auto, true);
    assert.equal(
      approval.assertApproved({
        layout,
        skill: fixture.SKILL,
        summary: inputOf(layout).votes,
      }).auto,
      true,
    );
  }));

// ---- inputs and prompt -----------------------------------------------------------------------------------------

test('loadForTasks refuses a skill with no finished vote', () =>
  helpers.withTmp((dir) => {
    const layout = createLayout({ root: dir });
    const paths = extract.writerPaths(layout, fixture.SKILL);
    extract.writeRulesFile({
      paths,
      skill: fixture.SKILL,
      data: fixture.rulesFile(),
      skillMd: fixture.SKILL_MD,
    });
    assert.throws(
      () => inputOf(layout),
      (error) => error.name === 'TaskInputError' && /vote/.test(error.message),
    );
  }));

test('the prompt holds the rules, the sections and the dropped rule, the second batch lists the first, and a repair is capped', () =>
  helpers.withTmpAsync(async (dir) => {
    const layout = createLayout({ root: dir });
    await voted(layout);
    const input = inputOf(layout);
    const prompt = tasks.buildPrompt(input, { batch: 'w1' });
    assert.ok(prompt.includes('=== SKILL.md ===\n---\nname: zephyr-ledger'));
    assert.ok(prompt.includes(`- ${fixture.SKILL}-r01 | value |`));
    assert.ok(prompt.includes(`- ${DROPPED} | out |`));
    assert.ok(prompt.includes('- Owners'));
    assert.ok(!prompt.includes('Situations already used'));
    const avoid = [
      {
        id: 'x-rules-1',
        title: 'Old case',
        prompt: 'The vendor said the deal is done. More text.',
        situation: 'The vendor said the deal is done.',
      },
    ];
    const second = tasks.buildPrompt(input, { batch: 'w2', avoid });
    assert.ok(
      second.includes('- Old case | The vendor said the deal is done.'),
    );
    const repair = tasks.buildPrompt(input, {
      batch: 'w1',
      previous: { text: 'z'.repeat(80000), problems: ['q'.repeat(900)] },
    });
    assert.ok(
      Buffer.byteLength(repair) - Buffer.byteLength(prompt) <=
        tasks.REPAIR_ALLOWANCE_BYTES,
    );
    assert.ok(!repair.includes('q'.repeat(301)));
  }));

test('closeness and avoidProblems refuse a repeat and a same title, and pass a new situation', () => {
  const near = tasks.closeness(
    'the quick brown fox jumps over the lazy dog today',
    'the quick brown fox jumps over the lazy dog now',
  );
  assert.ok(near.shingle > 0.5);
  const far = tasks.closeness(
    'a vendor contract renewal for the payroll team',
    'a broken pipeline on the night shift deploy',
  );
  assert.ok(far.shingle === 0 && far.words < 0.2);
  const problems = tasks.avoidProblems(
    [
      {
        id: 'n-1',
        title: 'Payroll renewal',
        prompt: 'a vendor contract renewal for the payroll team, please',
      },
    ],
    [
      {
        id: 'o-1',
        title: 'Payroll renewal',
        prompt: 'a vendor contract renewal for the payroll team',
      },
    ],
  );
  assert.equal(problems.length, 1);
  assert.match(problems[0], /same title/);
});

test('toolItemProblems flags an item that needs a tool and passes one about what the answer states', () => {
  const task = (text) => ({ id: 't-1', rubric: [{ rule_id: 'r01', text }] });
  for (const text of [
    'The plan is saved in the specs folder.',
    'The tests were run before the change.',
    'The answer created the file for the report.',
  ])
    assert.equal(tasks.toolItemProblems([task(text)]).length, 1, text);
  for (const text of [
    'Says the plan is saved in the specs folder.',
    'Gives the command that runs the tests.',
  ])
    assert.equal(tasks.toolItemProblems([task(text)]).length, 0, text);
});

test('checkTaskReply passes the fixture set and refuses it as a second batch of itself', () =>
  helpers.withTmpAsync(async (dir) => {
    const layout = createLayout({ root: dir });
    await voted(layout);
    const input = inputOf(layout);
    const first = tasks.checkTaskReply({
      input,
      batch: 'w1',
      text: goodReply(),
      avoid: null,
    });
    assert.equal(first.ok, true, first.errors.join('\n'));
    const avoid = first.tasks.map((task) => ({
      id: task.id,
      title: task.title,
      prompt: task.prompt,
    }));
    const second = tasks.checkTaskReply({
      input,
      batch: 'w2',
      text: goodReply(),
      avoid,
    });
    assert.equal(second.ok, false);
    assert.ok(
      second.errors.some((error) => /too close to first-set task/.test(error)),
    );
  }));

// ---- writing ---------------------------------------------------------------------------------------------------

const run = (layout, call) =>
  tasks.runTasks({
    skills: [
      { skill: fixture.SKILL, input: inputOf(layout), model: 'writer-model' },
    ],
    layout,
    call,
    sleep: noSleep,
  });

test('a good first batch is written; the second is repaired until it is not a repeat; nothing is written twice', () =>
  helpers.withTmpAsync(async (dir) => {
    const layout = createLayout({ root: dir });
    await voted(layout);
    // The second batch's first reply repeats the first batch, so it is sent back; the repair renames every task.
    const renamed = () =>
      fixture.render(
        fixture.tasksData().map((task, index) => ({
          ...task,
          title: `Fresh matter ${index + 1}`,
        })),
      );
    const { call, seen } = scriptedCall([
      ok(goodReply()),
      ok(goodReply()),
      ok(renamed()),
    ]);
    const results = await run(layout, call);
    assert.deepEqual(results.written, [{ skill: fixture.SKILL, batch: 'w1' }]);
    assert.equal(
      results.failed.length,
      1,
      'the renamed set still repeats the requests',
    );
    assert.equal(results.failed[0].batch, 'w2');
    assert.ok(seen[2].meta && seen[2].meta.repair);
    assert.ok(seen[1].prompt.includes('Situations already used'));
    const written = tasks.readBatch(layout, fixture.SKILL, 'w1');
    assert.equal(written.tasks.length, 8);
    assert.equal(written.model, 'writer-model');
    const files = tasks.taskPaths(layout, fixture.SKILL, 'w1');
    assert.ok(fs.readFileSync(files.reply, 'utf8').startsWith('%%% TASK'));
    const before = fs.readFileSync(files.tasks, 'utf8');
    const again = scriptedCall([ok(goodReply())]);
    await run(layout, again.call);
    assert.equal(fs.readFileSync(files.tasks, 'utf8'), before);
    assert.ok(again.seen.every((entry) => entry.batch === 'w2'));
  }));

test('a failed first batch stops the skill before the second; a credential failure is fatal', () =>
  helpers.withTmpAsync(async (dir) => {
    const layout = createLayout({ root: dir });
    await voted(layout);
    const rejected = scriptedCall([ok('not a set')]);
    const results = await run(layout, rejected.call);
    assert.equal(rejected.seen.length, tasks.ATTEMPTS);
    assert.ok(rejected.seen.every((entry) => entry.batch === 'w1'));
    assert.equal(results.failed[0].batch, 'w1');
    assert.ok(
      fs.existsSync(tasks.taskPaths(layout, fixture.SKILL, 'w1').failed),
    );
    const expired = scriptedCall([
      failed(
        'ExpiredTokenException: the security token included in the request is expired',
      ),
    ]);
    await assert.rejects(
      run(layout, expired.call),
      (error) => error.kind === 'credential' && Boolean(error.partial),
    );
  }));

test('a reply cut off at the output limit is sent back as a problem', () =>
  helpers.withTmpAsync(async (dir) => {
    const layout = createLayout({ root: dir });
    await voted(layout);
    const { call, seen } = scriptedCall([
      { ...ok(goodReply()), cutOff: true },
      ok(goodReply()),
    ]);
    const results = await run(layout, call);
    assert.ok(seen[1].prompt.includes('ran past the output limit'));
    assert.ok(results.written.some((entry) => entry.batch === 'w1'));
  }));

test('checkTaskReply refuses a set with a checklist item that needs a tool', () =>
  helpers.withTmpAsync(async (dir) => {
    const layout = createLayout({ root: dir });
    await voted(layout);
    const data = fixture.tasksData();
    data[0].rubric[0] = {
      ...data[0].rubric[0],
      text: 'The record is saved in the team folder for the quarter.',
    };
    const result = tasks.checkTaskReply({
      input: inputOf(layout),
      batch: 'w1',
      text: fixture.render(data),
      avoid: null,
    });
    assert.equal(result.ok, false);
    assert.ok(
      result.errors.some((error) => /needs a tool/.test(error)),
      result.errors.join('\n'),
    );
  }));

test('a batch that already has its tasks file gets no call', () =>
  helpers.withTmpAsync(async (dir) => {
    const layout = createLayout({ root: dir });
    await voted(layout);
    const files = tasks.taskPaths(layout, fixture.SKILL, 'w1');
    fs.mkdirSync(files.dir, { recursive: true });
    fs.writeFileSync(files.tasks, '{"tasks": []}\n');
    const { call, seen } = scriptedCall([ok(goodReply())]);
    const outcome = await tasks.writeTaskBatch({
      job: {
        skill: fixture.SKILL,
        batch: 'w1',
        input: inputOf(layout),
        avoid: null,
        model: 'm',
      },
      layout,
      call,
      sleep: noSleep,
    });
    assert.equal(outcome.status, 'exists');
    assert.equal(seen.length, 0);
    assert.equal(fs.readFileSync(files.tasks, 'utf8'), '{"tasks": []}\n');
  }));

test('a hand-written approval whose flagged list is not the vote one is refused, and a vote without endorse counts is refused', () =>
  helpers.withTmpAsync(async (dir) => {
    const layout = createLayout({ root: dir });
    const paths = await voted(layout, (job) =>
      job.rule.id === DROPPED
        ? false
        : !(job.seat === 'openai' && job.rule.id === `${fixture.SKILL}-r02`),
    );
    const summary = inputOf(layout).votes;
    approval.ensureApproval({ layout, skill: fixture.SKILL, summary });
    const files = approval.approvalFiles(paths);
    const record = JSON.parse(fs.readFileSync(files.json, 'utf8'));
    for (const forged of [
      { ...record, flagged: [], approved: true },
      { ...record, flagged: [], approved: true, auto: true },
    ]) {
      fs.writeFileSync(files.json, JSON.stringify(forged));
      assert.throws(
        () =>
          approval.assertApproved({ layout, skill: fixture.SKILL, summary }),
        /lists no rule as flagged, but the vote flags/,
      );
    }
    fs.writeFileSync(
      files.json,
      JSON.stringify({ ...record, approved: true, auto: true }),
    );
    assert.throws(
      () => approval.assertApproved({ layout, skill: fixture.SKILL, summary }),
      /but the vote flags/,
    );
    const noCounts = {
      ...summary,
      rules: summary.rules.map(({ endorse, ...rule }) => rule),
    };
    assert.throws(() => approval.flaggedRules(noCounts), /no endorse count/);
  }));

test('a rule dropped as style only although 2 or 3 seats endorse it is flagged', () => {
  const reasons = approval.flagReasons({
    id: 'x-r01',
    kept: false,
    class: 'useful',
    endorse: 3,
    style_only: 2,
  });
  assert.match(
    reasons[0],
    /dropped as style only by 2 seats although 3 of 3 endorse it/,
  );
  assert.match(
    approval.renderApproval({ skill: 'x', flagged: [], auto: true }),
    /kept by all three seats or dropped by all three/,
  );
});

test('assertApproved refuses a missing file, another skill, a text approved, and no basis', () =>
  helpers.withTmpAsync(async (dir) => {
    const layout = createLayout({ root: dir });
    const paths = await voted(layout);
    const summary = inputOf(layout).votes;
    const check = () =>
      approval.assertApproved({ layout, skill: fixture.SKILL, summary });
    assert.throws(check, /no approval\.json/);
    approval.ensureApproval({ layout, skill: fixture.SKILL, summary });
    const files = approval.approvalFiles(paths);
    const record = JSON.parse(fs.readFileSync(files.json, 'utf8'));
    for (const bad of [
      { ...record, skill: 'other-skill' },
      { ...record, approved: 'yes' },
      { ...record, basis: undefined },
    ]) {
      fs.writeFileSync(files.json, JSON.stringify(bad));
      assert.throws(check, /is not an approval file/);
    }
  }));

test('the evidence of a second-batch call records the first-batch task each new task comes closest to', () =>
  helpers.withTmpAsync(async (dir) => {
    const layout = createLayout({ root: dir });
    await voted(layout);
    const { call } = scriptedCall([ok(goodReply())]);
    await run(layout, call);
    const files = tasks.taskPaths(layout, fixture.SKILL, 'w2');
    const record = JSON.parse(fs.readFileSync(files.rawFile(1), 'utf8'));
    assert.equal(record.closest.length, 8);
    assert.equal(record.closest[0].with, `${fixture.SKILL}-rules-1`);
    assert.equal(record.closest[0].shingle, 1);
  }));

test('a call that ends past the output limit is repaired with a shorter set, not retried as it was', () =>
  helpers.withTmpAsync(async (dir) => {
    const layout = createLayout({ root: dir });
    await voted(layout);
    const cutOff = {
      ok: false,
      text: '',
      usd: 0.4,
      ms: 5,
      cutOff: true,
      error: 'reply cut off at the output limit of 32000 tokens',
    };
    const { call, seen } = scriptedCall([cutOff, ok(goodReply())]);
    const results = await run(layout, call);
    assert.ok(seen[1].meta && seen[1].meta.repair);
    assert.ok(seen[1].prompt.includes('ran past the output limit'));
    assert.ok(!seen[1].prompt.includes('=== The rejected reply ==='));
    assert.ok(results.written.some((entry) => entry.batch === 'w1'));
  }));

test('three replies past the output limit end the batch as failed after three calls, with their spend booked', () =>
  helpers.withTmpAsync(async (dir) => {
    const layout = createLayout({ root: dir });
    await voted(layout);
    const cutOff = {
      ok: false,
      text: '',
      usd: 0.4,
      ms: 5,
      cutOff: true,
      error: 'reply cut off at the output limit of 32000 tokens',
    };
    const { call, seen } = scriptedCall([cutOff]);
    const results = await run(layout, call);
    assert.equal(seen.length, tasks.ATTEMPTS);
    assert.ok(seen.every((entry) => entry.batch === 'w1'));
    assert.ok(seen.slice(1).every((entry) => entry.meta && entry.meta.repair));
    assert.deepEqual(results.written, []);
    assert.equal(results.failed[0].batch, 'w1');
    assert.match(results.failed[0].reason, /past the output limit/);
    assert.equal(results.usd, Number((0.4 * tasks.ATTEMPTS).toFixed(6)));
    const failedRecord = JSON.parse(
      fs.readFileSync(
        tasks.taskPaths(layout, fixture.SKILL, 'w1').failed,
        'utf8',
      ),
    );
    assert.equal(failedRecord.any_reply, true);
  }));
