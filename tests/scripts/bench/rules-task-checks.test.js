// SPDX-License-Identifier: Apache-2.0
// Tests for the parser and the checks of a written task set (scripts/bench/lib/rules-task-checks.js), against an
// invented skill. Each check is shown to stop a set that breaks it; the good set passes every one.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const checks = require('../../../scripts/bench/lib/rules-task-checks');
const fixture = require('./writer-fixture');

const { SKILL, SKILL_MD, ruleId } = fixture;
const RULE_IDS = fixture.RULES.map((rule) => ruleId(rule.number));

/** Runs every check on `text` for the good rules and votes, with `extra` input changes. */
function check(text, extra = {}) {
  return checks.checkReply({
    skill: SKILL,
    batch: 'b1',
    text,
    rules: fixture.rulesFile(),
    votes: fixture.votesEntry(),
    skillMd: SKILL_MD,
    ...extra,
  });
}
const GOOD = () => fixture.render(fixture.tasksData());
/** The check result of the good tasks after `change` edits them. */
function checkChanged(change, extra = {}) {
  const tasks = fixture.tasksData();
  change(tasks);
  return check(fixture.render(tasks), extra);
}
const errorText = (result) => result.errors.join('\n');
/** The same skill with extra SKILL.md text, and the rules and votes that belong to that text. */
function withSkillMd(addition) {
  const skillMd = `${SKILL_MD}${addition}`;
  const sha = crypto.createHash('sha256').update(skillMd).digest('hex');
  return {
    skillMd,
    rules: { ...fixture.rulesFile(), skill_md_sha256: sha },
    votes: { ...fixture.votesEntry(), skill_md_sha256: sha },
  };
}

// ---- buckets -------------------------------------------------------------------------------------

test('the good reply passes every check', () => {
  const result = check(GOOD());
  assert.deepEqual(result.errors, []);
  assert.equal(result.ok, true);
  assert.equal(result.tasks.length, 8);
  assert.equal(result.flags_hard, 0);
  assert.deepEqual(result.gaps, []);
  assert.deepEqual(
    [...result.table]
      .filter(([, rule]) => rule.bucket === 'out')
      .map(([id]) => id),
    [ruleId(8)],
  );
  assert.equal(result.table.get(ruleId(1)).bucket, 'value');
  assert.equal(result.table.get(ruleId(5)).bucket, 'guard');
  assert.equal(result.table.get(ruleId(7)).bucket, 'format');
});

test('buckets come from the vote: useful = value, generic = guard, style = format, voted out = out', () => {
  assert.deepEqual(
    ['useful', 'generic', 'style'].map((ruleClass) =>
      checks.bucketOf(ruleClass, true),
    ),
    ['value', 'guard', 'format'],
  );
  for (const ruleClass of ['useful', 'generic', 'style'])
    assert.equal(checks.bucketOf(ruleClass, false), 'out');
});

test('a pending vote, a changed class and a rule the rules file lacks stop the table', () => {
  const rules = fixture.rulesFile();
  const table = (votes) => checks.bucketTable({ skill: SKILL, rules, votes });
  assert.throws(
    () => table(fixture.votesEntry({ pendingNumber: 3 })),
    /r03: no finished vote \(kept is null\)/,
  );
  const swapped = fixture.votesEntry();
  swapped.rules[0].class = 'style';
  assert.throws(
    () => table(swapped),
    /class is useful in the rules file and style in the vote file/,
  );
  const extra = fixture.votesEntry();
  extra.rules.push({ id: ruleId(9), class: 'useful', kept: true });
  assert.throws(
    () => table(extra),
    /lists rule\(s\) the rules file does not have: .*r09/,
  );
  const missing = fixture.votesEntry();
  missing.rules.pop();
  assert.throws(() => table(missing), /r08: not in the vote file/);
  assert.throws(() => table(null), /has no entry for this skill/);
});

// ---- the parser ----------------------------------------------------------------------------------

test('parser: short and full rule ids, an outer fence, text before the first marker, other blocks ignored', () => {
  const full = checks.parseReply(SKILL, GOOD(), { ids: RULE_IDS });
  assert.equal(full.tasks.length, 8);
  assert.equal(full.tasks[0].rubric[0].rule_id, ruleId(1));
  const shortForm = GOOD().replace(new RegExp(`\\| ${SKILL}-r`, 'g'), '| r');
  const parsedShort = checks.parseReply(SKILL, shortForm, { ids: RULE_IDS });
  assert.equal(
    parsedShort.tasks[0].rubric[0].rule_id,
    ruleId(1),
    'short ids are written in full',
  );
  assert.deepEqual(
    Object.keys(parsedShort.tasks[0].cues),
    Object.keys(full.tasks[0].cues),
  );
  assert.equal(
    checks.parseReply(SKILL, `\`\`\`text\n${GOOD()}\`\`\`\n`).tasks.length,
    8,
  );
  assert.equal(
    checks.parseReply(SKILL, `Here are the tasks:\n\n${GOOD()}`).tasks.length,
    8,
  );
  const extras = GOOD().replace(
    '%%% PROMPT',
    'bias_risk: low\ndifficulty: standard\n%%% PROMPT',
  );
  assert.equal(checks.parseReply(SKILL, extras).tasks.length, 8);
  const withLayout = `%%% LAYOUT\n- A fact.\n${GOOD()}%%% EXPECT\nmiss: none\n`;
  const parsedLayout = checks.parseReply(SKILL, withLayout);
  assert.equal(parsedLayout.tasks.length, 8);
  assert.equal(
    parsedLayout.tasks[7].why,
    'Why task 8 matters.',
    'a trailing block is not part of the last field',
  );
});

test('parser: an outer fence is removed at both ends, and a fence that ends a pasted block is not an outer fence', () => {
  const fenced = checks.parseReply(SKILL, `\`\`\`text\n${GOOD()}\`\`\`\n`);
  assert.equal(fenced.tasks.length, 8);
  assert.deepEqual(Object.keys(fenced.tasks[7].cues), ['r04', 'r01', 'r02']);
  const tasks = fixture.tasksData();
  tasks[7].why = 'Ends with a block.\n\`\`\`\ncode\n\`\`\`';
  const unfenced = checks.parseReply(
    SKILL,
    `Intro line.\n${fixture.render(tasks)}`,
  );
  assert.ok(unfenced.tasks[7].why.endsWith('\`\`\`'));
});

test('parser: a fence inside a request is left alone, and a bad item or cue line is named with its task', () => {
  const tasks = fixture.tasksData();
  tasks[0].prompt = `${tasks[0].prompt}\n\`\`\`\nplain block\n\`\`\``;
  assert.ok(
    checks
      .parseReply(SKILL, fixture.render(tasks))
      .tasks[0].prompt.endsWith('```'),
  );
  assert.throws(
    () =>
      checks.parseReply(
        SKILL,
        GOOD().replace(`value | ${ruleId(1)}`, `maybe | ${ruleId(1)}`),
      ),
    /zephyr-ledger-rules-1: bad rubric line/,
  );
  assert.throws(
    () => checks.parseReply(SKILL, GOOD().replace('r01: Cue', 'no colon here')),
    /bad cue line/,
  );
  assert.equal(checks.parseReply(SKILL, '').tasks.length, 0);
});

test('a reply that cannot be read is an error of the check, not a throw', () => {
  const result = check(
    GOOD().replace(`value | ${ruleId(1)}`, `maybe | ${ruleId(1)}`),
  );
  assert.equal(result.ok, false);
  assert.match(errorText(result), /bad rubric line/);
  assert.equal(check('').ok, false);
});

// ---- structure -----------------------------------------------------------------------------------

const BREAKS = [
  ['7 tasks', (tasks) => tasks.pop(), /expected 8 tasks, found 7/],
  [
    'a wrong id',
    (tasks) => (tasks[3].id = `${SKILL}-rules-9`),
    /expected id zephyr-ledger-rules-4/,
  ],
  [
    '4 items',
    (tasks) => (tasks[0].rubric.length = 4),
    /rubric has 4 items, need 5 to 8/,
  ],
  [
    '9 items',
    (tasks) => {
      for (let count = 0; count < 4; count += 1)
        tasks[0].rubric.push({ ...tasks[0].rubric[0] });
    },
    /rubric has 9 items/,
  ],
  [
    'a checklist item over 400 characters',
    (tasks) =>
      (tasks[0].rubric[0].text = `Names the owner of each choice${' and the date'.repeat(40)}.`),
    /a rubric item has \d+ characters, the most allowed is 400/,
  ],
  [
    'no guard item',
    (tasks) => {
      tasks[1].rubric = tasks[1].rubric.filter(
        (item) => item.bucket !== 'guard',
      );
      tasks[1].rubric.push({
        bucket: 'value',
        rule_id: ruleId(1),
        text: 'Another value item for this one.',
      });
    },
    /no guard item/,
  ],
  [
    'two format items',
    (tasks) => {
      tasks[0].rubric[3] = {
        bucket: 'format',
        rule_id: ruleId(7),
        text: 'A second format item for the task.',
      };
    },
    /2 format items, at most 1/,
  ],
  [
    'value items that are not the majority',
    (tasks) => {
      tasks[0].rubric = [
        tasks[0].rubric[0],
        tasks[0].rubric[1],
        tasks[0].rubric[3],
        tasks[0].rubric[4],
        {
          bucket: 'guard',
          rule_id: ruleId(6),
          text: 'A second guard item for it.',
        },
      ];
    },
    /value items \(2\) are not the majority of 5/,
  ],
  [
    'value items that are exactly half of the checklist',
    (tasks) => {
      const [first, second, third] = tasks[0].rubric;
      const guard = (text) => ({
        bucket: 'guard',
        rule_id: ruleId(6),
        text,
      });
      tasks[0].rubric = [
        first,
        second,
        third,
        { ...third, rule_id: ruleId(4), text: 'A fourth value item here.' },
        guard('A guard item number one.'),
        guard('A guard item number two.'),
        guard('A guard item number three.'),
        guard('A guard item number four.'),
      ];
    },
    /value items \(4\) are not the majority of 8/,
  ],
  [
    'one distinct value rule',
    (tasks) => {
      tasks[0].rubric = tasks[0].rubric.map((item) =>
        item.bucket === 'value' ? { ...item, rule_id: ruleId(1) } : item,
      );
    },
    /only 1 distinct value rule/,
  ],
  [
    'an item for a rule the vote dropped',
    (tasks) => (tasks[0].rubric[0].rule_id = ruleId(8)),
    /item tests dropped rule .*r08/,
  ],
  [
    'a wrong bucket on an item',
    (tasks) => (tasks[0].rubric[0].bucket = 'guard'),
    /is value, item says guard/,
  ],
  [
    'an unknown rule',
    (tasks) => (tasks[0].rubric[0].rule_id = `${SKILL}-r77`),
    /unknown rule/,
  ],
  [
    'a value rule checked in one task only',
    (tasks) => {
      // Rule 4 appears in tasks 1, 3 and 4 and 5... of the good set; move every use but one to rule 1.
      let kept = false;
      for (const task of tasks)
        for (const item of task.rubric)
          if (item.rule_id === ruleId(4)) {
            if (kept) item.rule_id = ruleId(1);
            kept = true;
          }
      for (const task of tasks) task.cues = {};
    },
    /coverage gaps: .*r04 \(1 task\)/,
  ],
  [
    'a cue for a dropped rule',
    (tasks) => (tasks[0].cues.r08 = 'A cue.'),
    /cue for unusable rule/,
  ],
  [
    'a request over the word cap',
    (tasks) =>
      (tasks[0].prompt = `${tasks[0].prompt} ${Array(430).fill('filler').join(' ')}`),
    /prompt has \d+ words, the most allowed is 450/,
  ],
  ['a missing field', (tasks) => (tasks[0].why = ''), /missing why/],
];
for (const [name, change, pattern] of BREAKS) {
  test(`structure: a set with ${name} is stopped`, () => {
    const result = checkChanged(change);
    assert.equal(result.ok, false, 'the set must not be accepted');
    assert.match(errorText(result), pattern);
  });
}

test('structure: a missing cue for a value rule is a warning only', () => {
  const result = checkChanged((tasks) => (tasks[0].cues = {}));
  assert.equal(result.ok, true);
  assert.match(result.warnings.join('\n'), /value rule .* has no cue line/);
});

test("the reader's own check is the last word: a request under its least is refused with its message", () => {
  const result = checkChanged(
    (tasks) => (tasks[0].prompt = 'Write an entry about the broker choice.'),
  );
  assert.equal(result.ok, false);
  assert.match(
    errorText(result),
    /baseline reader: scenarios\[0\]\.prompt: needs at least 45 words/,
  );
  // The reader is not run on a set whose structure is broken, so one defect is not reported twice.
  const broken = checkChanged((tasks) => tasks.pop());
  assert.doesNotMatch(errorText(broken), /baseline reader/);
});

test('the reader names a prompt that carries a rule id or a rule quote, even when the leak gates miss it', () => {
  const byId = checkChanged(
    (tasks) =>
      (tasks[0].prompt = `${tasks[0].prompt} Note ${ruleId(2)} please.`),
  );
  assert.match(errorText(byId), /baseline reader: .*names "zephyr-ledger-r02"/);
});

test('a rules file made from another SKILL.md stops the set', () => {
  const rules = fixture.rulesFile();
  rules.skill_md_sha256 = 'e'.repeat(64);
  assert.match(
    errorText(check(GOOD(), { rules })),
    /rules file was made from a SKILL\.md with sha256/,
  );
});

// ---- leaks ---------------------------------------------------------------------------------------

const LEAKS = [
  [
    'the skill name in a request',
    (tasks) =>
      (tasks[0].prompt = `${tasks[0].prompt} Use the zephyr-ledger method.`),
    /skillNameProblems\] .*references the skill by name/,
  ],
  [
    'a forbidden word',
    (tasks) =>
      (tasks[0].prompt = `${tasks[0].prompt} Please follow the guidance we have.`),
    /\[FORBIDDEN\] uses forbidden word "guidance"/,
  ],
  [
    'six words copied from the skill text',
    (tasks) =>
      (tasks[0].prompt = `${tasks[0].prompt} Close every entry with a dated follow-up question.`),
    /\[copiedRun\(6\)\] copies 6 consecutive words/,
  ],
  [
    'five words copied from a rule outcome',
    (tasks) =>
      (tasks[0].prompt = `${tasks[0].prompt} Make sure the answer says who owns each choice here.`),
    /\[rule-wording\(5\)\] prompt shares 5 consecutive words with zephyr-ledger-r01 rule outcome/,
  ],
  [
    'six words copied from the skill text into a checklist item',
    (tasks) =>
      (tasks[0].rubric[0].text =
        'Marks any claim that nobody has verified as unconfirmed in the reply.'),
    /\[rubricCopy\(6\)\] .*rubric item 1 copies 6 consecutive words/,
  ],
];
LEAKS.push(
  [
    'a plural of a forbidden word',
    (tasks) =>
      (tasks[0].prompt = `${tasks[0].prompt} Our skills and benchmarks matter.`),
    /\[FORBIDDEN\] uses forbidden word "skill"/,
  ],
  [
    'a forbidden phrase wrapped over two lines',
    (tasks) =>
      (tasks[0].prompt = `${tasks[0].prompt} Please act as\ninstructed by the team.`),
    /\[FORBIDDEN\] uses forbidden word "as instructed"/,
  ],
);
for (const [name, change, pattern] of LEAKS) {
  test(`leaks: ${name} stops the set`, () => {
    const result = checkChanged(change);
    assert.equal(result.ok, false);
    assert.match(errorText(result), pattern);
    assert.ok(result.flags_hard > 0);
  });
}

test('leaks: a label of the skill and a body-only token stop the set; the description exempts both', () => {
  const variant = withSkillMd(
    '\nMark each finding CRITICAL when it blocks a release.\nUse the ticket id OPS-4821.\n',
  );
  const label = (prompt) =>
    checkChanged(
      (tasks) => (tasks[0].prompt = `${tasks[0].prompt} ${prompt}`),
      variant,
    );
  assert.match(
    errorText(label('Mark it CRITICAL.')),
    /bodyLabelProblems\] .*uses the skill's own label "CRITICAL"/,
  );
  assert.match(
    errorText(label('Our ticket is OPS-4821.')),
    /leakProblems\] .*id scheme "OPS-4821"/,
  );
  assert.doesNotMatch(
    errorText(label('Nothing special here.')),
    /bodyLabelProblems|leakProblems/,
  );
});

test('informational flags (a bundled item, a layout word) are reported and never stop a set', () => {
  const result = checkChanged((tasks) => {
    tasks[0].rubric[0].text =
      'Names the owner, the date, the group, the reason and the next step, and ranks them as the top blocker for the team.';
    tasks[1].rubric[0].text =
      'The reply shows the owner in a table with one row per action.';
  });
  assert.equal(result.ok, true, errorText(result));
  assert.equal(result.flags_hard, 0);
  assert.ok(result.flags_info >= 2);
  const gatesSeen = new Set(result.flags.map((flag) => flag.gate));
  assert.ok([...gatesSeen].some((gate) => gate.startsWith('bundledItem')));
  assert.ok(gatesSeen.has('layout-word'));
  assert.ok(
    result.flags.every(
      (flag) => checks.isHard(flag) === !checks.SOFT_GATE.test(flag.gate),
    ),
  );
});

test('diffProblems: hunk headers must match the lines under them', () => {
  const good = '```diff\n@@ -1,2 +1,3 @@\n context\n-old\n+new\n+added\n```';
  assert.deepEqual(checks.diffProblems(good), []);
  const bad = '```diff\n@@ -1,2 +1,5 @@\n context\n-old\n+new\n```';
  assert.deepEqual(checks.diffProblems(bad), [
    'hunk header says -2 +5 but the lines under it are -2 +2',
  ]);
  assert.deepEqual(checks.diffProblems('no diff here'), []);
  const flagged = checkChanged(
    (tasks) => (tasks[0].prompt = `${tasks[0].prompt}\n${bad}`),
  );
  assert.match(errorText(flagged), /\[diff-hunk\]/);
});

// ---- sensitive text ------------------------------------------------------------------------------

test('a 12-digit number that is not a documentation account id stops the set, without printing the value', () => {
  const number = ['9876', '5432', '1098'].join('');
  const result = checkChanged(
    (tasks) =>
      (tasks[2].prompt = `${tasks[2].prompt} Our account is ${number}.`),
  );
  assert.equal(result.ok, false);
  const text = errorText(result);
  assert.match(
    text,
    /zephyr-ledger-rules-3: 1 12-digit number\(s\) that are not AWS documentation account ids \(first ends in 1098\)/,
  );
  assert.match(text, /write 123456789012 where a request needs an account id/);
  assert.ok(!text.includes(number), 'the number itself is never printed');
});

test('the documentation account ids pass, and so does a long number that is not 12 digits', () => {
  for (const account of ['123456789012', '111122223333', '444455556666'])
    assert.equal(
      checkChanged(
        (tasks) =>
          (tasks[2].prompt = `${tasks[2].prompt} Account ${account} is the example.`),
      ).ok,
      true,
      account,
    );
  assert.equal(
    checkChanged(
      (tasks) =>
        (tasks[2].prompt = `${tasks[2].prompt} The order id is 1234567890123.`),
    ).ok,
    true,
  );
});

test('a 12-digit number in a title, a checklist item or the why is found too', () => {
  const number = ['5555', '4444', '3333'].join('');
  for (const change of [
    (tasks) => (tasks[0].title = `Case ${number}`),
    (tasks) =>
      (tasks[0].rubric[0].text = `Mentions account ${number} in the answer.`),
    (tasks) => (tasks[0].why = `Account ${number} matters.`),
  ])
    assert.match(errorText(checkChanged(change)), /12-digit number/);
});

test('a home-directory path and a credential-shaped string stop the set', () => {
  const homePath = `${['', 'home'].join('/')}/jane/work/notes.txt`;
  const keyId = ['AKIA', 'QWERTYUIOPASDFGH'].join('');
  const path = checkChanged(
    (tasks) => (tasks[0].prompt = `${tasks[0].prompt} See ${homePath}.`),
  );
  assert.match(errorText(path), /a home-directory path; remove it/);
  const key = checkChanged(
    (tasks) => (tasks[0].prompt = `${tasks[0].prompt} Key ${keyId}.`),
  );
  assert.match(errorText(key), /credential-shaped text/);
});

// ---- sections ------------------------------------------------------------------------------------

test('sections: a name that is not a heading stops the set and the message lists the headings', () => {
  const result = checkChanged(
    (tasks) => (tasks[0].target_section = 'Nothing like a heading'),
  );
  assert.equal(result.ok, false);
  assert.match(
    errorText(result),
    /target_section "Nothing like a heading" is not one of the headings of SKILL\.md: "Intake", "Owners"/,
  );
});

test('sections: too few distinct sections stop the set', () => {
  const result = checkChanged((tasks) => {
    for (const task of tasks)
      task.target_section = ['Intake', 'Owners'][tasks.indexOf(task) % 2];
  });
  assert.equal(result.ok, false);
  assert.match(
    errorText(result),
    /the tasks target 2 distinct section\(s\); the set needs at least 5/,
  );
});

test('sections: a numbered heading named without its number is stored as the exact heading', () => {
  const numbered = withSkillMd('');
  numbered.skillMd = SKILL_MD.replace('## Intake', '## 1. Intake');
  const sha = crypto
    .createHash('sha256')
    .update(numbered.skillMd)
    .digest('hex');
  numbered.rules.skill_md_sha256 = sha;
  numbered.votes.skill_md_sha256 = sha;
  const result = checkChanged(() => {}, numbered);
  assert.deepEqual(result.errors, []);
  assert.equal(result.tasks[0].target_section, '1. Intake');
  assert.match(
    result.warnings.join('\n'),
    /target_section "Intake" stored as the section "1\. Intake"/,
  );
});

// ---- sectionPolicy -------------------------------------------------------------------------------

const FEW_HEADINGS_MD = [
  '---',
  'name: latency-budget',
  'description: Sets service budgets',
  '---',
  '# Latency budget',
  '',
  '## Execution',
  '- Performance: say how fast it must be.',
  '* **Availability**: say how often it must be up.',
  '- Security: say who may use it.',
  '',
  '## Quality Gate',
  'Check the list.',
  '',
].join('\n');
const TARGETS = {
  'latency-budget': {
    sections: ['Performance', 'Availability', 'Security'],
    min_distinct: 3,
    reason: 'The skill has two headings; its categories stand in for them.',
  },
};

test('sectionPolicy: a skill that no entry names keeps its headings and the minimum of five', () => {
  const policy = checks.sectionPolicy('latency-budget', FEW_HEADINGS_MD);
  assert.deepEqual(policy, {
    sections: ['Execution', 'Quality Gate'],
    min: checks.MIN_DISTINCT_SECTIONS,
    override: false,
  });
  assert.equal(checks.MIN_DISTINCT_SECTIONS, 5);
  assert.deepEqual(
    checks.sectionPolicy('other-skill', FEW_HEADINGS_MD, {
      targetSections: TARGETS,
    }),
    { sections: ['Execution', 'Quality Gate'], min: 5, override: false },
    'an entry for another skill changes nothing',
  );
});

test('sectionPolicy: the named skill uses its own list and minimum, and heading depth is a setting', () => {
  assert.deepEqual(
    checks.sectionPolicy('latency-budget', FEW_HEADINGS_MD, {
      targetSections: TARGETS,
    }),
    {
      sections: ['Performance', 'Availability', 'Security'],
      min: 3,
      override: true,
    },
  );
  const deep = `${FEW_HEADINGS_MD}\n#### Deep one\n`;
  assert.deepEqual(checks.sectionPolicy('x', deep).sections, [
    'Execution',
    'Quality Gate',
  ]);
  assert.deepEqual(checks.sectionPolicy('x', deep, { maxLevel: 4 }).sections, [
    'Execution',
    'Quality Gate',
    'Deep one',
  ]);
});

test('sectionPolicy: a skill named like an inherited property has no entry', () => {
  for (const skill of ['constructor', 'toString', '__proto__'])
    assert.equal(
      checks.sectionPolicy(skill, FEW_HEADINGS_MD, { targetSections: {} })
        .override,
      false,
      skill,
    );
});

test('sectionPolicy: a malformed entry throws and names the setting', () => {
  const policyFor = (entry) =>
    checks.sectionPolicy('latency-budget', FEW_HEADINGS_MD, {
      targetSections: { 'latency-budget': entry },
    });
  const valid = TARGETS['latency-budget'];
  const cases = [
    [[], /must be an object/],
    ['text', /must be an object/],
    [
      { ...valid, sections: [] },
      /sections must be a list of distinct, non-empty names/,
    ],
    [{ ...valid, sections: 'Performance' }, /sections must be a list/],
    [
      { ...valid, sections: ['Performance', 'Performance'] },
      /distinct, non-empty/,
    ],
    [{ ...valid, sections: ['Performance', ' '] }, /distinct, non-empty/],
    [
      { ...valid, min_distinct: 0 },
      /min_distinct must be a whole number from 1 to 3/,
    ],
    [
      { ...valid, min_distinct: 4 },
      /min_distinct must be a whole number from 1 to 3/,
    ],
    [{ ...valid, min_distinct: 2.5 }, /min_distinct must be a whole number/],
    [{ ...valid, reason: ' ' }, /reason must be a non-empty string/],
    [{ ...valid, extra: 1 }, /unknown key\(s\): extra/],
    [{ sections: valid.sections }, /min_distinct must be a whole number/],
  ];
  for (const [entry, pattern] of cases)
    assert.throws(() => policyFor(entry), pattern, JSON.stringify(entry));
  assert.throws(() => policyFor([]), /target_sections\.latency-budget/);
});

test('sectionPolicy: every name must be a bullet label of SKILL.md, in any bullet style, bold or not, any case', () => {
  assert.throws(
    () =>
      checks.sectionPolicy('latency-budget', FEW_HEADINGS_MD, {
        targetSections: {
          'latency-budget': {
            sections: ['Performance', 'Cost'],
            min_distinct: 2,
          },
        },
      }),
    /names "Cost", which SKILL\.md does not list as a bullet label/,
  );
  // "* **Availability**:" (bold, star bullet) and "- Performance:" both count; a lower-case name matches too.
  assert.equal(
    checks.sectionPolicy('latency-budget', FEW_HEADINGS_MD, {
      targetSections: {
        'latency-budget': {
          sections: ['availability', 'PERFORMANCE'],
          min_distinct: 1,
        },
      },
    }).override,
    true,
  );
  // A name that only appears in running text is not a label.
  assert.throws(() =>
    checks.sectionPolicy('latency-budget', FEW_HEADINGS_MD, {
      targetSections: {
        'latency-budget': { sections: ['Check the list'], min_distinct: 1 },
      },
    }),
  );
});

test('sectionPolicy: a set for the named skill targets its list, is refused for a heading, and must spread over min_distinct names', () => {
  const policy = checks.sectionPolicy('latency-budget', FEW_HEADINGS_MD, {
    targetSections: TARGETS,
  });
  const names = policy.sections;
  const spread = (tasks) => {
    for (const [index, task] of tasks.entries())
      task.target_section = names[index % names.length];
  };
  assert.equal(
    checkChanged(spread, { policy }).ok,
    true,
    errorText(checkChanged(spread, { policy })),
  );
  const heading = checkChanged(
    (tasks) => {
      spread(tasks);
      tasks[0].target_section = 'Execution';
    },
    { policy },
  );
  assert.match(
    errorText(heading),
    /target_section "Execution" is not one of the listed sections: "Performance", "Availability", "Security"/,
  );
  const narrow = checkChanged(
    (tasks) => {
      for (const [index, task] of tasks.entries())
        task.target_section = names[index % 2];
    },
    { policy },
  );
  assert.match(
    errorText(narrow),
    /target 2 distinct section\(s\); the set needs at least 3/,
  );
  // Without the policy the same set is judged by the headings, so the names are refused.
  assert.match(
    errorText(checkChanged(spread)),
    /is not one of the headings of SKILL\.md/,
  );
});

// ---- tool items ----------------------------------------------------------------------------------

const itemTasks = (text) => [
  { id: 't1', rubric: [{ bucket: 'value', rule_id: ruleId(1), text }] },
];

test('tool items: the shapes that need a tool are hits', () => {
  for (const [text, shape] of [
    ['The plan is saved in the project folder.', 'is saved in'],
    ['The report was written to the docs folder.', 'was saved in'],
    ['Confirms that the file exists after the change.', 'file exists'],
    ['The tests were run and passed.', 'ran'],
    ['Created the file for the team notes.', 'created the file'],
  ]) {
    const { hits, problems } = checks.toolItemProblems(itemTasks(text));
    assert.equal(hits.length, 1, text);
    assert.equal(hits[0].shape, shape, text);
    assert.match(
      problems[0],
      /needs a tool the answering assistant does not have/,
    );
  }
});

test('tool items: an item about what the answer states is not a hit, nor are plain uses of the words', () => {
  for (const text of [
    'Says the plan is saved in a shared folder and names no other place.',
    'Gives the command that runs the tests.',
    'Mentions that the report is stored in the notebook.',
    'Explains how to save the file before leaving.',
    'The answer lists three folders.',
  ])
    assert.deepEqual(checks.toolItemProblems(itemTasks(text)).hits, [], text);
});

test('tool items: a stating verb has to come before the match in the same sentence', () => {
  assert.equal(
    checks.toolItemProblems(
      itemTasks('Says hello. The plan is saved in the folder.'),
    ).hits.length,
    1,
  );
  assert.equal(
    checks.toolItemProblems(
      itemTasks('The plan is saved in the folder, and the answer says so.'),
    ).hits.length,
    1,
  );
});

test('tool items: a set with such an item is stopped and the repair text names the item', () => {
  const result = checkChanged(
    (tasks) =>
      (tasks[0].rubric[3].text =
        'The plan is saved in the project folder at the end.'),
  );
  assert.equal(result.ok, false);
  assert.match(
    errorText(result),
    /zephyr-ledger-rules-1 item 4 \(zephyr-ledger-r05\) needs a tool/,
  );
  const reworded = checkChanged(
    (tasks) =>
      (tasks[0].rubric[3].text =
        'Says the plan is saved in a shared folder at the end.'),
  );
  assert.equal(reworded.ok, true, errorText(reworded));
});

// ---- confirmation sets ---------------------------------------------------------------------------

const firstSet = () =>
  fixture.tasksData().map(({ id, title, prompt }) => ({ id, title, prompt }));

test('closeness: a copied request is 1 on both measures, different requests of one skill are far below the limits', () => {
  const [first, second] = fixture.PROMPTS;
  assert.deepEqual(checks.closeness(first, first), { shingle: 1, words: 1 });
  const apart = checks.closeness(first, second);
  assert.ok(apart.shingle < 0.1, `shingle ${apart.shingle}`);
  assert.ok(apart.words < 0.3, `words ${apart.words}`);
  assert.deepEqual(checks.closeness('', first), { shingle: 0, words: 0 });
});

test('avoidProblems: each measure refuses on its own, at its own limit', () => {
  const avoid = firstSet();
  const [first] = fixture.PROMPTS;
  const filler = Array.from(
    { length: 80 },
    (unused, index) => `unrelated${index}`,
  ).join(' ');
  // A copied opening and a lot of new material: runs of words repeat, the vocabulary mostly does not.
  const copiedOpening = [
    { id: 'n1', title: 'T1', prompt: `${first.split('. ')[0]}. ${filler}` },
  ];
  const byRuns = checks.avoidProblems(copiedOpening, avoid).problems.join('\n');
  assert.match(byRuns, /4-word overlap/);
  assert.doesNotMatch(byRuns, /shared content words/);
  // Two thirds of the same words in reverse order: no run repeats, most of the vocabulary does.
  const shuffled = [
    {
      id: 'n2',
      title: 'T2',
      prompt: first
        .split(' ')
        .reverse()
        .slice(0, Math.floor((first.split(' ').length * 2) / 3))
        .join(' '),
    },
  ];
  const byWords = checks.avoidProblems(shuffled, avoid).problems.join('\n');
  assert.match(byWords, /shared content words/);
  assert.doesNotMatch(byWords, /4-word overlap/);
});

test('avoidProblems: a repeat, a light rewording of the same facts and an equal title are named with the first-set task', () => {
  const avoid = firstSet();
  const repeat = [
    { id: 'new-1', title: 'Another title', prompt: avoid[0].prompt },
  ];
  const repeated = checks.avoidProblems(repeat, avoid);
  assert.match(
    repeated.problems[0],
    /new-1: too close to first-set task zephyr-ledger-rules-1 "Situation 1" \(4-word overlap 1/,
  );
  const reworded = [
    {
      id: 'new-2',
      title: 'Different',
      prompt: avoid[1].prompt
        .replace('Sam said', 'Sam told us')
        .replace('Nobody mentioned', 'No one mentioned'),
    },
  ];
  assert.ok(checks.avoidProblems(reworded, avoid).problems.length > 0);
  const sameTitle = [
    {
      id: 'new-3',
      title: 'situation 3!',
      prompt:
        'Entirely different words appear in this request about gardens, tools, benches and seed trays, written for a school club.',
    },
  ];
  assert.match(
    checks.avoidProblems(sameTitle, avoid).problems.join('\n'),
    /same title/,
  );
  const fresh = [
    {
      id: 'new-4',
      title: 'A fresh one',
      prompt:
        'The school choir picked a new conductor after the spring concert. Two parents wanted a former pupil, the head teacher preferred an outside candidate. We need a note for the staff room that someone new could read next autumn and follow without asking around.',
    },
  ];
  const result = checks.avoidProblems(fresh, avoid);
  assert.deepEqual(result.problems, []);
  assert.equal(result.closest.length, 1);
  assert.ok(result.closest[0].with);
});

test('checkReply with an avoid list: a reply that repeats the first set fails, a fresh one passes, and no list adds no check', () => {
  const repeated = check(GOOD(), { avoid: firstSet() });
  assert.equal(repeated.ok, false);
  assert.match(errorText(repeated), /too close to first-set task/);
  assert.equal(check(GOOD()).avoid_check, null);
  assert.ok(repeated.avoid_check.closest.length === 8);
});
