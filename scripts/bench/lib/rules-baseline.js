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
 * fields the formats define and reports what it dropped. It never trusts that the result is readable: before it
 * returns, every file is checked by the readers' own validators (formats.js) and scanned for text the baseline
 * manifest refuses, and any problem throws EmitError. Nothing is returned for a skill that has a problem.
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
  validateBuckets,
  validateRules,
  validateTasks,
} = require('./formats');
const { sha256 } = require('./provenance');
const { RULE_KEYS } = require('./rules-extract-checks');
const { bucketTable, scenarioOf } = require('./rules-task-checks');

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

/** The rules file as the reader's format has it, and the fields that were left out of it. */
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
  return {
    file: { format_version: FORMAT_VERSION, ...picked, rules: kept },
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
 * Builds the files of one skill's baseline.
 *
 * `input`:
 *   skill     the skill's folder name
 *   skillMd   the text of its SKILL.md, a string: the quotes are checked against it and its hash must be the rules'
 *   rules     the rules file as the extract step wrote it
 *   votes     the skill's entry of the vote file: { rules: [{ id, class, kept }] }
 *   batches   [{ batch, tasks, model, skillsVersion, generatedAt? }]; `tasks` are parsed tasks (rules-task-checks.js
 *             parseReply or checkReply), `model` is the model that wrote them, `skillsVersion` names the skills
 *             checkout, `generatedAt` is a Date or an ISO UTC string and defaults to the clock
 * `options.now`: the clock, for tests.
 *
 * Returns { skill, rulesSha256, files: [{ name, text }], dropped }. `name` is relative to the skill's folder:
 * rules.json first, then each batch's tasks file and sidecar in batch order. Throws EmitError.
 */
function emitBaseline(
  { skill, skillMd, rules, votes, batches },
  { now = () => new Date() } = {},
) {
  const problems = [];
  const fail = () => {
    throw new EmitError(skill, problems.map(printable));
  };
  if (!Array.isArray(batches) || !batches.length)
    problems.push('no batch of tasks was given');
  const batchNames = (batches || []).map((entry) => entry.batch);
  for (const name of new Set(
    batchNames.filter((name, index) => batchNames.indexOf(name) !== index),
  ))
    problems.push(`batch "${name}" is given twice`);
  if (rules && rules.skill_md_sha256 !== sha256(skillMd))
    problems.push(
      'rules.json was made from another SKILL.md than the one given, so its quotes cannot be checked',
    );
  const { file: rulesFile, dropped } = rulesFileOf(rules || {});
  problems.push(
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

  // The hash is of the bytes that will be on disk, so it is taken from the final text, not from the object.
  const rulesText = renderJson(rulesFile);
  const rulesSha256 = sha256(Buffer.from(rulesText, 'utf8'));
  const files = [{ name: 'rules.json', text: rulesText }];

  for (const entry of batches) {
    const { batch, tasks, model, skillsVersion } = entry;
    const generatedAt = timestampOf(entry.generatedAt || now());
    const scenarios = tasks.map(scenarioOf);
    const tasksFile = {
      format_version: FORMAT_VERSION,
      skill,
      batch,
      generated_at: generatedAt,
      model,
      skills_version: skillsVersion,
      rules_sha256: rulesSha256,
      scenarios,
    };
    const bucketsFile = bucketsFileOf({ skill, batch, table, tasks });
    problems.push(
      ...validateTasks(tasksFile, {
        skill,
        batch,
        rules: rulesFile,
      }).errors.map((message) => `tasks-${batch}.json: ${message}`),
      ...validateBuckets(bucketsFile, {
        rules: rulesFile,
        tasks: tasksFile,
      }).errors.map((message) => `tasks-${batch}.buckets.json: ${message}`),
    );
    files.push(
      { name: `tasks-${batch}.json`, text: renderJson(tasksFile) },
      { name: `tasks-${batch}.buckets.json`, text: renderJson(bucketsFile) },
    );
  }
  if (problems.length) fail();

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
