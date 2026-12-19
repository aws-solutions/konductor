// SPDX-License-Identifier: Apache-2.0
// Tests for the leak gates of the baseline writer (scripts/bench/lib/writer-gates.js). Each gate is shown to refuse
// the wording it exists for and to leave ordinary vocabulary alone. The texts are invented.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const gates = require('../../../scripts/bench/lib/writer-gates');
const fixture = require('./writer-fixture');

const scenario = (fields) => ({ id: 's1', title: '', prompt: '', ...fields });
const noProblems = (problems) => assert.deepEqual(problems, []);

// ---- the parts of a SKILL.md ---------------------------------------------------------------------

test('skillBody drops the frontmatter and never the description; a file without frontmatter is all body', () => {
  const body = gates.skillBody(fixture.SKILL_MD);
  assert.ok(body.startsWith('# Zephyr Ledger'));
  assert.ok(!body.includes('running record of team decisions'));
  assert.equal(gates.skillBody('# Plain\ntext\n'), '# Plain\ntext\n');
});

test('descriptionOf reads the one-line description and answers an empty string when there is none', () => {
  assert.equal(
    gates.descriptionOf(fixture.SKILL_MD),
    'Keeps a running record of team decisions',
  );
  assert.equal(gates.descriptionOf('---\nname: x\n---\nbody'), '');
  assert.equal(gates.descriptionOf('no frontmatter at all'), '');
});

test('descriptionOf reads a folded or literal block and a value that continues on indented lines', () => {
  const withDescription = (lines) =>
    `---\nname: x\n${lines}\nlicense: MIT\n---\nbody`;
  assert.equal(
    gates.descriptionOf(
      withDescription(
        'description: >\n  Keeps a running record\n  of team choices.',
      ),
    ),
    'Keeps a running record of team choices.',
  );
  assert.equal(
    gates.descriptionOf(
      withDescription('description: |-\n  First line\n\n  second line'),
    ),
    'First line second line',
  );
  assert.equal(
    gates.descriptionOf(
      withDescription('description: >+\n    Indented deeper'),
    ),
    'Indented deeper',
  );
  assert.equal(
    gates.descriptionOf(
      withDescription('description: Starts here\n  and goes on here'),
    ),
    'Starts here and goes on here',
  );
  // The block ends at the next key, which is not part of the description.
  assert.ok(
    !gates
      .descriptionOf(withDescription('description: >\n  Only this'))
      .includes('MIT'),
  );
  assert.equal(gates.descriptionOf('---\nname: x\ndescription: >\n---\nb'), '');
});

test('descriptionOf reads the key "description" and not a key that ends with it', () => {
  const skillMd =
    '---\nname: x\nlong_description: Not this one\ndescription: This one\n---\nbody';
  assert.equal(gates.descriptionOf(skillMd), 'This one');
  assert.equal(
    gates.descriptionOf('---\nname: x\nlong_description: Not this\n---\nb'),
    '',
  );
});

test('a description written as a block exempts the tokens it holds, as a one-line one does', () => {
  const skillMd = [
    '---',
    'name: zephyr-ledger',
    'description: >',
    '  Keeps a running record of team decisions',
    '  in a ledger',
    '---',
    '# Body',
  ].join('\n');
  const description = gates.descriptionOf(skillMd);
  noProblems(
    gates.skillNameProblems(
      'zephyr-ledger',
      scenario({ prompt: 'Keep a ledger of choices.' }),
      { description },
    ),
  );
  assert.deepEqual(
    gates.skillNameProblems(
      'zephyr-ledger',
      scenario({ prompt: 'Keep a ledger of choices.' }),
      { description: '>' },
    ),
    ['leaks skill-name token "ledger"'],
  );
});

// ---- the skill name ------------------------------------------------------------------------------

test('skill name: a request about reviewing code may use the ordinary words "code" and "review"', () => {
  noProblems(
    gates.skillNameProblems('code-review', {
      title: 'A review',
      prompt:
        'Please review this code before we ship, and say what looks risky.',
      rubric: ['Gives a code review verdict in plain words.'],
    }),
  );
});

test('skill name: the name as an identifier is a leak, in any separator, plural and path form', () => {
  for (const text of [
    'Run the code-review method.',
    'Use code_review for this.',
    'Call codereview here.',
    'See skills/code-review/notes.',
    'Apply the code-reviews we agreed.',
  ]) {
    const problems = gates.skillNameProblems('code-review', {
      prompt: text,
    });
    assert.match(problems.join('\n'), /references the skill by name/, text);
  }
});

test('skill name: Title Case and quoted phrases name a two-part skill, plain lower case does not, and a title is typography', () => {
  const named = (fields) =>
    gates.skillNameProblems('code-review', fields).length > 0;
  assert.equal(named({ prompt: 'Follow the Code Review workflow.' }), true);
  assert.equal(named({ prompt: 'Follow the CODE REVIEW workflow.' }), true);
  assert.equal(named({ prompt: 'Use "code review" for it.' }), true);
  assert.equal(named({ prompt: 'Use `code review` for it.' }), true);
  assert.equal(named({ rubric: ['Uses the Code Review steps.'] }), true);
  assert.equal(named({ prompt: 'We do a code review every week.' }), false);
  assert.equal(
    named({ title: 'Code Review of a patch', prompt: 'Look at this patch.' }),
    false,
    'Title Case in a title field is typography',
  );
});

test('skill name: an ordinary word is matched as a word and a distinctive token is a leak unless the description uses it', () => {
  noProblems(
    gates.skillNameProblems('adr-writer', { prompt: 'Add a quadrant chart.' }),
  );
  assert.match(
    gates
      .skillNameProblems('zephyr-ledger', {
        prompt: 'Keep a zephyr of notes.',
      })
      .join('\n'),
    /leaks skill-name token "zephyr"/,
  );
  noProblems(
    gates.skillNameProblems(
      'zephyr-ledger',
      { prompt: 'Keep a zephyr of notes.' },
      { description: 'Tracks the zephyr of a team' },
    ),
  );
  // Tokens of three characters or fewer are not distinctive.
  noProblems(
    gates.skillNameProblems('adr-writer', { prompt: 'Write an adr today.' }),
  );
});

// ---- body-only tokens ----------------------------------------------------------------------------

const BODY = [
  'Record the ticket as OPS-4821 and set scope_confirmed before filing.',
  'Run `git diff main...HEAD` and then gh pr create --draft for the review.',
  'The file lives at config/ledger/owners.yaml and the limit is 5,000 entries.',
  'Call ledger.close(entry) once. Use ownerRecord for the name.',
  'Say `ledger-owner` first. A plain `main` is stock.',
].join('\n');
const leaks = (prompt, extra = {}) =>
  gates.leakProblems([scenario({ prompt })], { body: BODY, ...extra });

test('leak gate: every signal class fires on a body-only token', () => {
  const cases = [
    ['id scheme', 'Our ticket is OPS-4821 today.'],
    ['magic number', 'Allow 5000 entries at most.'],
    ['snake_case identifier', 'Set scope_confirmed to true.'],
    ['file path', 'Open config/ledger/owners.yaml now.'],
    ['file name', 'Edit owners.yaml for me.'],
    ['call expression', 'Call ledger.close(entry) once.'],
    ['camelCase identifier', 'Use ownerRecord as the field.'],
    ['command', 'Run git diff main...HEAD to see it.'],
    ['backtick literal', 'Type `ledger-owner` first.'],
  ];
  for (const [signal, prompt] of cases)
    assert.match(
      leaks(prompt).join('\n'),
      new RegExp(`leaks body-only ${signal}`),
      signal,
    );
});

test('leak gate: a phrase of the skill that wraps over two lines is found as one', () => {
  const body =
    'Run git push\n--force-with-lease origin before the check.\nUse `the long\nbacktick span` once.';
  const found = (prompt) =>
    gates.leakProblems([scenario({ prompt })], { body }).length;
  assert.equal(found('Please run git push --force-with-lease origin now.'), 1);
  assert.equal(
    found('Please run git push  \n  --force-with-lease origin now.'),
    1,
  );
  assert.equal(found('Quote `the long backtick span` here.'), 1);
  assert.equal(found('Quote `a quite different span` here.'), 0);
});

test('leak gate: thousands separators do not hide a number', () => {
  assert.equal(leaks('Allow 5,000 entries.').length, 1);
  assert.equal(leaks('Allow 5000 entries.').length, 1);
});

test('leak gate: a token in the description, or not in the body, is fine; so are years and stock vocabulary', () => {
  noProblems(
    leaks('Our ticket is OPS-4821 today.', {
      description: 'Files OPS-4821 tickets',
    }),
  );
  noProblems(leaks('Our ticket is QA-77 today.'));
  noProblems(leaks('In 2026 we met.'));
  noProblems(leaks('Type `main` and then git status please.'));
  noProblems(leaks('Plain words only, nothing specific at all.'));
});

test('leak gate: a short backtick span cannot pair with the next one and capture prose as a literal', () => {
  const body = 'Use `a` then say that the owner is named and then `b`.';
  noProblems(
    gates.leakProblems(
      [
        scenario({
          prompt: 'Use `a` then say that the owner is named and then `b`.',
        }),
      ],
      { body },
    ),
  );
});

test('leak gate: specific invocations stay candidates and stock commands do not', () => {
  const body =
    'gh pr create --draft and git diff main...HEAD and git status and npm test';
  const found = (prompt) =>
    gates.leakProblems([scenario({ prompt })], { body }).length;
  assert.equal(found('gh pr create --draft'), 1);
  assert.equal(found('git diff main...HEAD'), 1);
  assert.equal(found('git status'), 0);
  assert.equal(found('npm test'), 0);
});

test('leak gate: title, prompt and every rubric item are read, and the problem names the scenario', () => {
  const problems = gates.leakProblems(
    [
      scenario({
        id: 'x-1',
        title: 'Set scope_confirmed',
        prompt: 'fine',
        rubric: ['Mentions OPS-4821 in the answer.'],
      }),
    ],
    { body: BODY },
  );
  assert.ok(problems.every((problem) => problem.startsWith('x-1: ')));
  const text = problems.join('\n');
  assert.match(text, /snake_case identifier "scope_confirmed"/);
  assert.match(text, /id scheme "OPS-4821"/);
});

test('bodyLabelProblems: an all-caps label of the skill is refused unless the description has it', () => {
  const body = 'Mark each finding CRITICAL or IMPORTANT.';
  const used = scenario({ prompt: 'Is this CRITICAL?', id: 'a' });
  assert.deepEqual(gates.bodyLabelProblems(used, { body }), [
    'a: uses the skill\'s own label "CRITICAL"',
  ]);
  noProblems(
    gates.bodyLabelProblems(used, {
      body,
      description: 'Marks CRITICAL items',
    }),
  );
  noProblems(
    gates.bodyLabelProblems(scenario({ prompt: 'It is URGENT.' }), { body }),
  );
  noProblems(
    gates.bodyLabelProblems(scenario({ prompt: 'A TODO here.' }), { body }),
  );
});

test('bodyLabelProblems: a checklist item that names a label of the skill is refused too', () => {
  const body = 'Mark each finding CRITICAL or IMPORTANT.';
  const problems = gates.bodyLabelProblems(
    scenario({
      id: 'a',
      prompt: 'Is this safe to ship?',
      rubric: ['Labels the finding CRITICAL', 'Says it is safe'],
    }),
    { body },
  );
  assert.deepEqual(problems, ['a: uses the skill\'s own label "CRITICAL"']);
  noProblems(
    gates.bodyLabelProblems(
      scenario({ rubric: ['Labels the finding CRITICAL'] }),
      { body, description: 'Marks CRITICAL items' },
    ),
  );
});

// ---- copied wording ------------------------------------------------------------------------------

test('copiedRun: finds six consecutive shared words, ignoring case and punctuation, and returns null otherwise', () => {
  const source = 'Mark any claim that nobody has verified as unconfirmed.';
  assert.equal(
    gates.copiedRun('Please, MARK any claim that nobody has seen.', source),
    'mark any claim that nobody has',
  );
  assert.equal(gates.copiedRun('Mark any claim that nobody', source), null);
  assert.equal(gates.copiedRun('anything at all', 'too short'), null);
  assert.equal(
    gates.copiedRun('Mark any claim that nobody', source, 5),
    'mark any claim that nobody',
    'a shorter run length is honoured',
  );
});

test('rubricCopyProblems names the item that copies the skill', () => {
  const source = 'Mark any claim that nobody has verified as unconfirmed.';
  const problems = gates.rubricCopyProblems(
    [
      scenario({
        id: 'a',
        rubric: ['Fine item.', 'Says to mark any claim that nobody has seen.'],
      }),
    ],
    source,
  );
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^a: rubric item 2 copies 6 consecutive words/);
});

test('forbiddenWordProblems: a whole word of any case is refused and a longer word is not', () => {
  assert.deepEqual(gates.forbiddenWordProblems('Use the SKILL here.', 'x'), [
    'x: uses forbidden word "skill"',
  ]);
  noProblems(
    gates
      .forbiddenWordProblems('The skillful guidance-free plan.', 'x')
      .filter((problem) => !/guidance/.test(problem)),
  );
  assert.deepEqual(gates.forbiddenWordProblems('Do it as instructed.', 'x'), [
    'x: uses forbidden word "as instructed"',
  ]);
});

test('forbiddenWordsIn: plurals, verb forms of benchmark and a phrase wrapped over two lines are found', () => {
  for (const [text, word] of [
    ['Two skills help here.', 'skill'],
    ['Compare the benchmarks.', 'benchmark'],
    ['We are benchmarking tools.', 'benchmark'],
    ['It was benchmarked twice.', 'benchmark'],
    ['The rubrics were strict.', 'rubric'],
    ['Install the plugins.', 'plugin'],
    ['Follow these directives.', 'directive'],
    ['Two ablations ran.', 'ablation'],
    ['Done as\ninstructed by them.', 'as instructed'],
    ['A checklist\n  provided to you.', 'checklist provided'],
    ['AS   INSTRUCTED.', 'as instructed'],
  ])
    assert.deepEqual(gates.forbiddenWordsIn(text), [word], text);
});

// D-479, owner ruling 12-19: about-konductor explains konductor's agents, skills and SOPs, so "skills" is its topic word.
test('forbiddenWordsIn: about-konductor alone may say "skills"; "skill", "benchmark" and every other skill stay refused', () => {
  const text = 'Requests to explain how agents, skills, and SOPs differ.';
  assert.deepEqual(gates.forbiddenWordsIn(text, 'about-konductor'), []);
  assert.deepEqual(gates.forbiddenWordsIn(text, 'adversarial-code-review'), ['skill']);
  assert.deepEqual(gates.forbiddenWordsIn(text), ['skill']);
  assert.deepEqual(gates.forbiddenWordsIn('Which skill fits this request?', 'about-konductor'), ['skill']);
  assert.deepEqual(gates.forbiddenWordsIn('How do skills compare in a benchmark?', 'about-konductor'), ['benchmark']);
  assert.deepEqual(gates.forbiddenWordsIn('Skills and the skill list.', 'about-konductor'), ['skill'], 'one refused form is enough');
  assert.deepEqual(gates.forbiddenWordProblems(text, 'about-konductor-request_context', 'about-konductor'), []);
  const ex = require('../../../scripts/bench/lib/forbidden-word-exceptions.json');
  assert.deepEqual(Object.keys(ex.skills), ['about-konductor']);
  assert.deepEqual(ex.skills['about-konductor'].allow, ['skills']);
  assert.match(ex.skills['about-konductor'].reason, /owner ruling 2026-12-19.*D-479/);
});

test('forbiddenWordsIn: ordinary words that only start like a forbidden word, or end like its verb form, are left alone', () => {
  for (const text of [
    'A skilled engineer wrote it.',
    'The skillful plan.',
    'Directions to the dock.',
    'Pluginsert is not a word here.',
    'The rubric-like part',
  ])
    assert.ok(
      !gates.forbiddenWordsIn(text).includes('skill') &&
        !gates.forbiddenWordsIn(text).includes('directive') &&
        !gates.forbiddenWordsIn(text).includes('plugin'),
      text,
    );
});

// ---- a rules file --------------------------------------------------------------------------------

test('leakCheck: the good rules file is clean', () => {
  noProblems(
    gates.leakCheck(fixture.SKILL, fixture.rulesFile(), fixture.SKILL_MD),
  );
});

test('leakCheck: the request_context, each outcome and each scenario_hint are checked and named by what they hold', () => {
  const rulesFile = fixture.rulesFile();
  rulesFile.request_context = 'Help with the zephyr-ledger method.';
  rulesFile.rules[0].outcome = 'The answer is a benchmark of owners.';
  rulesFile.rules[1].scenario_hint =
    'A lead copies: name one accountable person for every open action.';
  const problems = gates.leakCheck(fixture.SKILL, rulesFile, fixture.SKILL_MD);
  const text = problems.join('\n');
  assert.match(
    text,
    /zephyr-ledger-request_context: references the skill by name/,
  );
  assert.match(text, /zephyr-ledger-r01: uses forbidden word "benchmark"/);
  assert.match(
    text,
    /zephyr-ledger-r02\/scenario_hint: copies 6 consecutive words/,
  );
});

test('leakCheck: a rules file made from another SKILL.md is a problem', () => {
  const rulesFile = fixture.rulesFile();
  rulesFile.skill_md_sha256 = 'f'.repeat(64);
  assert.match(
    gates.leakCheck(fixture.SKILL, rulesFile, fixture.SKILL_MD).join('\n'),
    /rules file was made from a SKILL\.md with sha256/,
  );
});

test('leakCheck: source_quote and why are not read, because a vote never shows them', () => {
  const rulesFile = fixture.rulesFile();
  rulesFile.rules[0].why = 'Uses the zephyr-ledger skill benchmark OPS-4821.';
  noProblems(gates.leakCheck(fixture.SKILL, rulesFile, fixture.SKILL_MD));
});

// ---- bundled items -------------------------------------------------------------------------------

const bundled = (item) =>
  gates.bundledItemProblems([scenario({ rubric: [item] })]);

test('bundle gate: a single assertion passes', () => {
  noProblems(bundled('Names one person as the owner of each open action.'));
});

test('bundle gate: an item that checks five things in one sentence is refused with a readable reason', () => {
  const item =
    'Flags the lock risk, the missing default, the concurrent index, the batched backfill and the schema mismatch, and ranks them as the top blocker.';
  const problems = bundled(item);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /^s1: rubric item 1 bundles several checks \(/);
  assert.match(problems[0], /list of \d+ >= 4/);
});

test('bundle gate: signals are measured on the requirement, not on the examples that illustrate it', () => {
  noProblems(
    bundled(
      'Names the owner (for example Dana, Tom, Priya, Sam or Omar) of the open action, such as the dock survey, the quote, the lease, the van and the badge system.',
    ),
  );
  // The tail after "such as" is long and holds a list; counted, it would be a long item with a list in it.
  const illustrated = `Names the owner of the open action, such as ${'the dock survey, the insurance quote, the van lease, the badge system, the supplier call, '.repeat(2)}and the shelving layout.`;
  noProblems(bundled(illustrated));
  assert.equal(
    bundled(illustrated.replace('such as', 'and also')).length,
    1,
    'the same words, not introduced as an illustration, are a bundle',
  );
});

test('bundle gate: one signal alone is not a bundle, and a thousands separator is not a list comma', () => {
  noProblems(
    bundled(
      'Gives the figures 1,800 messages and 2,600 per second as one comparison.',
    ),
  );
  const longItem = `Names the owner ${'of the open action and the reason '.repeat(8)}clearly.`;
  assert.ok(longItem.length > 200);
  noProblems(bundled(longItem));
  // One join into a directive act is one signal; it takes a second signal to bundle.
  noProblems(
    bundled('Says who owns it and ranks the risk as the top blocker.'),
  );
});

test('bundle gate: a two-case condition counts as two signals', () => {
  assert.equal(
    bundled('Asks for the date, or for the owner when the date is known.')
      .length,
    1,
  );
});

// ---- sensitive text ------------------------------------------------------------------------------

test('sensitiveFindings: a number in groups, with dashes or spaces, or glued to a letter is found, and the value is not printed', () => {
  // Built from parts, so that this file holds no 12-digit number for the public-content scan to find.
  const [first, second, third] = ['9876', '5432', '1098'];
  const digits = `${first}${second}${third}`;
  for (const text of [
    `Account ${first}-${second}-${third} here`,
    `Account ${first} ${second} ${third} here`,
    `Account ${[first + second.slice(0, 0), second, third].join(' ')} here`,
    `Account ${digits.slice(0, 3)},${digits.slice(3, 6)},${digits.slice(6, 9)},${digits.slice(9)} here`,
    `Account acct${digits} here`,
    `Account ${digits}x here`,
    `Account ${digits} here`,
  ]) {
    const findings = gates.sensitiveFindings('t1', text);
    assert.equal(findings.length, 1, text);
    assert.match(findings[0], /^t1: 1 12-digit number\(s\)/);
    assert.ok(!findings[0].includes(first), 'the value is not repeated');
  }
});

test('sensitiveFindings: documentation account ids, short numbers, dotted addresses and 13-digit numbers are not findings', () => {
  for (const text of [
    'Account 123456789012 is the example',
    'Account 1234-5678-9012 is the example',
    'Order 1234567890123 shipped',
    'Host 192.168.100.100 is up',
    'Version 2024-01-15 and 4821 items',
    '1,800 messages and 2,600,000 per second',
  ])
    assert.deepEqual(gates.sensitiveFindings('t1', text), [], text);
});

test('sensitiveFindings: a credential-shaped string and a home path are found as written', () => {
  const key = ['AKIA', 'QWERTYUIOPASDFGH'].join('');
  const home = `${['', 'home'].join('/')}/jane/notes`;
  assert.match(
    gates.sensitiveFindings('t1', `Use ${key} now`).join(),
    /credential-shaped/,
  );
  assert.match(
    gates.sensitiveFindings('t1', `Open ${home} now`).join(),
    /home-directory path/,
  );
});

test('sensitiveFindings reads a long text in linear time', () => {
  for (const filler of [' ', '-', '1', 'a1', '9876 5432 ']) {
    const text = filler.repeat(Math.ceil(200000 / filler.length));
    const start = Date.now();
    gates.sensitiveFindings('t1', text);
    assert.ok(Date.now() - start < 2000, `filler ${JSON.stringify(filler)}`);
  }
});
