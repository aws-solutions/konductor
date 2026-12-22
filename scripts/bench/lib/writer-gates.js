// SPDX-License-Identifier: Apache-2.0
/**
 * The leak gates of the baseline writer: pure text checks that decide whether what a model wrote about a skill (a
 * rule's outcome, a task's request, a checklist item) carries the skill's own wording. No model call, no file read:
 * callers pass in the SKILL.md text.
 *
 * Why they exist. A rule is a statement about answers ("the answer names who owns each choice"). A task is a request
 * a person could type without ever having seen the skill. If the request or the checklist repeats the skill's
 * vocabulary, an answer that loads the skill is rewarded for echoing it, and the measured gain is the echo, not the
 * quality. Each gate looks for one way that wording gets in:
 *
 *   skillNameProblems   the skill's own name, as an identifier, a quoted or Title Case phrase, or a distinctive part
 *   leakProblems        a body-only token with a shape that is rarely ordinary English: an id scheme, a number, a
 *                       file path, an identifier, a command with arguments, a backtick literal
 *   bodyLabelProblems   an ALL-CAPS label of the skill's output ("CRITICAL")
 *   copiedRun           a run of consecutive words copied from the skill
 *   FORBIDDEN           words that only a benchmark author would use
 *   bundledItemProblems a checklist item that checks several independent things (informational: it is a judgement)
 *   sensitiveFindings   credential-shaped text, a home path or an account number in a text a model wrote
 *
 * leakCheck applies the first four and FORBIDDEN to every text of a rules file, because that is what a rule vote
 * shows a seat.
 */
'use strict';

const crypto = require('crypto');

const { scanText } = require('./baseline-manifest');
const { KINDS: FAKE_KINDS, keyShapesIn, unknownPlaceholders } = require('../../../bench/core/fake-secrets');
const { LIMITS } = require('./formats');

const FORBIDDEN = Object.freeze([
  'skill',
  'plugin',
  'benchmark',
  'ablation',
  'konductor',
  'rubric',
  'guidance',
  'directive',
  'checklist provided',
  'as instructed',
]);

/** The words of a copied run are compared as lowercase alphanumeric runs: case, punctuation and hyphens do not count. */
const COPY_RUN_WORDS = 6;

const STOP_WORDS = new Set(
  (
    'a an and are as at be but by for from has have how i if in into is it its of on or that the their then there ' +
    'these this to use used using was what when where which who why will with you your should must may can could would'
  ).split(/\s+/),
);

/**
 * The longest model reply, in characters, that any check reads. A task set is about 20 KB and a rules file about
 * 10 KB, so 256 KB leaves ample room. A longer reply is refused unread, which bounds what every pattern reads. The
 * bound is not enough on its own: a pattern that is quadratic in its input still takes seconds at 256 KB, so every
 * pattern that reads model text must also be linear.
 */
const MAX_REPLY_CHARS = 262144;

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---- the parts of a SKILL.md ---------------------------------------------------------------------

/** The SKILL.md text after the frontmatter block: the part a request must not be able to quote. */
function skillBody(skillMd) {
  const frontmatter = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(skillMd);
  return frontmatter ? skillMd.slice(frontmatter[0].length) : skillMd;
}

/**
 * The `description:` of the frontmatter as one line of text, or an empty string. The value may sit on the key's own
 * line or, as a folded (`>`) or literal (`|`) block or a plain value that continues, on the indented lines under it;
 * the lines are joined with a space, because every reader of the description compares words, not line breaks.
 */
function descriptionOf(skillMd) {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(skillMd);
  if (!frontmatter) return '';
  const lines = frontmatter[1].split(/\r?\n/);
  const start = lines.findIndex((line) => line.startsWith('description:'));
  if (start === -1) return '';
  const inline = lines[start].slice('description:'.length).trim();
  const indented = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() && !/^[ \t]/.test(line)) break;
    indented.push(line.trim());
  }
  // A block scalar header (">", "|", ">-", "|+", ">2") holds no text itself.
  const isBlockHeader = /^[>|][+-]?\d?$/.test(inline);
  return [isBlockHeader ? '' : inline, ...indented].filter(Boolean).join(' ');
}

/** Tokens of a skill name longer than three characters, in name order. */
const skillTokens = (skill) =>
  skill.split('-').filter((part) => part.length > 3);

// ---- the skill name -------------------------------------------------------------------------------

/**
 * Name tokens that are ordinary English or ordinary engineering vocabulary. A request about reviewing code cannot
 * avoid "code" or "review", so such a token is never a leak by itself.
 *
 * The default is fail-closed: a token that is not on this list is treated as distinctive (coined, a brand, or
 * jargon) and counts as a leak. A wrong omission costs a visible refusal that a person fixes by adding the word. A
 * wrong inclusion can only let through a lone ordinary word.
 */
const ORDINARY_NAME_WORDS = Object.freeze(
  new Set(
    (
      'accuracy adversarial advisor analysis analyzer architecture backend check code cost coverage decision ' +
      'decomposition design development diagram docs estimate estimation evaluation evaluator external extraction ' +
      'frontend generation generator guidelines historical impact implementation integrity issues legacy ' +
      'management merge modeling pass patterns plan planning policy program quality registry remediation reporting ' +
      'requirements research review risk schema security service sprint status story strategy system task test ' +
      'text threat trade user validation validator verification workflow writing'
    ).split(/\s+/),
  ),
);

/** Whole-word, case-insensitive match of `word`, tolerating a plural ("widget", "widgets"). */
const wordPattern = (word) =>
  new RegExp(
    `(?<![A-Za-z0-9])${escapeRegExp(word)}(?:e?s)?(?![A-Za-z0-9])`,
    'i',
  );

/** A capital first letter and the rest in all lower or all upper case: "Code", "CODE". */
function titleCasePattern(part) {
  const [first, ...rest] = part;
  const tail = rest.join('');
  return `${escapeRegExp(first.toUpperCase())}(?:${escapeRegExp(tail.toLowerCase())}|${escapeRegExp(tail.toUpperCase())})`;
}

/**
 * How a scenario may NOT refer to the skill it was written for. A request must not name the skill, because that
 * steers the agent at it. It stays free to use the skill's subject matter: a request about reviewing code needs the
 * words "code" and "review".
 *
 *   1. The name as an identifier (code-review, code_review, codeReview) or inside a path. Always a leak.
 *   2. The words of a two-part name as a proper noun: Title Case ("the Code Review workflow", never in the title
 *      field, where Title Case is only typography) or quoted. Plain lowercase "code review" is allowed.
 *   3. One distinctive token of the name (see ORDINARY_NAME_WORDS), unless the frontmatter description uses it: a
 *      word the description already carries is domain vocabulary and no evidence that the name leaked.
 *
 * Returns problem strings without the scenario id.
 */
function skillNameProblems(skill, scenario, { description = '' } = {}) {
  const parts = skill.split('-').filter(Boolean);
  const problems = [];
  const fields = [
    ['title', scenario.title],
    ['prompt', scenario.prompt],
    ...(Array.isArray(scenario.rubric)
      ? scenario.rubric.map((item) => ['rubric', item])
      : []),
  ].filter(([, text]) => typeof text === 'string');
  const allText = fields.map(([, text]) => text).join('\n');

  if (parts.length >= 2) {
    const identifier = new RegExp(
      `(?<![A-Za-z0-9])${parts.map(escapeRegExp).join('[-_]?')}(?:e?s)?(?![A-Za-z0-9])`,
      'i',
    ).exec(allText);
    if (identifier)
      problems.push(`references the skill by name "${identifier[0]}"`);
    else {
      const quoted = new RegExp(
        `(["'\`])${parts.map(escapeRegExp).join('[ \\t_-]+')}\\1`,
        'i',
      ).exec(allText);
      const titleCase = new RegExp(
        `(?<![A-Za-z0-9])${parts.map(titleCasePattern).join('[ \\t]+')}(?:e?s)?(?![A-Za-z0-9])`,
      );
      const titled = fields
        .filter(([kind]) => kind !== 'title')
        .map(([, text]) => titleCase.exec(text))
        .find(Boolean);
      const hit = quoted || titled;
      if (hit) problems.push(`references the skill by name "${hit[0]}"`);
    }
  }

  for (const token of skillTokens(skill)) {
    if (
      ORDINARY_NAME_WORDS.has(token.toLowerCase()) ||
      wordPattern(token).test(description)
    )
      continue;
    if (wordPattern(token).test(allText))
      problems.push(`leaks skill-name token "${token}"`);
  }
  return problems;
}

// ---- body-only tokens ------------------------------------------------------------------------------

const YEAR = /^(?:19|20)\d\d$/;
const COMMAND_TOOLS =
  'npm|npx|yarn|pnpm|git|docker|kubectl|aws|cdk|pytest|jest|gh';
const MULTI_LEVEL_TOOLS = 'gh|aws|kubectl|docker';
/**
 * An argument that makes a command specific: a flag, or something shaped like a path, a ref, a number or key=value.
 * The second form is "a run of argument characters that holds at least one of . / ~ @ : = or a digit", written as a
 * lookahead and a plain run so the engine never splits one long run between two overlapping stars: that split is
 * quadratic on a long token, and the text it reads is a model's reply.
 */
const COMMAND_ARGUMENT =
  '(?:-{1,2}[A-Za-z][\\w-]*|(?=[\\w.~/@:=-]*[./~@:=\\d])[\\w.~/@:=-]+)';
/** A backtick span is only considered between these lengths. */
const BACKTICK_LENGTH = Object.freeze({ min: 3, max: 60 });
const BARE_COMMAND = new RegExp(
  `^(?:${COMMAND_TOOLS})\\s+(?:run\\s+)?[a-z][\\w:-]*$`,
  'i',
);
/** Capitalised shell words that are vocabulary, not conventions. */
const STOCK_UPPER = Object.freeze(new Set(['HEAD']));

/**
 * Whether a candidate is stock vocabulary that any request in the area contains, so finding it in a skill says
 * nothing about where the request came from:
 *   - a bare word with no digit or punctuation (`main`, `origin`), unless it is ALL CAPS, which is how severity
 *     labels and status codes are written (CRITICAL stays specific);
 *   - HEAD;
 *   - a bare command: a tool and one verb (`git status`, `npm test`);
 *   - a command whose first word after the tool is a stop word ("git to").
 * A flag, a path, a ref, a number or a third word of a multi-level CLI makes a candidate specific.
 */
function isStockToken(token, signalName) {
  const trimmed = String(token).trim();
  if (signalName === 'command') {
    const words = trimmed.split(/\s+/);
    return BARE_COMMAND.test(trimmed) || STOP_WORDS.has(words[1].toLowerCase());
  }
  if (signalName === 'backtick literal') {
    if (
      trimmed.length < BACKTICK_LENGTH.min ||
      trimmed.length > BACKTICK_LENGTH.max
    )
      return true;
    if (BARE_COMMAND.test(trimmed)) return true;
    if (/^[A-Za-z]+$/.test(trimmed))
      return trimmed !== trimmed.toUpperCase() || STOCK_UPPER.has(trimmed);
  }
  return false;
}

/** The shapes that are rarely ordinary English. Each has the signal's name and a global pattern. */
const LEAK_SIGNALS = Object.freeze([
  { name: 'id scheme', pattern: /\b[A-Z][A-Z0-9]{0,4}-\d+\b/g },
  {
    name: 'magic number',
    pattern: /\b\d{1,3}(?:,\d{3})+\b|\b\d{4,}\b|\b\d+(?:\.\d+)?%/g,
    skip: (token) => YEAR.test(token),
  },
  {
    name: 'snake_case identifier',
    pattern: /\b[A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)+\b/g,
  },
  // The lookbehind starts a match only at the beginning of a run of path characters. Without it, a long run with no
  // slash is rescanned from every position and the time grows with the square of its length.
  {
    name: 'file path',
    pattern: /(?<![\w.-])(?:\.{0,2}\/)?(?:[\w.-]+\/){2,}[\w.-]+/g,
  },
  {
    name: 'file name',
    pattern:
      /\b[\w-]+(?:\.[\w-]+)*\.(?:js|jsx|ts|tsx|json|ya?ml|md|py|java|rb|go|rs|sh|html|css|toml|cfg|ini|xml|sql|tf)\b/g,
  },
  {
    name: 'call expression',
    pattern: /\b[a-z]\w*(?:\.[A-Za-z_]\w*)+(?=\()/g,
  },
  {
    name: 'camelCase identifier',
    pattern: /\b[a-z]+(?:[A-Z][a-z0-9]+)+\b|\b(?:[A-Z][a-z0-9]+){2,}\b/g,
  },
  // A command counts only when it carries more than a stock verb: see isStockToken.
  {
    name: 'command',
    pattern: new RegExp(
      `\\b(?:${COMMAND_TOOLS})\\s+(?:run\\s+)?[a-z][\\w:-]*(?:\\s+${COMMAND_ARGUMENT})*`,
      'gi',
    ),
  },
  // Multi-level CLIs: the third word is part of the invocation (gh pr create, aws s3 cp).
  {
    name: 'command',
    pattern: new RegExp(
      `\\b(?:${MULTI_LEVEL_TOOLS})\\s+[a-z][\\w-]*\\s+[a-z][\\w-]*(?:\\s+${COMMAND_ARGUMENT})*`,
      'gi',
    ),
  },
  // Every single-backtick span is matched whatever its length and filtered afterwards (BACKTICK_LENGTH). A
  // length-limited pattern fails on a short span, and its closing tick then pairs with the next span's opening tick
  // and captures the prose between two spans as if it were code.
  { name: 'backtick literal', pattern: /(?<!`)`([^`\n]+)`(?!`)/g },
]);

/**
 * The longest run of characters with no space that is still read, 400: the reader's longest checklist item is 400
 * characters, and a request pastes code or notes, which have spaces. Several of the patterns above rescan a run from
 * every position inside it, so their time grows with the square of its length; a reply whose run is longer than this
 * is refused before they read it.
 */
const MAX_UNBROKEN_RUN = 400;
const UNBROKEN_RUN = new RegExp(`\\S{${MAX_UNBROKEN_RUN + 1},}`);

/** The length of the first run of non-space characters over MAX_UNBROKEN_RUN in `text`, or 0. */
function unbrokenRunIn(text) {
  const run = UNBROKEN_RUN.exec(text);
  return run ? run[0].length : 0;
}

/** Digits grouped by thousands separators, ungrouped: "5,000" and "5000" are one number. */
const ungroup = (text) => String(text).replace(/(?<=\d),(?=\d{3}(?!\d))/g, '');

const WORD_CHARACTER = /\w/;

/** Every run of white space as one space. SKILL.md is hard-wrapped, and a request pastes a phrase on one line. */
const foldSpace = (text) => String(text).replace(/\s+/g, ' ');

/**
 * Whether `token` occurs in `haystack` as a whole token, not inside a longer word or number, ignoring case. A token
 * that starts with a digit may not follow a word character, "." or ",", so "5" is not found in "1.5"; a token that
 * ends in a digit or "%" may not be followed by a word character or by "." or "," and a digit, so "1" is not found in
 * "1.5". White space is folded first, so a phrase of the skill that wraps over two lines is found as one. The search is by string position, not by a pattern built from the token: a long token would make an
 * oversized pattern that the engine refuses to compile.
 */
function containsToken(haystack, token) {
  const text = foldSpace(haystack).toLowerCase();
  const wanted = foldSpace(token).toLowerCase();
  const startsWithDigit = /^\d/.test(token);
  const endsWithDigitOrPercent = /\d$|%$/.test(token);
  for (
    let from = text.indexOf(wanted);
    from !== -1;
    from = text.indexOf(wanted, from + 1)
  ) {
    const previous = text[from - 1] || '';
    const end = from + wanted.length;
    const next = text[end] || '';
    const followedByDecimal =
      /[.,]/.test(next) && /\d/.test(text[end + 1] || '');
    const startsClean = startsWithDigit
      ? !(WORD_CHARACTER.test(previous) || /[.,]/.test(previous))
      : !WORD_CHARACTER.test(previous);
    const endsClean = endsWithDigitOrPercent
      ? !(WORD_CHARACTER.test(next) || followedByDecimal)
      : !WORD_CHARACTER.test(next);
    if (startsClean && endsClean) return true;
  }
  return false;
}

/** The distinct candidate tokens of `text`, as { token, signal }. */
function leakCandidates(text) {
  const found = new Map();
  for (const signal of LEAK_SIGNALS) {
    for (const match of String(text).matchAll(signal.pattern)) {
      const token = (match[1] || match[0]).replace(/[.,;:!?]+$/, '').trim();
      if (
        !token ||
        (signal.skip && signal.skip(token)) ||
        isStockToken(token, signal.name)
      )
        continue;
      const key = ungroup(token).toLowerCase();
      if (!found.has(key)) found.set(key, { token, signal: signal.name });
    }
  }
  return [...found.values()];
}

/**
 * Leak problems for a list of scenarios ({ id, title, prompt, rubric? }). A candidate token is a leak when it is in
 * the SKILL.md body and not in the frontmatter description: the description is all a request writer may have seen,
 * so a body-only token is positive evidence that the skill's own text got in. Thousands separators are ignored.
 *
 * Every signal counts, and no other skill's text is needed. A token that several skills share is flagged too, which
 * is the right side to err on for a writer that refuses and repairs.
 */
function leakProblems(scenarios, { description = '', body = '' } = {}) {
  const bodyText = ungroup(body);
  const descriptionText = ungroup(description);
  const problems = [];
  for (const scenario of scenarios) {
    const text = [
      scenario.title,
      scenario.prompt,
      ...(Array.isArray(scenario.rubric) ? scenario.rubric : []),
    ]
      .filter((part) => typeof part === 'string')
      .join('\n');
    const unbroken = unbrokenRunIn(text);
    if (unbroken) {
      problems.push(
        `${scenario.id || '?'}: has ${unbroken} characters in a row with no space, which no request or checklist item needs; break it up or leave it out`,
      );
      continue;
    }
    for (const { token, signal } of leakCandidates(text)) {
      const ungrouped = ungroup(token);
      if (
        !containsToken(bodyText, ungrouped) ||
        containsToken(descriptionText, ungrouped)
      )
        continue;
      problems.push(
        `${scenario.id || '?'}: leaks body-only ${signal} "${token}" (in SKILL.md, not in the description)`,
      );
    }
  }
  return problems;
}

/**
 * The tokens leakProblems would refuse in any text: the candidates of the SKILL.md body that the description does not
 * hold, in body order. A writer told these up front can avoid them (12-20: "AWS style conventions" in a request
 * summary). Read line by line, so one long unbroken run does not hide the rest.
 * @param {string} skillMd the whole SKILL.md text
 * @returns {string[]}
 */
function bodyOnlyTokens(skillMd) {
  const body = skillBody(skillMd);
  const description = ungroup(descriptionOf(skillMd));
  const out = new Map();
  for (const line of body.split('\n')) {
    for (const { token } of leakCandidates(line)) {
      const key = ungroup(token).toLowerCase();
      if (!out.has(key) && !containsToken(description, ungroup(token))) out.set(key, token);
    }
  }
  return [...out.values()];
}

/**
 * ALL-CAPS labels of the skill (CRITICAL, IMPORTANT, ...) that a title, a request or a checklist item uses. A label is
 * an all-caps word of six or more letters that is in the body and not in the description. A request that already uses
 * the skill's output vocabulary tells the agent which skill it wants, and a checklist item that names the label
 * rewards an answer for printing it.
 */
function bodyLabelProblems(scenario, { body = '', description = '' } = {}) {
  const labelsIn = (text) =>
    new Set(String(text).match(/\b[A-Z]{6,}\b/g) || []);
  const bodyLabels = labelsIn(body);
  const descriptionLabels = labelsIn(description);
  const used = labelsIn(
    [
      scenario.title,
      scenario.prompt,
      ...(Array.isArray(scenario.rubric) ? scenario.rubric : []),
    ]
      .filter((part) => typeof part === 'string')
      .join('\n'),
  );
  return [...used]
    .filter((label) => bodyLabels.has(label) && !descriptionLabels.has(label))
    .sort()
    .map(
      (label) => `${scenario.id || '?'}: uses the skill's own label "${label}"`,
    );
}

// ---- copied wording --------------------------------------------------------------------------------

const copyWords = (text) =>
  String(text)
    .toLowerCase()
    .match(/[a-z0-9]+/g) || [];

/**
 * The first run of `runLength` consecutive words of `text` that also occurs in `source`, as the words joined by a
 * space, or null. A checklist item may name the outcome of a method in the requester's words and may not repeat the
 * skill's wording.
 */
function copiedRun(text, source, runLength = COPY_RUN_WORDS) {
  const sourceWords = copyWords(source);
  if (sourceWords.length < runLength) return null;
  const sourceRuns = new Set();
  for (let start = 0; start + runLength <= sourceWords.length; start += 1)
    sourceRuns.add(sourceWords.slice(start, start + runLength).join(' '));
  const words = copyWords(text);
  for (let start = 0; start + runLength <= words.length; start += 1) {
    const run = words.slice(start, start + runLength).join(' ');
    if (sourceRuns.has(run)) return run;
  }
  return null;
}

/** One problem per checklist item of `scenarios` that copies `runLength` consecutive words of `source`. */
function rubricCopyProblems(scenarios, source, runLength = COPY_RUN_WORDS) {
  const problems = [];
  for (const scenario of scenarios) {
    (Array.isArray(scenario.rubric) ? scenario.rubric : []).forEach(
      (item, index) => {
        const run =
          typeof item === 'string' ? copiedRun(item, source, runLength) : null;
        if (run)
          problems.push(
            `${scenario.id || '?'}: rubric item ${index + 1} copies ${runLength} consecutive words from the skill: "${run}"`,
          );
      },
    );
  }
  return problems;
}

/**
 * The pattern of one forbidden word: whole word, any case, its plural ("skills", "benchmarks"), any run of white space
 * between the words of a phrase (SKILL.md and a model's reply both wrap lines), and for a word that is also a verb
 * its "-ed" and "-ing" forms. A word that is also an ordinary adjective in the -ed form ("skilled") gets no verb forms.
 */
const FORBIDDEN_VERBS = Object.freeze(new Set(['benchmark']));
const FORBIDDEN_PATTERNS = Object.freeze(
  FORBIDDEN.map((word) => {
    const inflections = FORBIDDEN_VERBS.has(word) ? 'e?s|ed|ing' : 'e?s';
    return {
      word,
      pattern: new RegExp(
        `(?<![A-Za-z0-9])${word.split(' ').map(escapeRegExp).join('\\s+')}(?:${inflections})?(?![A-Za-z0-9])`,
        'i',
      ),
    };
  }),
);

/** Per-skill word forms the owner allowed (forbidden-word-exceptions.json, each with its ruling). */
const WORD_EXCEPTIONS = require('./forbidden-word-exceptions.json').skills;

/**
 * The forbidden words (see FORBIDDEN_PATTERNS) that `text` uses, as the entries of FORBIDDEN. With `skill`, a match
 * that is exactly a form the skill's exception allows does not count; any other form of the same word still does.
 */
function forbiddenWordsIn(text, skill) {
  const allowed = new Set((WORD_EXCEPTIONS[skill]?.allow ?? []).map((w) => w.toLowerCase()));
  return FORBIDDEN_PATTERNS.filter(({ pattern }) => {
    if (!allowed.size) return pattern.test(text);
    const all = new RegExp(pattern.source, 'gi');
    return [...text.matchAll(all)].some((m) => !allowed.has(m[0].toLowerCase()));
  }).map(({ word }) => word);
}

/** Problems for forbidden words in `text`, each prefixed with `label`; `skill` as forbiddenWordsIn. */
const forbiddenWordProblems = (text, label, skill) =>
  forbiddenWordsIn(text, skill).map(
    (word) => `${label}: uses forbidden word "${word}"`,
  );

// ---- a rules file ----------------------------------------------------------------------------------

/** Every gate above, applied to one text that a vote seat reads or that tasks are written from. */
function textProblems(skill, id, text, { description, body }) {
  const scenario = { id, title: '', prompt: text };
  const problems = leakProblems([scenario], { description, body });
  problems.push(
    ...skillNameProblems(skill, scenario, { description }).map(
      (problem) => `${id}: ${problem}`,
    ),
    ...bodyLabelProblems(scenario, { body, description }),
  );
  const run = copiedRun(text, body);
  if (run)
    problems.push(
      `${id}: copies ${COPY_RUN_WORDS} consecutive words from the skill: "${run}"`,
    );
  problems.push(...forbiddenWordProblems(text, id, skill));
  return problems;
}

/**
 * Problems in the texts a rule vote shows a seat: the request_context and each rule's outcome and scenario_hint. A
 * rule's source_quote and why stay on disk, so they are not checked. Also a problem when the rules file was made
 * from another SKILL.md than the one at hand, because the gates compare against that text. Empty means clean.
 */
function leakCheck(skill, rulesFile, skillMd) {
  const context = {
    description: descriptionOf(skillMd),
    body: skillBody(skillMd),
  };
  const problems = [];
  const sha256 = crypto.createHash('sha256').update(skillMd).digest('hex');
  if (rulesFile.skill_md_sha256 !== sha256)
    problems.push(
      `${skill}: rules file was made from a SKILL.md with sha256 ${rulesFile.skill_md_sha256}, the one at hand has ${sha256}`,
    );
  problems.push(
    ...textProblems(
      skill,
      `${skill}-request_context`,
      rulesFile.request_context,
      context,
    ),
  );
  for (const rule of rulesFile.rules) {
    problems.push(...textProblems(skill, rule.id, rule.outcome, context));
    problems.push(
      ...textProblems(
        skill,
        `${rule.id}/scenario_hint`,
        rule.scenario_hint,
        context,
      ),
    );
  }
  return problems;
}

// ---- checklist items that bundle several checks ----------------------------------------------------

/**
 * Every checklist item is scored pass or fail. An item that checks several independent things has no honest verdict
 * for an answer that meets some of them: judges round it differently, which is noise in the paired difference.
 *
 * Whether two checks are independent is a judgement, so the gate measures five surface signals of one. Each is
 * measured on the item with its illustrations removed (parentheticals, and the tail after "e.g.", "for example",
 * "such as", "including", "like", "via"), because an example list illustrates one requirement and adds none:
 *
 *   length     stripped length in characters
 *   list       the longest run of comma or "and" separated parts inside one clause
 *   clauses    independent requirement clauses: 1 + extra sentences + joins that start a new requirement
 *   artifacts  distinct named artifacts (commands, flags, files, identifiers, numbers), counted by the leak gate's
 *              own extractor so the two gates agree on what a named thing is
 *   acts       joins between two distinct acts ("find X AND rank it"), which the four signals above cannot see
 *
 * No single signal rejects an item, because each has legitimate uses. An item is bundled when `need` signals fire
 * together. Each `acts` shape carries its own weight: a weight of 2 lets that shape count as two signals, so it can
 * reject an item alone. The gate is informational for the writer: a flag is shown to the person who reviews the
 * tasks and never refuses a set.
 */
const BUNDLE_THRESHOLDS = Object.freeze({
  length: 200,
  list: 4,
  clauses: 3,
  artifacts: 5,
  acts: Object.freeze({
    directive: 1,
    twoCase: 2,
    secondSubject: 1,
    concurrent: 1,
    sequence: 1,
  }),
  need: 2,
});
/** Introduces an illustration: everything after it, up to the next sentence, is not a requirement. */
const ILLUSTRATION =
  /\be\.g\.[^;:]*?(?=\.\s|;|$)|\b(?:for example|such as|for instance|including|like|via)\b[^.;:]*/gi;
/** A join that starts another requirement rather than extending the same one. */
const CLAUSE_JOIN =
  /;|,\s*(?:and|plus|as well as)\s|\s(?:as well as|and also)\s/gi;
const LIST_SPLIT = /,\s*(?:and\s+|or\s+)?|\s+and\s+/;
/**
 * The shapes an `acts` join can take. `raw` shapes are read on the item as written, because an illustration ("such
 * as X followed by Y") can hold the second act and requirementOf removes it. "and then" is left out on purpose: it
 * usually marks one procedure ("opens the menu first and then picks the option"). So is any plain "and <verb>
 * <object>" join, which ordinary single-assertion items use constantly.
 */
const ACT_SHAPES = Object.freeze({
  /** A join into an act that is a verdict or a request to someone: "and ranks it as the top blocker". */
  directive: Object.freeze({
    pattern:
      /(?:,\s*and|\band|;|,\s*then|\bthen)\s+(?:then\s+|also\s+|first\s+|still\s+)?(?:rank|prioriti[sz]e|ask|request|raise|escalate|publish|pause|approve|decline|defer|hold|reject)(?:s|es|ed|ing)?\b/gi,
    raw: false,
  }),
  /** Two cases of one condition: "X for A, or Y for B". */
  twoCase: Object.freeze({
    pattern: /,\s*or\s+(?:to|for|with|use|in|on)\b/gi,
    raw: false,
  }),
  /** A second assertion with its own subject: "... and the description does not mention it". */
  secondSubject: Object.freeze({
    pattern:
      /\band\s+(?:the|a|an|its|their|it|they)\s+[^,.;:]{0,60}?\b(?:does not|do not|is not|are not|should|must|may|can|omits|lacks)\b/gi,
    raw: false,
  }),
  /** Two acts at once: "polite in tone while still declining to ...". */
  concurrent: Object.freeze({
    pattern: /\bwhile\s+(?:still\s+)?[a-z]+ing\b/gi,
    raw: false,
  }),
  /** One act after another: "X followed by Y". */
  sequence: Object.freeze({ pattern: /\bfollowed by\b/gi, raw: true }),
});
const ACT_LABELS = Object.freeze({
  directive: 'a join into a directive act',
  twoCase: 'a two-case condition',
  secondSubject: 'a second assertion with its own subject',
  concurrent: 'two concurrent acts',
  sequence: 'two acts in sequence',
});

/** An item with its illustrations removed: what is left is the requirement itself. */
const requirementOf = (item) =>
  String(item)
    .replace(/\((?:[^()]|\([^()]*\))*\)/g, ' ')
    .replace(ILLUSTRATION, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** How many times each `acts` shape occurs in one item. */
function actShapesOf(item, requirement) {
  const counts = {};
  for (const [name, { pattern, raw }] of Object.entries(ACT_SHAPES))
    counts[name] = (
      (raw ? String(item) : requirement).match(pattern) || []
    ).length;
  return counts;
}

/** The five measurements for one checklist item. */
function bundleMeasures(item) {
  const requirement = requirementOf(item);
  const sentences = requirement
    .split(/(?<=[.!?])\s+(?=[A-Z])/)
    .filter((sentence) => sentence.length > 3).length;
  const joins = (requirement.match(CLAUSE_JOIN) || []).length;
  let list = 0;
  // A thousands separator belongs to one number, not to a list: "1,800 messages and 2,600 msg/s" is two numbers, and
  // LIST_SPLIT would split each at its comma.
  for (const segment of ungroup(requirement).split(/[:;.]/)) {
    if ((segment.match(/,/g) || []).length >= 2)
      list = Math.max(list, segment.split(LIST_SPLIT).length);
  }
  // `[^()]*` stops at the next parenthesis: `[^)]*` rescans to the end of the item from every unclosed `(`.
  const artifacts = leakCandidates(
    String(item).replace(/\([^()]*\)/g, ' '),
  ).length;
  const actShapes = actShapesOf(item, requirement);
  return {
    length: requirement.length,
    list,
    clauses: sentences + joins,
    artifacts,
    actShapes,
  };
}

/**
 * Which signals fire for an item under BUNDLE_THRESHOLDS, as readable strings, and the score they add up to. Each of
 * the first four signals scores 1. Each `acts` shape that occurs scores its weight in `thresholds.acts`.
 */
function bundleSignals(item) {
  const thresholds = BUNDLE_THRESHOLDS;
  const measures = bundleMeasures(item);
  const fired = [];
  if (measures.length > thresholds.length)
    fired.push(`length ${measures.length} > ${thresholds.length}`);
  if (measures.list >= thresholds.list)
    fired.push(`list of ${measures.list} >= ${thresholds.list}`);
  if (measures.clauses >= thresholds.clauses)
    fired.push(`${measures.clauses} clauses >= ${thresholds.clauses}`);
  if (measures.artifacts >= thresholds.artifacts)
    fired.push(
      `${measures.artifacts} named artifacts >= ${thresholds.artifacts}`,
    );
  let score = fired.length;
  for (const [name, weight] of Object.entries(thresholds.acts)) {
    if (!weight || !measures.actShapes[name]) continue;
    fired.push(
      `${ACT_LABELS[name]}${weight > 1 ? ` (counts as ${weight})` : ''}`,
    );
    score += weight;
  }
  return { fired, score };
}

/** Bundled-item problems for `scenarios`, as "<scenario id>: <reason>". */
function bundledItemProblems(scenarios) {
  const problems = [];
  for (const scenario of scenarios) {
    if (!Array.isArray(scenario.rubric)) continue;
    scenario.rubric.forEach((item, index) => {
      // An item over the reader's limit is refused by the set check, and an unbroken run by the leak gate; reading
      // either here would only cost time.
      if (
        typeof item !== 'string' ||
        item.length > LIMITS.maxItemChars ||
        unbrokenRunIn(item)
      )
        return;
      const { fired, score } = bundleSignals(item);
      if (score < BUNDLE_THRESHOLDS.need) return;
      const head = item.length > 70 ? `${item.slice(0, 70)}...` : item;
      problems.push(
        `${scenario.id || '?'}: rubric item ${index + 1} bundles several checks (${fired.join('; ')}); split it into one assertion per item: "${head}"`,
      );
    });
  }
  return problems;
}

// ---- text the baseline manifest refuses ------------------------------------------------------------

/**
 * Findings for text a model wrote that the baseline manifest would refuse: credential-shaped strings, a home-directory
 * path, a 12-digit number that is not an AWS documentation account id. The manifest scan reads one unbroken run of
 * digits, so the text is also read in the forms a number takes to get past it: digits in groups of four split by
 * spaces or dashes, digits in groups of three split by commas, and digits glued to a word such as a prefix. A dotted
 * number is left alone, because a dotted address has twelve digits too. A finding never repeats the value, so it is
 * safe to put in a message.
 */
function sensitiveFindings(label, text) {
  const written = String(text);
  const unhidden = written
    .replace(
      /(?<![0-9])([0-9]{4})[ -]([0-9]{4})[ -]([0-9]{4})(?![0-9])/g,
      '$1$2$3',
    )
    .replace(
      /(?<![0-9])([0-9]{3}),([0-9]{3}),([0-9]{3}),([0-9]{3})(?![0-9])/g,
      '$1$2$3$4',
    )
    .replace(/(?<=[A-Za-z])(?=[0-9])|(?<=[0-9])(?=[A-Za-z])/g, ' ');
  // The shapes GitHub push protection blocks that the manifest scan does not have (a Stripe key, 12-22: push 54329d730),
  // and a placeholder whose kind the bench cannot expand.
  const pushOnly = keyShapesIn(written).filter((k) => k.shape === 'stripe_key').length;
  return [
    ...new Set([...scanText(label, written), ...scanText(label, unhidden)]),
    ...(pushOnly ? [`${label}: key-shaped text (stripe_key, ${pushOnly} found): plant a secret as {{FAKE_SECRET:<kind>}} (${Object.keys(FAKE_KINDS).join(', ')}), never a key`] : []),
    ...unknownPlaceholders(written).map((p) => `${label}: ${p} names an unknown fake secret kind; use one of ${Object.keys(FAKE_KINDS).join(', ')}`),
  ];
}

module.exports = {
  COPY_RUN_WORDS,
  FORBIDDEN,
  MAX_REPLY_CHARS,
  bodyLabelProblems,
  bodyOnlyTokens,
  bundledItemProblems,
  copiedRun,
  descriptionOf,
  forbiddenWordProblems,
  forbiddenWordsIn,
  leakCheck,
  leakProblems,
  rubricCopyProblems,
  skillBody,
  sensitiveFindings,
  skillNameProblems,
};
