// SPDX-License-Identifier: Apache-2.0
/**
 * The checks on a set of tasks a model writes for one skill, and the parser for the reply it writes them in. Pure: no
 * model call, no network and no file read; callers pass in the rules, the votes and the SKILL.md text.
 *
 * A task is a realistic request whose situation makes at least two kept rules matter without naming them, plus a
 * checklist of 5 to 8 items, each tied to one rule. The checks decide whether a set may be written to the baseline:
 *
 *   structure   8 tasks with the expected ids; every item names a known, kept rule with the bucket the vote gave it;
 *               at least one guard item and at most one format item per task; value items are the majority and
 *               cover 2 or more distinct rules; every value rule is checked in 2 or more tasks
 *   leaks       the gates of writer-gates.js over every title, request and item, plus a five-word overlap between a
 *               request and any rule's outcome or quote
 *   sections    every task targets a section of the skill, and the set spreads over enough of them (sectionPolicy)
 *   sensitive   no credential-shaped text, home path or 12-digit number that is not a documentation account id: the
 *               baseline manifest refuses such text, so the writer refuses it first
 *   reader      the set, written as a task file, passes the baseline reader's own checks (formats.validateTasks)
 *
 * The reply format. A line "%%% TASK" starts a task: "key: value" lines (id, title, target_section), then blocks:
 *   %%% PROMPT   the request, verbatim
 *   %%% RUBRIC   one item per line: "<bucket> | <rule id> | <outcome>"; the bucket is value, format or guard
 *   %%% WHY      why the skill matters for this request (one paragraph)
 *   %%% CUES     optional, one line per rule: "r04: how the request creates the situation"
 * A rule id may be written in full (zephyr-ledger-r04) or short (r04). Other keys and blocks are ignored. A key, a
 * block or a cue written twice in one task is an error, because reading it would keep the last and drop the other
 * without a word.
 */
'use strict';

const { AWS_EXAMPLE_ACCOUNTS, printable } = require('./baseline-manifest');
const {
  BUCKET_OF_CLASS,
  LIMITS,
  validateTasks: validateTasksFile,
} = require('./formats');
const { LAYOUT_WORDS } = require('./rules-extract-checks');
const { resolveSection, sectionsOf } = require('./tasks');
const { sha256 } = require('./provenance');
const gates = require('./writer-gates');

const TASKS_PER_SKILL = 8;
/** The most a request may run in words. The reader sets only a least; a request longer than this is a pasted document. */
const PROMPT_WORDS_MAX = 450;
/** The fewest distinct sections a set targets, for a skill that sets no list of its own. */
const MIN_DISTINCT_SECTIONS = 5;
/** A rule is checked in this many tasks at least, so one odd request cannot carry a rule's result. */
const MIN_TASKS_PER_VALUE_RULE = 2;
/** Words of a request that may match a rule's outcome or quote in a row before it counts as copied. */
const RULE_WORDING_RUN = 5;
/** Gates whose flags are informational; every other flag is a hard flag and rejects the set. */
const SOFT_GATE = /^(bundledItem|layout-word)/;
/** An account id the manifest accepts, named in the message that asks for a number to be removed. */
const EXAMPLE_ACCOUNT_ID = AWS_EXAMPLE_ACCOUNTS[0];

const wordCount = (text) =>
  String(text).trim().split(/\s+/).filter(Boolean).length;
const isHard = (flag) => !SOFT_GATE.test(flag.gate);

/**
 * The rules, the vote or the reply cannot be read as they are. checkReply reports it as an error of the set; any
 * other exception is a defect in the code and propagates, so a bug is never sent back to the model as a repair.
 */
class CheckInputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CheckInputError';
  }
}

// ---- buckets -------------------------------------------------------------------------------------

/** The bucket of a rule from its class and the vote: useful = value, generic = guard, style = format, voted out = out. */
const bucketOf = (ruleClass, kept) =>
  kept ? BUCKET_OF_CLASS[ruleClass] : 'out';

/**
 * rule id -> { class, kept, bucket, outcome, source_quote, scenario_hint }, from the rules file and the skill's entry
 * of the vote file (`votes`: { skill_md_sha256, rules: [{ id, class, kept }] }). Rule ids are positional
 * (skill-r01, skill-r02), so a re-extracted list reuses them: the vote is bound to its rules by the hash of the
 * SKILL.md both were made from, and by every id and class matching. Throws when the vote has no hash, a different
 * hash, a rule the rules file lacks, a rule of another class, or a rule without a finished vote (`kept` is not true or
 * false): the list is not settled yet.
 */
function bucketTable({ skill, rules, votes }) {
  if (!votes || !Array.isArray(votes.rules))
    throw new CheckInputError(
      `${skill}: the vote file has no entry for this skill`,
    );
  if (typeof votes.skill_md_sha256 !== 'string' || !votes.skill_md_sha256)
    throw new CheckInputError(
      `${skill}: the vote does not say which SKILL.md it was made from (skill_md_sha256 is missing)`,
    );
  if (votes.skill_md_sha256 !== rules.skill_md_sha256)
    throw new CheckInputError(
      `${skill}: the vote was made from a different SKILL.md than the rules file`,
    );
  if (votes.rules.some((vote) => !vote || typeof vote !== 'object'))
    throw new CheckInputError(
      `${skill}: a rule of the vote file is not an object`,
    );
  const voteOf = new Map(votes.rules.map((vote) => [vote.id, vote]));
  if (voteOf.size !== votes.rules.length)
    throw new CheckInputError(`${skill}: the vote file lists a rule twice`);
  const table = new Map();
  for (const rule of rules.rules) {
    if (table.has(rule.id))
      throw new CheckInputError(`${rule.id}: the rules file lists it twice`);
    const vote = voteOf.get(rule.id);
    if (!vote) throw new CheckInputError(`${rule.id}: not in the vote file`);
    if (typeof vote.kept !== 'boolean')
      throw new CheckInputError(
        `${rule.id}: no finished vote (kept is ${JSON.stringify(vote.kept)}); finish the vote first`,
      );
    if (vote.class !== rule.class)
      throw new CheckInputError(
        `${rule.id}: class is ${rule.class} in the rules file and ${vote.class === undefined ? 'missing' : vote.class} in the vote file`,
      );
    table.set(rule.id, {
      class: rule.class,
      kept: vote.kept,
      bucket: bucketOf(rule.class, vote.kept),
      outcome: rule.outcome,
      source_quote: rule.source_quote,
      scenario_hint: rule.scenario_hint,
    });
  }
  const unknown = votes.rules
    .filter((vote) => !table.has(vote.id))
    .map((vote) => vote.id);
  if (unknown.length)
    throw new CheckInputError(
      `${skill}: the vote file lists rule(s) the rules file does not have: ${unknown.join(', ')}`,
    );
  return table;
}

// ---- parsing -------------------------------------------------------------------------------------

/**
 * The reply as the parser wants it: nothing before the first "%%% " marker, and no fence around the whole reply (a
 * model often wraps its answer). The closing fence is removed only when an opening fence came right before the first
 * marker, so a fence at the end of a pasted block inside a request is left alone.
 */
function normalizeReply(text) {
  if (String(text || '').length > gates.MAX_REPLY_CHARS)
    throw new CheckInputError(
      `the reply has ${String(text).length} characters, the most that is read is ${gates.MAX_REPLY_CHARS}`,
    );
  let reply = String(text || '').replace(/\r\n/g, '\n');
  const firstMarker = reply.search(/^%%% /m);
  let wasFenced = false;
  if (firstMarker > 0) {
    wasFenced = /(?:^|\n)(?:`{3,}|~{3,})[A-Za-z]*[ \t]*\n\s*$/.test(
      reply.slice(0, firstMarker),
    );
    reply = reply.slice(firstMarker);
  }
  reply = reply.trimEnd();
  if (wasFenced) reply = reply.replace(/\n(?:`{3,}|~{3,})[ \t]*$/, '');
  return `${reply.trimEnd()}\n`;
}

/**
 * One task's text split into its "key: value" head and its "%%% NAME" blocks, and the names of the blocks that were
 * written more than once (the later text is kept, so the caller must report them).
 */
function splitBlocks(taskText) {
  const parts = taskText.split(/^%%% ([A-Z]+)[ \t]*$/m);
  const blocks = Object.create(null);
  const repeated = [];
  for (let index = 1; index < parts.length; index += 2) {
    if (parts[index] in blocks) repeated.push(parts[index]);
    blocks[parts[index]] = parts[index + 1].replace(/^\n+/, '').trimEnd();
  }
  return { head: parts[0], blocks, repeated };
}

/**
 * Parses a reply. Returns { tasks }, each task { id, title, target_section, prompt, rubric: [{ bucket, rule_id, text
 * }], why, cues }. Throws on a line it cannot read, with the task named. `ids` (the rule ids of the skill) lets a
 * short id (r04) be written in full; an id that matches no rule is kept as written, and the checks report it.
 */
function parseReply(skill, text, { ids = [] } = {}) {
  const known = new Set(ids);
  const fullId = (token) => {
    const trimmed = String(token).trim();
    if (known.has(trimmed)) return trimmed;
    if (known.has(`${skill}-${trimmed}`)) return `${skill}-${trimmed}`;
    return trimmed;
  };
  const taskTexts = normalizeReply(text)
    .split(/^%%% TASK[ \t]*$/m)
    .slice(1);
  const tasks = taskTexts.map((taskText, index) => {
    const { head, blocks, repeated } = splitBlocks(taskText);
    const fields = Object.create(null);
    const repeatedKeys = [];
    for (const line of head.split('\n')) {
      const field = /^([a-z_]+):\s*(.*)$/.exec(line.trim());
      if (!field) continue;
      if (field[1] in fields) repeatedKeys.push(field[1]);
      fields[field[1]] = field[2].trim();
    }
    const label = fields.id || `task ${index + 1}`;
    if (repeated.length || repeatedKeys.length)
      throw new CheckInputError(
        `${label}: written twice: ${[...repeatedKeys.map((key) => `the key "${key}"`), ...repeated.map((name) => `the block "%%% ${name}"`)].join(', ')}; write each once`,
      );
    const rubric = (blocks.RUBRIC || '')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const item =
          /^(value|format|guard)\s*\|\s*([A-Za-z0-9._-]+)\s*\|\s*(.+)$/.exec(
            line,
          );
        if (!item)
          throw new CheckInputError(
            `${label}: bad rubric line: ${line.slice(0, 80)}`,
          );
        return {
          bucket: item[1],
          rule_id: fullId(item[2]),
          text: item[3].trim(),
        };
      });
    const cues = Object.create(null);
    for (const line of (blocks.CUES || '')
      .split('\n')
      .map((cueLine) => cueLine.trim())
      .filter(Boolean)) {
      const cue = /^([A-Za-z0-9._-]+):\s*(.+)$/.exec(line);
      if (!cue)
        throw new CheckInputError(
          `${label}: bad cue line: ${line.slice(0, 60)}`,
        );
      if (fullId(cue[1]) in cues)
        throw new CheckInputError(
          `${label}: the cue for ${fullId(cue[1])} is written twice`,
        );
      cues[fullId(cue[1])] = cue[2];
    }
    return {
      id: fields.id,
      title: fields.title,
      target_section: fields.target_section,
      prompt: blocks.PROMPT || '',
      rubric,
      why: blocks.WHY || '',
      cues,
    };
  });
  return { tasks };
}

// ---- structure -----------------------------------------------------------------------------------

/**
 * The structural checks of a parsed set. Returns { errors, warnings, coverage, gaps }; an error stops the set.
 * `coverage` maps each value rule to the set of task ids that check it.
 */
function validateSetStructure(skill, tasks, table) {
  const errors = [];
  const warnings = [];
  if (tasks.length !== TASKS_PER_SKILL)
    errors.push(`expected ${TASKS_PER_SKILL} tasks, found ${tasks.length}`);
  const valueRules = [...table]
    .filter(([, rule]) => rule.bucket === 'value')
    .map(([id]) => id);
  const coverage = new Map(valueRules.map((id) => [id, new Set()]));
  const seenIds = new Set();
  tasks.forEach((task, index) => {
    const expectedId = `${skill}-rules-${index + 1}`;
    if (task.id !== expectedId)
      errors.push(
        `${task.id || `task ${index + 1}`}: expected id ${expectedId}`,
      );
    if (seenIds.has(task.id)) errors.push(`${task.id}: duplicate id`);
    seenIds.add(task.id);
    for (const field of ['title', 'target_section', 'prompt', 'why'])
      if (!task[field]) errors.push(`${task.id}: missing ${field}`);
    const words = wordCount(task.prompt);
    if (task.prompt && words > PROMPT_WORDS_MAX)
      errors.push(
        `${task.id}: prompt has ${words} words, the most allowed is ${PROMPT_WORDS_MAX}`,
      );
    const itemCount = task.rubric.length;
    if (itemCount < LIMITS.minRubricItems || itemCount > LIMITS.maxRubricItems)
      errors.push(
        `${task.id}: rubric has ${itemCount} items, need ${LIMITS.minRubricItems} to ${LIMITS.maxRubricItems}`,
      );
    const counts = { value: 0, format: 0, guard: 0 };
    for (const item of task.rubric) {
      // The reader refuses a longer item, and the item gates skip it rather than read it.
      if (String(item.text).length > LIMITS.maxItemChars)
        errors.push(
          `${task.id}: a rubric item has ${String(item.text).length} characters, the most allowed is ${LIMITS.maxItemChars}`,
        );
      const rule = table.get(item.rule_id);
      if (!rule) {
        errors.push(`${task.id}: unknown rule ${item.rule_id}`);
        continue;
      }
      if (rule.bucket === 'out')
        errors.push(`${task.id}: item tests dropped rule ${item.rule_id}`);
      else if (rule.bucket !== item.bucket)
        errors.push(
          `${task.id}: ${item.rule_id} is ${rule.bucket}, item says ${item.bucket}`,
        );
      counts[item.bucket] += 1;
      if (rule.bucket === 'value') coverage.get(item.rule_id).add(task.id);
    }
    if (counts.guard < 1) errors.push(`${task.id}: no guard item`);
    if (counts.format > 1)
      errors.push(`${task.id}: ${counts.format} format items, at most 1`);
    if (counts.value * 2 <= itemCount)
      errors.push(
        `${task.id}: value items (${counts.value}) are not the majority of ${itemCount}`,
      );
    const distinctValueRules = new Set(
      task.rubric
        .filter((item) => item.bucket === 'value')
        .map((item) => item.rule_id),
    );
    if (distinctValueRules.size < 2)
      errors.push(
        `${task.id}: only ${distinctValueRules.size} distinct value rule(s)`,
      );
    const cuedRules = new Set(Object.keys(task.cues));
    for (const id of distinctValueRules)
      if (!cuedRules.has(id))
        warnings.push(`${task.id}: value rule ${id} has no cue line`);
    for (const id of cuedRules)
      if (!table.has(id) || table.get(id).bucket === 'out')
        errors.push(`${task.id}: cue for unusable rule ${id}`);
  });
  const gaps = [...coverage]
    .filter(([, taskIds]) => taskIds.size < MIN_TASKS_PER_VALUE_RULE)
    .map(
      ([id, taskIds]) =>
        `${id} (${taskIds.size} task${taskIds.size === 1 ? '' : 's'})`,
    );
  if (gaps.length) errors.push(`coverage gaps: ${gaps.join('; ')}`);
  return { errors, warnings, coverage, gaps };
}

// ---- sections ------------------------------------------------------------------------------------

const hasOwn = (object, key) =>
  Object.prototype.hasOwnProperty.call(object, key);
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The sections a skill's tasks may target and how many distinct ones a set must target: { sections, min, override }.
 *
 * Every skill gets the `##` and `###` headings of its SKILL.md (the headings the bench reader resolves a
 * `target_section` against), each name once, and a minimum of MIN_DISTINCT_SECTIONS. A heading repeated in SKILL.md
 * (a template inside the skill) is one section: a task that targets it targets the same name either way. The exception is a skill named in
 * `targetSections` (the `target_sections` setting): { sections: [names], min_distinct: n, reason? }. Such a skill has
 * too few headings, so its own list of names replaces them and `min_distinct` replaces the minimum. A task's target
 * must be one of the names, so a `min_distinct` equal to the list length means every name is targeted at least once.
 *
 * A name must be listed in SKILL.md as a bullet label ("- Performance: ..."), so the list cannot drift from the skill
 * text without this throwing. A malformed entry throws; nothing changes for any other skill.
 */
function sectionPolicy(
  skill,
  skillMd,
  { targetSections = {}, maxLevel = 3 } = {},
) {
  const entry = hasOwn(targetSections, skill) ? targetSections[skill] : null;
  if (!entry)
    return {
      sections: [...new Set(sectionsOf(skillMd, { maxLevel }))],
      min: MIN_DISTINCT_SECTIONS,
      override: false,
    };
  const where = `target_sections.${skill}`;
  if (typeof entry !== 'object' || Array.isArray(entry))
    throw new Error(
      `${where} must be an object with sections and min_distinct`,
    );
  const unknownKeys = Object.keys(entry).filter(
    (key) => !['sections', 'min_distinct', 'reason'].includes(key),
  );
  if (unknownKeys.length)
    throw new Error(`${where} has unknown key(s): ${unknownKeys.join(', ')}`);
  const names = entry.sections;
  if (
    !Array.isArray(names) ||
    !names.length ||
    names.some((name) => typeof name !== 'string' || !name.trim()) ||
    new Set(names).size !== names.length
  )
    throw new Error(
      `${where}.sections must be a list of distinct, non-empty names`,
    );
  if (
    !Number.isInteger(entry.min_distinct) ||
    entry.min_distinct < 1 ||
    entry.min_distinct > names.length
  )
    throw new Error(
      `${where}.min_distinct must be a whole number from 1 to ${names.length}`,
    );
  if (
    entry.reason !== undefined &&
    (typeof entry.reason !== 'string' || !entry.reason.trim())
  )
    throw new Error(`${where}.reason must be a non-empty string when given`);
  const missing = names.filter(
    (name) =>
      !new RegExp(`^\\s*[-*]\\s+\\**${escapeRegExp(name)}\\**\\s*:`, 'mi').test(
        skillMd,
      ),
  );
  if (missing.length)
    throw new Error(
      `${where} names ${missing.map((name) => `"${name}"`).join(', ')}, which SKILL.md does not list as a bullet label`,
    );
  return { sections: [...names], min: entry.min_distinct, override: true };
}

/**
 * Section problems of a parsed set against a policy. A name that fits one section once its list number is left out
 * ("Operation Modeling" for "2. Operation Modeling") is stored as the exact section, because a model often drops the
 * number; a name that fits none, or two, is left as written and refused. Returns { tasks, errors, warnings } with the
 * tasks rewritten to exact sections.
 */
function resolveSections(tasks, policy) {
  const errors = [];
  const warnings = [];
  const resolved = tasks.map((task) => {
    const section = resolveSection(policy.sections, task.target_section);
    if (!section) {
      errors.push(
        `${task.id}: target_section ${JSON.stringify(task.target_section)} is not one of the ${policy.override ? 'listed sections' : 'headings of SKILL.md'}: ${policy.sections.map((name) => JSON.stringify(name)).join(', ')}`,
      );
      return task;
    }
    if (section !== task.target_section)
      warnings.push(
        `${task.id}: target_section "${task.target_section}" stored as the section "${section}"`,
      );
    return { ...task, target_section: section };
  });
  const distinct = new Set(resolved.map((task) => task.target_section));
  if (!errors.length && distinct.size < policy.min)
    errors.push(
      `the tasks target ${distinct.size} distinct section(s); the set needs at least ${policy.min}`,
    );
  return { tasks: resolved, errors, warnings };
}

// ---- sensitive text ------------------------------------------------------------------------------

/**
 * Problems for text the baseline manifest would refuse: credential-shaped strings, a home-directory path, or a
 * 12-digit number that is not an AWS documentation account id, written as one run of digits, in groups or glued to a
 * letter. Each task's text is scanned as one piece, and the finding never repeats the value (writer-gates.js
 * sensitiveFindings).
 */
function sensitiveTextProblems(tasks) {
  const problems = [];
  for (const task of tasks) {
    const text = [
      task.title,
      task.prompt,
      task.why,
      ...task.rubric.map((item) => item.text),
    ]
      .filter((part) => typeof part === 'string')
      .join('\n');
    for (const finding of gates.sensitiveFindings(task.id, text))
      problems.push(
        /12-digit/.test(finding)
          ? `${finding}; write ${EXAMPLE_ACCOUNT_ID} where a request needs an account id, or leave the number out`
          : `${finding}; remove it`,
      );
  }
  return problems;
}

// ---- leaks ---------------------------------------------------------------------------------------

/**
 * The leak check of a parsed set: the gates of writer-gates.js (body-only tokens, skill name, body labels,
 * six-word copy, forbidden words), a five-word overlap of each request with every rule's outcome and quote, and the
 * informational checklist-quality gates. Returns [{ id, gate, message }]; hard flags are those for which isHard is
 * true.
 */
function leakFlags({ skill, tasks, skillMd, rules }) {
  const context = {
    description: gates.descriptionOf(skillMd),
    body: gates.skillBody(skillMd),
  };
  const flags = [];
  for (const task of tasks) {
    const scenario = {
      id: task.id,
      title: task.title,
      prompt: task.prompt,
      rubric: task.rubric.map((item) => item.text),
    };
    const add = (gate, message) => flags.push({ id: task.id, gate, message });
    for (const problem of gates.leakProblems([scenario], context))
      add('leakProblems', problem);
    for (const problem of gates.skillNameProblems(skill, scenario, context))
      add('skillNameProblems', problem);
    for (const problem of gates.bodyLabelProblems(scenario, context))
      add('bodyLabelProblems', problem);
    const allText = [task.title, task.prompt, ...scenario.rubric].join('\n');
    const copied = gates.copiedRun(allText, context.body);
    if (copied)
      add(
        'copiedRun(6)',
        `copies ${gates.COPY_RUN_WORDS} consecutive words from the skill: "${copied}"`,
      );
    for (const word of gates.forbiddenWordsIn(allText))
      add('FORBIDDEN', `uses forbidden word "${word}"`);
    // The request must not carry a rule's wording: 5 consecutive words shared with an outcome or its source quote.
    for (const rule of rules) {
      for (const [label, source] of [
        ['rule outcome', rule.outcome],
        ['rule source quote', rule.source_quote],
      ]) {
        const hit = gates.copiedRun(
          `${task.title}\n${task.prompt}`,
          source,
          RULE_WORDING_RUN,
        );
        if (hit)
          add(
            'rule-wording(5)',
            `prompt shares ${RULE_WORDING_RUN} consecutive words with ${rule.id} ${label}: "${hit}"`,
          );
      }
    }
    for (const problem of gates.bundledItemProblems([scenario]))
      add('bundledItem', problem);
    for (const problem of gates.rubricCopyProblems([scenario], context.body))
      add('rubricCopy(6)', problem);
    task.rubric.forEach((item, index) => {
      if (item.bucket !== 'format' && LAYOUT_WORDS.test(item.text))
        add(
          'layout-word',
          `item ${index + 1} (${item.rule_id}) uses a layout word "${LAYOUT_WORDS.exec(item.text)[0]}"; confirm it is checkable in any format`,
        );
    });
  }
  return flags;
}

// ---- the task file records -----------------------------------------------------------------------

/** A parsed task as the task file stores it: the fields of formats.js SCENARIO and nothing else. */
const scenarioOf = (task) => ({
  id: task.id,
  title: task.title,
  target_section: task.target_section,
  prompt: task.prompt,
  rubric: task.rubric.map((item) => item.text),
  why_skill_matters: task.why,
});

/** Placeholder values for the fields of a task file that only the emitter knows, so the reader can check the rest. */
const DRAFT_FILE_FIELDS = Object.freeze({
  format_version: 1,
  generated_at: '2000-01-01T00:00:00Z',
  model: 'draft',
  skills_version: 'draft',
  rules_sha256: '0'.repeat(64),
});

/**
 * A result for input that cannot be checked further. Messages quote the model's own text (a bad line, an item), which
 * may hold a secret-shaped string or a number that must not reach a log or a repair prompt unmasked.
 */
const failedResult = (errors, { table = null, skillMdSha256 }) => ({
  ok: false,
  errors: errors.map(printable),
  warnings: [],
  flags: [],
  flags_hard: 0,
  flags_info: 0,
  gaps: [],
  tasks: [],
  table,
  coverage: null,
  skill_md_sha256: skillMdSha256,
});

/**
 * What every entry point needs before it reads a task: the bucket table (null with a failed result when the vote
 * cannot be used) and the error of a rules file made from another SKILL.md.
 */
function prepareChecks({ skill, rules, votes, skillMd }) {
  const skillMdSha256 = sha256(skillMd);
  let table;
  try {
    table = bucketTable({ skill, rules, votes });
  } catch (error) {
    if (!(error instanceof CheckInputError)) throw error;
    return { failed: failedResult([error.message], { skillMdSha256 }) };
  }
  const errors = [];
  if (rules.skill_md_sha256 !== skillMdSha256)
    errors.push(
      `rules file was made from a SKILL.md with sha256 ${rules.skill_md_sha256}, the one at hand has ${skillMdSha256}`,
    );
  return { table, errors, skillMdSha256 };
}

/** Every check of a parsed set, once `prepareChecks` has settled the vote. */
function runChecks({
  skill,
  batch,
  tasks: parsedTasks,
  rules,
  skillMd,
  policy,
  table,
  errors,
  skillMdSha256,
}) {
  const sectionPolicyOfSet = policy || sectionPolicy(skill, skillMd);
  const structure = validateSetStructure(skill, parsedTasks, table);
  errors.push(...structure.errors);
  const warnings = [...structure.warnings];
  const sections = resolveSections(parsedTasks, sectionPolicyOfSet);
  errors.push(...sections.errors);
  warnings.push(...sections.warnings);
  const tasks = sections.tasks;
  errors.push(...sensitiveTextProblems(tasks));
  const flags = leakFlags({ skill, tasks, skillMd, rules: rules.rules });
  const hardFlags = flags.filter(isHard);
  for (const flag of hardFlags)
    errors.push(`${flag.id} [${flag.gate}] ${flag.message}`);
  // The reader's own check runs last, once the structure is sound: a set that passes it is a set the bench loads.
  if (!structure.errors.length) {
    const provisional = {
      ...DRAFT_FILE_FIELDS,
      skill,
      batch,
      scenarios: tasks.map(scenarioOf),
    };
    for (const problem of validateTasksFile(provisional, {
      skill,
      batch,
      rules,
    }).errors)
      errors.push(`baseline reader: ${problem}`);
  }
  return {
    ok: errors.length === 0,
    errors: errors.map(printable),
    warnings: warnings.map(printable),
    flags,
    flags_hard: hardFlags.length,
    flags_info: flags.length - hardFlags.length,
    gaps: structure.gaps,
    tasks,
    table,
    coverage: structure.coverage,
    skill_md_sha256: skillMdSha256,
  };
}

/**
 * Everything the checks know about one reply, offline. `input`:
 *   skill, batch, text (the reply), rules (the rules file, parsed), votes (the skill's vote entry), skillMd,
 *   policy (sectionPolicy's result; the default is the skill's own headings).
 * Returns { ok, errors, warnings, flags, flags_hard, flags_info, gaps, tasks, table, coverage, skill_md_sha256 }.
 * `ok` is true when there is no error and no hard flag. A parse failure is returned as an error, not thrown. `tasks`
 * have their target sections rewritten to the exact section.
 */
function checkReply({
  skill,
  batch,
  text,
  rules,
  votes,
  skillMd,
  policy = null,
}) {
  const prepared = prepareChecks({ skill, rules, votes, skillMd });
  if (prepared.failed) return prepared.failed;
  let parsed;
  try {
    parsed = parseReply(skill, text, { ids: [...prepared.table.keys()] });
  } catch (error) {
    if (!(error instanceof CheckInputError)) throw error;
    return failedResult([...prepared.errors, error.message], prepared);
  }
  return runChecks({
    skill,
    batch,
    tasks: parsed.tasks,
    rules,
    skillMd,
    policy,
    ...prepared,
  });
}

/**
 * The same checks on tasks that are already parsed ({ id, title, target_section, prompt, rubric: [{ bucket, rule_id,
 * text }], why, cues }), for a caller that holds tasks and not the reply they came from. The result is the one of
 * checkReply. A parse that ran before this call is not repeated, so the caller must have parsed with the full rule
 * ids: an item with a short id is reported as an unknown rule.
 */
function checkTasks({
  skill,
  batch,
  tasks,
  rules,
  votes,
  skillMd,
  policy = null,
}) {
  const prepared = prepareChecks({ skill, rules, votes, skillMd });
  if (prepared.failed) return prepared.failed;
  return runChecks({
    skill,
    batch,
    tasks,
    rules,
    skillMd,
    policy,
    ...prepared,
  });
}

module.exports = {
  CheckInputError,
  EXAMPLE_ACCOUNT_ID,
  MIN_DISTINCT_SECTIONS,
  PROMPT_WORDS_MAX,
  SOFT_GATE,
  TASKS_PER_SKILL,
  bucketOf,
  bucketTable,
  checkReply,
  checkTasks,
  isHard,
  leakFlags,
  normalizeReply,
  parseReply,
  resolveSections,
  scenarioOf,
  sectionPolicy,
  sensitiveTextProblems,
  validateSetStructure,
  wordCount,
};
