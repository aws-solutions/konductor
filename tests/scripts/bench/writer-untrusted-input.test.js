// SPDX-License-Identifier: Apache-2.0
// The text the writer's checks read is a model's reply, so it is untrusted: a long token must not crash or stall a
// gate, a defect in the code must not be sent back to the model as a repair, and a message that quotes the reply must
// not carry a secret-shaped string or an account number.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const extractChecks = require('../../../scripts/bench/lib/rules-extract-checks');
const taskChecks = require('../../../scripts/bench/lib/rules-task-checks');
const gates = require('../../../scripts/bench/lib/writer-gates');
const fixture = require('./writer-fixture');

const { SKILL, SKILL_MD, ruleId } = fixture;
const RULE_IDS = fixture.RULES.map((rule) => ruleId(rule.number));
const scenario = (fields) => ({ id: 's1', title: '', prompt: '', ...fields });
const KEY_ID = ['AKIA', 'QWERTYUIOPASDFGH'].join('');
const NUMBER = ['9876', '5432', '1098'].join('');
const DASHED = ['9876', '5432', '1098'].join('-');
const DIGITS = NUMBER;
const PARTS = ['9876', '5432', '1098'];

/** Runs `run` and returns the milliseconds it took. */
const timeOf = (run) => {
  const start = Date.now();
  run();
  return Date.now() - start;
};
const checkTasks = (text, extra = {}) =>
  taskChecks.checkReply({
    skill: SKILL,
    batch: 'b1',
    text,
    rules: fixture.rulesFile(),
    votes: fixture.votesEntry(),
    skillMd: SKILL_MD,
    ...extra,
  });
const GOOD = () => fixture.render(fixture.tasksData());

// ---- the gates -----------------------------------------------------------------------------------

test('a very long token cannot make a gate crash or crawl', () => {
  // A run with no space is refused before any pattern reads it, whatever its shape.
  for (const run of [
    'a/'.repeat(60000),
    'a.'.repeat(50000) + '(',
    `git push ${'a'.repeat(60000)}`,
  ]) {
    let problems;
    const took = timeOf(() => {
      problems = gates.leakProblems([scenario({ prompt: run })], {
        body: 'plain',
      });
    });
    assert.match(
      problems.join('\n'),
      /s1: has \d+ characters in a row with no space/,
    );
    assert.ok(took < 2000, `${took} ms`);
  }
  const longArgument = `git push ${'a'.repeat(60000)}`;
  assert.ok(
    timeOf(() =>
      gates.leakProblems([scenario({ prompt: longArgument })], { body: 'x' }),
    ) < 2000,
    'leak gate on one long argument',
  );
  assert.ok(
    timeOf(() =>
      gates.bundledItemProblems([scenario({ rubric: [longArgument] })]),
    ) < 2000,
    'bundle gate on one long argument',
  );
});

test('the longest unbroken run that is still read is 400 characters', () => {
  const read = (length) =>
    gates.leakProblems([scenario({ prompt: 'x'.repeat(length) })], {
      body: 'plain',
    });
  assert.deepEqual(read(400), []);
  assert.match(
    read(401).join('\n'),
    /has 401 characters in a row with no space/,
  );
  // A checklist item over the limit is left to the leak gate, which refuses it.
  assert.deepEqual(
    gates.bundledItemProblems([
      scenario({ rubric: [`a, b, c, d, ${'x'.repeat(500)}`] }),
    ]),
    [],
  );
});

test('a command argument is a flag or a run of argument characters with a special one in it', () => {
  const body = 'git push --force origin v1.2.3 and git push origin main';
  const found = (prompt) =>
    gates.leakProblems([scenario({ prompt })], { body }).length;
  assert.equal(found('git push --force origin v1.2.3'), 1);
  assert.equal(
    found('git push origin main'),
    0,
    'plain words after a verb are stock',
  );
});

test('a token is found only as a whole token, by the rules of its first and last character', () => {
  const body = 'Limit is 1.5 units and the code is A1.';
  const found = (prompt) =>
    gates.leakProblems([scenario({ prompt })], { body }).length;
  // "1.5" is a number of the body; "5" alone is not found inside it.
  assert.equal(found('Allow 1.5 units'), 0, 'not a leak signal on its own');
  const withBody = (token, text) =>
    gates.leakProblems([scenario({ prompt: token })], { body: text }).length;
  assert.equal(withBody('Use 12345 here', 'the value 12345 matters'), 1);
  assert.equal(withBody('Use 12345 here', 'the value 123456 matters'), 0);
  assert.equal(withBody('Use 12345 here', 'the value 1.12345 matters'), 0);
  assert.equal(withBody('Use 12345 here', 'the value 12345.5 matters'), 0);
  assert.equal(withBody('Use 12345 here', 'the value 12345. Next'), 1);
});

// ---- the task checks -----------------------------------------------------------------------------

test('a vote made from another SKILL.md, a rule listed twice and a vote listed twice are refused', () => {
  const table = (votes, rules = fixture.rulesFile()) =>
    taskChecks.bucketTable({ skill: SKILL, rules, votes });
  const otherVote = fixture.votesEntry();
  otherVote.skill_md_sha256 = 'd'.repeat(64);
  assert.throws(
    () => table(otherVote),
    /the vote was made from a different SKILL\.md than the rules file/,
  );
  const withoutHash = fixture.votesEntry();
  delete withoutHash.skill_md_sha256;
  assert.throws(
    () => table(withoutHash),
    /the vote does not say which SKILL\.md it was made from/,
  );
  const votedTwice = fixture.votesEntry();
  votedTwice.rules.push({ ...votedTwice.rules[0] });
  assert.throws(() => table(votedTwice), /the vote file lists a rule twice/);
  const listedTwice = fixture.rulesFile();
  listedTwice.rules.push({ ...listedTwice.rules[0] });
  assert.throws(
    () => table(fixture.votesEntry(), listedTwice),
    /zephyr-ledger-r01: the rules file lists it twice/,
  );
  for (const votes of [otherVote, votedTwice, withoutHash])
    assert.ok(checkTasks(GOOD(), { votes }).errors.length > 0);
});

test('a defect in the code is thrown, not reported as an error of the reply', () => {
  assert.throws(() => checkTasks(GOOD(), { rules: null }), TypeError);
  // A defect inside the parser is thrown too: a reply that cannot be turned into text is not a reply error.
  const unreadable = {
    toString() {
      throw new TypeError('defect');
    },
  };
  assert.throws(() => checkTasks(unreadable), TypeError);
  assert.ok(new taskChecks.CheckInputError('x') instanceof Error);
});

test('field and cue names that are also object properties are kept as ordinary names', () => {
  const text = GOOD()
    .replace('%%% PROMPT', '__proto__: x\n%%% PROMPT')
    .replace('r01: Cue', '__proto__: Cue\nr01: Cue');
  const parsed = taskChecks.parseReply(SKILL, text, { ids: RULE_IDS });
  assert.equal(parsed.tasks.length, 8);
  assert.equal(parsed.tasks[0].id, `${SKILL}-rules-1`);
  assert.ok(Object.keys(parsed.tasks[0].cues).includes('__proto__'));
  // The cue names no rule, so the check names it instead of the parser dropping it.
  assert.match(
    checkTasks(text).errors.join('\n'),
    /cue for unusable rule __proto__/,
  );
});

// ---- time on hostile whitespace and fences ---------------------------------------------------------

// A bound of 2 seconds catches a quadratic or worse pattern at these sizes; the linear code needs milliseconds.
const SLOW_MS = 2000;

test('a fenced rules reply made of blank lines or spaces is read in linear time', () => {
  for (const size of [20000, 100000]) {
    for (const [name, reply] of [
      ['blank lines', `\`\`\`json\n${'\n'.repeat(size)}x`],
      [
        'blank lines then a closing fence',
        `\`\`\`json\n${'\n'.repeat(size)}\`\`\``,
      ],
      ['spaces', `\`\`\`json\n{"a":1}\n${' '.repeat(size)}x`],
      [
        'spaces then a closing fence',
        `\`\`\`json\n${' '.repeat(size)}\n\`\`\``,
      ],
      ['fence lines', '```\n'.repeat(size / 4)],
    ]) {
      const took = timeOf(() => extractChecks.parseJsonReply(reply));
      assert.ok(took < SLOW_MS, `${name} ${size}: ${took} ms`);
    }
    const took = timeOf(() =>
      extractChecks.checkReply({
        skill: SKILL,
        text: `\`\`\`json\n${'\n'.repeat(size)}x`,
        skillMd: SKILL_MD,
      }),
    );
    assert.ok(took < SLOW_MS, `checkReply ${size}: ${took} ms`);
  }
});

test('a task reply with a long run of white space is read in linear time', () => {
  const size = 100000;
  const withPrompt = (change) => {
    const tasks = fixture.tasksData();
    change(tasks[0]);
    return fixture.render(tasks);
  };
  for (const [name, reply] of [
    ['trailing spaces', `${GOOD()}${' '.repeat(size)}`],
    ['trailing spaces then x', `${GOOD()}${' '.repeat(size)}x`],
    ['trailing blank lines', `${GOOD()}${'\n'.repeat(size)}`],
    ['trailing tabs and spaces', `${GOOD()}${' \t'.repeat(size / 2)}`],
    ['spaces before the first marker', `${' '.repeat(size)}\n${GOOD()}`],
    [
      'spaces in a request',
      withPrompt((task) => (task.prompt += `${' '.repeat(size)}x`)),
    ],
    [
      'blank lines in a request',
      withPrompt((task) => (task.prompt += `${'\n'.repeat(size)}x`)),
    ],
    [
      'spaces after the last item',
      withPrompt((task) => (task.why += ' '.repeat(size))),
    ],
    [
      'an outer fence with blank lines',
      `\`\`\`\n${'\n'.repeat(size)}${GOOD()}\`\`\`\n`,
    ],
  ]) {
    const took = timeOf(() => checkTasks(reply));
    assert.ok(took < SLOW_MS, `${name}: ${took} ms`);
  }
  for (const name of ['normalizeReply', 'parseReply']) {
    const took = timeOf(() =>
      name === 'normalizeReply'
        ? taskChecks.normalizeReply(`%%% TASK\nid: a\n${' '.repeat(size)}x`)
        : taskChecks.parseReply(
            SKILL,
            `%%% TASK\nid: a\n%%% PROMPT\nhello${' '.repeat(size)}x\n%%% WHY\nw`,
          ),
    );
    assert.ok(took < SLOW_MS, `${name}: ${took} ms`);
  }
});

test('a checklist item made of unclosed parentheses is refused or skipped in linear time', () => {
  const FAST_MS = 200;
  for (const unit of ['(a ', '(a (b ', '( ']) {
    const item = `x ${unit.repeat(Math.floor(gates.MAX_REPLY_CHARS / unit.length) - 1)}`;
    assert.ok(item.length <= gates.MAX_REPLY_CHARS);
    let problems;
    const took = timeOf(() => {
      problems = gates.bundledItemProblems([{ id: 's1', rubric: [item] }]);
    });
    assert.ok(took < FAST_MS, `${JSON.stringify(unit)}: ${took} ms`);
    assert.deepEqual(problems, []);
  }
  // As a whole reply: the item is also an error of the set check, which names its length.
  const tasks = fixture.tasksData();
  tasks[0].rubric[0].text = `x ${'(a '.repeat(80000)}`;
  let result;
  const took = timeOf(() => {
    result = checkTasks(fixture.render(tasks));
  });
  assert.ok(took < SLOW_MS, `checkReply: ${took} ms`);
  assert.equal(result.ok, false);
  assert.match(
    result.errors.join('\n'),
    /a rubric item has \d+ characters, the most allowed is 400/,
  );
});

test('a reply over the size limit is refused unread by the task checks, and one at the limit is read', () => {
  const limit = gates.MAX_REPLY_CHARS;
  const padded = (length) => `${GOOD()}${' '.repeat(length - GOOD().length)}`;
  assert.ok(checkTasks(padded(limit)).ok);
  const refused = checkTasks(padded(limit + 1));
  assert.equal(refused.ok, false);
  assert.match(
    refused.errors.join('\n'),
    /the reply has 262145 characters, the most that is read is 262144/,
  );
  assert.throws(
    () => taskChecks.normalizeReply(' '.repeat(limit + 1)),
    taskChecks.CheckInputError,
  );
});

// ---- the vote and the parser ----------------------------------------------------------------------

test('a key, a block or a cue written twice in a task is an error that names it, not a silent last-wins', () => {
  const twice = (find, add) => GOOD().replace(find, `${find}${add}`);
  const cases = [
    [
      twice('title: Situation 1\n', 'title: Another\n'),
      /zephyr-ledger-rules-1: written twice: the key "title"/,
    ],
    [
      twice('%%% WHY\nWhy task 1 matters.\n', '%%% WHY\nA second why.\n'),
      /written twice: the block "%%% WHY"/,
    ],
    [
      GOOD().replace(
        '%%% WHY',
        '%%% PROMPT\nA second request that replaces the first.\n%%% WHY',
      ),
      /written twice: the block "%%% PROMPT"/,
    ],
    [
      twice(
        'r01: Cue for rule 1 in task 1.\n',
        'zephyr-ledger-r01: A second cue.\n',
      ),
      /the cue for zephyr-ledger-r01 is written twice/,
    ],
  ];
  for (const [reply, pattern] of cases) {
    const result = checkTasks(reply);
    assert.equal(result.ok, false);
    assert.match(result.errors.join('\n'), pattern);
  }
  // Two tasks with the same id are named as well.
  const duplicate = GOOD().replace(
    'id: zephyr-ledger-rules-2',
    'id: zephyr-ledger-rules-1',
  );
  assert.match(
    checkTasks(duplicate).errors.join('\n'),
    /zephyr-ledger-rules-1: duplicate id/,
  );
});

test('a vote must carry the hash of the SKILL.md and match the rules, or the check stops before it reads a task', () => {
  const noHash = fixture.votesEntry();
  delete noHash.skill_md_sha256;
  for (const [votes, pattern] of [
    [noHash, /skill_md_sha256 is missing/],
    [{ ...noHash, skill_md_sha256: '' }, /skill_md_sha256 is missing/],
    [{ ...noHash, skill_md_sha256: 7 }, /skill_md_sha256 is missing/],
    [
      { ...noHash, skill_md_sha256: 'f'.repeat(64) },
      /made from a different SKILL\.md/,
    ],
  ]) {
    const result = checkTasks(GOOD(), { votes });
    assert.equal(result.ok, false);
    assert.match(result.errors.join('\n'), pattern);
    assert.deepEqual(result.tasks, [], 'no task is read');
  }
  const noClass = fixture.votesEntry();
  delete noClass.rules[3].class;
  assert.match(
    checkTasks(GOOD(), { votes: noClass }).errors.join('\n'),
    /zephyr-ledger-r04: class is useful in the rules file and missing in the vote file/,
  );
  const nullVote = fixture.votesEntry();
  nullVote.rules[2] = null;
  assert.match(
    checkTasks(GOOD(), { votes: nullVote }).errors.join('\n'),
    /a rule of the vote file is not an object/,
  );
});

test('a 12-digit number split into groups or glued to a letter stops the task set, and the value is not printed', () => {
  for (const [text, last4] of [
    [DASHED, '1098'],
    [PARTS.join(' '), '1098'],
    [
      `${DIGITS.slice(0, 3)},${DIGITS.slice(3, 6)},${DIGITS.slice(6, 9)},${DIGITS.slice(9)}`,
      '1098',
    ],
    [`acct${DIGITS}`, '1098'],
  ]) {
    const tasks = fixture.tasksData();
    tasks[2].prompt = `${tasks[2].prompt} Our account is ${text}.`;
    const result = checkTasks(fixture.render(tasks));
    assert.equal(result.ok, false, text);
    const message = result.errors.join('\n');
    assert.match(message, new RegExp(`first ends in ${last4}`), text);
    assert.ok(!message.includes('98765'), 'the value is not printed');
  }
});

// ---- messages ------------------------------------------------------------------------------------

test("task messages that quote the model's text carry no secret-shaped string or account number", () => {
  const result = checkTasks(
    GOOD().replace(
      `value | ${ruleId(1)}`,
      `maybe ${KEY_ID} ${NUMBER} | ${ruleId(1)}`,
    ),
  );
  assert.equal(result.ok, false);
  const text = result.errors.join('\n');
  assert.match(text, /bad rubric line/);
  assert.ok(!text.includes(KEY_ID), 'the key id is masked');
  assert.ok(!text.includes(NUMBER), 'the account number is masked');
});

test('a repair message that quotes a rule id of a checklist item is masked too, on the path of a set that parsed', () => {
  const tasks = fixture.tasksData();
  tasks[0].rubric[0].rule_id = KEY_ID;
  tasks[0].rubric[1].rule_id = NUMBER;
  const result = checkTasks(fixture.render(tasks));
  const text = result.errors.join('\n');
  assert.match(text, /unknown rule/);
  assert.ok(!text.includes(KEY_ID));
  assert.ok(!text.includes(NUMBER));
});

test("rule messages that quote the model's text carry no secret-shaped string or account number", () => {
  const good = fixture.rulesFile();
  good.rules[0].source_quote = `Do ${KEY_ID} for ${NUMBER} now`;
  const result = extractChecks.checkReply({
    skill: SKILL,
    text: JSON.stringify({
      request_context: good.request_context,
      rules: good.rules,
    }),
    skillMd: SKILL_MD,
  });
  assert.equal(result.ok, false);
  const text = result.errors.join('\n');
  assert.match(text, /source_quote is not a substring/);
  assert.ok(!text.includes(KEY_ID));
  assert.ok(!text.includes(NUMBER));
});
