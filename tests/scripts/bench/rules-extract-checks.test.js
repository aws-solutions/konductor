// SPDX-License-Identifier: Apache-2.0
// Tests for the checks on extracted rules (scripts/bench/lib/rules-extract-checks.js), against an invented skill.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const checks = require('../../../scripts/bench/lib/rules-extract-checks');
const formats = require('../../../scripts/bench/lib/formats');
const fixture = require('./writer-fixture');

const { SKILL, SKILL_MD } = fixture;
const check = (data, skillMd = SKILL_MD) =>
  checks.checkRulesData({ skill: SKILL, data, skillMd });
const errorsOf = (data, skillMd) => check(data, skillMd).errors.join('\n');
/** The good rules file with `change` applied to it. */
const changed = (change) => {
  const data = fixture.rulesFile();
  change(data);
  return data;
};
/** A rules file with `count` rules, built by repeating the good ones under new ids. */
const withRuleCount = (count) =>
  changed((data) => {
    const source = data.rules;
    data.rules = Array.from({ length: count }, (unused, index) => ({
      ...source[index % source.length],
      id: checks.ruleId(SKILL, index + 1),
    }));
  });

test('the good file passes, and the reply that holds the same rules becomes the same file', () => {
  const good = fixture.rulesFile();
  const result = check(good);
  assert.deepEqual(result.errors, []);
  assert.equal(result.ok, true);
  assert.deepEqual(result.counts, { useful: 5, generic: 2, style: 1 });
  const reply = JSON.stringify({
    request_context: good.request_context,
    rules: good.rules,
  });
  const fromReply = checks.checkReply({
    skill: SKILL,
    text: reply,
    skillMd: SKILL_MD,
  });
  assert.deepEqual(fromReply.errors, []);
  assert.deepEqual(fromReply.data, good);
});

test('8 to 12 rules: 7 and 13 are refused, 8 and 12 pass', () => {
  assert.match(errorsOf(withRuleCount(7)), /7 rules; need 8 to 12/);
  assert.match(errorsOf(withRuleCount(13)), /13 rules; need 8 to 12/);
  assert.doesNotMatch(errorsOf(withRuleCount(8)), /rules; need/);
  assert.doesNotMatch(errorsOf(withRuleCount(12)), /rules; need/);
});

test('ids are <skill>-rNN in order: a wrong, skipped or repeated id is named', () => {
  assert.match(
    errorsOf(changed((data) => (data.rules[2].id = `${SKILL}-r09`))),
    /zephyr-ledger-r09: expected id zephyr-ledger-r03/,
  );
  assert.match(
    errorsOf(changed((data) => (data.rules[3].id = data.rules[2].id))),
    /duplicate id/,
  );
});

test('six string keys per rule, no more and no fewer', () => {
  assert.match(
    errorsOf(changed((data) => delete data.rules[0].why)),
    /zephyr-ledger-r01: why is not a string/,
  );
  assert.match(
    errorsOf(changed((data) => (data.rules[0].extra = 'x'))),
    /unexpected key\(s\) extra/,
  );
  assert.match(
    errorsOf(changed((data) => (data.rules[0].outcome = 5))),
    /outcome is not a string/,
  );
});

test('class is generic, useful or style; outcome and scenario_hint are not empty; why is empty only for style', () => {
  assert.match(
    errorsOf(changed((data) => (data.rules[0].class = 'minor'))),
    /bad class "minor"/,
  );
  assert.match(
    errorsOf(changed((data) => (data.rules[0].outcome = '  '))),
    /empty outcome/,
  );
  assert.match(
    errorsOf(changed((data) => (data.rules[0].scenario_hint = ''))),
    /empty scenario_hint/,
  );
  assert.match(
    errorsOf(changed((data) => (data.rules[0].why = ''))),
    /empty why on a useful rule/,
  );
  assert.doesNotMatch(
    errorsOf(changed((data) => (data.rules[6].why = ''))),
    /empty why/,
  );
});

test('source_quote must be a phrase of SKILL.md: a paraphrase, a changed character and an empty quote are named', () => {
  assert.match(
    errorsOf(
      changed(
        (data) => (data.rules[0].source_quote = 'Always name the owner first.'),
      ),
    ),
    /r01: source_quote is not a substring of SKILL\.md: "Always name the owner first\."/,
  );
  assert.match(
    errorsOf(
      changed(
        (data) =>
          (data.rules[0].source_quote =
            'Always record the decision owner in the first line of the entry!'),
      ),
    ),
    /not a substring/,
  );
  assert.match(
    errorsOf(changed((data) => (data.rules[0].source_quote = ''))),
    /empty source_quote/,
  );
});

test('source_quote floor: the reader refuses a quote under 12 characters, so the writer refuses it first', () => {
  const quoteAt = (quote) =>
    errorsOf(changed((data) => (data.rules[7].source_quote = quote)));
  // "List every alternative." is in SKILL.md; its first 12 and 11 characters are phrases of it too.
  assert.doesNotMatch(quoteAt('List every a'), /source_quote/);
  assert.match(
    quoteAt('List every '),
    /r08: source_quote has 10 characters, the baseline reader needs at least 12/,
  );
  assert.match(quoteAt('List every'), /has 10 characters/);
  // Padding with spaces does not lengthen a quote: the reader counts the trimmed text.
  assert.match(quoteAt('   List every   '), /has 10 characters/);
  // The floor is the reader's own limit, not a copy of it.
  assert.equal(formats.LIMITS.minQuoteChars, 12);
});

test('source_quote: a quote that spans a line wrap of SKILL.md, given with a space, passes', () => {
  const wrapped = SKILL_MD.replace(
    'Name one accountable person for every open action',
    'Name one accountable person\nfor every open action',
  );
  const rules = fixture.rulesFile();
  const sha = require('node:crypto')
    .createHash('sha256')
    .update(wrapped)
    .digest('hex');
  rules.skill_md_sha256 = sha;
  assert.deepEqual(check(rules, wrapped).errors, []);
});

test('source_quote: a changed word, case or dash is still not a substring, even when the wrap is joined with a space', () => {
  const quoteErrors = (quote) =>
    errorsOf(changed((data) => (data.rules[1].source_quote = quote)));
  assert.match(
    quoteErrors(
      'Name one accountable person for each open action before the entry is filed.',
    ),
    /not a substring/,
  );
  assert.match(
    quoteErrors(
      'name one accountable person for every open action before the entry is filed.',
    ),
    /not a substring/,
  );
  assert.match(
    quoteErrors('Name one accountable person - for every open action'),
    /not a substring/,
  );
});

test('source_quote: two quotes that differ only in whitespace are one shared quote (warning)', () => {
  const result = check(
    changed((data) => {
      data.rules[1].source_quote = data.rules[0].source_quote.replace(
        / /g,
        '  ',
      );
    }),
  );
  assert.deepEqual(result.errors, []);
  assert.match(result.warnings.join('\n'), /r01, .*r02 share the source_quote/);
});

test("the skill and the SKILL.md hash must be this skill's", () => {
  assert.match(
    errorsOf(changed((data) => (data.skill = 'other'))),
    /skill is "other", not zephyr-ledger/,
  );
  assert.match(
    errorsOf(changed((data) => (data.skill_md_sha256 = 'a'.repeat(64)))),
    /skill_md_sha256 is "a{64}", the SKILL\.md at hand has/,
  );
  assert.match(
    errorsOf(changed((data) => (data.extra = 1))),
    /unexpected top-level key "extra"/,
  );
  assert.match(
    errorsOf(changed((data) => (data.request_context = ''))),
    /request_context missing/,
  );
  assert.match(errorsOf(null), /not a JSON object/);
});

test('an unsafe skill name is refused before any path could be built from it', () => {
  const result = checks.checkRulesData({
    skill: '../etc',
    data: fixture.rulesFile(),
    skillMd: SKILL_MD,
  });
  assert.match(result.errors.join('\n'), /unsafe skill name/);
});

test('leak gates apply to every outcome, every scenario_hint and the request_context, each named by what it holds', () => {
  const result = check(
    changed((data) => {
      data.request_context = 'Help with the zephyr-ledger method.';
      data.rules[0].outcome = 'The answer is a benchmark of owners.';
      data.rules[1].scenario_hint =
        'A lead copies: name one accountable person for every open action.';
    }),
  );
  const text = result.errors.join('\n');
  assert.match(
    text,
    /leak check: zephyr-ledger-request_context: references the skill by name/,
  );
  assert.match(
    text,
    /leak check: zephyr-ledger-r01: uses forbidden word "benchmark"/,
  );
  assert.match(
    text,
    /leak check: zephyr-ledger-r02\/scenario_hint: copies 6 consecutive words/,
  );
  assert.ok(result.leak_problems >= 3);
});

test('a layout word in the outcome of a rule that is not a style rule is a warning, not an error', () => {
  const result = check(
    changed(
      (data) => (data.rules[0].outcome = 'The answer has a table of owners.'),
    ),
  );
  assert.deepEqual(result.errors, []);
  assert.match(
    result.warnings.join('\n'),
    /r01: outcome uses the layout word "table" but the rule is useful/,
  );
  const style = check(
    changed(
      (data) => (data.rules[6].outcome = 'The answer has a table of owners.'),
    ),
  );
  assert.deepEqual(style.warnings, []);
});

test('later stages need 2 useful rules and 1 generic rule', () => {
  const lowUseful = changed((data) => {
    for (const rule of data.rules.slice(1))
      if (rule.class === 'useful') rule.class = 'style';
  });
  assert.match(
    errorsOf(lowUseful),
    /only 1 useful rule\(s\); a task set needs at least 2/,
  );
  const noGeneric = changed((data) => {
    for (const rule of data.rules)
      if (rule.class === 'generic') rule.class = 'style';
  });
  assert.match(
    errorsOf(noGeneric),
    /no generic rule; a task set needs at least 1 as the guard/,
  );
});

test('whatever the checker accepts, the baseline reader accepts: the same file passes validateRules with the quote check', () => {
  const accepted = fixture.rulesFile();
  assert.equal(check(accepted).ok, true);
  const asFile = { format_version: 1, ...accepted };
  const verdict = formats.validateRules(asFile, {
    skill: SKILL,
    skillMd: SKILL_MD,
  });
  assert.deepEqual(verdict.errors, []);
  // And the reverse for the quote floor: the reader's refusal is the checker's refusal.
  const shortQuote = changed(
    (data) => (data.rules[7].source_quote = 'List every'),
  );
  assert.equal(check(shortQuote).ok, false);
  assert.match(
    formats
      .validateRules({ format_version: 1, ...shortQuote }, { skill: SKILL })
      .errors.join('\n'),
    /source_quote: must be at least 12 characters/,
  );
});

test('parseJsonReply: plain, fenced, with chatter around it; not JSON, an array, an empty reply and a repeated key are errors', () => {
  const object = JSON.stringify({ a: 1 });
  assert.deepEqual(checks.parseJsonReply(object).value, { a: 1 });
  assert.deepEqual(
    checks.parseJsonReply(`\`\`\`json\n${object}\n\`\`\``).value,
    { a: 1 },
  );
  assert.deepEqual(
    checks.parseJsonReply(`Here it is:\n${object}\nDone.`).value,
    { a: 1 },
  );
  assert.match(
    checks.parseJsonReply('not json at all').error,
    /the reply is not one JSON object/,
  );
  assert.match(checks.parseJsonReply('[1, 2]').error, /JSON but not an object/);
  assert.equal(checks.parseJsonReply('').error, 'the reply is empty');
  assert.equal(checks.parseJsonReply(null).error, 'the reply is empty');
  assert.match(
    checks.parseJsonReply('{"rules": [], "rules": []}').error,
    /has the key "rules" twice/,
  );
});

test('checkReply: a wrong skill or hash in the reply, an unknown top-level key and texts with spaces around them', () => {
  const good = fixture.rulesFile();
  const reply = (extra, mutate = () => {}) => {
    const body = {
      request_context: `  ${good.request_context}  `,
      rules: good.rules.map((rule) => ({ ...rule })),
    };
    mutate(body);
    return checks.checkReply({
      skill: SKILL,
      text: JSON.stringify({ ...body, ...extra }),
      skillMd: SKILL_MD,
    });
  };
  const plain = reply({});
  assert.equal(plain.ok, true);
  assert.equal(
    plain.data.request_context,
    good.request_context,
    'texts are trimmed',
  );
  assert.match(
    reply({ skill: 'other' }).errors.join('\n'),
    /skill is "other"; leave it out/,
  );
  assert.match(
    reply({ skill_md_sha256: 'b'.repeat(64) }).errors.join('\n'),
    /skill_md_sha256 is wrong/,
  );
  assert.match(
    reply({ note: 'x' }).errors.join('\n'),
    /unexpected top-level key "note"/,
  );
  assert.equal(
    reply({ skill: SKILL }).ok,
    true,
    'a right skill in the reply is accepted',
  );
  assert.equal(
    reply({ skill: 'other' }).data,
    null,
    'a refused reply yields no data',
  );
});

test('checkReply writes a rule in the canonical key order and keeps a wrong key so the check can name it', () => {
  const good = fixture.rulesFile();
  const shuffled = good.rules.map(
    ({ scenario_hint, why, outcome, class: ruleClass, source_quote, id }) => ({
      scenario_hint,
      why,
      outcome,
      class: ruleClass,
      source_quote,
      id,
    }),
  );
  const result = checks.checkReply({
    skill: SKILL,
    text: JSON.stringify({
      request_context: good.request_context,
      rules: shuffled,
    }),
    skillMd: SKILL_MD,
  });
  assert.deepEqual(Object.keys(result.data.rules[0]), [...checks.RULE_KEYS]);
  shuffled[0].tone = 'x';
  const withExtra = checks.checkReply({
    skill: SKILL,
    text: JSON.stringify({
      request_context: good.request_context,
      rules: shuffled,
    }),
    skillMd: SKILL_MD,
  });
  assert.match(withExtra.errors.join('\n'), /unexpected key\(s\) tone/);
});

test('parseJsonReply: a fence is read by its lines, with a language word, tildes, CRLF and a longer marker; a mismatched closing marker is not a fence', () => {
  const object = JSON.stringify({ a: 1 });
  for (const reply of [
    `\`\`\`\n${object}\n\`\`\``,
    `\`\`\`json  \n${object}\n  \`\`\`  `,
    `~~~json\n${object}\n~~~`,
    `\`\`\`\`json\n${object}\n\`\`\`\``,
    `\`\`\`json\r\n${object}\r\n\`\`\``,
    `\`\`\`json\n\n\n${object}\n\n\`\`\``,
  ])
    assert.deepEqual(checks.parseJsonReply(reply).value, { a: 1 }, reply);
  // Not a fence: the closing marker differs, so only the braces around the object are read.
  assert.deepEqual(checks.parseJsonReply(`\`\`\`json\n${object}\n~~~`).value, {
    a: 1,
  });
  assert.match(
    checks.parseJsonReply('```json\n```').error,
    /not one JSON object/,
  );
});

test('parseJsonReply: a reply over the size limit is refused unread, and one at the limit is read', () => {
  const limit =
    require('../../../scripts/bench/lib/writer-gates').MAX_REPLY_CHARS;
  assert.equal(limit, 262144);
  const padded = (length) => {
    const object = '{"a":1}';
    return `${object}${' '.repeat(length - object.length)}`;
  };
  assert.deepEqual(checks.parseJsonReply(padded(limit)).value, { a: 1 });
  assert.match(
    checks.parseJsonReply(padded(limit + 1)).error,
    /the reply has 262145 characters, the most that is read is 262144/,
  );
  const result = checks.checkReply({
    skill: SKILL,
    text: padded(limit + 1),
    skillMd: SKILL_MD,
  });
  assert.equal(result.ok, false);
  assert.match(result.errors.join('\n'), /the most that is read is 262144/);
});

test('checkReply: extra keys named like inherited properties are reported and kept as keys', () => {
  const good = fixture.rulesFile();
  const rules = good.rules.map((rule) => ({ ...rule }));
  const text = JSON.stringify({
    request_context: good.request_context,
    rules,
  }).replace(
    '"id":"zephyr-ledger-r01"',
    '"constructor":"x","toString":"y","__proto__":"z","id":"zephyr-ledger-r01"',
  );
  const result = checks.checkReply({ skill: SKILL, text, skillMd: SKILL_MD });
  assert.equal(result.ok, false);
  assert.match(
    result.errors.join('\n'),
    /zephyr-ledger-r01: unexpected key\(s\) constructor, toString, __proto__/,
  );
});

// ---- text the manifest refuses ---------------------------------------------------------------------

const KEY_ID = ['AKIA', 'QWERTYUIOPASDFGH'].join('');
const PARTS = ['9876', '5432', '1098'];
const DIGITS = PARTS.join('');

test('rulesSensitiveProblems reads every string of the file, source_quote and why included', () => {
  assert.deepEqual(checks.rulesSensitiveProblems(fixture.rulesFile()), []);
  for (const [where, edit] of [
    [
      'request_context',
      (data) => (data.request_context = `Ask ${PARTS.join('-')} for it.`),
    ],
    [
      'zephyr-ledger-r03.why',
      (data) => (data.rules[2].why = `Account ${DIGITS}.`),
    ],
    [
      'zephyr-ledger-r04.source_quote',
      (data) => (data.rules[3].source_quote = `Quote ${KEY_ID}`),
    ],
    [
      'zephyr-ledger-r05.outcome',
      (data) => (data.rules[4].outcome = `Use acct${DIGITS}.`),
    ],
    [
      'zephyr-ledger-r06.scenario_hint',
      (data) =>
        (data.rules[5].scenario_hint = `See ${['', 'home'].join('/')}/jane/notes.`),
    ],
  ]) {
    const data = changed(edit);
    const problems = checks.rulesSensitiveProblems(data);
    assert.equal(problems.length, 1, where);
    assert.ok(problems[0].startsWith(`${where}: `), problems[0]);
    assert.ok(!problems[0].includes(DIGITS), 'the value is not printed');
    assert.ok(!problems[0].includes(KEY_ID), 'the key is not printed');
  }
});

test('rulesSensitiveProblems accepts a file that is not shaped like rules, and the documentation account ids', () => {
  for (const data of [
    null,
    undefined,
    'text',
    7,
    {},
    { rules: 'x' },
    { rules: [null, 3, {}] },
  ])
    assert.deepEqual(checks.rulesSensitiveProblems(data), []);
  assert.deepEqual(
    checks.rulesSensitiveProblems(
      changed(
        (data) => (data.rules[0].why = 'Account 123456789012 is an example.'),
      ),
    ),
    [],
  );
});

test('checkRulesData stops a file with sensitive text anywhere in it, before any vote could run', () => {
  const result = check(
    changed(
      (data) => (data.rules[1].why = `Reach account ${PARTS.join('-')} first.`),
    ),
  );
  assert.equal(result.ok, false);
  assert.match(
    result.errors.join('\n'),
    /sensitive text: zephyr-ledger-r02\.why: 1 12-digit number\(s\).*; remove it/,
  );
  // The reply path reports it too, and the message does not carry the number.
  const reply = checks.checkReply({
    skill: SKILL,
    text: JSON.stringify({
      request_context: 'A team lead wants help.',
      rules: fixture
        .rulesFile()
        .rules.map((rule, index) =>
          index === 1 ? { ...rule, why: `Account ${DIGITS} matters.` } : rule,
        ),
    }),
    skillMd: SKILL_MD,
  });
  assert.equal(reply.ok, false);
  assert.match(
    reply.errors.join('\n'),
    /sensitive text: zephyr-ledger-r02\.why/,
  );
  assert.ok(!reply.errors.join('\n').includes(DIGITS));
});
