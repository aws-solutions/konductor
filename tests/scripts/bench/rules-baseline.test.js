// SPDX-License-Identifier: Apache-2.0
// Tests for the baseline emitter (scripts/bench/lib/rules-baseline.js): the golden files, that every emitted file is
// accepted by the readers from disk, that the rules hash is taken from the bytes, and one refusal per gate.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { loadBaseline } = require('../../../scripts/bench/lib/baseline');
const {
  verifyBaselines,
  writeManifest,
} = require('../../../scripts/bench/lib/baseline-manifest');
const formats = require('../../../scripts/bench/lib/formats');
const { createLayout } = require('../../../scripts/bench/lib/layout');
const { fileSha256, sha256 } = require('../../../scripts/bench/lib/provenance');
const {
  EmitError,
  emitBaseline,
  renderJson,
} = require('../../../scripts/bench/lib/rules-baseline');
const checks = require('../../../scripts/bench/lib/rules-task-checks');
const helpers = require('./helpers');
const fixture = require('./writer-fixture');

const GOLDEN = path.join(
  __dirname,
  '..',
  '..',
  'fixtures',
  'bench',
  'writer',
  fixture.SKILL,
);
const { SKILL, SKILL_MD } = fixture;

/** The parsed tasks of the good reply, as the checks hand them on. */
const checkedTasks = () => {
  const result = checks.checkReply({
    skill: SKILL,
    batch: 'b1',
    text: fixture.render(fixture.tasksData()),
    rules: fixture.rulesFile(),
    votes: fixture.votesEntry(),
    skillMd: SKILL_MD,
  });
  assert.deepEqual(result.errors, []);
  return result.tasks;
};
/** The input of the good baseline, with `changes` laid over it. */
const input = (changes = {}) => ({
  skill: SKILL,
  skillMd: SKILL_MD,
  rules: fixture.rulesFile(),
  votes: fixture.votesEntry(),
  batches: [
    {
      batch: 'b1',
      tasks: checkedTasks(),
      model: 'writer-model',
      skillsVersion: 'fixture-1',
      generatedAt: '2026-01-15T10:00:00Z',
    },
  ],
  ...changes,
});
const textOf = (emitted, name) =>
  emitted.files.find((file) => file.name === name).text;
const problemsOf = (changes) => {
  try {
    emitBaseline(input(changes));
  } catch (error) {
    assert.ok(error instanceof EmitError, error.stack);
    return error.problems.join('\n');
  }
  return assert.fail('the baseline was emitted, a refusal was expected');
};
/** Writes the emitted files and the skill's SKILL.md into a throw-away repository and returns its layout. */
function writeRepo(dir, emitted) {
  fs.mkdirSync(path.join(dir, 'skills', SKILL), { recursive: true });
  fs.writeFileSync(path.join(dir, 'skills', SKILL, 'SKILL.md'), SKILL_MD);
  const folder = path.join(dir, 'bench', 'baselines', SKILL);
  fs.mkdirSync(folder, { recursive: true });
  for (const { name, text } of emitted.files)
    fs.writeFileSync(path.join(folder, name), text);
  return createLayout({ root: dir });
}

test('the emitted files are the golden files, byte for byte', () => {
  const emitted = emitBaseline(input());
  assert.deepEqual(
    emitted.files.map((file) => file.name),
    ['rules.json', 'tasks-b1.json', 'tasks-b1.buckets.json'],
  );
  for (const { name, text } of emitted.files)
    assert.equal(text, fs.readFileSync(path.join(GOLDEN, name), 'utf8'), name);
  assert.deepEqual(emitted.dropped, []);
});

test('the golden SKILL.md is the one the fixture quotes, so the golden rules are checked against real text', () => {
  assert.equal(
    fs.readFileSync(path.join(GOLDEN, '..', 'SKILL.md'), 'utf8'),
    SKILL_MD,
  );
});

test('every emitted file is accepted by the readers, read back from disk with their cross-file context', () => {
  helpers.withTmp((dir) => {
    const layout = writeRepo(dir, emitBaseline(input()));
    const rules = formats.loadChecked('rules', layout.rulesFile(SKILL), {
      skill: SKILL,
      skillMd: SKILL_MD,
    });
    assert.deepEqual(rules.warnings, []);
    const tasks = formats.loadChecked('tasks', layout.tasksFile(SKILL, 'b1'), {
      skill: SKILL,
      batch: 'b1',
      rules: rules.data,
    });
    formats.loadChecked('buckets', layout.bucketsFile(SKILL, 'b1'), {
      rules: rules.data,
      tasks: tasks.data,
    });
    const baseline = loadBaseline(layout, SKILL);
    assert.deepEqual(baseline.problems, []);
    assert.equal(baseline.rulesStale, false);
    assert.equal(baseline.batches[0].stale, false);
    assert.equal(baseline.batches[0].tasks.scenarios.length, 8);
  });
});

test('the written files pass the manifest check once the manifest is written', () => {
  helpers.withTmp((dir) => {
    const layout = writeRepo(dir, emitBaseline(input()));
    writeManifest(layout);
    const result = verifyBaselines(layout);
    assert.deepEqual(result.problems, []);
    assert.deepEqual(result.warnings, []);
    assert.equal(result.fileCount, 3);
  });
});

test('rules_sha256 is the hash of the rules.json bytes that were written, in every task file', () => {
  const emitted = emitBaseline(
    input({
      batches: [...input().batches, { ...input().batches[0], batch: 'b1c' }],
    }),
  );
  const rulesText = textOf(emitted, 'rules.json');
  const expected = sha256(Buffer.from(rulesText, 'utf8'));
  assert.equal(emitted.rulesSha256, expected);
  for (const name of ['tasks-b1.json', 'tasks-b1c.json'])
    assert.equal(
      JSON.parse(textOf(emitted, name)).rules_sha256,
      expected,
      name,
    );
  // Not the hash of the object, nor of the compact text: either would make every batch read as stale.
  assert.notEqual(expected, sha256(JSON.parse(rulesText)));
  assert.notEqual(expected, sha256(JSON.stringify(JSON.parse(rulesText))));
  helpers.withTmp((dir) => {
    const layout = writeRepo(dir, emitted);
    assert.equal(fileSha256(layout.rulesFile(SKILL)), expected);
  });
});

test('a rule the vote dropped keeps the bucket of its class in the sidecar with kept false, and has no item', () => {
  // A ninth rule, generic and dropped, that no task uses: its bucket must be its class's (guard), not value or out.
  const rules = fixture.rulesFile();
  const votes = fixture.votesEntry();
  rules.rules.push({
    ...rules.rules[4],
    id: fixture.ruleId(9),
    outcome: 'The answer states when the entry will be filed.',
  });
  votes.rules.push({ id: fixture.ruleId(9), class: 'generic', kept: false });
  const buckets = JSON.parse(
    textOf(emitBaseline(input({ rules, votes })), 'tasks-b1.buckets.json'),
  );
  assert.deepEqual(buckets.rules[fixture.ruleId(9)], {
    class: 'generic',
    kept: false,
    bucket: 'guard',
  });
  assert.deepEqual(buckets.rules[fixture.ruleId(8)], {
    class: 'useful',
    kept: false,
    bucket: 'value',
  });
  assert.deepEqual(buckets.rules[fixture.ruleId(7)], {
    class: 'style',
    kept: true,
    bucket: 'format',
  });
  for (const items of Object.values(buckets.scenarios))
    for (const item of Object.values(items))
      assert.notEqual(item.rule_id, fixture.ruleId(8));
  assert.deepEqual(Object.keys(buckets.scenarios['zephyr-ledger-rules-1']), [
    '1',
    '2',
    '3',
    '4',
    '5',
  ]);
});

test('fields the formats do not define are left out and reported', () => {
  const rules = fixture.rulesFile();
  rules.rules[0].tone = 'x';
  rules.note = 'x';
  const emitted = emitBaseline(input({ rules }));
  assert.deepEqual(emitted.dropped, [
    { where: 'rules.json', fields: ['note'] },
    { where: 'rules.json rules[0]', fields: ['tone'] },
  ]);
  assert.ok(!textOf(emitted, 'rules.json').includes('"tone"'));
  const tasks = JSON.parse(textOf(emitted, 'tasks-b1.json'));
  assert.deepEqual(Object.keys(tasks.scenarios[0]), [
    'id',
    'title',
    'target_section',
    'prompt',
    'rubric',
    'why_skill_matters',
  ]);
});

test('the clock fills generated_at when a batch has none, and a Date is written as ISO text', () => {
  const batch = { ...input().batches[0] };
  delete batch.generatedAt;
  const emitted = emitBaseline(input({ batches: [batch] }), {
    now: () => new Date('2026-03-04T05:06:07Z'),
  });
  assert.equal(
    JSON.parse(textOf(emitted, 'tasks-b1.json')).generated_at,
    '2026-03-04T05:06:07.000Z',
  );
  const dated = emitBaseline(
    input({
      batches: [{ ...batch, generatedAt: new Date('2026-03-04T05:06:07Z') }],
    }),
  );
  assert.equal(
    JSON.parse(textOf(dated, 'tasks-b1.json')).generated_at,
    '2026-03-04T05:06:07.000Z',
  );
});

test('the text form is two-space JSON with one final newline', () => {
  assert.equal(renderJson({ a: [1] }), '{\n  "a": [\n    1\n  ]\n}\n');
  for (const { text } of emitBaseline(input()).files) {
    assert.ok(text.endsWith('}\n') && !text.endsWith('\n\n'));
    assert.equal(renderJson(JSON.parse(text)), text);
  }
});

// ---- refusals ------------------------------------------------------------------------------------

test('a rules file made from another SKILL.md is refused', () => {
  const rules = fixture.rulesFile();
  rules.skill_md_sha256 = 'c'.repeat(64);
  assert.match(
    problemsOf({ rules }),
    /rules\.json was made from another SKILL\.md/,
  );
});

test('a quote the reader would refuse is refused: under 12 characters, or not in SKILL.md', () => {
  const short = fixture.rulesFile();
  short.rules[7].source_quote = 'List every';
  assert.match(
    problemsOf({ rules: short }),
    /rules\.json: rules\[7\]\.source_quote: must be at least 12 characters/,
  );
  const absent = fixture.rulesFile();
  absent.rules[0].source_quote = 'A sentence the skill never says.';
  assert.match(
    problemsOf({ rules: absent }),
    /rules\[0\]\.source_quote: does not appear in SKILL\.md/,
  );
});

test('a 12-digit number that is not a documentation account id is refused without printing it', () => {
  const number = ['9876', '5432', '1098'].join('');
  const batch = input().batches[0];
  batch.tasks[0].prompt = `${batch.tasks[0].prompt} Our account is ${number}.`;
  const text = problemsOf({ batches: [batch] });
  assert.match(
    text,
    /tasks-b1\.json: zephyr-ledger-rules-1: 1 12-digit number\(s\) that are not AWS documentation account ids \(first ends in 1098\)/,
  );
  assert.ok(!text.includes(number));
  const documented = input().batches[0];
  documented.tasks[0].prompt = `${documented.tasks[0].prompt} Our account is 123456789012.`;
  assert.doesNotThrow(() => emitBaseline(input({ batches: [documented] })));
});

test('a credential-shaped string and a home path are refused', () => {
  const keyId = ['AKIA', 'QWERTYUIOPASDFGH'].join('');
  const homePath = `${['', 'home'].join('/')}/jane/work/notes.txt`;
  for (const [text, pattern] of [
    [`Key ${keyId}.`, /credential-shaped text/],
    [`See ${homePath}.`, /a home-directory path/],
  ]) {
    const batch = input().batches[0];
    batch.tasks[0].prompt = `${batch.tasks[0].prompt} ${text}`;
    assert.match(problemsOf({ batches: [batch] }), pattern);
  }
});

test("a request that names the skill, a rule id or a rule quote is refused by the reader's check", () => {
  for (const [text, pattern] of [
    ['Use zephyr-ledger here.', /names "zephyr-ledger"/],
    [`See ${fixture.ruleId(2)} today.`, /names "zephyr-ledger-r02"/],
    [`${fixture.RULES[3].quote}`, /names "Send disputed choices/],
  ]) {
    const batch = input().batches[0];
    batch.tasks[0].prompt = `${batch.tasks[0].prompt} ${text}`;
    assert.match(problemsOf({ batches: [batch] }), pattern, text);
  }
});

test('a checklist item for an unknown rule, with the wrong bucket, or for a dropped rule is refused', () => {
  const change = (edit) => {
    const batch = input().batches[0];
    edit(batch.tasks[0].rubric[0]);
    return problemsOf({ batches: [batch] });
  };
  assert.match(
    change((item) => (item.rule_id = `${SKILL}-r77`)),
    /unknown rule zephyr-ledger-r77/,
  );
  assert.match(
    change((item) => (item.bucket = 'guard')),
    /zephyr-ledger-r01 is value, item says guard/,
  );
  assert.match(
    change((item) => (item.rule_id = fixture.ruleId(8))),
    /item tests dropped rule zephyr-ledger-r08/,
  );
});

test('an unsettled vote, no batch and a repeated batch are refused', () => {
  assert.throws(
    () =>
      emitBaseline(input({ votes: fixture.votesEntry({ pendingNumber: 2 }) })),
    /r02: no finished vote/,
  );
  assert.match(problemsOf({ batches: [] }), /no batch of tasks was given/);
  const twice = input().batches;
  assert.match(
    problemsOf({ batches: [twice[0], twice[0]] }),
    /batch "b1" is given twice/,
  );
});

test('an invalid batch name or timestamp is refused before any file is returned', () => {
  const badName = { ...input().batches[0], batch: '../x' };
  assert.match(
    problemsOf({ batches: [badName] }),
    /batch: must be lowercase letters, digits and "-"/,
  );
  const badTime = { ...input().batches[0], generatedAt: 'yesterday' };
  assert.match(
    problemsOf({ batches: [badTime] }),
    /generated_at: must be a UTC ISO 8601 timestamp/,
  );
});

test('an error lists the problems of every file it checked, from more than one validator', () => {
  const batch = input().batches[0];
  batch.tasks[0].title = ' ';
  batch.tasks[1].rubric[0].bucket = 'guard';
  try {
    emitBaseline(input({ batches: [batch] }));
    assert.fail('expected a refusal');
  } catch (error) {
    assert.ok(error instanceof EmitError);
    assert.equal(error.skill, SKILL);
    assert.ok(error.problems.length >= 2);
    assert.match(
      error.message,
      /^zephyr-ledger: the baseline cannot be written:/,
    );
  }
});

// ---- the emitter enforces the checks ---------------------------------------------------------------

test('tasks that the task checks reject are not emitted, however they reached the emitter', () => {
  const changes = [
    // Two sentences of the skill's body in a request: the six-word copy gate.
    [
      (task) =>
        (task.prompt = `${task.prompt} Close every entry with a dated follow-up question for the quarter.`),
      /\[copiedRun\(6\)\]/,
    ],
    // A forbidden word in a checklist item, which only the leak gates read.
    [
      (task) =>
        (task.rubric[0].text = `${task.rubric[0].text} Mention the benchmark.`),
      /\[FORBIDDEN\] uses forbidden word "benchmark"/,
    ],
    // A target section that is not a heading.
    [
      (task) => (task.target_section = 'Nowhere'),
      /target_section "Nowhere" is not one of/,
    ],
  ];
  for (const [edit, pattern] of changes) {
    const batch = input().batches[0];
    edit(batch.tasks[0]);
    assert.match(problemsOf({ batches: [batch] }), pattern);
  }
});

test('tasks that come straight from the parser go through the same checks, and their sections are stored as exact headings', () => {
  const parsed = checks.parseReply(SKILL, fixture.render(fixture.tasksData()), {
    ids: fixture.rulesFile().rules.map((rule) => rule.id),
  });
  const batch = { ...input().batches[0], tasks: parsed.tasks };
  assert.doesNotThrow(() => emitBaseline(input({ batches: [batch] })));
  parsed.tasks[0].prompt = `${parsed.tasks[0].prompt} Mark any claim that nobody has verified as unconfirmed.`;
  assert.match(
    problemsOf({ batches: [{ ...batch, tasks: parsed.tasks }] }),
    /\[copiedRun\(6\)\]/,
  );
});

test('rules that the rule checks reject are not emitted', () => {
  const edits = [
    [
      (rules) =>
        (rules.rules[0].outcome = `${rules.rules[0].outcome} Use the skill.`),
      /leak check: .*forbidden word "skill"/,
    ],
    [
      (rules) =>
        (rules.rules[1].why = `See account ${['9876', '5432', '1098'].join('-')} for details.`),
      /sensitive text: zephyr-ledger-r02\.why: 1 12-digit number/,
    ],
    [
      (rules) =>
        (rules.request_context = `${rules.request_context} Key ${['AKIA', 'QWERTYUIOPASDFGH'].join('')}.`),
      /sensitive text: request_context: credential-shaped text/,
    ],
    [(rules) => rules.rules.pop(), /7 rules; need 8 to 12/],
  ];
  for (const [edit, pattern] of edits) {
    const rules = fixture.rulesFile();
    edit(rules);
    assert.match(problemsOf({ rules }), pattern);
  }
});

test('a vote must name the SKILL.md it was made from, and must match the rules it votes on', () => {
  const noHash = fixture.votesEntry();
  delete noHash.skill_md_sha256;
  const otherHash = {
    ...fixture.votesEntry(),
    skill_md_sha256: 'e'.repeat(64),
  };
  const noClass = fixture.votesEntry();
  delete noClass.rules[0].class;
  const renumbered = fixture.votesEntry();
  renumbered.rules.forEach((vote) => (vote.id = vote.id.replace('-r', '-q')));
  for (const [votes, pattern] of [
    [noHash, /skill_md_sha256 is missing/],
    [otherHash, /made from a different SKILL\.md than the rules file/],
    [noClass, /class is useful in the rules file and missing in the vote file/],
    [renumbered, /not in the vote file/],
  ])
    assert.match(problemsOf({ votes }), pattern);
});

test('input of the wrong shape is an EmitError, never a TypeError', () => {
  const good = () => input();
  const badInputs = [
    [{ rules: null }, /rules is not an object/],
    [{ votes: null }, /votes is not an entry with a rules list/],
    [{ votes: {} }, /votes is not an entry with a rules list/],
    [{ batches: undefined }, /no batch of tasks was given/],
    [{ batches: [null] }, /batch 1 is not an object/],
    [
      { batches: [{ ...good().batches[0], tasks: undefined }] },
      /tasks must be a list of parsed tasks/,
    ],
    [
      { batches: [{ ...good().batches[0], tasks: [null] }] },
      /tasks must be a list of parsed tasks/,
    ],
    [
      { batches: [{ ...good().batches[0], generatedAt: new Date('x') }] },
      /generatedAt is an invalid date/,
    ],
    [{ skillMd: undefined }, /skillMd is not a string/],
    [{ skill: 7 }, /skill is not a valid skill folder name/],
  ];
  for (const [changes, pattern] of badInputs)
    assert.match(problemsOf(changes), pattern);
  const nullRule = fixture.rulesFile();
  nullRule.rules[2] = null;
  assert.match(
    problemsOf({ rules: nullRule }),
    /a rule of rules\.json is not an object/,
  );
  assert.throws(() => emitBaseline(undefined), EmitError);
  assert.throws(() => emitBaseline(null), EmitError);
});

test('a section policy is passed through to the task checks', () => {
  const sections = [
    'Intake',
    'Owners',
    'Dates',
    'Review',
    'Output Format',
    'Escalation',
  ];
  assert.doesNotThrow(() =>
    emitBaseline(input({ policy: { sections, min: 6, override: false } })),
  );
  assert.match(
    problemsOf({ policy: { sections, min: 7, override: false } }),
    /the set needs at least 7/,
  );
});

test('a policy that lists its own sections is passed through when SKILL.md lists them as bullet labels', () => {
  const sections = [
    'Intake',
    'Owners',
    'Dates',
    'Review',
    'Output Format',
    'Escalation',
  ];
  const skillMd = `${SKILL_MD}\n${sections.map((name) => `- ${name}: what it covers`).join('\n')}\n`;
  const sha = sha256(skillMd);
  const variant = {
    skillMd,
    rules: { ...fixture.rulesFile(), skill_md_sha256: sha },
    votes: { ...fixture.votesEntry(), skill_md_sha256: sha },
  };
  assert.doesNotThrow(() =>
    emitBaseline(
      input({ ...variant, policy: { sections, min: 6, override: true } }),
    ),
  );
  assert.match(
    problemsOf({
      ...variant,
      policy: { sections: [...sections, 'Zed'], min: 6, override: true },
    }),
    /which SKILL\.md does not list as a bullet label/,
  );
});

test('a policy that would lower or empty what a set must target is refused, whatever its shape', () => {
  const sections = [
    'Intake',
    'Owners',
    'Dates',
    'Review',
    'Output Format',
    'Escalation',
  ];
  for (const [policy, pattern] of [
    [
      { sections, min: 1, override: false },
      /policy\.min must be a whole number of at least 5/,
    ],
    [
      { sections, min: 4.5, override: false },
      /policy\.min must be a whole number of at least 5/,
    ],
    [
      { sections, override: false },
      /policy\.min must be a whole number of at least 5/,
    ],
    [{ sections: [], min: 5, override: false }, /distinct, non-empty names/],
    [
      { sections: ['A', 'A'], min: 5, override: false },
      /distinct, non-empty names/,
    ],
    [{ sections: [7], min: 5, override: false }, /distinct, non-empty names/],
    [{ sections, min: 1, override: true }, /bullet label/],
    [{ sections: ['Zed'], min: 1, override: true }, /bullet label/],
    [{ sections, min: 5 }, /policy is not a section policy/],
    [{ min: 5, override: false }, /policy is not a section policy/],
    [1, /policy is not a section policy/],
    ['s', /policy is not a section policy/],
    [true, /policy is not a section policy/],
    [[], /policy is not a section policy/],
  ])
    assert.match(problemsOf({ policy }), pattern);
  assert.doesNotThrow(() => emitBaseline(input({ policy: null })));
  assert.doesNotThrow(() => emitBaseline(input({ policy: undefined })));
});

test('tasks with a very long checklist item or too much text are refused quickly, not read', () => {
  const longItem = `x ${'(a '.repeat(85000)}`;
  const withItem = (text) => {
    const tasks = checkedTasks();
    tasks[0].rubric[0].text = text;
    return [{ ...input().batches[0], tasks }];
  };
  const start = Date.now();
  assert.match(
    problemsOf({ batches: withItem(longItem) }),
    /a rubric item has 255002 characters, the most allowed is 400/,
  );
  assert.ok(Date.now() - start < 2000, `${Date.now() - start} ms`);
  const tooMuch = checkedTasks();
  tooMuch[0].prompt = 'word '.repeat(60000);
  assert.match(
    problemsOf({ batches: [{ ...input().batches[0], tasks: tooMuch }] }),
    /batch 1: the tasks hold more than 262144 characters of text/,
  );
});

test('the emitted tasks carry the exact heading a name was resolved to, and the fields the caller adds are scanned too', () => {
  // Headings with list numbers: a task that names "Intake" targets the section "1. Intake".
  const numberedMd = [
    'Intake',
    'Owners',
    'Dates',
    'Review',
    'Output Format',
    'Escalation',
  ].reduce(
    (text, name, index) =>
      text.replace(`## ${name}\n`, `## ${index + 1}. ${name}\n`),
    SKILL_MD,
  );
  assert.notEqual(numberedMd, SKILL_MD);
  const hash = sha256(numberedMd);
  const emitted = emitBaseline({
    ...input(),
    skillMd: numberedMd,
    rules: { ...fixture.rulesFile(), skill_md_sha256: hash },
    votes: { ...fixture.votesEntry(), skill_md_sha256: hash },
  });
  const tasksFile = JSON.parse(textOf(emitted, 'tasks-b1.json'));
  assert.deepEqual(
    tasksFile.scenarios.map((task) => task.target_section),
    [
      '1. Intake',
      '2. Owners',
      '3. Dates',
      '4. Review',
      '5. Output Format',
      '6. Escalation',
      '1. Intake',
      '2. Owners',
    ],
  );
  // The model and skills_version come from the caller, so no task check reads them; the file scan does.
  const number = ['9876', '5432', '1098'].join('');
  for (const field of ['model', 'skillsVersion']) {
    const batch = { ...input().batches[0], [field]: `build ${number}` };
    assert.match(
      problemsOf({ batches: [batch] }),
      /12-digit number\(s\) that are not AWS documentation account ids/,
      field,
    );
  }
});
