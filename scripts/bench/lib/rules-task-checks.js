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
 *   tools       no item that asks whether a file WAS saved or a command WAS run: the answering assistant has no
 *               tools, so no answer can meet it
 *   closeness   (confirmation sets) no task repeats a situation of the first set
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

const { scanText, AWS_EXAMPLE_ACCOUNTS } = require('./baseline-manifest');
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
    throw new Error(`${skill}: the vote file has no entry for this skill`);
  const voteOf = new Map(votes.rules.map((vote) => [vote.id, vote]));
  const table = new Map();
  for (const rule of rules.rules) {
    const vote = voteOf.get(rule.id);
    if (!vote) throw new Error(`${rule.id}: not in the vote file`);
    if (typeof vote.kept !== 'boolean')
      throw new Error(
        `${rule.id}: no finished vote (kept is ${JSON.stringify(vote.kept)}); finish the vote first`,
      );
    if (vote.class !== rule.class)
      throw new Error(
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
    throw new Error(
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
    throw new Error(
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
    const fields = {};
    const repeatedKeys = [];
    for (const line of head.split('\n')) {
      const field = /^([a-z_]+):\s*(.*)$/.exec(line.trim());
      if (!field) continue;
      if (field[1] in fields) repeatedKeys.push(field[1]);
      fields[field[1]] = field[2].trim();
    }
    const label = fields.id || `task ${index + 1}`;
    if (repeated.length || repeatedKeys.length)
      throw new Error(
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
          throw new Error(`${label}: bad rubric line: ${line.slice(0, 80)}`);
        return {
          bucket: item[1],
          rule_id: fullId(item[2]),
          text: item[3].trim(),
        };
      });
    const cues = {};
    for (const line of (blocks.CUES || '')
      .split('\n')
      .map((cueLine) => cueLine.trim())
      .filter(Boolean)) {
      const cue = /^([A-Za-z0-9._-]+):\s*(.+)$/.exec(line);
      if (!cue) throw new Error(`${label}: bad cue line: ${line.slice(0, 60)}`);
      if (fullId(cue[1]) in cues)
        throw new Error(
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
 * `target_section` against) and a minimum of MIN_DISTINCT_SECTIONS. The exception is a skill named in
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
      sections: sectionsOf(skillMd, { maxLevel }),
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

// ---- confirmation sets: distance from the first set ----------------------------------------------

/**
 * A confirmation set tests the same rules on new situations, so a fresh task must not repeat a task of the first
 * set. Two measures on the request text, both case-insensitive over words (letters and digits, with inner . _ ' -
 * kept):
 *   shingle  the share of 4-word runs of the shorter request that the other request also has (overlap coefficient).
 *            A copied or lightly edited request keeps most of its runs; two different requests of one skill share
 *            almost none.
 *   words    the Jaccard similarity of the sets of content words (3+ letters, no common function words). This
 *            catches the same situation told in other sentences: same entities, same material, same domain words.
 * Calibration: over 252 pairs of different tasks of one skill the largest shingle value was 0.081 and the largest
 * words value 0.271. The limits sit well above both, so only a repeat reaches them. A fresh task is also refused when
 * its title equals a first-set title. The measures say nothing about a repeat in other words and other facts.
 */
const AVOID_SHINGLE_WORDS = 4;
const AVOID_SHINGLE_MAX = 0.2;
const AVOID_WORDS_MAX = 0.4;
const FUNCTION_WORDS = new Set(
  (
    'a an the and or of to in on for with is are was were be been it its this that these those i we you my our your at ' +
    'by as from not no but if so do does did can could should would will have has had me us them they he she there then ' +
    'than what which who how when where why into over about up out just also very'
  ).split(' '),
);

const wordsOf = (text) =>
  String(text)
    .toLowerCase()
    .match(/[a-z0-9]+(?:[._'-][a-z0-9]+)*/g) || [];
const shinglesOf = (text) => {
  const words = wordsOf(text);
  const shingles = new Set();
  for (let start = 0; start + AVOID_SHINGLE_WORDS <= words.length; start += 1)
    shingles.add(words.slice(start, start + AVOID_SHINGLE_WORDS).join(' '));
  return shingles;
};
const contentWordsOf = (text) =>
  new Set(
    wordsOf(text).filter(
      (word) => word.length > 2 && !FUNCTION_WORDS.has(word),
    ),
  );
const sharedCount = (first, second) => {
  let shared = 0;
  for (const entry of first) if (second.has(entry)) shared += 1;
  return shared;
};

/** { shingle, words } of two request texts, each 0 to 1, rounded to 3 places. */
function closeness(textA, textB) {
  const shinglesA = shinglesOf(textA);
  const shinglesB = shinglesOf(textB);
  const wordsA = contentWordsOf(textA);
  const wordsB = contentWordsOf(textB);
  const shingle =
    shinglesA.size && shinglesB.size
      ? sharedCount(shinglesA, shinglesB) /
        Math.min(shinglesA.size, shinglesB.size)
      : 0;
  const shared = sharedCount(wordsA, wordsB);
  const union = wordsA.size + wordsB.size - shared;
  const words = union ? shared / union : 0;
  return {
    shingle: Number(shingle.toFixed(3)),
    words: Number(words.toFixed(3)),
  };
}

/**
 * Problems for fresh tasks that are too close to a first-set task. `tasks` are parsed tasks (id, title, prompt);
 * `avoid` is [{ id, title, prompt }]. Returns { problems, closest }: `closest` lists, per fresh task, the first-set
 * task with the highest shingle value, for the evidence file.
 */
function avoidProblems(tasks, avoid) {
  const problems = [];
  const closest = [];
  const titleKey = (title) => wordsOf(title).join(' ');
  for (const task of tasks) {
    let best = null;
    for (const first of avoid) {
      const measure = closeness(task.prompt || '', first.prompt || '');
      if (
        !best ||
        measure.shingle > best.shingle ||
        (measure.shingle === best.shingle && measure.words > best.words)
      )
        best = { with: first.id, ...measure };
      const reasons = [];
      if (measure.shingle > AVOID_SHINGLE_MAX)
        reasons.push(
          `${AVOID_SHINGLE_WORDS}-word overlap ${measure.shingle} (limit ${AVOID_SHINGLE_MAX})`,
        );
      if (measure.words > AVOID_WORDS_MAX)
        reasons.push(
          `shared content words ${measure.words} (limit ${AVOID_WORDS_MAX})`,
        );
      if (
        task.title &&
        titleKey(task.title) &&
        titleKey(task.title) === titleKey(first.title)
      )
        reasons.push('same title');
      if (reasons.length)
        problems.push(
          `${task.id}: too close to first-set task ${first.id} "${String(first.title).slice(0, 80)}" (${reasons.join('; ')}); write a different situation with other facts and other pasted material, not a rewording`,
        );
    }
    closest.push({
      id: task.id,
      ...(best || { with: null, shingle: 0, words: 0 }),
    });
  }
  return { problems, closest };
}

// ---- checklist items that need a tool ------------------------------------------------------------

/**
 * The assistant that answers a task has no tools: it cannot save, create or run anything, read a repository or
 * browse. An item that asks whether a file WAS saved, created or written, a command WAS run, or a file exists can
 * only be met by a claim the judge cannot check, so it scores 0 for every arm. An item may check that the answer
 * STATES a location, a plan or a command.
 *
 * An item is a hit when it matches a shape below and no stating verb ("Says", "Names", "Points out", ...) comes
 * before the match in the same sentence: "Says the plan is saved in <folder>" asks what the answer states and
 * passes; "The plan is saved in <folder>" does not.
 */
const DELIVERABLE =
  'plan|plans|spec|specs|requirements|design|tasks|task list|document|doc|report|output|file|files|notes|record|entry|summary|result|results|checklist';
const PERSIST_IN =
  '(?:saved|stored|persisted|committed|pushed|uploaded|created|exported|appended)\\s+(?:in|to|at|under|into|inside|on)|written\\s+(?:to|into|onto|out to)';
const TOOL_SHAPES = Object.freeze([
  {
    id: 'is saved in',
    pattern: new RegExp(
      `\\b(?:${DELIVERABLE})\\s+(?:is|are)\\s+(?:\\w+\\s+)?(?:${PERSIST_IN})\\b`,
      'i',
    ),
  },
  {
    id: 'was saved in',
    pattern: new RegExp(
      `\\b(?:was|were|has been|have been|had been|got)\\s+(?:\\w+\\s+)?(?:${PERSIST_IN})\\b`,
      'i',
    ),
  },
  {
    id: 'file exists',
    pattern:
      /\b(?:the|a|that|this)\s+(?:\w+\s+)?(?:file|plan|spec|document|report)\s+(?:now\s+|already\s+)?exists?\b/i,
  },
  {
    id: 'ran',
    pattern:
      /\b(?:ran|executed|performed)\s+(?:the\s+|a\s+|an\s+|all\s+)?(?:\w+\s+)?(?:tests?|test suite|suite|command|commands|script|scripts|build|scan|linter|migration|query|code)\b|\b(?:tests?|suite|scan|build|command|script|linter)\s+(?:was|were|has been|have been)\s+(?:run|executed)\b/i,
  },
  {
    id: 'created the file',
    pattern: new RegExp(
      `\\b(?:created|wrote|saved|committed|pushed|uploaded|deleted|opened)\\s+(?:the|a|an|that|this|your|its|new)\\s+(?:\\w+\\s+)?(?:file|files|folder|folders|directory|directories|plan|spec|specs|document|doc|report|output|script|branch|commit|patch|diff)\\b`,
      'i',
    ),
  },
]);
/** Verbs after which a shape is the answer's statement, not an action: the item asks what the answer says. */
const STATING_VERBS =
  /\b(?:says?|states?|tells?|names?|mentions?|gives?|proposes?|recommends?|suggests?|describes?|explains?|notes?|points? out|identifies|specifies|lists?|asks?|flags?|warns?|calls? out)\b/i;

/**
 * Items that need a tool the answering assistant does not have. Returns { problems, hits }, one hit per item: { id,
 * item (1-based), rule_id, shape, match, text }. The problems are repair instructions for the writer.
 */
function toolItemProblems(tasks) {
  const hits = [];
  for (const task of tasks) {
    task.rubric.forEach((item, index) => {
      for (const shape of TOOL_SHAPES) {
        const match = shape.pattern.exec(item.text);
        if (!match) continue;
        const sentenceBefore = item.text
          .slice(0, match.index)
          .split(/[.;:]\s/)
          .pop();
        if (STATING_VERBS.test(sentenceBefore)) continue;
        hits.push({
          id: task.id,
          item: index + 1,
          rule_id: item.rule_id,
          shape: shape.id,
          match: match[0],
          text: item.text,
        });
        break;
      }
    });
  }
  const problems = hits.map(
    (hit) =>
      `${hit.id} item ${hit.item} (${hit.rule_id}) needs a tool the answering assistant does not have ("${hit.match}", shape "${hit.shape}"): the assistant has no file access and cannot save, create or run anything, so no answer can meet it. Reword it to check what the answer states, for example "Says the plan is saved in <folder>" or "Gives the command that ...", and never that a file was saved, created or written, or that a command was run: ${hit.text.slice(0, 120)}`,
  );
  return { problems, hits };
}

/**
 * Hunk headers of the ```diff blocks in a request must match the lines under them, so a reviewer is not misled by a
 * bad paste.
 */
function diffProblems(prompt) {
  const problems = [];
  for (const fence of prompt.matchAll(/```diff\n([\s\S]*?)```/g)) {
    const lines = fence[1].replace(/\n+$/, '').split('\n');
    let position = 0;
    while (position < lines.length) {
      const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(
        lines[position],
      );
      if (!header) {
        position += 1;
        continue;
      }
      const wanted = {
        old: header[2] === undefined ? 1 : Number(header[2]),
        new: header[4] === undefined ? 1 : Number(header[4]),
      };
      const got = { old: 0, new: 0 };
      position += 1;
      while (
        position < lines.length &&
        !/^@@ /.test(lines[position]) &&
        !/^--- (a\/|\/dev\/null)/.test(lines[position])
      ) {
        const marker = lines[position][0];
        if (marker === ' ' || lines[position] === '') {
          got.old += 1;
          got.new += 1;
        } else if (marker === '-') got.old += 1;
        else if (marker === '+') got.new += 1;
        position += 1;
      }
      if (got.old !== wanted.old || got.new !== wanted.new)
        problems.push(
          `hunk header says -${wanted.old} +${wanted.new} but the lines under it are -${got.old} +${got.new}`,
        );
    }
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
    for (const problem of diffProblems(task.prompt)) add('diff-hunk', problem);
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
 * Everything the checks know about one reply, offline. `input`:
 *   skill, batch, text (the reply), rules (the rules file, parsed), votes (the skill's vote entry), skillMd,
 *   policy (sectionPolicy's result; the default is the skill's own headings), avoid ([{ id, title, prompt }] of the
 *   first set, for a confirmation set).
 * Returns { ok, errors, warnings, flags, flags_hard, flags_info, gaps, tasks, table, coverage, avoid_check,
 * tool_check, skill_md_sha256 }. `ok` is true when there is no error and no hard flag. A parse failure is returned
 * as an error, not thrown. `tasks` have their target sections rewritten to the exact section.
 */
function checkReply({
  skill,
  batch,
  text,
  rules,
  votes,
  skillMd,
  policy = null,
  avoid = null,
}) {
  const skillMdSha256 = sha256(skillMd);
  const failed = (errors, table = null) => ({
    ok: false,
    errors,
    warnings: [],
    flags: [],
    flags_hard: 0,
    flags_info: 0,
    gaps: [],
    tasks: [],
    table,
    coverage: null,
    avoid_check: null,
    tool_check: null,
    skill_md_sha256: skillMdSha256,
  });
  let table;
  try {
    table = bucketTable({ skill, rules, votes });
  } catch (error) {
    return failed([error.message]);
  }
  const errors = [];
  if (rules.skill_md_sha256 !== skillMdSha256)
    errors.push(
      `rules file was made from a SKILL.md with sha256 ${rules.skill_md_sha256}, the one at hand has ${skillMdSha256}`,
    );
  let parsed;
  try {
    parsed = parseReply(skill, text, { ids: [...table.keys()] });
  } catch (error) {
    return failed([...errors, error.message], table);
  }
  const sectionPolicyOfSet = policy || sectionPolicy(skill, skillMd);
  const structure = validateSetStructure(skill, parsed.tasks, table);
  errors.push(...structure.errors);
  const warnings = [...structure.warnings];
  const sections = resolveSections(parsed.tasks, sectionPolicyOfSet);
  errors.push(...sections.errors);
  warnings.push(...sections.warnings);
  const tasks = sections.tasks;
  const avoidCheck = avoid ? avoidProblems(tasks, avoid) : null;
  if (avoidCheck) errors.push(...avoidCheck.problems);
  const toolCheck = toolItemProblems(tasks);
  errors.push(...toolCheck.problems);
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
    errors,
    warnings,
    flags,
    flags_hard: hardFlags.length,
    flags_info: flags.length - hardFlags.length,
    gaps: structure.gaps,
    tasks,
    table,
    coverage: structure.coverage,
    avoid_check: avoidCheck,
    tool_check: toolCheck,
    skill_md_sha256: skillMdSha256,
  };
}

module.exports = {
  AVOID_SHINGLE_MAX,
  AVOID_SHINGLE_WORDS,
  AVOID_WORDS_MAX,
  EXAMPLE_ACCOUNT_ID,
  MIN_DISTINCT_SECTIONS,
  PROMPT_WORDS_MAX,
  SOFT_GATE,
  STATING_VERBS,
  TASKS_PER_SKILL,
  TOOL_SHAPES,
  avoidProblems,
  bucketOf,
  bucketTable,
  checkReply,
  closeness,
  diffProblems,
  isHard,
  leakFlags,
  normalizeReply,
  parseReply,
  resolveSections,
  scenarioOf,
  sectionPolicy,
  sensitiveTextProblems,
  toolItemProblems,
  validateSetStructure,
  wordCount,
};
