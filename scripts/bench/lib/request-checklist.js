// SPDX-License-Identifier: Apache-2.0
/**
 * The request-only checklist of reading A: a checklist written by a model that never sees the skill.
 *
 * Why. The rules checklist of reading B is built from the skill's rules, so the `with` answer holds the answer key:
 * it can meet items that only the skill's own conventions create. The request-only checklist is written from the
 * request text alone. The judges then score the same stored answers against it the way they score reading B, so the
 * gap it shows is the gap on what the requester asked for.
 *
 * What the writer is given (requestOnlyInput, buildPrompt). The request text, with any reference to the skill, a
 * skill file, a rule id or a `bench:` name stripped, and the NUMBER of items: the length of the task's rules
 * checklist, so both checklists of a task are the same length. The rules checklist's items, the task's title,
 * target section and why_skill_matters, rule ids, rule quotes, the skill name and SKILL.md are inputs of no function
 * here. A test proves it with a task that records every property read.
 *
 * File per task, layout.checklistFile(skill, batch, task):
 *   { kind, checklist_version, prompt_sha256, writer_model, request_sha256, items_sha256, skill, batch, task_id,
 *     item_count, copied_from?, request, items, attempt, usd, ms, created_at }
 * `request_sha256` is the digest of the stripped request the writer saw (the stored `request`), `items_sha256` the
 * digest of the stored `items` (provenance.js checklistSha256), `prompt_sha256` the digest of the writer prompt
 * file (prompts/checklist-prompt.request-only.v2.md). A file is current only when the version, the writer model,
 * the item count and the prompt and request digests match today's, the stored request and items match their own
 * digests, and the items pass the checks (checklistCurrent), so an edited request, items, template or writer model
 * makes it stale instead of silently reused. Two tasks with the same stripped request and item count (the dose
 * ladder's doses share their tasks) share one writer call; the later ones are written as copies, which name the task
 * they copy in `copied_from`.
 *
 * Retries. A failed call or a reply that fails the checks is retried, up to ATTEMPTS calls, with a growing pause.
 * A reply is read only when the call succeeded: a failed call's text is never parsed. When the provider blocks the
 * reply, one more call confirms the block (a retry gives the same block), and the task is reported as refused: a
 * person records it in the exclusions file with a reason and date, and it is left out of reading A only. A
 * credential error, a spend stop and a ledger error stop the job (finished checklists are kept), and so do 4 tasks in
 * a row whose every call failed with a temporary error (a timeout, throttling). A call that can never work (access
 * denied, an invalid model id) and a provider block are reported for their task and do not count toward that stop, so
 * a writer model that cannot be used makes one call per task, bounded by the spend limits.
 *
 * The repair call. A reply that fails ONLY on item length (an item under 12 or over 400 characters; the count, the
 * repeats and the JSON shape are fine) is not thrown away: the writer makes ONE follow-up call per checklist with the
 * same writer prompt, its own rejected reply, the list of the items that were out of range, and a fixed note
 * (prompts/checklist-repair.request-only.v1.md). The repaired reply goes through the same checks with the same
 * limits. A checklist written that way records `repaired: true`, `repair_prompt_sha256` and
 * `repair_original_rejection`; the keys are absent otherwise and are not part of checklistCurrent. A copy of a
 * repaired checklist holds no repair keys: `copied_from` names the file that says how the items were obtained. The
 * writer still sees only the request and its own earlier output: the same blocked-reference checks run over the
 * whole repair prompt before the call. A wrong count, a repeated item or a malformed reply gets no repair, only a
 * normal retry. The repair is projected (estimateCall) and counted in the worst case of the projection.
 *
 * This module starts no process: the job passes the call in (createWriterCall over opencode.js judgeCall, which
 * books every call in the spend ledger).
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const { settledCost, reservationFor } = require('./ledger');
const { callCost } = require('./cost-profile');
const { CALL_KINDS } = require('./opencode');
const { pool } = require('./pool');
const { sha256, checklistSha256 } = require('./provenance');
const { JsonFileError, readJsonFile } = require('./read-file');
const { redact } = require('./redact');
const {
  ATTEMPTS,
  MAX_REFUSALS,
  SYSTEMIC_AFTER,
  CallError,
  classifyError,
  createBreaker,
  retryDelayMs,
} = require('./retry');
const { DEFAULT_SETTINGS } = require('./sanitize');
const { supersede } = require('./supersede');
const { topLevelKeys } = require('./judge-scale');

/** The `kind` of every checklist file. */
const CHECKLIST_KIND = 'request-checklist';
/** Bump when the checklist file's meaning changes; a file with another version is stale. */
const CHECKLIST_VERSION = 2;
/** Ledger label prefix of every call of this job. */
const STAGE = 'checklist';
/**
 * The item count a task may ask for. It is always the length of the task's rules checklist, which the task file
 * format holds to 5 to 8 items (formats.js LIMITS, which is not exported); a count outside that range means the task
 * did not pass the format checks. A test checks both validators at every boundary, so a change to one fails there.
 */
const ITEM_COUNT = Object.freeze({ min: 5, max: 8 });
/**
 * The length of one item, in characters after spacing is collapsed: the same limit as a rules checklist item
 * (formats.js LIMITS, checked against this one at its boundaries by a test). The repair prompt file states the same
 * range in words; a test compares the two.
 */
const ITEM_CHARS = Object.freeze({ min: 12, max: 400 });
const REASON_CHARS = 300;

const PROMPTS_DIR = path.join(__dirname, '..', 'prompts');
const PLACEHOLDER_PATTERN = /\{\{([A-Za-z0-9_]+)\}\}/g;
const LICENSE_LINE_PATTERN =
  /^<!-- SPDX-License-Identifier: Apache-2\.0 -->\n\n/;

/**
 * A prompt file: { path, text, sha256 }. The license line is dropped, so the writer never sees it, and the sha is
 * the hash of the file bytes as stored, so any edit makes the checklists written with it stale. The placeholders
 * must be exactly `placeholders`. A new wording is a new file with the next version number, never an edit.
 */
function loadTemplate(file, placeholders) {
  const raw = fs.readFileSync(file);
  const text = raw
    .toString('utf8')
    .replace(LICENSE_LINE_PATTERN, '')
    .replace(/\n$/, '');
  const names = new Set(
    [...text.matchAll(PLACEHOLDER_PATTERN)].map((match) => match[1]),
  );
  if (
    names.size !== placeholders.length ||
    !placeholders.every((name) => names.has(name))
  )
    throw new Error(
      `${file}: the placeholders must be exactly ${placeholders.map((name) => `{{${name}}}`).join(', ')}`,
    );
  if (text.replace(PLACEHOLDER_PATTERN, '').includes('{{'))
    throw new Error(`${file}: malformed placeholder (a stray "{{")`);
  return { path: file, text, sha256: sha256(raw) };
}

const WRITER_TEMPLATE_FILE = path.join(
  PROMPTS_DIR,
  'checklist-prompt.request-only.v2.md',
);
const WRITER_TEMPLATE = loadTemplate(WRITER_TEMPLATE_FILE, [
  'request',
  'count',
]);
const WRITER_PROMPT_SHA256 = WRITER_TEMPLATE.sha256;
/**
 * The writer prompts by version (D-473): 2 is the default; 3 adds a rule that keeps every item inside what the request
 * asks for. A run gets v3 only when its settings name `checklist_prompt_version: 3`, so v2 checklists stay current.
 */
const WRITER_TEMPLATES = {
  2: WRITER_TEMPLATE,
  3: loadTemplate(path.join(PROMPTS_DIR, 'checklist-prompt.request-only.v3.md'), ['request', 'count']),
};
/** The writer template of `version` (undefined or null is 2); any other version throws. */
function writerTemplate(version) {
  const template = WRITER_TEMPLATES[version ?? 2];
  if (!template) throw new Error(`checklist prompt version ${version}: there is no such writer prompt (2 or 3)`);
  return template;
}
/**
 * The repair call's prompt: the writer prompt, the writer's own rejected reply, the items that were out of range,
 * and the fixed note.
 */
const REPAIR_TEMPLATE_FILE = path.join(
  PROMPTS_DIR,
  'checklist-repair.request-only.v1.md',
);
const REPAIR_TEMPLATE = loadTemplate(REPAIR_TEMPLATE_FILE, [
  'prompt',
  'previous',
  'listed',
]);
const REPAIR_PROMPT_SHA256 = REPAIR_TEMPLATE.sha256;

// ---- the request-only input ------------------------------------------------------------------------------------

const escapeRegExp = (text) =>
  String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const NAME_BOUNDARY_BEFORE = '(?<![A-Za-z0-9])';
const NAME_BOUNDARY_AFTER = '(?![A-Za-z0-9])';
const PLUGIN = DEFAULT_SETTINGS.plugin;

/**
 * The spellings of a skill name that must not reach the writer: the `bench:` name and,
 * for a name of two or more words, the identifier with hyphens or underscores. A name of one word ("verification")
 * is also an ordinary word, and the spaced form of a longer name ("code review") is ordinary language: neither is
 * stripped, because that would damage a request that is simply about code review. The task validator refuses a
 * request that uses either as a name.
 */
function skillNameVariants(skill) {
  const name = String(skill || '').trim();
  if (!name) return [];
  const words = name.split(/[-_\s]+/).filter(Boolean);
  const identifiers =
    words.length > 1 ? [name, words.join('-'), words.join('_')] : [];
  return [...new Set([...identifiers, `${PLUGIN}:${name}`])];
}

const nameRegExp = (name, flags) =>
  new RegExp(
    `${NAME_BOUNDARY_BEFORE}${escapeRegExp(name)}${NAME_BOUNDARY_AFTER}`,
    flags,
  );
const PLUGIN_NAME = new RegExp(
  `${NAME_BOUNDARY_BEFORE}${escapeRegExp(PLUGIN)}:[A-Za-z0-9][A-Za-z0-9._-]*`,
  'gi',
);
const SKILLS_PATH =
  /(?<![A-Za-z0-9])\.?(?:claude|konductor)\/skills\/[A-Za-z0-9][A-Za-z0-9._-]*(?:\/SKILL\.md)?/gi;
const SKILL_FILE =
  /(?<![A-Za-z0-9])(?:[A-Za-z0-9._-]+\/)*SKILL\.md(?![A-Za-z0-9])/g;
const BARE_RULE_ID = /(?<=\brules?\s)#?r\d{1,3}(?![A-Za-z0-9])/gi;

/**
 * Removes from a request every reference to the skill, a skill file or a rule, and returns { text, removed }. It
 * takes out: the skill's identifier spellings (skillNameVariants), any `bench:<name>`, SKILL.md and paths to it, a
 * `.claude/skills/<name>` path, rule ids (`<skill>-r07`, an id given in `ruleIds`, or a bare `r07` after the word
 * rule). A reference that is all there is between a pair of parentheses takes the parentheses with it, and the
 * spaces and punctuation it leaves are closed; parentheses that held nothing to start with (the `()` of a function
 * name) stay. A valid task holds none of these (the task validator refuses them): this is the second line, not the
 * first.
 */
function stripReferences(text, { skill = '', ruleIds = [] } = {}) {
  let out = String(text === null || text === undefined ? '' : text);
  let removed = 0;
  const drop = (pattern) => {
    const wrapped = new RegExp(
      `\\(\\s*(?:${pattern.source})\\s*\\)|${pattern.source}`,
      pattern.flags,
    );
    out = out.replace(wrapped, () => {
      removed += 1;
      return '';
    });
  };
  const ids = [...new Set((ruleIds || []).map(String).filter(Boolean))].sort(
    (a, b) => b.length - a.length,
  );
  for (const id of ids) drop(new RegExp(escapeRegExp(id), 'gi'));
  // Paths first, so a skill name inside a path goes with the whole path.
  drop(SKILLS_PATH);
  drop(SKILL_FILE);
  if (skill) {
    drop(
      new RegExp(
        `${NAME_BOUNDARY_BEFORE}${escapeRegExp(skill)}-r\\d{1,3}${NAME_BOUNDARY_AFTER}`,
        'gi',
      ),
    );
    for (const variant of skillNameVariants(skill).sort(
      (a, b) => b.length - a.length,
    ))
      drop(nameRegExp(variant, 'gi'));
  }
  drop(PLUGIN_NAME);
  drop(BARE_RULE_ID);
  if (removed) {
    out = out
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/[ \t]+([.,;:!?)])/g, '$1')
      .replace(/[ \t]+\n/g, '\n');
  }
  return { text: out, removed };
}

/**
 * What makes a text unsafe to hand to the writer; an empty list means clean. `subject` names the text in each
 * problem: the request by default, the whole repair prompt when that is what is checked.
 */
function findRequestProblems(
  text,
  { skill = '', ruleIds = [], subject = 'the request' } = {},
) {
  const problems = [];
  const source = String(text);
  if (!source.trim()) problems.push(`${subject} is empty`);
  for (const variant of skillNameVariants(skill))
    if (nameRegExp(variant, 'i').test(source))
      problems.push(`${subject} still names the skill ("${variant}")`);
  for (const id of ruleIds || [])
    if (id && source.toLowerCase().includes(String(id).toLowerCase()))
      problems.push(`${subject} still holds the rule id ${id}`);
  if (/SKILL\.md/.test(source))
    problems.push(`${subject} still mentions SKILL.md`);
  if (
    new RegExp(
      `${NAME_BOUNDARY_BEFORE}${escapeRegExp(PLUGIN)}:[A-Za-z0-9]`,
      'i',
    ).test(source)
  )
    problems.push(`${subject} still holds a ${PLUGIN}: reference`);
  return problems;
}

/**
 * The one place a task is read for the writer. It reads `task.id`, `task.prompt` and the LENGTH of `task.rubric`,
 * nothing else: not an item, the title, target_section, why_skill_matters or anything a later format adds. `skill`
 * and `ruleIds` are used only to strip references from the request; they are not inputs of buildPrompt.
 * Throws when the stripped request is still not clean or the item count is outside ITEM_COUNT.
 * Returns { task_id, request, request_sha256, item_count, removed }.
 */
function requestOnlyInput(task, { skill = '', ruleIds = [], promptVersion } = {}) {
  const taskId = task.id;
  const { text, removed } = stripReferences(task.prompt, { skill, ruleIds });
  const problems = findRequestProblems(text, { skill, ruleIds });
  if (problems.length) throw new Error(`${taskId}: ${problems.join('; ')}`);
  const rubric = task.rubric;
  const itemCount = Array.isArray(rubric) ? rubric.length : null;
  if (
    !Number.isInteger(itemCount) ||
    itemCount < ITEM_COUNT.min ||
    itemCount > ITEM_COUNT.max
  )
    throw new Error(
      `${taskId}: the rules checklist has ${itemCount === null ? 'no' : itemCount} items; a request-only checklist is written for ${ITEM_COUNT.min} to ${ITEM_COUNT.max}`,
    );
  return {
    task_id: taskId,
    request: text,
    request_sha256: sha256(text),
    item_count: itemCount,
    removed,
    // The writer prompt version (settings checklist_prompt_version, D-473): it picks the prompt and its sha.
    prompt_version: promptVersion ?? 2,
  };
}

// ---- the prompt and its reply ----------------------------------------------------------------------------------

/**
 * The writer prompt for one request. Its only inputs are the request text and the item count, so nothing else can
 * be in it. Single-pass substitution: a request that holds the text "{{count}}" is not expanded.
 */
function buildPrompt({ request, itemCount, version }) {
  if (!Number.isInteger(itemCount) || itemCount < 1)
    throw new TypeError('buildPrompt: itemCount must be a whole number');
  const values = {
    request: String(request).trim(),
    count: `exactly ${itemCount}`,
  };
  return writerTemplate(version).text.replace(
    PLACEHOLDER_PATTERN,
    (_match, name) => values[name],
  );
}

/**
 * Every fault of a list of items, in this order: the count, then each item's length, then each repeat (ignoring
 * case). Each fault is { kind: 'count' | 'length' | 'repeat', index (0-based, items only), length ('length' only),
 * text }.
 */
function itemIssues(items, { itemCount }) {
  const issues = [];
  if (items.length !== itemCount)
    issues.push({
      kind: 'count',
      text: `${items.length} items, want exactly ${itemCount}`,
    });
  items.forEach((item, index) => {
    if (item.length < ITEM_CHARS.min || item.length > ITEM_CHARS.max)
      issues.push({
        kind: 'length',
        index,
        length: item.length,
        text: `item ${index + 1} has ${item.length} characters, want ${ITEM_CHARS.min} to ${ITEM_CHARS.max}`,
      });
  });
  const seen = new Set();
  items.forEach((item, index) => {
    const key = item.toLowerCase();
    if (seen.has(key))
      issues.push({
        kind: 'repeat',
        index,
        text: `item ${index + 1} repeats an earlier item`,
      });
    seen.add(key);
  });
  return issues;
}

const itemProblems = (items, { itemCount }) =>
  itemIssues(items, { itemCount }).map((issue) => issue.text);

// One fence around the whole trimmed reply, read the way the judge reply parser reads it (judge-scale.js): a fenced
// reply is read like the same reply without the fence, and a repeated key is refused.
const WHOLE_REPLY_FENCE = /^```(?:json)?[ \t]*\n([\s\S]*)\n[ \t]*```$/;

/**
 * Reads a writer reply: { items, problems }. `items` is null when the reply is not one JSON object whose only field
 * is an `items` array of strings; each item has its spacing collapsed. The caller has already checked that the call
 * succeeded: an error text is never passed here.
 */
function readReply(text, { itemCount }) {
  const malformed = (problem) => ({ items: null, problems: [problem] });
  const trimmed = String(text || '').trim();
  if (!trimmed) return malformed('the reply is empty');
  const fence = WHOLE_REPLY_FENCE.exec(trimmed);
  const body = fence ? fence[1] : trimmed;
  let reply;
  try {
    reply = JSON.parse(body);
  } catch {
    return malformed('the reply is not one JSON object');
  }
  if (
    !reply ||
    typeof reply !== 'object' ||
    Array.isArray(reply) ||
    !Array.isArray(reply.items) ||
    Object.keys(reply).length !== 1
  )
    return malformed(
      'the reply is not a JSON object with only an "items" array',
    );
  // JSON.parse keeps the last of two equal keys, so a second "items" would replace the first one unseen.
  const keys = topLevelKeys(body);
  if (new Set(keys).size !== keys.length)
    return malformed('the reply repeats the "items" field');
  if (!reply.items.every((item) => typeof item === 'string'))
    return malformed('every item must be a string');
  const items = reply.items.map((item) => item.replace(/\s+/g, ' ').trim());
  return { items, problems: itemProblems(items, { itemCount }) };
}

/**
 * Whether a list of items fails ONLY on item length, the one fault a repair call can fix, and which items are out of
 * range: { lengthOnly, bad: [{ index (0-based), length }] }. A wrong count or a repeated item, with or without a
 * length fault, is not length only.
 */
function lengthFailures(items, { itemCount }) {
  const issues = itemIssues(items, { itemCount });
  const bad = issues
    .filter((issue) => issue.kind === 'length')
    .map((issue) => ({ index: issue.index, length: issue.length }));
  return { lengthOnly: bad.length > 0 && issues.length === bad.length, bad };
}

/**
 * The prompt of the repair call. Inputs: the request and the count (the writer prompt, unchanged), the writer's own
 * rejected `items`, and `bad` (lengthFailures) naming which of them were out of range. Nothing else can get in.
 * Single-pass substitution, like buildPrompt.
 */
function buildRepairPrompt({ request, itemCount, items, bad, version }) {
  const values = {
    prompt: buildPrompt({ request, itemCount, version }),
    previous: JSON.stringify({ items }),
    listed: bad
      .map(
        (entry) => `- item ${entry.index + 1} has ${entry.length} characters`,
      )
      .join('\n'),
  };
  return REPAIR_TEMPLATE.text.replace(
    PLACEHOLDER_PATTERN,
    (_match, name) => values[name],
  );
}

// ---- files -----------------------------------------------------------------------------------------------------

const isPlainObject = (value) =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value) => typeof value === 'string' && value.trim() !== '';
const isSha256 = (value) =>
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const isCountOrNull = (value) =>
  value === null || (Number.isFinite(value) && value >= 0);
const RECORD_FIELDS = Object.freeze({
  kind: (value) => value === CHECKLIST_KIND,
  checklist_version: Number.isInteger,
  prompt_sha256: isSha256,
  writer_model: isText,
  request_sha256: isSha256,
  items_sha256: isSha256,
  skill: isText,
  batch: isText,
  task_id: isText,
  item_count: Number.isInteger,
  request: isText,
  items: (value) =>
    Array.isArray(value) && value.length > 0 && value.every(isText),
  attempt: (value) => value === null || Number.isInteger(value),
  usd: (value) => Number.isFinite(value) && value >= 0,
  ms: isCountOrNull,
  created_at: isText,
});
const OPTIONAL_RECORD_FIELDS = Object.freeze({
  copied_from: isText,
  repaired: (value) => value === true,
  repair_prompt_sha256: isSha256,
  repair_original_rejection: isText,
});

/**
 * The checklist file at `file`, or null when it is absent, not JSON, or not a checklist record: a missing or mistyped
 * field, or a field this format does not have. Any other read failure (an I/O error, a folder where the file should
 * be) is thrown: it says nothing about the file, and reading it as absent would have the next plan pay for a
 * checklist that is already there. Whether the file is current is checklistCurrent's question.
 */
function readChecklistFile(file) {
  let record;
  try {
    record = readJsonFile(file);
  } catch (error) {
    if (error instanceof JsonFileError || (error && error.code === 'ENOENT'))
      return null;
    throw error;
  }
  if (!isPlainObject(record)) return null;
  for (const [field, isValid] of Object.entries(RECORD_FIELDS))
    if (!Object.hasOwn(record, field) || !isValid(record[field])) return null;
  for (const field of Object.keys(record))
    if (
      !Object.hasOwn(RECORD_FIELDS, field) &&
      !(
        Object.hasOwn(OPTIONAL_RECORD_FIELDS, field) &&
        OPTIONAL_RECORD_FIELDS[field](record[field])
      )
    )
      return null;
  return record;
}

/**
 * True when `record` was written for `input` (requestOnlyInput) by `model` with today's writer prompt and version,
 * its stored request and items still match their digests, and the items pass the checks for the item count.
 */
function checklistCurrent(record, input, model) {
  return (
    !!record &&
    record.kind === CHECKLIST_KIND &&
    record.checklist_version === CHECKLIST_VERSION &&
    record.prompt_sha256 === writerTemplate(input.prompt_version).sha256 &&
    record.writer_model === model &&
    record.task_id === input.task_id &&
    record.request_sha256 === input.request_sha256 &&
    record.request_sha256 === sha256(record.request) &&
    record.items_sha256 === checklistSha256(record.items) &&
    record.item_count === input.item_count &&
    itemProblems(record.items, { itemCount: input.item_count }).length === 0
  );
}

const roundUsd = (usd) => Number(Number(usd || 0).toFixed(6));

/**
 * The file content of an accepted checklist. `copiedFrom` is the task id whose reply it reuses, for a copy. `repair`
 * ({ reason }) is given when the items come from the repair call: the record then also holds `repaired: true`, the
 * sha of the repair prompt and the reason the first reply was rejected. These keys say how the items were obtained,
 * not whether the file is current, so checklistCurrent does not read them. A copy is never given them.
 */
function checklistRecord({
  job,
  items,
  model,
  attempt = null,
  usd = 0,
  ms = null,
  copiedFrom = null,
  repair = null,
  now = () => new Date(),
}) {
  return {
    kind: CHECKLIST_KIND,
    checklist_version: CHECKLIST_VERSION,
    prompt_sha256: writerTemplate(job.input.prompt_version).sha256,
    writer_model: model,
    request_sha256: job.input.request_sha256,
    items_sha256: checklistSha256(items),
    skill: job.skill,
    batch: job.batch,
    task_id: job.input.task_id,
    item_count: job.input.item_count,
    ...(copiedFrom ? { copied_from: copiedFrom } : {}),
    ...(repair
      ? {
          repaired: true,
          repair_prompt_sha256: REPAIR_PROMPT_SHA256,
          repair_original_rejection: repair.reason,
        }
      : {}),
    request: job.input.request,
    items,
    attempt,
    usd: roundUsd(usd),
    ms,
    created_at: now().toISOString(),
  };
}

/**
 * Writes a checklist record to `file` through a temporary file in the same folder (file 0600, folders 0700). A file
 * already there is set aside as `<file>.superseded-<time>` first: checklists are evidence.
 */
function writeChecklistFile(file, record, { now = Date.now } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  supersede(file, now);
  const temporary = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fs.writeFileSync(temporary, `${JSON.stringify(record, null, 2)}\n`, {
      mode: 0o600,
      flag: 'wx',
    });
    fs.renameSync(temporary, file);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

// ---- planning --------------------------------------------------------------------------------------------------

const roundEstimate = (usd) => Number(usd.toFixed(4));

/**
 * Projected USD of one writer call, a repair call included: the upper estimate (p90) of the writer model in the cost
 * profile, the figure `plan` uses. The ledger reserves the call's ceiling (`callCeiling` in opencode.js), which can be
 * higher. Offline.
 */
const estimateCall = (config, model) => ({
  usd: callCost(config, 'writer', model).p90,
});

/** Tasks that share a stripped request and an item count share one writer call. */
const copyKey = (input) => `${input.request_sha256}:${input.item_count}`;

/**
 * Every task of the job, in order:
 *   { skill, batch, task_id, file, input, state, est, est_repair, copy_of, problem, rule_ids }.
 *   state       'done'     a current file written by `model` is on disk
 *               'pending'  a call is needed
 *               'copy'     same request and item count as an earlier task of the job: written from that task's
 *                          checklist, no call
 *               'blocked'  the request is not clean or the item count is out of range; nothing is written
 *   est_repair  the projected USD of the one repair call (estimateCall); null unless the task needs a call
 * `sets` is [{ skill, batch, tasks, ruleIds }]: the tasks of one batch, and the rule ids to strip (never given to the
 * writer). `layout` is createLayout(...) for the run.
 */
function planChecklists({ sets, layout, model, config }) {
  const jobs = [];
  const firstByKey = new Map();
  for (const { skill, batch, tasks, ruleIds = [] } of sets) {
    for (const task of tasks) {
      const job = {
        skill,
        batch,
        task_id: task.id,
        file: layout.checklistFile(skill, batch, task.id),
        input: null,
        state: 'pending',
        est: null,
        est_repair: null,
        copy_of: null,
        problem: null,
        rule_ids: ruleIds,
      };
      jobs.push(job);
      try {
        job.input = requestOnlyInput(task, { skill, ruleIds, promptVersion: config.checklist_prompt_version });
      } catch (error) {
        job.state = 'blocked';
        job.problem = redact(error.message, { maxChars: REASON_CHARS });
        continue;
      }
      const key = copyKey(job.input);
      if (checklistCurrent(readChecklistFile(job.file), job.input, model)) {
        job.state = 'done';
        // A later task with the same request is served from this file, not from a new call.
        if (!firstByKey.has(key)) firstByKey.set(key, job);
      } else if (firstByKey.has(key)) {
        job.state = 'copy';
        job.copy_of = firstByKey.get(key).task_id;
      } else {
        firstByKey.set(key, job);
        job.est = estimateCall(config, model);
        job.est_repair = estimateCall(config, model);
      }
    }
  }
  return jobs;
}

/**
 * Counts and projected cost of a plan. `projected_usd` is one call per pending task; `repair_usd` is the one repair
 * call of each, which is not expected and so is not in `projected_usd`. `worst_case_usd` and `max_calls` count every
 * attempt of every pending task plus its repair call. Copies and done tasks cost nothing.
 */
function projection(jobs) {
  const calls = jobs.filter((job) => job.state === 'pending');
  const projected = calls.reduce((sum, job) => sum + job.est.usd, 0);
  const repair = calls.reduce((sum, job) => sum + job.est_repair.usd, 0);
  return {
    total: jobs.length,
    done: jobs.filter((job) => job.state === 'done').length,
    pending: calls.length,
    copies: jobs.filter((job) => job.state === 'copy').length,
    blocked: jobs.filter((job) => job.state === 'blocked').length,
    calls: calls.length,
    projected_usd: roundEstimate(projected),
    repair_usd: roundEstimate(repair),
    worst_case_usd: roundEstimate(projected * ATTEMPTS + repair),
    max_calls: calls.length * (ATTEMPTS + 1),
  };
}

/** Tasks still to write (a call or a copy). */
const remainingOf = (jobs) =>
  jobs.filter((job) => job.state === 'pending' || job.state === 'copy').length;

// ---- running ---------------------------------------------------------------------------------------------------

/**
 * The USD the ledger charges a finished judgeCall of `callKind` with `model` (ledger.js settledCost, from the call's
 * cost profile entry): the cost the CLI reported, at least the mean for a model whose CLI reports low, the mean
 * when the call reported no usable cost, or 0 when it ended before a model step started (`result.modelStarted`
 * false). `costProfile` is the profile the call was priced from (the committed one by default), so the job books
 * what the ledger charged. An unknown `callKind` or a missing model is a TypeError, so a typo cannot settle against
 * an undefined price.
 */
function bookedUsd(result, config, callKind = 'judge', model, costProfile) {
  if (!CALL_KINDS.includes(callKind))
    throw new TypeError(
      `bookedUsd: callKind must be one of ${CALL_KINDS.join(', ')}, got ${JSON.stringify(callKind)}`,
    );
  if (typeof model !== 'string' || !model)
    throw new TypeError('bookedUsd: model must be a non-empty model id');
  const price = reservationFor(config, callKind, model, costProfile);
  return settledCost({
    reportedUsd: result.reportedUsd,
    usage: result.usage,
    reservedUsd: price.usd,
    meanUsd: price.options.meanUsd,
    cliReportsLow: price.options.cliReportsLow,
    modelStarted: result.modelStarted !== false,
  }).usd;
}

/**
 * The call the job passes to writeChecklists: one opencode.js judgeCall with the writer model, booked in the
 * ledger, under `credentialGuard` and the judge call timeout, with the job's exported `credentials` passed to the
 * process and the call priced and booked from `costProfile` (the committed one when not given). `judgeCall` is
 * injected so this module starts no process. The ledger label ends in " repair" for the repair call (`meta.repair`).
 * Returns { ok, text, usd, ms, error, cutOff }; `error` is the redacted error and stderr of a failed call, and
 * `cutOff` is true when the reply reached the output limit (opencode.js judgeCall).
 */
function createWriterCall({
  judgeCall,
  ledger,
  config,
  model,
  credentialGuard = null,
  credentials = null,
  renew = null,
  costProfile,
  timeoutMs = config.judge_timeout_ms,
}) {
  // `credentials` may be a getter, read at each call, so keys `renew` swapped in (checklist-job.js) are the ones used.
  const keysNow = () => (typeof credentials === 'function' ? credentials() : credentials);
  return async (job, attempt, prompt, meta) => {
    if (renew) await renew();
    const result = await judgeCall({
      ledger,
      config,
      modelId: model,
      prompt,
      label: `${STAGE} ${job.skill}/${job.batch}/${job.task_id} #${attempt}${meta && meta.repair ? ' repair' : ''}`,
      timeoutMs,
      callKind: 'writer',
      credentialGuard,
      credentials: keysNow(),
      ...(costProfile === undefined ? {} : { costProfile }),
    });
    return {
      ok: result.ok,
      text: result.text,
      usd: bookedUsd(result, config, 'writer', model, costProfile),
      ms: result.ms ?? null,
      cutOff: result.cutOff === true,
      error: result.ok
        ? null
        : [result.error, result.stderr].filter(Boolean).join(' | ') ||
          'call failed',
    };
  };
}

/** A one-line, cut and redacted copy of `text` for a reason or a log line. `redactor` is the run's own redactor. */
const shortReason = (text, redactor = redact) =>
  redactor(String(text || '').replace(/\s+/g, ' '), {
    maxChars: REASON_CHARS,
  });
const credentialStop = (message, attempt) =>
  new CallError(
    'credential',
    `AWS credentials missing or expired: ${message}`,
    attempt,
  );

/**
 * Writes the checklists of the pending tasks, `concurrency` at a time, then the copies. Dependencies are injected so
 * the rules can be tested without a model:
 *   call(job, attempt, prompt, meta) -> { ok, text, usd, ms, error, cutOff }   (createWriterCall)
 *     `meta` is { repair: true } for the one repair call of a checklist, else undefined.
 *   write(file, record)                                                (default writeChecklistFile)
 * A reply is read ONLY when the call's ok flag is true. A failed call or a rejected reply is retried up to
 * `attempts` calls with a growing pause (`delayMs(attempt)`); a reply that failed only on item length gets the one
 * repair call first, which is not counted in `attempts`. A provider block is tried `maxRefusals` times, then the
 * task is refused. A failure the provider says can never work is not retried. A fatal error (a credential failure,
 * a spend stop, a ledger error) stops every worker and is thrown after they settle; `systemicAfter` tasks in a row
 * whose every call failed throw SystemicFailureError, which is fatal too. Finished files are kept, and the thrown
 * error carries `partial`, the same shape as the return value, for the work done before the stop.
 * A try whose reply reached the output limit and could not be used (the call failed because the model stopped for
 * length, or the reply fails the checks) is a failed try like any other and is counted in `cut_off`; a try that is
 * retried and cut off again counts again. A reply that used the whole limit and passed the checks is not counted.
 * Returns { written, copied, failed, refused, usd, cut_off }: task ids written and copied, and { task_id, reason } for
 * each task that failed or was refused, and the number of tries cut off. `nameOf(job)` names a task in these lists
 * (default its task id); the job passes one that adds the skill and batch, since a task id can repeat across batches
 * and dose ladder items. `redact` cleans the message of that SystemicFailureError (default: the module redactor); the
 * job passes a run redactor that also removes the credential values it handed out.
 */
async function writeChecklists({
  jobs,
  call,
  write = writeChecklistFile,
  model,
  concurrency = 1,
  attempts = ATTEMPTS,
  maxRefusals = MAX_REFUSALS,
  systemicAfter = SYSTEMIC_AFTER,
  delayMs = retryDelayMs,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log = () => {},
  now = () => new Date(),
  nameOf = (job) => job.task_id,
  redact: redactFailure = redact,
}) {
  // The run's settings and tallies, shared by every task.
  const ctx = {
    call,
    write,
    model,
    attempts,
    maxRefusals,
    delayMs,
    sleep,
    log,
    now,
    nameOf,
    redactFailure,
    breaker: createBreaker({ after: systemicAfter, redact: redactFailure }),
    written: [],
    copied: [],
    failed: [],
    refused: [],
    usdTotal: 0,
    cutOff: 0,
    accepted: acceptedFromDisk(jobs),
  };
  const pending = jobs.filter((job) => job.state === 'pending');
  let results;
  try {
    results = await pool(pending, concurrency, (job) => writeOneChecklist(ctx, job));
  } catch (error) {
    // Calls before the stop were paid and their files are on disk; the caller still has to report them.
    if (error && typeof error === 'object') error.partial = checklistTotals(ctx);
    throw error;
  }
  results.forEach((result, index) => {
    if (result.error)
      ctx.failed.push({
        task_id: nameOf(pending[index]),
        reason: shortReason(result.error.message || result.error, redactFailure),
      });
  });
  writeCopies(ctx, jobs.filter((entry) => entry.state === 'copy'));
  return checklistTotals(ctx);
}

/**
 * The result of writeChecklists from the run's tallies.
 * @param {object} ctx the run context.
 * @returns {object} { written, copied, failed, refused, usd, cut_off }.
 */
function checklistTotals(ctx) {
  return {
    written: [...ctx.written],
    copied: [...ctx.copied],
    failed: [...ctx.failed],
    refused: [...ctx.refused],
    usd: Number(ctx.usdTotal.toFixed(4)),
    cut_off: ctx.cutOff,
  };
}

/**
 * The checklists already on disk for tasks that are done, keyed by request, so copies are served from that file.
 * @param {object[]} jobs the planned jobs.
 * @returns {Map} copyKey -> { items, from }.
 */
function acceptedFromDisk(jobs) {
  const accepted = new Map();
  for (const job of jobs.filter((entry) => entry.state === 'done')) {
    const record = readChecklistFile(job.file);
    if (record && !accepted.has(copyKey(job.input)))
      accepted.set(copyKey(job.input), { items: record.items, from: job.task_id });
  }
  return accepted;
}

/**
 * Writes the copies: tasks whose request equals one already written take that checklist.
 * @param {object} ctx the run context.
 * @param {object[]} copyJobs the jobs in state `copy`.
 */
function writeCopies(ctx, copyJobs) {
  const { write, model, now, nameOf, log, failed, copied, redactFailure } = ctx;
  for (const job of copyJobs) {
    const source = ctx.accepted.get(copyKey(job.input));
    if (!source) {
      failed.push({
        task_id: nameOf(job),
        reason: `the task it copies (${job.copy_of}) has no checklist`,
      });
      continue;
    }
    try {
      write(
        job.file,
        checklistRecord({ job, items: source.items, model, copiedFrom: source.from, now }),
      );
    } catch (error) {
      failed.push({
        task_id: nameOf(job),
        reason: shortReason(error && error.message, redactFailure),
      });
      continue;
    }
    copied.push(nameOf(job));
    log(`${job.task_id}: copied from ${source.from} (same request)`);
  }
}

/**
 * Notes a task that was not written and logs why.
 * @param {object} ctx the run context.
 * @param {object} job the task.
 * @param {object} state the task's state (its `spent`).
 * @param {object[]} list ctx.failed or ctx.refused.
 * @param {string} reason why.
 */
function failChecklist(ctx, job, state, list, reason) {
  list.push({ task_id: ctx.nameOf(job), reason });
  ctx.log(`${job.task_id}: NOT written (${reason}); USD ${state.spent.toFixed(4)}`);
}

/**
 * One call. Returns { result } for a call that returned, or { thrown } with the reason for a call that threw
 * before it started. A fatal throw and a credential failure (thrown or returned) stop the job here. A failed
 * call's `failure` is { kind, message }; its text is never read.
 * @param {object} ctx the run context.
 * @param {object} job the task.
 * @param {object} state the task's state; `spent` grows by the call's cost.
 * @param {number} attempt the attempt number.
 * @param {string} text the prompt.
 * @param {object|undefined} meta `{ repair: true }` for the repair call.
 */
async function callChecklistOnce(ctx, job, state, attempt, text, meta) {
  let result;
  try {
    result = await ctx.call(job, attempt, text, meta);
  } catch (error) {
    if (error && error.fatal) throw error;
    const message = shortReason(error && error.message, ctx.redactFailure);
    if (classifyError(error) === 'credential') throw credentialStop(message, attempt);
    return { thrown: message };
  }
  const usd = Number(result.usd) || 0;
  state.spent += usd;
  ctx.usdTotal += usd;
  if (result.ok) return { result };
  if (result.cutOff === true) ctx.cutOff += 1;
  // The class is read from the whole text; only the stored reason is cut.
  const fullText = result.error || 'call failed';
  const kind = classifyError(new Error(fullText));
  const message = shortReason(fullText, ctx.redactFailure);
  if (kind === 'credential') throw credentialStop(message, attempt);
  return { result, failure: { kind, message } };
}

/**
 * The one repair call, after a reply that failed only on item length. Returns { items, ms } for a repaired reply
 * that passes the same checks, else { error }, with `refusal` set when the provider blocked it. The blocked-
 * reference checks run over the whole repair prompt first: a rejected reply that names the skill or holds a
 * rule id is not sent back.
 * @param {object} ctx the run context.
 * @param {object} job the task.
 * @param {object} state the task's state.
 * @param {number} attempt the attempt the repair follows.
 * @param {string[]} rejected the items of the rejected reply.
 * @param {object} bad which items failed on length.
 */
async function repairChecklistOnce(ctx, job, state, attempt, rejected, bad) {
  const itemCount = job.input.item_count;
  const repairPrompt = buildRepairPrompt({
    request: job.input.request,
    itemCount,
    items: rejected,
    bad,
    version: job.input.prompt_version,
  });
  const leaks = findRequestProblems(repairPrompt, {
    skill: job.skill,
    ruleIds: job.rule_ids,
    subject: 'the repair prompt',
  });
  if (leaks.length) return { error: `not repaired (${leaks[0]})` };
  const outcome = await callChecklistOnce(ctx, job, state, attempt, repairPrompt, { repair: true });
  if (outcome.thrown)
    return { error: `the repair call could not be made: ${outcome.thrown}` };
  if (outcome.failure)
    return {
      error: `the repair call failed: ${outcome.failure.message}`,
      refusal: outcome.failure.kind === 'refusal',
    };
  const again = readReply(outcome.result.text, { itemCount });
  if (again.problems.length) {
    if (outcome.result.cutOff === true) ctx.cutOff += 1;
    return { error: `repair rejected: ${again.problems.slice(0, 4).join('; ')}` };
  }
  return { items: again.items, ms: outcome.result.ms ?? null };
}

/**
 * The attempts for one task: calls with a growing pause, one repair call for a reply that failed only on item
 * length, and a stop on a permanent failure or too many provider blocks. Fills the task's state: `items` and
 * `acceptedAt` when a reply was accepted, else `lastKind` and `lastReason`.
 * @param {object} ctx the run context.
 * @param {object} job the task.
 * @param {object} state the task's state.
 * @returns {Promise<string|null>} why the call could not be made at all (not retried), else null.
 */
async function attemptChecklist(ctx, job, state) {
  const itemCount = job.input.item_count;
  const prompt = buildPrompt({ request: job.input.request, itemCount, version: job.input.prompt_version });
  for (let attempt = 1; attempt <= ctx.attempts; attempt++) {
    if (attempt > 1) await ctx.sleep(ctx.delayMs(attempt));
    const outcome = await callChecklistOnce(ctx, job, state, attempt, prompt, undefined);
    // A call that throws before it starts (an unsafe model id, a prompt too long to pass) fails the same way
    // every time, so it is not retried.
    if (outcome.thrown) return outcome.thrown;
    if (outcome.failure) {
      state.lastKind = outcome.failure.kind;
      state.lastReason = outcome.failure.message;
      if (state.lastKind === 'refusal' && ++state.refusals >= ctx.maxRefusals) break;
      if (state.lastKind === 'permanent') break;
      continue;
    }
    state.anyOk = true;
    const reply = readReply(outcome.result.text, { itemCount });
    if (!reply.problems.length) {
      state.items = reply.items;
      state.acceptedAt = { attempt, ms: outcome.result.ms ?? null };
      break;
    }
    state.lastKind = 'rejected';
    state.lastReason = `reply rejected: ${reply.problems.slice(0, 4).join('; ')}`;
    if (outcome.result.cutOff === true) ctx.cutOff += 1;
    // A reply that fails only on item length gets the one repair call (one per checklist, whichever attempt it follows).
    const lengths = reply.items ? lengthFailures(reply.items, { itemCount }) : null;
    if (lengths && lengths.lengthOnly && !state.repairMade) {
      state.repairMade = true;
      const repaired = await repairChecklistOnce(ctx, job, state, attempt, reply.items, lengths.bad);
      if (repaired.items) {
        state.items = repaired.items;
        state.acceptedAt = { attempt, ms: repaired.ms };
        state.repairInfo = { reason: reply.problems.join('; ') };
        break;
      }
      // Kept: a later fresh attempt overwrites lastReason, and the log must still say why the repair did not help.
      state.repairNote = repaired.error;
      if (repaired.refusal && ++state.refusals >= ctx.maxRefusals) {
        state.lastKind = 'refusal';
        state.lastReason = repaired.error;
        break;
      }
    }
  }
  return null;
}

/**
 * Stores an accepted checklist. The reply is paid for and passed every check. One more try covers a passing I/O
 * error; when it fails again the items go to the log, so the paid reply is not lost with the failed write.
 * @param {object} ctx the run context.
 * @param {object} job the task.
 * @param {object} state the task's state, with `items` set.
 */
function saveChecklist(ctx, job, state) {
  const { items, repairInfo, spent } = state;
  const record = checklistRecord({
    job,
    items,
    model: ctx.model,
    attempt: state.acceptedAt.attempt,
    usd: spent,
    ms: state.acceptedAt.ms,
    repair: repairInfo,
    now: ctx.now,
  });
  let saveError = null;
  for (let tries = 0; tries < 2; tries++) {
    try {
      ctx.write(job.file, record);
      saveError = null;
      break;
    } catch (error) {
      saveError = error;
    }
  }
  if (saveError) {
    ctx.log(
      `${job.task_id}: the accepted checklist could not be saved; its items: ${ctx.redactFailure(JSON.stringify(items), { maxChars: Infinity })}`,
    );
    failChecklist(ctx, job, state, ctx.failed, shortReason(saveError.message || saveError, ctx.redactFailure));
    return;
  }
  if (!ctx.accepted.has(copyKey(job.input)))
    ctx.accepted.set(copyKey(job.input), { items, from: job.task_id });
  ctx.written.push(ctx.nameOf(job));
  ctx.log(
    `${job.task_id}: ${items.length} items written${repairInfo ? ` (repaired after: ${repairInfo.reason.slice(0, 100)})` : ''}; USD ${spent.toFixed(4)}`,
  );
}

/**
 * Writes the checklist of one pending task: the attempts, then the saved file or the failed or refused note.
 * @param {object} ctx the run context.
 * @param {object} job the pending task.
 */
async function writeOneChecklist(ctx, job) {
  const state = {
    spent: 0,
    anyOk: false,
    refusals: 0,
    lastKind: null,
    lastReason: 'no call was made',
    items: null,
    acceptedAt: null,
    repairMade: false,
    repairInfo: null,
    repairNote: null,
  };
  const notMade = await attemptChecklist(ctx, job, state);
  if (notMade) {
    failChecklist(ctx, job, state, ctx.failed, `the call could not be made: ${notMade}`);
    return;
  }
  if (!state.items) {
    if (state.anyOk) ctx.breaker.recordSuccess();
    else if (state.lastKind === 'transient') ctx.breaker.recordFailure(state.lastReason);
    const reason = [state.lastReason, state.repairNote]
      .filter((part, index, parts) => part && parts.indexOf(part) === index)
      .join('; ');
    if (state.lastKind === 'refusal' && state.refusals >= ctx.maxRefusals)
      failChecklist(ctx, job, state, ctx.refused, `the provider blocked the reply ${state.refusals} times: ${reason}`);
    else failChecklist(ctx, job, state, ctx.failed, reason);
    return;
  }
  ctx.breaker.recordSuccess();
  saveChecklist(ctx, job, state);
}

module.exports = {
  CHECKLIST_KIND,
  CHECKLIST_VERSION,
  STAGE,
  ITEM_COUNT,
  ITEM_CHARS,
  PROMPTS_DIR,
  WRITER_TEMPLATE_FILE,
  WRITER_TEMPLATE,
  WRITER_PROMPT_SHA256,
  writerTemplate,
  REPAIR_TEMPLATE_FILE,
  REPAIR_TEMPLATE,
  REPAIR_PROMPT_SHA256,
  loadTemplate,
  skillNameVariants,
  stripReferences,
  findRequestProblems,
  requestOnlyInput,
  buildPrompt,
  itemIssues,
  itemProblems,
  readReply,
  lengthFailures,
  buildRepairPrompt,
  readChecklistFile,
  checklistCurrent,
  checklistRecord,
  writeChecklistFile,
  estimateCall,
  planChecklists,
  projection,
  remainingOf,
  bookedUsd,
  createWriterCall,
  writeChecklists,
};
