// SPDX-License-Identifier: Apache-2.0
// An invented skill, its rules, their votes and eight tasks, for the tests of the baseline writer (the leak gates, the
// rule and task checks, the emitter). Everything here is made up: the skill teaches nothing about real work.
//
// `tasksData()` returns tasks as data and `render(tasks)` writes them in the reply format the task parser reads, so a
// test changes one field and renders the result. The good reply passes every check of rules-task-checks.js.
'use strict';

const crypto = require('crypto');

const SKILL = 'zephyr-ledger';
const SKILL_MD = [
  '---',
  `name: ${SKILL}`,
  'description: Keeps a running record of team decisions',
  '---',
  '# Zephyr Ledger',
  '',
  '## Intake',
  'Always record the decision owner in the first line of the entry.',
  '',
  '## Owners',
  'Name one accountable person for every open action before the entry is filed.',
  '',
  '## Dates',
  'Close every entry with a dated follow-up question for the quarter.',
  '',
  '## Review',
  'Mark any claim that nobody has verified as unconfirmed instead of stating it as fact.',
  'File only complete entries.',
  '',
  '## Output Format',
  'Prefer short paragraphs over nested bullet lists in the entry body.',
  '',
  '## Escalation',
  'Send disputed choices to the steering group within one working week.',
  'List every alternative.',
  '',
].join('\n');
const SKILL_MD_SHA256 = crypto
  .createHash('sha256')
  .update(SKILL_MD)
  .digest('hex');

const ruleId = (number) => `${SKILL}-r${String(number).padStart(2, '0')}`;

/** The eight rules: four value rules, two guards, one format rule, and one that the vote dropped. */
const RULES = [
  {
    number: 1,
    class: 'useful',
    kept: true,
    outcome: 'The answer says who owns each choice.',
    hint: 'A manager asks how to write down a staffing choice so nobody argues about it later.',
    quote: 'Always record the decision owner in the first line of the entry.',
  },
  {
    number: 2,
    class: 'useful',
    kept: true,
    outcome: 'Every open action has one named accountable person.',
    hint: 'A lead lists follow-up actions after a planning meeting.',
    quote:
      'Name one accountable person for every open action before the entry is filed.',
  },
  {
    number: 3,
    class: 'useful',
    kept: true,
    outcome: 'Claims nobody checked are marked as unconfirmed.',
    hint: 'A team repeats a vendor claim they never tested.',
    quote:
      'Mark any claim that nobody has verified as unconfirmed instead of stating it as fact.',
  },
  {
    number: 4,
    class: 'useful',
    kept: true,
    outcome: 'Disputed choices are sent to a named group with a time limit.',
    hint: 'Two teams disagree about a tooling choice.',
    quote:
      'Send disputed choices to the steering group within one working week.',
  },
  {
    number: 5,
    class: 'generic',
    kept: true,
    outcome: 'The answer ends with a question to revisit on a set date.',
    hint: 'A lead asks how to make sure a vendor choice gets rechecked.',
    quote: 'Close every entry with a dated follow-up question for the quarter.',
  },
  {
    number: 6,
    class: 'generic',
    kept: true,
    outcome: 'The answer is complete enough to file without further edits.',
    hint: 'Any request for a written record.',
    quote: 'File only complete entries.',
  },
  {
    number: 7,
    class: 'style',
    kept: true,
    outcome: 'The answer uses short paragraphs instead of nested lists.',
    hint: 'A team asks for a template for recording a tooling choice.',
    quote:
      'Prefer short paragraphs over nested bullet lists in the entry body.',
  },
  {
    number: 8,
    class: 'useful',
    kept: false,
    outcome: 'The answer lists every alternative that was ever considered.',
    hint: 'A team asks for the full history of a choice.',
    quote: 'List every alternative.',
  },
];

/** The rules file as the extract step writes it: four keys, six keys per rule. */
const rulesFile = () => ({
  skill: SKILL,
  skill_md_sha256: SKILL_MD_SHA256,
  request_context:
    'A team lead wants help keeping track of choices the group made this quarter.',
  rules: RULES.map((rule) => ({
    id: ruleId(rule.number),
    source_quote: rule.quote,
    class: rule.class,
    outcome: rule.outcome,
    why: 'Why the rule matters.',
    scenario_hint: rule.hint,
  })),
});

/** The skill's entry of the vote file: every rule with its class and whether it was kept. */
const votesEntry = ({ pendingNumber = null } = {}) => ({
  skill_md_sha256: SKILL_MD_SHA256,
  rules: RULES.map((rule) => ({
    id: ruleId(rule.number),
    class: rule.class,
    kept: pendingNumber === rule.number ? null : rule.kept,
  })),
});

/** Eight requests that share no five words with a rule and no six with the skill text. */
const PROMPTS = [
  'Our harbour logistics group chose a new freight broker this week after a long argument. I need a short entry for the shared notebook that a newcomer could read next spring and understand. Dana pushed hardest for the broker. Tom wanted to stay with the old firm. Nobody wrote down who made the final call.',
  'After the planning workshop we left with five loose follow-ups: the dock survey, the insurance quote, the new badge system, the van lease and the supplier call. Sam said he would look at the survey and the quote. Nobody mentioned the other three. Please write up the notes so the group can see where things stand.',
  'Procurement told us the new scanner firm reads every barcode correctly, according to their sales sheet. We have not tried it on our own crates yet. Priya wants the choice recorded today so purchasing can move. Write the entry she should file, keeping in mind that colleagues will lean on it for months.',
  'Warehouse staff and the night shift disagree on moving the packing area closer to the loading doors. The night shift fears more noise, the day shift wants shorter walks. A manager asked for a record of what we decided and what happens now that the two sides still disagree about it.',
  'We switched our shipment alerts from email to text messages last month. The change was made by Lena after talking to two drivers, and a third driver is still not sure. Summarise the choice so the next supervisor sees why it happened and what remains open for the drivers.',
  'The depot manager picked a cheaper pallet supplier. Quality seemed fine on the sample load, though only one pallet was inspected, and the supplier says it will hold its price all year. Draft the entry about this choice for the notebook, written for people who were not in the room.',
  'Finance asked us to explain why the van lease was renewed for another term. Omar signed off on it after a short call with the leasing firm. The firm promised faster repairs, but we have no record of past response times. Write the explanation for the file so finance can follow it.',
  'Three people from the yard crew spent Friday choosing between two shelving layouts. They settled on the narrower one because of forklift turning room. Karim measured the aisles, and the safety officer has not yet seen the drawings. Create the record for the notebook so others can pick it up.',
];
const SITUATIONS = [
  'broker',
  'follow-ups',
  'scanner',
  'packing area',
  'text alerts',
  'pallet supplier',
  'van lease',
  'shelving layout',
];
const SECTIONS = [
  'Intake',
  'Owners',
  'Dates',
  'Review',
  'Output Format',
  'Escalation',
  'Intake',
  'Owners',
];

/**
 * The eight tasks as data: each has three value items, a guard item and a fifth item that is a format item on
 * even positions and a guard item on odd ones. Each value rule shows up in six of the eight tasks.
 */
function tasksData() {
  return PROMPTS.map((prompt, index) => {
    const valueNumbers = [0, 1, 2].map((offset) => 1 + ((index + offset) % 4));
    const rubric = valueNumbers.map((number, position) => ({
      bucket: 'value',
      rule_id: ruleId(number),
      text: `Item ${index + 1}.${position + 1}: the reply handles the ${SITUATIONS[index]} situation in a way that shows rule ${number} at work.`,
    }));
    rubric.push({
      bucket: 'guard',
      rule_id: ruleId(5),
      text: `Item ${index + 1}.4: the reply ends with a question tied to a date for looking at this choice again.`,
    });
    rubric.push(
      index % 2 === 0
        ? {
            bucket: 'format',
            rule_id: ruleId(7),
            text: `Item ${index + 1}.5: the reply is written as short paragraphs and not as nested lists.`,
          }
        : {
            bucket: 'guard',
            rule_id: ruleId(6),
            text: `Item ${index + 1}.5: the reply could be filed as it stands without more editing.`,
          },
    );
    return {
      id: `${SKILL}-rules-${index + 1}`,
      title: `Situation ${index + 1}`,
      target_section: SECTIONS[index],
      prompt,
      rubric,
      why: `Why task ${index + 1} matters.`,
      cues: Object.fromEntries(
        valueNumbers.map((number) => [
          `r${String(number).padStart(2, '0')}`,
          `Cue for rule ${number} in task ${index + 1}.`,
        ]),
      ),
    };
  });
}

/** Writes tasks in the reply format. `wrap` puts an outer fence line around the reply; `chatter` goes before it. */
function render(tasks, { wrap = null, chatter = '' } = {}) {
  const lines = [];
  for (const task of tasks) {
    lines.push(
      '%%% TASK',
      `id: ${task.id}`,
      `title: ${task.title}`,
      `target_section: ${task.target_section}`,
      '%%% PROMPT',
      task.prompt,
      '%%% RUBRIC',
      ...task.rubric.map(
        (item) => `${item.bucket} | ${item.rule_id} | ${item.text}`,
      ),
      '%%% WHY',
      task.why,
      '%%% CUES',
      ...Object.entries(task.cues).map(([key, text]) => `${key}: ${text}`),
    );
  }
  const body = `${lines.join('\n')}\n`;
  return wrap ? `${wrap}\n${body}${wrap}\n` : `${chatter}${body}`;
}

module.exports = {
  PROMPTS,
  RULES,
  SKILL,
  SKILL_MD,
  SKILL_MD_SHA256,
  render,
  ruleId,
  rulesFile,
  tasksData,
  votesEntry,
};
