// SPDX-License-Identifier: Apache-2.0
/**
 * The task step of the rules writer: a model writes the tasks of a skill from its SKILL.md and its approved, voted
 * rules. PAID when its `call` is a model call (writer-job.js); this module makes no call itself.
 *
 * A skill gets two batches of TASKS_PER_SKILL tasks, as the committed baselines have: the first batch, and a second
 * that tests the same rules on new situations. The prompt of the second lists the title and first sentence of every
 * task of the first and asks for other situations, and a task too close to one of them is refused (avoidProblems).
 *
 * Every reply goes through the checks of rules-task-checks.js (structure, leak gates, sections, sensitive text, the
 * baseline reader's own check), plus two of this step: a checklist item that needs a tool the answering assistant does
 * not have (toolItemProblems), and, for the second batch, closeness to the first. A reply with problems gets a repair
 * call with the problems listed, until ATTEMPTS calls are used. A batch is written only for a passing reply and never
 * over a file that exists. Files, under bench/out/writer/<skill>/ (ignored by git):
 *
 *   tasks/<batch>.txt              the accepted reply, as the model wrote it
 *   tasks/<batch>.json             the checked tasks, the model that wrote them and when: the `batches` input of
 *                                  rules-baseline.js emitBaseline
 *   evidence/tasks.<batch>.<nn>.json      every call: ok flag, error, USD, problems, the reply when it was read
 *   evidence/tasks-failed.<batch>.json    the batch had no passing reply; a later run tries it again
 *
 * Before any call a skill must have rules.json, a vote summary of those exact bytes with no pending rule
 * (rules-vote.js loadVoteSummary), an approval that is current and approved (rules-approval.js), and enough rules and
 * sections to make a valid set at all: 2 value rules, 1 guard rule and the sections its policy needs.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const { printable } = require('./baseline-manifest');
const { sha256 } = require('./provenance');
const { parseJson } = require('./read-file');
const { redact } = require('./redact');
const { pool } = require('./pool');
const {
  CallError,
  SYSTEMIC_AFTER,
  classifyError,
  createBreaker,
  retryDelayMs,
} = require('./retry');
const { LIMITS } = require('./formats');
const { MAX_PROMPT_BYTES } = require('./opencode');
const checks = require('./rules-task-checks');
const {
  WriterWriteError,
  flaggedLabels,
  writeAtomic,
  writerPaths,
} = require('./rules-extract');
const vote = require('./rules-vote');
const { FORBIDDEN } = require('./writer-gates');

/** Ledger stage of every call of this step. */
const STAGE = 'rules-tasks';
/** Calls per batch: the first, and up to 2 repair or retry calls. */
const ATTEMPTS = 3;
/** The two batches of a skill, in the order they are written. The second avoids the situations of the first. */
const BATCHES = Object.freeze(['w1', 'w2']);
/**
 * The output limit of a task call. 8 tasks with their pasted material run to about 26 thousand characters, and the
 * writer model's reasoning counts toward the limit too: on a real skill, replies stopped at 16000 tokens.
 */
const TASKS_MAX_OUTPUT_TOKENS = 32000;
/** The problem a repair call gets after a reply that ran past the output limit. */
const CUT_OFF_PROBLEM =
  'your previous reply ran past the output limit and was cut off, so none of it could be used: write the complete set again, shorter, with each request under 250 words and only the pasted material the rules need';
/** The timeout of a task call, at least: a long reply takes minutes. */
const TASKS_MIN_TIMEOUT_MS = 900000;
/** Problems a repair prompt lists, and the characters of each. */
const LISTED_PROBLEMS = 40;
const PROBLEM_CHARS = 300;
/** Bytes of a rejected reply that a repair prompt carries back. */
const REPAIR_REPLY_BYTES = 45000;
/** Bytes a repair call adds to the first prompt at most: the rejected reply, the problems and the framing lines. */
const REPAIR_ALLOWANCE_BYTES =
  REPAIR_REPLY_BYTES + LISTED_PROBLEMS * PROBLEM_CHARS * 3 + 2000;
/** The longest first sentence, and title, of a first-batch task shown in the second batch's prompt. */
const SITUATION_CHARS = 160;
const AVOID_TITLE_CHARS = 120;
/**
 * Bytes the first batch's situations add to the second batch's prompt at most: the header, and one line per task of
 * a capped title and situation at up to 3 bytes a character.
 */
const AVOID_LIST_MAX_BYTES =
  1000 + 8 * (AVOID_TITLE_CHARS + SITUATION_CHARS + 10) * 3;
const REASON_CHARS = 400;
const RAW_TEXT_CHARS = 60000;

/** A skill that cannot get tasks yet. `problems` lists every reason; `pending` is true when the owner must approve. */
class TaskInputError extends Error {
  constructor(skill, problems, { pending = false } = {}) {
    super(`${skill}: ${problems.join('; ')}`);
    this.name = 'TaskInputError';
    this.skill = skill;
    this.problems = problems;
    this.pending = pending;
  }
}

const jsonText = (value) => `${JSON.stringify(value, null, 2)}\n`;

/** The task files of one skill and batch. */
function taskPaths(layout, skill, batch) {
  const paths = writerPaths(layout, skill);
  const dir = path.join(paths.dir, 'tasks');
  return {
    paths,
    dir,
    reply: path.join(dir, `${batch}.txt`),
    tasks: path.join(dir, `${batch}.json`),
    failed: path.join(paths.evidence, `tasks-failed.${batch}.json`),
    rawFile: (number) =>
      path.join(
        paths.evidence,
        `tasks.${batch}.${String(number).padStart(2, '0')}.json`,
      ),
    rawPrefix: `tasks.${batch}.`,
  };
}

/** 'done' when the batch has its tasks file, else 'pending'. */
const batchState = (layout, skill, batch) =>
  fs.existsSync(taskPaths(layout, skill, batch).tasks) ? 'done' : 'pending';

/** The tasks of a written batch: { skill, batch, model, generated_at, tasks }. Throws TaskInputError. */
function readBatch(layout, skill, batch) {
  const file = taskPaths(layout, skill, batch).tasks;
  try {
    const record = parseJson(fs.readFileSync(file, 'utf8'), file);
    if (!record || !Array.isArray(record.tasks))
      throw new Error('no tasks list');
    return record;
  } catch (error) {
    throw new TaskInputError(skill, [
      `cannot read ${file}: ${printable(error.message)}`,
    ]);
  }
}

// ---- inputs ----------------------------------------------------------------------------------------------------

/**
 * Everything the step needs for one skill: { skill, skillMd, rules, votes, table, policy }. `targetSections` is the
 * `target_sections` setting (rules-task-checks.js sectionPolicy). Throws TaskInputError when the rules, the vote or
 * the sections cannot make a valid set; the approval is checked by the caller (rules-approval.js).
 */
function loadForTasks({ layout, skill, skillMd, targetSections = {} }) {
  let loaded;
  let summary;
  try {
    loaded = vote.loadForVote({ layout, skill, skillMd });
    summary = vote.loadVoteSummary({ layout, skill, skillMd });
  } catch (error) {
    if (!(error instanceof vote.VoteInputError)) throw error;
    throw new TaskInputError(skill, error.problems);
  }
  let table;
  let policy;
  try {
    table = checks.bucketTable({ skill, rules: loaded.data, votes: summary });
    policy = checks.sectionPolicy(skill, skillMd, { targetSections });
  } catch (error) {
    throw new TaskInputError(skill, [printable(error.message)]);
  }
  const count = (bucket) =>
    [...table.values()].filter((rule) => rule.bucket === bucket).length;
  // A set the checks cannot accept is refused now, before any money is spent. The checks are not loosened for it.
  const impossible = [];
  if (count('value') < 2)
    impossible.push(
      `only ${count('value')} kept value rule(s); every task needs 2 distinct value rules`,
    );
  if (count('guard') < 1)
    impossible.push('no kept guard rule; every task needs a guard item');
  if (policy.sections.length < policy.min)
    impossible.push(
      `${policy.sections.length} section(s) to target; a set needs ${policy.min} distinct ones (the target_sections setting can list a skill's own bullet labels)`,
    );
  if (impossible.length)
    throw new TaskInputError(skill, [
      `cannot make a valid set: ${impossible.join('; ')}`,
    ]);
  return {
    skill,
    skillMd,
    rules: loaded.data,
    votes: summary,
    table,
    policy,
    // The exact files the tasks are written from; a batch records it, so a batch of other rules is never reused.
    basis: {
      rules_sha256: loaded.rulesSha256,
      vote_sha256: sha256(
        fs.readFileSync(vote.summaryFile(writerPaths(layout, skill)), 'utf8'),
      ),
    },
  };
}

/**
 * What a batch is written from besides the rules and the vote: for every batch after the first, the SHA-256 of the
 * tasks file of the batch before it, whose situations it avoids ({ w1_sha256 } for w2). {} for the first batch, and
 * null when the batch before it has no tasks file.
 */
function avoidedBasis(layout, skill, batch) {
  const index = BATCHES.indexOf(batch);
  if (index <= 0) return {};
  const before = BATCHES[index - 1];
  const file = taskPaths(layout, skill, before).tasks;
  if (!fs.existsSync(file)) return null;
  return { [`${before}_sha256`]: sha256(fs.readFileSync(file, 'utf8')) };
}

/**
 * The problem with a written batch for `input`, or null: it cannot be read, it was written from other rules or
 * another vote than the ones on disk now, or (a later batch) it avoided another tasks file of the batch before it than
 * the one on disk now. Such a batch is never replaced; a person moves it aside.
 */
function batchProblem(layout, input, batch) {
  let record;
  try {
    record = readBatch(layout, input.skill, batch);
  } catch (error) {
    if (!(error instanceof TaskInputError)) throw error;
    return error.problems[0];
  }
  const basis = record.basis || {};
  if (
    basis.rules_sha256 !== input.basis.rules_sha256 ||
    basis.vote_sha256 !== input.basis.vote_sha256
  )
    return `tasks/${batch}.json was written from other rules or another vote than the ones on disk now; move it (and tasks/${batch}.txt) aside to write it again`;
  const avoided = avoidedBasis(layout, input.skill, batch);
  if (avoided === null)
    return `tasks/${batch}.json avoids a batch whose tasks file is not on disk; write that batch, or move tasks/${batch}.json (and tasks/${batch}.txt) aside`;
  for (const [key, value] of Object.entries(avoided))
    if (basis[key] !== value)
      return `tasks/${batch}.json was written to avoid another ${key.replace(/_sha256$/, '')} than the one on disk now; move it (and tasks/${batch}.txt) aside to write it again`;
  return null;
}

/** The one-line situation of a task: the first sentence of its request, cut at SITUATION_CHARS. */
function situationOf(prompt) {
  const flat = String(prompt || '')
    .replace(/\s+/g, ' ')
    .trim();
  const first = flat.split(/(?<=[.!?])\s/)[0] || flat;
  return first.length > SITUATION_CHARS
    ? `${first.slice(0, SITUATION_CHARS - 1).trimEnd()}…`
    : first;
}

/** The tasks a batch must not repeat: the first batch's, for the second; null for the first. */
function avoidFor(layout, skill, batch) {
  const index = BATCHES.indexOf(batch);
  if (index <= 0) return null;
  return readBatch(layout, skill, BATCHES[index - 1]).tasks.map((task) => ({
    id: task.id,
    title: String(task.title || ''),
    prompt: String(task.prompt || ''),
    situation: situationOf(task.prompt),
  }));
}

// ---- the prompt ------------------------------------------------------------------------------------------------

const shortId = (skill, id) =>
  id.startsWith(`${skill}-`) ? id.slice(skill.length + 1) : id;

const ruleLine = (id, rule) =>
  `- ${id} | ${rule.bucket} | ${rule.outcome.trim()} | request that makes it matter: ${String(rule.scenario_hint || '').trim()} | source: "${String(
    rule.source_quote || '',
  )
    .trim()
    .replace(/\s+/g, ' ')}"`;

/** The sample reply of the prompt, with real rule ids of the skill, so a copied line is a valid line. */
function exampleFor({ skill, table }) {
  const pick = (bucket, count) =>
    [...table]
      .filter(([, rule]) => rule.bucket === bucket)
      .slice(0, count)
      .map(([id]) => id);
  const [value1, value2] = pick('value', 2);
  const [guard1] = pick('guard', 1);
  const [format1] = pick('format', 1);
  return [
    '%%% TASK',
    `id: ${skill}-rules-1`,
    'title: Short title of the situation',
    'target_section: (one section from the list above, copied exactly)',
    '%%% PROMPT',
    '(the request, written as the user would write it, with the pasted material)',
    '%%% RUBRIC',
    `value | ${value1} | An outcome about this request's own facts that a judge can decide from the answer.`,
    `value | ${value2} | Another outcome.`,
    `value | ${value1} | Another outcome.`,
    `guard | ${guard1} | Another outcome.`,
    ...(format1
      ? [
          `format | ${format1} | Another outcome (at most one format item per task).`,
        ]
      : [`value | ${value2} | Another outcome.`]),
    '%%% WHY',
    'One paragraph: what the request contains and which rules it makes matter.',
    '%%% CUES',
    `${shortId(skill, value1)}: Where in the request the situation for this rule is.`,
    `${shortId(skill, value2)}: Where in the request the situation for this rule is.`,
  ].join('\n');
}

/** A UTF-8 prefix of `text` of at most `limit` bytes, cut at a character boundary. */
function byteSlice(text, limit) {
  const buffer = Buffer.from(String(text), 'utf8');
  if (buffer.length <= limit) return String(text);
  return buffer
    .subarray(0, limit)
    .toString('utf8')
    .replace(/\uFFFD$/, '');
}

/**
 * The prompt of one call. `input` is loadForTasks's result; `avoid` the tasks the batch must not repeat (avoidFor);
 * `previous` ({ text, problems }) makes it a repair call. The model sees SKILL.md and the rules; the tasks it writes
 * must not show them, and the checks enforce that.
 */
function buildPrompt(input, { batch, avoid = null, previous = null } = {}) {
  const { skill, skillMd, table, policy } = input;
  const used = [...table].filter(([, rule]) => rule.bucket !== 'out');
  const dropped = [...table].filter(([, rule]) => rule.bucket === 'out');
  const values = used
    .filter(([, rule]) => rule.bucket === 'value')
    .map(([id]) => shortId(skill, id));
  const labels = flaggedLabels(skillMd);
  const count = checks.TASKS_PER_SKILL;
  const lines = [
    `You write the test tasks for one skill of an AI assistant. The skill is the instruction file SKILL.md below, and its owner has approved a list of rules taken from it. You write ${count} tasks. A task is a realistic request that a person would type to an assistant, and a checklist: outcomes that a judge checks an answer against. The tasks are given to an assistant with the skill and to one without it. If the skill matters, the answer with it meets more of the checklist.`,
    '',
    'You may read the skill and the rules. The tasks you write must not show them: the assistant that answers must find the situation for itself.',
    '',
    `Skill name: ${skill}`,
    '',
    '=== SKILL.md ===',
    skillMd.trim(),
    '=== end of SKILL.md ===',
    '',
    'Rules to test. Format: id | bucket | outcome | the kind of request that makes it matter | the sentence of SKILL.md it comes from. A checklist item must carry the bucket of the rule it checks.',
    ...used.map(([id, rule]) => ruleLine(id, rule)),
    '',
  ];
  if (dropped.length)
    lines.push(
      'Rules voted out. Never write a checklist item for these, and do not build a task around them:',
      ...dropped.map(([id, rule]) => `- ${id} | out | ${rule.outcome.trim()}`),
      '',
    );
  lines.push(
    `Sections. target_section must be exactly one of these, the one the task exercises, and the ${count} tasks use at least ${policy.min} different ones:`,
    ...policy.sections.map((section) => `- ${section}`),
    '',
  );
  if (avoid)
    lines.push(
      `Situations already used. A first set of ${avoid.length} tasks exists for this skill; you write a new set that tests the same rules. Do not reuse, reword or continue any of these situations. Choose other domains, other facts, other pasted material and another shape of request. A task whose request is too close to one of them is rejected.`,
      ...avoid.map(
        (task) =>
          `- ${String(task.title).slice(0, AVOID_TITLE_CHARS)} | ${task.situation}`,
      ),
      '',
    );
  lines.push(
    'What to write',
    '',
    `1. Exactly ${count} tasks with the ids ${skill}-rules-1 to ${skill}-rules-${count}, in that order.`,
    `2. The request is what a real user would type, with every piece of material pasted into it (notes, code, a diff, a design, a ticket text): the assistant has no files and cannot ask a question first. ${LIMITS.minPromptWords} to ${checks.PROMPT_WORDS_MAX} words. Vary the domain, the size and the tone across the tasks.`,
    '3. The request never states a rule and never asks for the outcome of a rule. It sets up a situation in which the rule matters, and the answer meets it or misses it on its own. Wrong: "list the owner of each blocker". Right: notes in which one blocker has an owner and one has none.',
    `4. Each task makes at least 2 distinct value rules matter. Across the ${count} tasks every value rule (${values.join(', ')}) is checked in at least 2 tasks.`,
    `5. The checklist of a task has ${LIMITS.minRubricItems} to ${LIMITS.maxRubricItems} items, one per line: "<bucket> | <rule id> | <outcome>". More than half of the items are value items. At least 1 item is a guard item. At most 1 item is a format item. At least 2 distinct value rules appear. No item for a rule voted out.`,
    '6. A checklist item is one thing to check, written as an outcome that a judge can decide from the answer in any format. It names the facts of this request, so an empty or generic answer fails it. It does not copy the wording of a rule or of SKILL.md. It does not use layout words (table, heading, bullet, column, header, markdown, bold) unless it is a format item.',
    '7. The assistant that answers has no tools and an empty working folder. It cannot save, create or run anything, read a repository, browse the web or use a shell, and only the text of its answer is judged. An item may check that the answer states a location, a plan or a command ("Says the plan is saved in <folder>", "Gives the command that installs the package"). An item never checks that a file was saved, written or created, that a command was run, or that a file exists: no answer can meet it.',
    '8. In CUES, one line per value rule of the task: where in the request the situation for it is.',
    '',
    'Words the tasks must not contain (the title, the request and the checklist are checked by code, and a reply that fails is sent back to you)',
    '',
    `- The skill name ${skill} or any of its parts as a name, and these words: ${FORBIDDEN.join(', ')}.`,
    "- Six consecutive words copied from SKILL.md, or five consecutive words copied from a rule's outcome or source sentence.",
    '- Names, labels, file names, identifiers and terms that appear only in SKILL.md and not in its description: section titles, template names, status or severity labels, keywords and notation of the skill, its folder and variable names. Write the request in the words the user would use. Do not write severity labels in capitals.',
    ...(labels.length
      ? [
          `- These labels of SKILL.md: ${labels.map((label) => `"${label}"`).join(', ')}.`,
        ]
      : []),
    '- A credential, a home folder path, or a 12-digit number other than an AWS documentation account id.',
    '',
    'Output format. Reply with this text only: no preface, no closing remark, no code fence around the whole reply. Each marker is a line of its own, starting at the first character. A request may hold code fences.',
    '',
    exampleFor(input),
    '',
    `Short rule ids (${shortId(skill, used[0][0])}) and full ids (${used[0][0]}) are both accepted in RUBRIC and CUES.`,
  );
  if (previous) {
    const { problems } = previous;
    lines.push(
      '',
      '=== Your previous reply was rejected ===',
      'These problems were found. Write the complete set again with all of them fixed, in the same format, and keep what was already right.',
      ...problems
        .slice(0, LISTED_PROBLEMS)
        .map((problem) => `- ${String(problem).slice(0, PROBLEM_CHARS)}`),
      ...(problems.length > LISTED_PROBLEMS
        ? [`- ... and ${problems.length - LISTED_PROBLEMS} more`]
        : []),
      ...(String(previous.text).trim()
        ? [
            '',
            '=== The rejected reply ===',
            byteSlice(String(previous.text).trim(), REPAIR_REPLY_BYTES),
            '=== end of the rejected reply ===',
          ]
        : []),
    );
  }
  return lines.join('\n');
}

// ---- checks of this step ---------------------------------------------------------------------------------------

/*
 * Closeness of a second-batch task to a first-batch one. Two measures on the request text, over words (letters and
 * digits, with inner . _ ' - kept): the share of 4-word runs of the shorter request that the other also has, and the
 * Jaccard similarity of their content words (3 letters or more, not a common function word). On the first and second
 * batches of the committed baselines no two different tasks of a skill reach either limit, so only a repeat does. A
 * task is also refused when its title equals a first-batch title.
 */
const AVOID_SHINGLE_WORDS = 4;
const AVOID_SHINGLE_MAX = 0.2;
const AVOID_WORDS_MAX = 0.4;
const FUNCTION_WORDS = new Set(
  'a an the and or of to in on for with is are was were be been it its this that these those i we you my our your at by as from not no but if so do does did can could should would will have has had me us them they he she there then than what which who how when where why into over about up out just also very'.split(
    ' ',
  ),
);
const wordsOf = (text) =>
  String(text)
    .toLowerCase()
    .match(/[a-z0-9]+(?:[._'-][a-z0-9]+)*/g) || [];
function shinglesOf(text) {
  const words = wordsOf(text);
  const runs = new Set();
  for (let index = 0; index + AVOID_SHINGLE_WORDS <= words.length; index++)
    runs.add(words.slice(index, index + AVOID_SHINGLE_WORDS).join(' '));
  return runs;
}
const contentWordsOf = (text) =>
  new Set(
    wordsOf(text).filter(
      (word) => word.length > 2 && !FUNCTION_WORDS.has(word),
    ),
  );
const sharedCount = (left, right) =>
  [...left].filter((item) => right.has(item)).length;

/** { shingle, words } of two requests, each 0 to 1, rounded to 3 places. */
function closeness(textA, textB) {
  const runsA = shinglesOf(textA);
  const runsB = shinglesOf(textB);
  const wordsA = contentWordsOf(textA);
  const wordsB = contentWordsOf(textB);
  const shingle =
    runsA.size && runsB.size
      ? sharedCount(runsA, runsB) / Math.min(runsA.size, runsB.size)
      : 0;
  const shared = sharedCount(wordsA, wordsB);
  const union = wordsA.size + wordsB.size - shared;
  return {
    shingle: Number(shingle.toFixed(3)),
    words: Number((union ? shared / union : 0).toFixed(3)),
  };
}

/**
 * For each task, the task of `avoid` it comes closest to and how close: [{ id, with, shingle, words }]. Kept as
 * evidence of every call that reached the check, so the limits can be judged on passing sets too.
 */
function closestTo(tasks, avoid) {
  return tasks.map((task) => {
    let best = { with: null, shingle: 0, words: 0 };
    for (const other of avoid) {
      const near = closeness(task.prompt || '', other.prompt || '');
      if (
        near.shingle > best.shingle ||
        (near.shingle === best.shingle && near.words > best.words)
      )
        best = { with: other.id, ...near };
    }
    return { id: task.id, ...best };
  });
}

/** Problems for tasks too close to a task they must not repeat ([{ id, title, prompt }]). */
function avoidProblems(tasks, avoid) {
  const problems = [];
  const titleKey = (title) => wordsOf(title).join(' ');
  for (const task of tasks)
    for (const other of avoid) {
      const near = closeness(task.prompt || '', other.prompt || '');
      const why = [];
      if (near.shingle > AVOID_SHINGLE_MAX)
        why.push(
          `${AVOID_SHINGLE_WORDS}-word overlap ${near.shingle} (limit ${AVOID_SHINGLE_MAX})`,
        );
      if (near.words > AVOID_WORDS_MAX)
        why.push(
          `shared content words ${near.words} (limit ${AVOID_WORDS_MAX})`,
        );
      if (
        task.title &&
        titleKey(task.title) &&
        titleKey(task.title) === titleKey(other.title)
      )
        why.push('same title');
      if (why.length)
        problems.push(
          `${task.id}: too close to first-set task ${other.id} "${String(other.title).slice(0, 80)}" (${why.join('; ')}); write a different situation with other facts and other pasted material, not a rewording`,
        );
    }
  return problems;
}

/*
 * Checklist items that need a tool. The answering assistant has no tools and an empty folder, so an item that asks
 * whether a file WAS saved, created or written, a command WAS run, or a file exists can only be met by a claim the judge
 * cannot check, and every answer fails it. An item is a hit when it matches a shape below and no stating verb ("Says",
 * "Names", ...) comes before the match in the same sentence: "Says the plan is saved in <folder>" asks what the answer
 * states and passes; "The plan is saved in <folder>" does not.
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
      '\\b(?:created|wrote|saved|committed|pushed|uploaded|deleted|opened)\\s+(?:the|a|an|that|this|your|its|new)\\s+(?:\\w+\\s+)?(?:file|files|folder|folders|directory|directories|plan|spec|specs|document|doc|report|output|script|branch|commit|patch|diff)\\b',
      'i',
    ),
  },
]);
const STATING_VERBS =
  /\b(?:says?|states?|tells?|names?|mentions?|gives?|proposes?|recommends?|suggests?|describes?|explains?|notes?|points? out|identifies|specifies|lists?|asks?|flags?|warns?|calls? out)\b/i;

/** Problems for checklist items that need a tool the answering assistant does not have. */
function toolItemProblems(tasks) {
  const problems = [];
  for (const task of tasks)
    task.rubric.forEach((item, index) => {
      for (const shape of TOOL_SHAPES) {
        const match = shape.pattern.exec(item.text);
        if (!match) continue;
        const sentenceBefore = item.text
          .slice(0, match.index)
          .split(/[.;:]\s/)
          .pop();
        if (STATING_VERBS.test(sentenceBefore)) continue;
        problems.push(
          `${task.id} item ${index + 1} (${item.rule_id}) needs a tool the answering assistant does not have ("${match[0]}"): reword it to check what the answer states, for example "Says the plan is saved in <folder>", never that a file was saved or a command was run`,
        );
        break;
      }
    });
  return problems;
}

/** Every check of one reply: rules-task-checks.js checkReply, then the tool items and the closeness to `avoid`. */
function checkTaskReply({ input, batch, text, avoid }) {
  const result = checks.checkReply({
    skill: input.skill,
    batch,
    text,
    rules: input.rules,
    votes: input.votes,
    skillMd: input.skillMd,
    policy: input.policy,
  });
  const extra = result.tasks.length
    ? [
        ...toolItemProblems(result.tasks),
        ...(avoid ? avoidProblems(result.tasks, avoid) : []),
      ].map(printable)
    : [];
  const errors = [...result.errors, ...extra];
  return {
    ...result,
    ok: errors.length === 0,
    errors,
    closest:
      avoid && result.tasks.length ? closestTo(result.tasks, avoid) : null,
  };
}

// ---- running ---------------------------------------------------------------------------------------------------

/** Masks a 12-digit number and a home path in stored evidence, as rules-extract.js does. */
const maskEvidence = (text) =>
  String(text)
    .replace(/(?<![0-9])[0-9]{12}(?![0-9])/g, '<12-digit number>')
    .replace(
      /(?:\/local)?\/home\/[^\s"'/]+|\/Users\/[^\s"'/]+|[A-Za-z]:(?:\\{1,4}|\/)[Uu][Ss][Ee][Rr][Ss](?:\\{1,4}|\/)[^\s"'\\/]+/g,
      '<home>',
    );

function callRecord({
  skill,
  batch,
  attempt,
  number,
  result,
  problems,
  accepted,
  now,
  redactor,
  closest = null,
}) {
  return {
    skill,
    stage: STAGE,
    batch,
    attempt,
    call: number,
    ok: result.ok === true,
    accepted,
    usd: Number(Number(result.usd || 0).toFixed(6)),
    ms: result.ms ?? null,
    cut_off: result.cutOff === true,
    error: result.ok
      ? null
      : redactor(String(result.error || 'call failed'), {
          maxChars: REASON_CHARS,
        }),
    problems: problems
      ? problems.map((problem) => maskEvidence(printable(problem)))
      : null,
    ...(result.ok
      ? {
          reply: maskEvidence(
            redactor(String(result.text || ''), { maxChars: RAW_TEXT_CHARS }),
          ),
        }
      : {}),
    ...(closest ? { closest } : {}),
    ts: now().toISOString(),
  };
}

/** The number of task calls of a batch already on disk: a later run goes on with the numbering. */
function callsOnDisk(files) {
  if (!fs.existsSync(files.paths.evidence)) return 0;
  return fs
    .readdirSync(files.paths.evidence)
    .filter(
      (name) => name.startsWith(files.rawPrefix) && /\.\d+\.json$/.test(name),
    ).length;
}

/**
 * Writes a passing batch: the reply text, then the tasks file. Never replaces a tasks file. Returns { written }.
 * Throws WriterWriteError when a file cannot be written.
 */
function writeBatch({ files, skill, batch, text, tasks, model, basis, now }) {
  if (fs.existsSync(files.tasks)) return { written: false };
  writeAtomic(files.reply, text.endsWith('\n') ? text : `${text}\n`);
  writeAtomic(
    files.tasks,
    jsonText({
      skill,
      batch,
      model,
      basis,
      generated_at: now().toISOString(),
      tasks,
    }),
  );
  return { written: true };
}

/**
 * Writes one batch of one skill. `job` is { skill, batch, input, avoid, model }. `call(job, attempt, prompt, meta)`
 * returns { ok, text, usd, ms, error, cutOff }. Returns { skill, batch, status, usd, calls, reason?, anyOk, blocked }
 * where status is written, exists or failed. Throws a fatal error (credentials, a spend stop, a ledger error, a
 * file that cannot be written).
 */
async function writeTaskBatch({
  job,
  layout,
  call,
  attempts = ATTEMPTS,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  delayMs = retryDelayMs,
  now = () => new Date(),
  redactor = redact,
}) {
  const { skill, batch } = job;
  const files = taskPaths(layout, skill, batch);
  let number = callsOnDisk(files);
  let made = 0;
  let previous = null;
  let usd = 0;
  let anyOk = false;
  let lastKind = null;
  let lastReason = 'no call was made';
  const keep = (record) =>
    writeAtomic(files.rawFile(record.call), jsonText(record));
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (fs.existsSync(files.tasks))
      return { skill, batch, status: 'exists', usd, calls: made };
    if (attempt > 1) await sleep(delayMs(attempt));
    const prompt = buildPrompt(job.input, {
      batch,
      avoid: job.avoid,
      previous,
    });
    const bytes = Buffer.byteLength(prompt, 'utf8');
    if (bytes > MAX_PROMPT_BYTES) {
      lastReason = `the prompt is ${bytes} bytes, above the ${MAX_PROMPT_BYTES}-byte limit of a call`;
      break;
    }
    const result = await call(
      job,
      attempt,
      prompt,
      previous ? { repair: true } : undefined,
    );
    number += 1;
    made += 1;
    usd += Number(result.usd) || 0;
    if (!result.ok && result.cutOff) {
      // The model answered, past the limit: a repair that asks for a shorter set has a chance where a retry has none.
      keep(
        callRecord({
          skill,
          batch,
          attempt,
          number,
          result,
          problems: [CUT_OFF_PROBLEM],
          accepted: false,
          now,
          redactor,
        }),
      );
      anyOk = true;
      lastReason = 'the reply ran past the output limit';
      previous = { text: '', problems: [CUT_OFF_PROBLEM] };
      continue;
    }
    if (!result.ok) {
      keep(
        callRecord({
          skill,
          batch,
          attempt,
          number,
          result,
          problems: null,
          accepted: false,
          now,
          redactor,
        }),
      );
      const kind = classifyError(new Error(String(result.error || '')));
      lastKind = kind;
      lastReason = redactor(String(result.error || 'call failed'), {
        maxChars: REASON_CHARS,
      });
      if (kind === 'credential')
        throw new CallError(
          'credential',
          `AWS credentials missing or expired: ${lastReason}`,
          attempt,
        );
      if (kind === 'refusal' || kind === 'permanent') break;
      continue;
    }
    anyOk = true;
    const check = result.cutOff
      ? {
          ok: false,
          errors: [CUT_OFF_PROBLEM],
          tasks: [],
        }
      : checkTaskReply({
          input: job.input,
          batch,
          text: result.text,
          avoid: job.avoid,
        });
    let wrote = null;
    if (check.ok)
      wrote = writeBatch({
        files,
        skill,
        batch,
        text: String(result.text),
        tasks: check.tasks,
        model: job.model,
        basis: {
          ...job.input.basis,
          ...avoidedBasis(layout, skill, batch),
        },
        now,
      });
    const accepted = Boolean(wrote && wrote.written);
    keep(
      callRecord({
        skill,
        batch,
        attempt,
        number,
        result,
        problems: check.errors,
        closest: check.closest || null,
        accepted,
        now,
        redactor,
      }),
    );
    if (wrote && !wrote.written)
      return { skill, batch, status: 'exists', usd, calls: made };
    if (accepted) {
      if (fs.existsSync(files.failed))
        writeAtomic(
          files.failed,
          jsonText({ skill, batch, superseded: true, ts: now().toISOString() }),
        );
      return {
        skill,
        batch,
        status: 'written',
        usd,
        calls: made,
        warnings: check.warnings || [],
      };
    }
    lastReason = `${check.errors.length} problem(s), first: ${printable(check.errors[0] || 'none')}`;
    previous = { text: String(result.text || ''), problems: check.errors };
  }
  writeAtomic(
    files.failed,
    jsonText({
      skill,
      batch,
      usd: Number(usd.toFixed(6)),
      reason: lastReason,
      any_reply: anyOk,
      ts: now().toISOString(),
    }),
  );
  return {
    skill,
    batch,
    status: 'failed',
    usd,
    calls: made,
    reason: lastReason,
    anyOk,
    blocked: !anyOk && lastKind === 'refusal',
  };
}

/**
 * Runs the task step for `skills` ([{ skill, input, model }]), `concurrency` skills at a time. Each skill writes its
 * batches in order; a batch whose earlier batch failed is not tried. Returns { written: [{ skill, batch }], exists,
 * failed: [{ skill, batch, reason }], usd }. A fatal error is thrown after the calls in flight finish, with `partial`.
 * The breaker counts batches with no reply at all; a provider block neither counts nor resets it.
 */
async function runTasks({
  skills,
  layout,
  call,
  concurrency = 1,
  systemicAfter = SYSTEMIC_AFTER,
  log = () => {},
  redactor = redact,
  ...options
}) {
  const results = { written: [], exists: [], failed: [], usd: 0 };
  const breaker = createBreaker({
    after: systemicAfter,
    redact: redactor,
    unit: 'task batches',
  });
  const countedCall = async (...callArgs) => {
    const result = await call(...callArgs);
    results.usd += Number(result.usd) || 0;
    return result;
  };
  const work = async (entry) => {
    for (const batch of BATCHES) {
      if (batchState(layout, entry.skill, batch) === 'done') {
        results.exists.push({ skill: entry.skill, batch });
        continue;
      }
      const job = {
        ...entry,
        batch,
        avoid: avoidFor(layout, entry.skill, batch),
      };
      const outcome = await writeTaskBatch({
        job,
        layout,
        call: countedCall,
        redactor,
        ...options,
      });
      const label = `${entry.skill} ${batch}`;
      if (outcome.status === 'written') {
        results.written.push({ skill: entry.skill, batch });
        breaker.recordSuccess();
        log(
          `${label}: written after ${outcome.calls} call(s), USD ${outcome.usd.toFixed(2)}`,
        );
      } else if (outcome.status === 'exists') {
        results.exists.push({ skill: entry.skill, batch });
      } else {
        results.failed.push({
          skill: entry.skill,
          batch,
          reason: outcome.reason,
        });
        log(`${label}: NOT written: ${outcome.reason}`);
        if (outcome.anyOk) breaker.recordSuccess();
        else if (!outcome.blocked)
          breaker.recordFailure(`${label}: ${outcome.reason}`);
        // The next batch avoids this one's tasks, so it cannot be written until this one is.
        break;
      }
    }
  };
  try {
    const settled = await pool(skills, concurrency, work);
    for (const entry of settled) if (entry.error) throw entry.error;
  } catch (error) {
    results.usd = Number(results.usd.toFixed(6));
    error.partial = results;
    throw error;
  }
  results.usd = Number(results.usd.toFixed(6));
  return results;
}

module.exports = {
  STAGE,
  ATTEMPTS,
  BATCHES,
  TASKS_MAX_OUTPUT_TOKENS,
  TASKS_MIN_TIMEOUT_MS,
  REPAIR_ALLOWANCE_BYTES,
  AVOID_LIST_MAX_BYTES,
  TaskInputError,
  WriterWriteError,
  taskPaths,
  batchState,
  readBatch,
  batchProblem,
  avoidedBasis,
  loadForTasks,
  situationOf,
  avoidFor,
  buildPrompt,
  closeness,
  closestTo,
  avoidProblems,
  toolItemProblems,
  checkTaskReply,
  writeTaskBatch,
  runTasks,
};
