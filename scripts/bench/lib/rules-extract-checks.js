// SPDX-License-Identifier: Apache-2.0
/**
 * The checks on the rules a model extracts from a SKILL.md. Pure: no model call, no network and no file read; callers
 * pass in the SKILL.md text and the model's reply.
 *
 * A rule is one thing the skill asks of an answer: { id, source_quote, class, outcome, why, scenario_hint }. The class
 * says why it matters: `useful` (it changes what a good answer says), `generic` (any good answer meets it) or `style`
 * (it is about layout). The checks refuse a list that a later step could not use, so a person never reviews rules
 * that were bound to fail:
 *
 *   - 8 to 12 rules with ids <skill>-r01, <skill>-r02, ... in order, and exactly the six keys of a rule;
 *   - every `source_quote` is a phrase of SKILL.md, at least as long as the baseline reader needs (a shorter quote
 *     would match inside almost any request, and the reader would refuse a rules file that holds one);
 *   - the leak gates over the request_context, every outcome and every scenario_hint, because a vote shows a seat
 *     those texts and nothing else (writer-gates.js leakCheck);
 *   - no credential-shaped text, home path or account number in any string of the file, `source_quote` and `why`
 *     included (rulesSensitiveProblems). A file with such text can never be committed, so it is refused before a
 *     vote is paid for;
 *   - at least 2 `useful` rules and 1 `generic` rule. A task set needs two value rules and a guard rule in every task,
 *     so a list without them can never yield one, however the votes fall.
 *
 * Informational warnings (never an error): a layout word in the outcome of a rule that is not a style rule, and two
 * rules with the same source quote.
 */
'use strict';

const {
  LIMITS,
  RULE_CLASSES,
  SKILL_NAME,
  normalizeForMatch,
} = require('./formats');
const { printable } = require('./baseline-manifest');
const { sha256 } = require('./provenance');
const { parseJson, JsonFileError } = require('./read-file');
const {
  MAX_REPLY_CHARS,
  leakCheck,
  sensitiveFindings,
} = require('./writer-gates');

const RULES_MIN = 8;
const RULES_MAX = 12;
/** The keys of a rule, in the order a rules file writes them. */
const RULE_KEYS = Object.freeze([
  'id',
  'source_quote',
  'class',
  'outcome',
  'why',
  'scenario_hint',
]);
/** The keys of a model's reply. `skill` and `skill_md_sha256` are accepted when right: the caller adds both. */
const REPLY_KEYS = Object.freeze(['request_context', 'rules']);
const FILE_KEYS = Object.freeze([
  'skill',
  'skill_md_sha256',
  'request_context',
  'rules',
]);
const USEFUL_MIN = 2;
const GENERIC_MIN = 1;
/** Words that tie an outcome to layout. Informational for a rule that is not a style rule. */
const LAYOUT_WORDS =
  /\b(table|heading|headings|header|section titled|column|columns|bullet|bullets|markdown|bold|italic|bolded)\b/i;

const ruleId = (skill, number) =>
  `${skill}-r${String(number).padStart(2, '0')}`;
const isText = (value) => typeof value === 'string';
const isBlank = (value) => !isText(value) || !value.trim();
const clip = (text, maxChars = 80) =>
  String(text).replace(/\s+/g, ' ').trim().slice(0, maxChars);
/**
 * Every run of whitespace as one space, and nothing else: no trimming, no case folding, no punctuation or dash
 * changes. SKILL.md wraps long sentences over two lines, and a model quoting such a sentence joins the wrapped lines
 * with a space, so a quote is compared with SKILL.md in this form. The rules file keeps the quote as written.
 */
const collapseWhitespace = (text) => String(text).replace(/\s+/g, ' ');
/** Length of a quote as the reader counts it: after trimming and case folding, in characters. */
const quoteLength = (quote) => [...normalizeForMatch(quote)].length;

/**
 * Problems for text in a rules file that the baseline manifest would refuse: credential-shaped strings, a home-directory
 * path, a 12-digit number that is not an AWS documentation account id (dashed, spaced and letter-glued forms included).
 * Every string of the request_context and of every rule is read, `source_quote` and `why` too, because the manifest
 * reads the whole file. A rules file with such a problem must not be voted on: the vote costs money and the file
 * could never be committed. Needs no SKILL.md and no valid shape; a value that is not a string is skipped, as the
 * shape check reports it.
 */
function rulesSensitiveProblems(data) {
  if (!data || typeof data !== 'object') return [];
  const problems = [];
  const read = (label, text) => {
    if (isText(text)) problems.push(...sensitiveFindings(label, text));
  };
  read('request_context', data.request_context);
  (Array.isArray(data.rules) ? data.rules : []).forEach((rule, index) => {
    if (!rule || typeof rule !== 'object') return;
    const label =
      isText(rule.id) && rule.id ? clip(rule.id, 60) : `rule ${index + 1}`;
    for (const key of RULE_KEYS) read(`${label}.${key}`, rule[key]);
  });
  return problems;
}

/**
 * The leak-check problems of a rules file. The leak gates need the shape checked by checkRulesData, so they run only
 * on a file whose texts are strings; any other file gets none. A wrong skill_md_sha256 is reported by the caller, so
 * leakCheck's own sha message, which would say the same thing twice, is left out.
 */
function leakProblemsOf(skill, data, skillMd, skillMdSha256) {
  const leakable =
    isText(data.request_context) &&
    Array.isArray(data.rules) &&
    data.rules.every(
      (rule) =>
        rule &&
        isText(rule.id) &&
        isText(rule.outcome) &&
        isText(rule.scenario_hint),
    );
  if (!leakable) return [];
  return leakCheck(skill, data, skillMd).filter(
    (problem) =>
      !(
        data.skill_md_sha256 !== skillMdSha256 &&
        /was made from a SKILL\.md with sha256/.test(problem)
      ),
  );
}

/** The source_quote checks of one rule: present, long enough, a phrase of SKILL.md; a found quote is recorded by owner. */
function checkQuote(rule, tag, { skillMdFlat, quoteOwners, errors }) {
  if (isBlank(rule.source_quote)) errors.push(`${tag}: empty source_quote`);
  else if (quoteLength(rule.source_quote) < LIMITS.minQuoteChars)
    errors.push(
      `${tag}: source_quote has ${quoteLength(rule.source_quote)} characters, the baseline reader needs at least ${LIMITS.minQuoteChars}; quote a longer phrase of SKILL.md`,
    );
  else if (!skillMdFlat.includes(collapseWhitespace(rule.source_quote)))
    errors.push(
      `${tag}: source_quote is not a substring of SKILL.md: "${clip(rule.source_quote)}"`,
    );
  else {
    // Keyed on the collapsed quote: two quotes that differ only in whitespace are the same place in SKILL.md.
    const key = collapseWhitespace(rule.source_quote);
    quoteOwners.set(key, [...(quoteOwners.get(key) || []), tag]);
  }
}

/**
 * Checks rule number `index` (0-based) of the file. `seen` holds what the rules share: the skill, the flattened
 * SKILL.md, the ids and quote owners so far, the class counts, and the errors and warnings it appends to.
 */
function checkOneRule(rule, index, seen) {
  const { skill, seenIds, counts, errors, warnings } = seen;
  const expectedId = ruleId(skill, index + 1);
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
    errors.push(`rule ${index + 1}: not an object`);
    return;
  }
  const tag = isText(rule.id) && rule.id ? rule.id : expectedId;
  if (rule.id !== expectedId) errors.push(`${tag}: expected id ${expectedId}`);
  if (seenIds.has(rule.id)) errors.push(`${tag}: duplicate id`);
  seenIds.add(rule.id);
  for (const key of RULE_KEYS)
    if (!isText(rule[key])) errors.push(`${tag}: ${key} is not a string`);
  const extraKeys = Object.keys(rule).filter((key) => !RULE_KEYS.includes(key));
  if (extraKeys.length)
    errors.push(
      `${tag}: unexpected key(s) ${extraKeys.join(', ')}; a rule has exactly ${RULE_KEYS.join(', ')}`,
    );
  if (!RULE_CLASSES.includes(rule.class))
    errors.push(
      `${tag}: bad class ${JSON.stringify(rule.class)}; use generic, useful or style`,
    );
  else counts[rule.class] += 1;
  if (isBlank(rule.outcome)) errors.push(`${tag}: empty outcome`);
  if (isBlank(rule.scenario_hint)) errors.push(`${tag}: empty scenario_hint`);
  if (rule.class !== 'style' && isBlank(rule.why))
    errors.push(`${tag}: empty why on a ${rule.class} rule`);
  checkQuote(rule, tag, seen);
  if (rule.class !== 'style' && isText(rule.outcome) && LAYOUT_WORDS.test(rule.outcome))
    warnings.push(
      `${tag}: outcome uses the layout word "${LAYOUT_WORDS.exec(rule.outcome)[0]}" but the rule is ${rule.class}; an outcome should be checkable in any format`,
    );
}

/**
 * Checks a rules file as it would be written: { skill, skill_md_sha256, request_context, rules }. Returns
 * { ok, errors, warnings, counts: { useful, generic, style }, leak_problems }. `errors` is empty exactly when the file
 * passes the checks above.
 */
function checkRulesData({ skill, data, skillMd }) {
  const errors = [];
  const warnings = [];
  const counts = { useful: 0, generic: 0, style: 0 };
  if (!SKILL_NAME.test(String(skill)))
    errors.push(
      `unsafe skill name ${JSON.stringify(String(skill).slice(0, 60))}`,
    );
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return {
      ok: false,
      errors: [...errors, 'the rules file is not a JSON object'],
      warnings,
      counts,
      leak_problems: 0,
    };
  }
  for (const key of Object.keys(data))
    if (!FILE_KEYS.includes(key))
      errors.push(`unexpected top-level key ${JSON.stringify(key)}`);
  if (data.skill !== skill)
    errors.push(`skill is ${JSON.stringify(data.skill)}, not ${skill}`);
  const skillMdSha256 = sha256(skillMd);
  if (data.skill_md_sha256 !== skillMdSha256)
    errors.push(
      `skill_md_sha256 is ${JSON.stringify(data.skill_md_sha256)}, the SKILL.md at hand has ${skillMdSha256}`,
    );
  if (isBlank(data.request_context)) errors.push('request_context missing');
  const rules = data.rules;
  if (!Array.isArray(rules)) {
    errors.push('rules is not an array');
  } else {
    if (rules.length < RULES_MIN || rules.length > RULES_MAX)
      errors.push(`${rules.length} rules; need ${RULES_MIN} to ${RULES_MAX}`);
    const seenIds = new Set();
    const quoteOwners = new Map();
    const skillMdFlat = collapseWhitespace(skillMd);
    const seen = { skill, skillMdFlat, seenIds, quoteOwners, counts, errors, warnings };
    rules.forEach((rule, index) => checkOneRule(rule, index, seen));
    for (const [quote, tags] of quoteOwners)
      if (tags.length > 1)
        warnings.push(
          `${tags.join(', ')} share the source_quote "${clip(quote, 50)}"`,
        );
    if (rules.every((rule) => rule && RULE_CLASSES.includes(rule.class))) {
      if (counts.useful < USEFUL_MIN)
        errors.push(
          `only ${counts.useful} useful rule(s); a task set needs at least ${USEFUL_MIN}`,
        );
      if (counts.generic < GENERIC_MIN)
        errors.push(
          `no generic rule; a task set needs at least ${GENERIC_MIN} as the guard`,
        );
    }
  }
  for (const problem of rulesSensitiveProblems(data))
    errors.push(`sensitive text: ${problem}; remove it`);
  const leakProblems = leakProblemsOf(skill, data, skillMd, skillMdSha256);
  for (const problem of leakProblems) errors.push(`leak check: ${problem}`);
  return {
    ok: errors.length === 0,
    errors,
    warnings,
    counts,
    leak_problems: leakProblems.length,
  };
}

/**
 * The body of a reply that is one code fence, or null: an opening line of three or more backticks or tildes with an
 * optional language word, and a last line of the same marker. Read line by line, not with one pattern: a pattern
 * that looks for the closing fence from every position is cubic on a reply made of blank lines.
 */
function fencedBody(trimmed) {
  const lines = trimmed.split(/\r?\n/);
  if (lines.length < 3) return null;
  const opening = /^(`{3,}|~{3,})[A-Za-z]*[ \t]*$/.exec(lines[0]);
  if (!opening || lines[lines.length - 1].trim() !== opening[1]) return null;
  return lines.slice(1, -1).join('\n');
}

/**
 * The JSON object in a model reply: tolerates a code fence and chatter around one object. A key written twice is an
 * error, because `JSON.parse` would keep the last one and drop the other without a word. A reply longer than
 * MAX_REPLY_CHARS is refused unread. Returns { value } or { error }.
 */
function parseJsonReply(text) {
  const reply = String(text || '');
  if (reply.length > MAX_REPLY_CHARS)
    return {
      error: `the reply has ${reply.length} characters, the most that is read is ${MAX_REPLY_CHARS}`,
    };
  const trimmed = reply.trim();
  if (!trimmed) return { error: 'the reply is empty' };
  const candidates = [trimmed];
  const fenced = fencedBody(trimmed);
  if (fenced !== null) candidates.push(fenced);
  const first = trimmed.indexOf('{');
  const last = trimmed.lastIndexOf('}');
  if (first >= 0 && last > first)
    candidates.push(trimmed.slice(first, last + 1));
  let failure = null;
  for (const candidate of candidates) {
    try {
      const value = parseJson(candidate, 'the reply');
      if (value && typeof value === 'object' && !Array.isArray(value))
        return { value };
      failure = 'the reply is JSON but not an object';
    } catch (error) {
      if (!(error instanceof JsonFileError)) throw error;
      failure = error.detail;
    }
  }
  return { error: `the reply is not one JSON object: ${failure}` };
}

/**
 * Checks a model reply (text). The reply is { request_context, rules: [...] }; the caller adds `skill` and
 * `skill_md_sha256` itself. Returns { ok, errors, warnings, counts, data } where `data` is the rules file to write
 * (canonical key order, texts trimmed) when ok.
 */
function checkReply({ skill, text, skillMd }) {
  const parsed = parseJsonReply(text);
  if (parsed.error)
    return {
      ok: false,
      errors: [printable(parsed.error)],
      warnings: [],
      counts: { useful: 0, generic: 0, style: 0 },
      data: null,
    };
  const reply = parsed.value;
  const errors = [];
  for (const key of Object.keys(reply))
    if (
      !REPLY_KEYS.includes(key) &&
      !['skill', 'skill_md_sha256'].includes(key)
    )
      errors.push(
        `unexpected top-level key ${JSON.stringify(key)}; the reply has request_context and rules only`,
      );
  if (reply.skill !== undefined && reply.skill !== skill)
    errors.push(
      `skill is ${JSON.stringify(reply.skill)}; leave it out or write ${skill}`,
    );
  if (
    reply.skill_md_sha256 !== undefined &&
    reply.skill_md_sha256 !== sha256(skillMd)
  )
    errors.push('skill_md_sha256 is wrong; leave it out, it is added for you');
  const trimText = (value) => (isText(value) ? value.trim() : value);
  const rules = Array.isArray(reply.rules)
    ? reply.rules.map((rule) => {
        if (!rule || typeof rule !== 'object' || Array.isArray(rule))
          return rule;
        // The keys that are right go in canonical order; a wrong or extra key stays, so the check names it.
        const ordered = {};
        for (const key of RULE_KEYS)
          if (Object.hasOwn(rule, key)) ordered[key] = trimText(rule[key]);
        // defineProperty: a key named __proto__ must stay a key, not replace the object's prototype.
        for (const key of Object.keys(rule))
          if (!Object.hasOwn(ordered, key))
            Object.defineProperty(ordered, key, {
              value: rule[key],
              enumerable: true,
              writable: true,
              configurable: true,
            });
        return ordered;
      })
    : reply.rules;
  const data = {
    skill,
    skill_md_sha256: sha256(skillMd),
    request_context: trimText(reply.request_context),
    rules,
  };
  const checked = checkRulesData({ skill, data, skillMd });
  const allErrors = [...errors, ...checked.errors];
  return {
    ok: allErrors.length === 0,
    // The messages quote the model's own text, which may hold a secret-shaped string or an account number.
    errors: allErrors.map(printable),
    warnings: checked.warnings.map(printable),
    counts: checked.counts,
    data: allErrors.length === 0 ? data : null,
  };
}

module.exports = {
  GENERIC_MIN,
  LAYOUT_WORDS,
  RULES_MAX,
  RULES_MIN,
  RULE_KEYS,
  USEFUL_MIN,
  checkReply,
  checkRulesData,
  parseJsonReply,
  ruleId,
  rulesSensitiveProblems,
};
