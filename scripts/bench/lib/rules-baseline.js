// SPDX-License-Identifier: Apache-2.0
/**
 * The baseline emitter: turns a skill's extracted rules, their vote and the tasks written for them into the three
 * kinds of file the bench reads, as text, without writing anything.
 *
 *   rules.json                    the rules, with the SHA-256 of the SKILL.md they were written from
 *   tasks-<batch>.json            the tasks of one batch, with the SHA-256 of the rules.json bytes
 *   tasks-<batch>.buckets.json    for each checklist item, its bucket and the rule it checks
 *
 * The writer's own files carry more than the bench reads (a rule's vote, a task's cue lines). The emitter keeps the
 * fields the formats define and reports what it dropped. It trusts nothing it is handed: it runs the checks that
 * decide whether a model's rules and tasks are acceptable (checkRulesData for the rules, checkTasks for each batch of
 * tasks), so nothing those checks reject is emitted whichever way the caller got it. Before it returns, every file is
 * also checked by the readers' own validators (formats.js) and scanned for text the baseline manifest refuses. Any
 * problem, including input of the wrong shape, throws EmitError. Nothing is returned for a skill that has a problem.
 *
 * Three rules keep the files consistent with what the readers compute:
 *   - `rules_sha256` of every task file is the SHA-256 of the exact bytes of the rules.json text this call returns,
 *     taken after serializing. A hash of the object, or of text that is later changed, would mark every batch stale.
 *   - A rule the vote dropped keeps the bucket of its class in the sidecar, with `kept: false`. The sidecar holds
 *     every rule of the rules file, and a dropped rule has no checklist item.
 *   - A rules file made from another SKILL.md than the one given is refused: its quotes cannot be checked, and the
 *     reader would call the baseline stale at once.
 */
'use strict';

const { printable, scanFile } = require('./baseline-manifest');
const {
  BUCKET_OF_CLASS,
  SKILL_NAME,
  validateBuckets,
  validateRules,
  validateTasks,
} = require('./formats');
const { sha256 } = require('./provenance');
const { RULE_KEYS, checkRulesData } = require('./rules-extract-checks');
const {
  MIN_DISTINCT_SECTIONS,
  bucketTable,
  checkTasks,
  scenarioOf,
  sectionPolicy,
} = require('./rules-task-checks');
const { MAX_REPLY_CHARS } = require('./writer-gates');

const FORMAT_VERSION = 1;
const RULES_FILE_KEYS = Object.freeze([
  'skill',
  'skill_md_sha256',
  'request_context',
  'rules',
]);

/** The emitted baseline would not be valid. `problems` lists every reason, one line each. */
class EmitError extends Error {
  constructor(skill, problems) {
    super(
      `${skill}: the baseline cannot be written:\n  ${problems.join('\n  ')}`,
    );
    this.name = 'EmitError';
    this.skill = skill;
    this.problems = problems;
  }
}

/** The file text: two-space JSON and a final newline, the form every baseline file has. */
const renderJson = (value) => `${JSON.stringify(value, null, 2)}\n`;

/** The named keys of `source`, in `keys` order, and the keys of `source` that were left out. */
function pickKeys(source, keys) {
  const picked = {};
  for (const key of keys)
    if (Object.hasOwn(source, key)) picked[key] = source[key];
  const dropped = Object.keys(source).filter((key) => !keys.includes(key));
  return { picked, dropped };
}

/** A timestamp in the form the task file accepts: a Date or a string that already is one. */
const timestampOf = (value) =>
  value instanceof Date ? value.toISOString() : value;

const isObject = (value) =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * Why `policy` is not a section policy the task checks may use, one line each. A policy lowers or replaces what a set
 * must target, so it is held to what sectionPolicy would have produced: a skill's own headings keep the default
 * minimum, and a skill with its own list names only bullet labels of SKILL.md.
 */
function policyProblems(policy, skill, skillMd) {
  if (policy === null || policy === undefined) return [];
  if (
    !isObject(policy) ||
    !Array.isArray(policy.sections) ||
    typeof policy.override !== 'boolean'
  )
    return [
      'policy is not a section policy ({ sections, min, override }, as sectionPolicy returns)',
    ];
  if (policy.override) {
    try {
      sectionPolicy(skill, skillMd, {
        targetSections: Object.fromEntries([
          [skill, { sections: policy.sections, min_distinct: policy.min }],
        ]),
      });
      return [];
    } catch (error) {
      return [`policy: ${error.message}`];
    }
  }
  const problems = [];
  const { sections, min } = policy;
  if (
    !sections.length ||
    sections.some((name) => typeof name !== 'string' || !name.trim()) ||
    new Set(sections).size !== sections.length
  )
    problems.push(
      'policy.sections must be a list of distinct, non-empty names',
    );
  if (!Number.isInteger(min) || min < MIN_DISTINCT_SECTIONS)
    problems.push(
      `policy.min must be a whole number of at least ${MIN_DISTINCT_SECTIONS} unless the policy lists its own sections (override)`,
    );
  return problems;
}

/** The characters of text in one parsed task: the fields the checks read. */
const taskChars = (task) =>
  [
    task.title,
    task.prompt,
    task.why,
    task.target_section,
    ...task.rubric.map((item) => item.text),
  ]
    .filter((value) => typeof value === 'string')
    .reduce((sum, value) => sum + value.length, 0);

/**
 * Why `input` cannot be read at all, one line each. This runs first so that input of the wrong shape (a null rule, a
 * batch that is not an object, an invalid date) is an EmitError and never a TypeError out of a check.
 */
function shapeProblems({ skill, skillMd, rules, votes, batches, policy }) {
  const problems = [];
  if (typeof skill !== 'string' || !SKILL_NAME.test(skill))
    problems.push('skill is not a valid skill folder name');
  if (typeof skillMd !== 'string') problems.push('skillMd is not a string');
  if (!isObject(rules)) problems.push('rules is not an object');
  else if (
    Array.isArray(rules.rules) &&
    !rules.rules.every((rule) => isObject(rule))
  )
    problems.push('a rule of rules.json is not an object');
  if (!isObject(votes) || !Array.isArray(votes.rules))
    problems.push('votes is not an entry with a rules list');
  if (
    typeof skill === 'string' &&
    SKILL_NAME.test(skill) &&
    typeof skillMd === 'string'
  )
    problems.push(...policyProblems(policy, skill, skillMd));
  if (!Array.isArray(batches) || !batches.length) {
    problems.push('no batch of tasks was given');
    return problems;
  }
  batches.forEach((entry, index) => {
    const where = `batch ${index + 1}`;
    if (!isObject(entry)) return problems.push(`${where} is not an object`);
    if (typeof entry.batch !== 'string')
      problems.push(`${where}: batch is not a string`);
    if (
      !Array.isArray(entry.tasks) ||
      !entry.tasks.every(
        (task) =>
          isObject(task) &&
          Array.isArray(task.rubric) &&
          task.rubric.every((item) => isObject(item)) &&
          (task.cues === undefined || isObject(task.cues)),
      )
    )
      problems.push(
        `${where}: tasks must be a list of parsed tasks (objects with a rubric list of objects)`,
      );
    else if (
      entry.tasks.reduce((sum, task) => sum + taskChars(task), 0) >
      MAX_REPLY_CHARS
    )
      problems.push(
        `${where}: the tasks hold more than ${MAX_REPLY_CHARS} characters of text, the most that is read`,
      );
    if (
      entry.generatedAt instanceof Date &&
      Number.isNaN(entry.generatedAt.getTime())
    )
      problems.push(`${where}: generatedAt is an invalid date`);
  });
  return problems;
}

/**
 * The rules file as the reader's format has it, the same without its `format_version` (the form the extract step
 * writes and checkRulesData reads), and the fields that were left out.
 */
function rulesFileOf(rules) {
  const dropped = [];
  const { picked, dropped: droppedTop } = pickKeys(rules, RULES_FILE_KEYS);
  if (droppedTop.length)
    dropped.push({ where: 'rules.json', fields: droppedTop });
  const kept = Array.isArray(picked.rules)
    ? picked.rules.map((rule, index) => {
        const { picked: pickedRule, dropped: droppedRule } = pickKeys(
          rule,
          RULE_KEYS,
        );
        if (droppedRule.length)
          dropped.push({
            where: `rules.json rules[${index}]`,
            fields: droppedRule,
          });
        return pickedRule;
      })
    : picked.rules;
  const data = { ...picked, rules: kept };
  return {
    file: { format_version: FORMAT_VERSION, ...data },
    data,
    dropped,
  };
}

/**
 * The sidecar of one batch: every rule with its class, whether the vote kept it and the bucket of its class, and for
 * each task the bucket and rule of each checklist item, numbered from 1 as the judge prompt shows them.
 */
function bucketsFileOf({ skill, batch, table, tasks }) {
  const rules = {};
  for (const [id, rule] of table)
    rules[id] = {
      class: rule.class,
      kept: rule.kept,
      bucket: BUCKET_OF_CLASS[rule.class],
    };
  const scenarios = {};
  for (const task of tasks) {
    scenarios[task.id] = {};
    task.rubric.forEach((item, index) => {
      scenarios[task.id][String(index + 1)] = {
        bucket: item.bucket,
        rule_id: item.rule_id,
      };
    });
  }
  return { format_version: FORMAT_VERSION, skill, batch, rules, scenarios };
}

/**
 * One batch's tasks file and buckets sidecar, as [{ name, text }], from its checked `tasks`; what the reader's
 * validators say about them is appended to `problems`.
 */
function batchFiles({ entry, tasks, skill, rulesFile, rulesSha256, table, now, problems }) {
  const { batch, model, skillsVersion } = entry;
  const tasksFile = {
    format_version: FORMAT_VERSION,
    skill,
    batch,
    generated_at: timestampOf(entry.generatedAt || now()),
    model,
    skills_version: skillsVersion,
    rules_sha256: rulesSha256,
    scenarios: tasks.map(scenarioOf),
  };
  const bucketsFile = bucketsFileOf({ skill, batch, table, tasks });
  problems.push(
    ...validateTasks(tasksFile, { skill, batch, rules: rulesFile }).errors.map((message) => `tasks-${batch}.json: ${message}`),
    ...validateBuckets(bucketsFile, { rules: rulesFile, tasks: tasksFile }).errors.map((message) => `tasks-${batch}.buckets.json: ${message}`),
  );
  return [
    { name: `tasks-${batch}.json`, text: renderJson(tasksFile) },
    { name: `tasks-${batch}.buckets.json`, text: renderJson(bucketsFile) },
  ];
}

/**
 * Builds the files of one skill's baseline.
 *
 * `input`:
 *   skill     the skill's folder name
 *   skillMd   the text of its SKILL.md, a string: the quotes are checked against it and its hash must be the rules'
 *   rules     the rules file as the extract step wrote it
 *   votes     the skill's entry of the vote file: { skill_md_sha256, rules: [{ id, class, kept }] }. The hash must be
 *             the rules' (rules-task-checks.js bucketTable)
 *   batches   [{ batch, tasks, model, skillsVersion, generatedAt? }]; `tasks` are parsed tasks (the `tasks` of a
 *             checkReply result, or the output of parseReply), `model` is the model that wrote them, `skillsVersion`
 *             names the skills checkout, `generatedAt` is a Date or an ISO UTC string and defaults to the clock
 *   policy    optional: the section policy the tasks were checked with (rules-task-checks.js sectionPolicy), for a
 *             skill that lists its own sections. The default is the headings of SKILL.md.
 * `options.now`: the clock, for tests.
 *
 * Returns { skill, rulesSha256, files: [{ name, text }], dropped }. `name` is relative to the skill's folder:
 * rules.json first, then each batch's tasks file and sidecar in batch order. Throws EmitError.
 */
function emitBaseline(input, { now = () => new Date() } = {}) {
  const { skill, skillMd, rules, votes, batches, policy = null } = input || {};
  const problems = [];
  const fail = () => {
    throw new EmitError(
      typeof skill === 'string' ? skill.slice(0, 60) : 'baseline',
      problems.map(printable),
    );
  };
  problems.push(...shapeProblems(input || {}));
  if (problems.length) fail();
  const batchNames = batches.map((entry) => entry.batch);
  for (const name of new Set(
    batchNames.filter((name, index) => batchNames.indexOf(name) !== index),
  ))
    problems.push(`batch "${name}" is given twice`);
  if (rules.skill_md_sha256 !== sha256(skillMd))
    problems.push(
      'rules.json was made from another SKILL.md than the one given, so its quotes cannot be checked',
    );
  const { file: rulesFile, data: rulesData, dropped } = rulesFileOf(rules);
  // The extract step's own checks, on the file the reader will see: shape, quotes, leak gates, sensitive text.
  problems.push(
    ...checkRulesData({ skill, data: rulesData, skillMd }).errors.map(
      (message) => `rules.json: ${message}`,
    ),
    ...validateRules(rulesFile, { skill, skillMd }).errors.map(
      (message) => `rules.json: ${message}`,
    ),
  );
  if (problems.length) fail();

  let table;
  try {
    table = bucketTable({ skill, rules: rulesFile, votes });
  } catch (error) {
    problems.push(error.message);
    fail();
  }

  // The task checks run on every batch before anything is built, and their tasks (target sections resolved to the
  // exact heading) are the ones emitted.
  const checkedBatches = batches.map((entry) => {
    const checked = checkTasks({
      skill,
      batch: entry.batch,
      tasks: entry.tasks.map((task) => ({
        ...task,
        cues: task.cues || Object.create(null),
      })),
      rules: rulesFile,
      votes,
      skillMd,
      policy,
    });
    for (const message of checked.errors)
      problems.push(`tasks-${entry.batch}.json: ${message}`);
    return { entry, tasks: checked.tasks };
  });
  if (problems.length) fail();

  // The hash is of the bytes that will be on disk, so it is taken from the final text, not from the object.
  const rulesText = renderJson(rulesFile);
  const rulesSha256 = sha256(Buffer.from(rulesText, 'utf8'));
  const files = [{ name: 'rules.json', text: rulesText }];

  for (const { entry, tasks } of checkedBatches)
    files.push(...batchFiles({ entry, tasks, skill, rulesFile, rulesSha256, table, now, problems }));

  // The manifest check at commit time refuses credential-shaped text, home paths and stray 12-digit numbers; finding
  // them here costs a repair call, finding them later costs a person.
  for (const { name, text } of files) problems.push(...scanFile(name, text));
  if (problems.length) fail();
  return { skill, rulesSha256, files, dropped };
}

module.exports = {
  EmitError,
  emitBaseline,
  renderJson,
};
