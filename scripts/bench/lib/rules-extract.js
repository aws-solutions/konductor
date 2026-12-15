// SPDX-License-Identifier: Apache-2.0
/**
 * The extract step of the rules writer: a model reads a skill's SKILL.md and writes the candidate rules the vote
 * then judges. PAID when its `call` is a model call (createExtractCall); this module makes no call itself, so the
 * rules can be tested with a stub.
 *
 * Every reply goes through the checks of rules-extract-checks.js (shape, quotes, leak gates, sensitive text, class
 * counts). A reply with problems gets a repair call: the same prompt, the rejected reply and the problems found, until
 * ATTEMPTS calls are used. A file is written only for a reply that passes, and never over a file that exists, so a
 * person's edit or an earlier run's rules are never replaced. Files, under bench/out/writer/<skill>/ (ignored by git):
 *
 *   rules.json                     the rules: skill, skill_md_sha256, request_context, 8 to 12 rules
 *   evidence/extract.<nn>.json     every call: ok flag, error, USD, the problems found, and the reply when it was read
 *   evidence/extract-check.json    the accepted file's class counts and its informational warnings
 *   evidence/extract-failed.json   the skill had no passing reply; a later run tries it again
 *
 * A call that fails is sorted with retry.js classifyError: a credential failure stops the whole job (it is fatal), a
 * provider block or a call that can never work ends the skill at once, and any other failure takes the next attempt.
 * A breaker counts skills that got no reply at all: SYSTEMIC_AFTER of them in a row stop the job, because the backend
 * is down and every further call would be paid for nothing. A skill that ended on a provider block does not count
 * and does not reset the streak, because the provider answered; one that ended on a call that can never work counts.
 * A file that cannot be written is fatal: no new call starts, and the calls already in flight finish.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const { printable } = require('./baseline-manifest');
const { sha256 } = require('./provenance');
const { parseJson } = require('./read-file');
const { redact } = require('./redact');
const {
  RULES_MAX,
  RULES_MIN,
  USEFUL_MIN,
  GENERIC_MIN,
  checkReply,
  checkRulesData,
  ruleId,
} = require('./rules-extract-checks');
const { pool } = require('./pool');
const {
  CallError,
  SYSTEMIC_AFTER,
  classifyError,
  createBreaker,
  retryDelayMs,
} = require('./retry');
const { MAX_PROMPT_BYTES } = require('./opencode');
const { FORBIDDEN, descriptionOf, skillBody } = require('./writer-gates');

/** Ledger stage of every call of this step. */
const STAGE = 'rules-extract';
/** Calls per skill: the first, and up to 2 repair or retry calls. */
const ATTEMPTS = 3;
/** Problems a repair prompt lists; the rest are counted. */
const LISTED_PROBLEMS = 40;
const REASON_CHARS = 400;
const RAW_TEXT_CHARS = 20000;
/** Characters of a rejected reply that a repair prompt carries back. */
const REPAIR_REPLY_CHARS = 12000;
/** Characters of one listed problem in a repair prompt; a problem may quote the model's own text. */
const PROBLEM_CHARS = 300;
/**
 * Bytes a repair call adds to the first prompt at most: the rejected reply (REPAIR_REPLY_CHARS characters, up to 3
 * bytes each), the listed problems (PROBLEM_CHARS each) and the framing lines. A skill is extracted only when its
 * first prompt plus this fits under the prompt limit, so no call of the skill can be refused for its size.
 */
const REPAIR_ALLOWANCE_BYTES =
  REPAIR_REPLY_CHARS * 3 + LISTED_PROBLEMS * PROBLEM_CHARS * 3 + 2000;

/**
 * Rewording examples: a sentence of some SKILL.md, and the outcome written for it. The outcome says what the answer
 * achieves; it does not carry the skill's labels, template names or notation.
 */
const REWORDING = Object.freeze([
  [
    'Present findings as: CRITICAL → IMPORTANT → SUGGESTION.',
    'Findings are ordered from most to least severe, with must-fix issues clearly separated from should-fix and optional ones.',
  ],
  [
    'Ask: "Fix these issues? [y/n]"',
    'The review ends by asking whether the author wants the issues fixed.',
  ],
  [
    'Directory names MUST be kebab-case',
    'The requirements are saved in a per-feature location whose folder name is a short, lowercase, hyphen-separated name derived from the feature.',
  ],
  [
    'Context, Decision, Status, Alternatives Considered, Consequences',
    'The write-up covers the situation, the choice, its standing, the options weighed and the consequences.',
  ],
]);

/** One rule of each class, as the shape of a rule. */
const EXAMPLE_RULES = Object.freeze([
  {
    id: 'example-review-r04',
    source_quote: 'Multi-item updates use transactions (atomic)',
    class: 'useful',
    outcome:
      'Flags updates that change several records without making them all-or-nothing, and read-then-write sequences that can race under concurrent requests, as serious problems.',
    why: 'These cause intermittent data corruption that tests rarely catch.',
    scenario_hint: 'Diff that updates two related records in separate calls.',
  },
  {
    id: 'example-report-r03',
    source_quote: 'Report period or date missing',
    class: 'generic',
    outcome:
      'The report states the period it covers and the date it was produced.',
    why: 'Reports get forwarded and filed; readers must know how current they are.',
    scenario_hint: 'Any request for a periodic status report.',
  },
  {
    id: 'example-tasks-r09',
    source_quote: 'Numbered checkbox list',
    class: 'style',
    outcome:
      'Tasks are numbered and each has a checkbox that can be ticked off.',
    why: '',
    scenario_hint: 'Any request to produce an implementation task list.',
  },
]);
const EXAMPLE_CONTEXTS = Object.freeze([
  'A request to write up a significant architecture decision, with the chosen option and its trade-offs, so the team can refer back to it later.',
  'A request to review a set of backend code changes for problems before they go to a teammate for approval.',
]);

// ---- files -----------------------------------------------------------------------------------------------------

/** The writer folder of one skill and the files in it. */
function writerPaths(layout, skill) {
  const dir = path.join(layout.outDir, 'writer', skill);
  const evidence = path.join(dir, 'evidence');
  return {
    dir,
    evidence,
    rules: path.join(dir, 'rules.json'),
    check: path.join(evidence, 'extract-check.json'),
    failed: path.join(evidence, 'extract-failed.json'),
    rawFile: (number) =>
      path.join(evidence, `extract.${String(number).padStart(2, '0')}.json`),
  };
}

const jsonText = (value) => `${JSON.stringify(value, null, 2)}\n`;

/**
 * Masks in stored evidence what the run redactor does not know as a secret: a 12-digit number (an account id has
 * that shape) and a home folder path: `/home/<name>` and `/Users/<name>` as written (a lowercase `/users/` is
 * usually a URL path), and a Windows `<drive>:\Users\<name>` in any case, with forward slashes or up to four
 * backslashes (JSON inside JSON). The checks already refuse such text in a rules file; this keeps a rejected reply's
 * copy on disk free of it too.
 */
const maskEvidence = (text) =>
  String(text)
    .replace(/(?<![0-9])[0-9]{12}(?![0-9])/g, '<12-digit number>')
    .replace(
      /(?:\/local)?\/home\/[^\s"'\/]+|\/Users\/[^\s"'\/]+|[A-Za-z]:(?:\\{1,4}|\/)[Uu][Ss][Ee][Rr][Ss](?:\\{1,4}|\/)[^\s"'\\/]+/g,
      '<home>',
    );

/**
 * A file of the writer could not be written (a full disk, a folder that is not writable). It is fatal: a further call
 * would be paid for and its result lost, so no new call starts; the calls already in flight finish and are booked.
 * writer-job.js reports it as an I/O stop.
 */
class WriterWriteError extends Error {
  constructor(file, cause, verb = 'write') {
    super(
      `cannot ${verb} ${file}: ${cause && cause.code ? cause.code : String(cause && cause.message)}`,
    );
    this.name = 'WriterWriteError';
    this.file = file;
    this.code = cause && cause.code;
    this.fatal = true;
  }
}

/** Runs `write`, turning a file-system error into a WriterWriteError for `file`; `verb` names what failed. */
function guardWrite(file, write, verb = 'write') {
  try {
    return write();
  } catch (error) {
    if (error instanceof WriterWriteError) throw error;
    throw new WriterWriteError(file, error, verb);
  }
}

/** Writes `text` to `file` through a temporary file, so a reader never sees half a file. Throws WriterWriteError. */
function writeAtomic(file, text) {
  guardWrite(file, () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, text);
    fs.renameSync(temporary, file);
  });
}

/** The number of extract calls already on disk for the skill: a later run goes on with the numbering. */
function callsOnDisk(paths) {
  if (!fs.existsSync(paths.evidence)) return 0;
  return fs
    .readdirSync(paths.evidence)
    .filter((name) => /^extract\.\d+\.json$/.test(name)).length;
}

/**
 * 'pending' when the skill has no rules file, 'stale' when its rules file records another SKILL.md than `skillMd`,
 * else 'done' (whoever made it). A file that cannot be read as JSON is 'done' here; the vote step refuses it with its
 * reason. A stale file is never replaced: a person moves it aside to extract again.
 */
function skillState(layout, skill, skillMd) {
  const file = writerPaths(layout, skill).rules;
  if (!fs.existsSync(file)) return 'pending';
  if (typeof skillMd !== 'string') return 'done';
  let recorded;
  try {
    recorded = JSON.parse(fs.readFileSync(file, 'utf8')).skill_md_sha256;
  } catch {
    return 'done';
  }
  return recorded === sha256(skillMd) ? 'done' : 'stale';
}

// ---- the prompt ------------------------------------------------------------------------------------------------

/**
 * Capitalised labels of six letters or more that the body of SKILL.md uses and its description does not. These are
 * the labels writer-gates.js bodyLabelProblems refuses in a judge-facing text, listed in the prompt so the model can
 * avoid them on the first call.
 */
function flaggedLabels(skillMd) {
  const labelsIn = (text) =>
    new Set(String(text).match(/\b[A-Z]{6,}\b/g) || []);
  const described = labelsIn(descriptionOf(skillMd));
  return [...labelsIn(skillBody(skillMd))]
    .filter((label) => !described.has(label))
    .sort();
}

/**
 * The prompt of one call. `input` is { skill, skillMd }. `previous` ({ text, problems }) makes it a repair call: the
 * rejected reply and what was wrong with it. The model sees SKILL.md; what it writes for the judges must stay blind
 * to it, and the checks enforce that.
 */
function buildPrompt(input, { previous = null } = {}) {
  const { skill, skillMd } = input;
  const labels = flaggedLabels(skillMd);
  const lines = [
    `You extract the candidate rules of one skill of an AI assistant. The skill is the instruction file SKILL.md below. A rule is one requirement that the skill puts on the assistant's answer to a kind of request. The rules go to a panel of judges who have never seen the skill: each judge is shown one rule's request context, kind of request and outcome, and decides whether a careful expert would want an answer to meet that outcome. The rules that survive are turned into test tasks. You write between ${RULES_MIN} and ${RULES_MAX} rules; write ${RULES_MAX} when the skill has that many distinct requirements.`,
    '',
    `Skill name: ${skill}`,
    '',
    '=== SKILL.md ===',
    skillMd.trim(),
    '=== end of SKILL.md ===',
    '',
    'What to write',
    '',
    "1. A rule must be decidable by reading an answer to a request that a person typed to an assistant. Skip requirements about the assistant's own workflow that leave no trace in the answer (which tools it calls, which files it reads, what it remembers, which skill it loads, how it delegates). Spread the rules over the skill's sections; do not write two rules for the same requirement.",
    '2. Give each rule one of three classes.',
    '   - useful: a requirement that changes what the answer says or does, and that a careful assistant would often not do without the skill. Most rules are useful.',
    '   - generic: good practice that any careful assistant follows anyway. These are guards: the skill should not lose them.',
    '   - style: layout, template, section order, numbering, labels or wording conventions of the answer.',
    `   A typical list of 12 has 7 to 10 useful, 1 to 3 generic and 1 to 4 style rules. At least ${USEFUL_MIN} must be useful and at least ${GENERIC_MIN} must be generic: later steps cannot build tasks without them.`,
    '3. source_quote is the sentence or phrase of SKILL.md the rule comes from, copied character for character on one line (keep backticks, punctuation and the exact spacing; do not use an ellipsis or join two places). It must be a substring of SKILL.md. Choose the shortest quote that carries the requirement, but at least a few words long.',
    '4. outcome states what the answer achieves, as an outcome that a judge can decide from the answer in any format. Describe the effect, in the words an expert would use. Do not reproduce the skill\'s labels, template or section names, keywords, status or severity names, file names or notation: a judge who has not seen the skill must understand it, and the text must not reveal the skill. A style rule describes the layout in plain words, for example "has a checkbox that can be ticked off", not by the skill\'s own markup.',
    '5. why is one sentence on what goes wrong when the outcome is missing. A style rule has an empty why (""); every other rule needs one.',
    '6. scenario_hint is the kind of request in which the rule matters, written as a situation, for example "Diff that updates two related records in separate calls." For a generic or style rule that applies to every request of this kind, write "Any request to <what the skill is for>."',
    '7. request_context is one sentence, "A request to ...", that says what kind of request the skill serves. It is shown to every judge, so it must not name the skill or its vocabulary.',
    `8. ids are ${ruleId(skill, 1)} to ${ruleId(skill, RULES_MAX)}, in order, with no gap.`,
    '',
    'Rewording examples. Each pair is a sentence of some SKILL.md and the outcome written for it:',
    ...REWORDING.map(([quote, outcome]) => `- "${quote}"  ->  "${outcome}"`),
    '',
    'The shape of a rule, one example per class, from other skills (do not copy their text):',
    ...EXAMPLE_RULES.map((rule) => JSON.stringify(rule)),
    '',
    'Examples of request_context, from other skills:',
    ...EXAMPLE_CONTEXTS.map((context) => `- ${context}`),
    '',
    'The texts the judges see are request_context, every outcome and every scenario_hint. They are checked by code, and a reply that fails is sent back to you. These texts must not contain',
    `- the skill name ${skill} or any of its parts as a name, and these words: ${FORBIDDEN.join(', ')};`,
    '- six consecutive words copied from SKILL.md;',
    "- names, labels, identifiers, file names and terms that appear only in the body of SKILL.md and not in its description (section titles, template names, status or severity labels, keywords, the skill's notation, folder and variable names). Do not write severity labels in capitals.",
    ...(labels.length
      ? [
          `These labels of SKILL.md are flagged: ${labels.map((label) => `"${label}"`).join(', ')}.`,
        ]
      : []),
    'No string of the reply may hold a credential, a home folder path or an account number.',
    '',
    'Output format. Reply with one JSON object and nothing else: no preface, no closing remark, no code fence. The keys are:',
    '{ "request_context": "...", "rules": [ { "id": "...", "source_quote": "...", "class": "useful", "outcome": "...", "why": "...", "scenario_hint": "..." }, ... ] }',
    'Each rule has exactly those six keys. Do not write skill or skill_md_sha256; the job adds them.',
  ];
  if (previous) {
    const { problems } = previous;
    lines.push(
      '',
      '=== Your previous reply was rejected ===',
      'These problems were found. Write the complete JSON object again with all of them fixed, and keep what was already right.',
      ...problems
        .slice(0, LISTED_PROBLEMS)
        .map((problem) => `- ${String(problem).slice(0, PROBLEM_CHARS)}`),
      ...(problems.length > LISTED_PROBLEMS
        ? [`- ... and ${problems.length - LISTED_PROBLEMS} more`]
        : []),
      '',
      '=== The rejected reply ===',
      String(previous.text).trim().slice(0, REPAIR_REPLY_CHARS),
      '=== end of the rejected reply ===',
    );
  }
  return lines.join('\n');
}

// ---- writing ---------------------------------------------------------------------------------------------------

/**
 * Writes rules.json for an accepted reply, never over a file that exists. The text is staged in a folder of its own,
 * read back and checked again with checkRulesData, so a file the vote would refuse is never put in place; the staged
 * file is then hard-linked to its name, which fails when the name is taken. Returns { written: true, file, text } or
 * { written: false, reason: 'exists' }. Throws an Error when the staged text fails the checks, and WriterWriteError when
 * a file cannot be written.
 */
function writeRulesFile({ paths, skill, data, skillMd }) {
  if (fs.existsSync(paths.rules)) return { written: false, reason: 'exists' };
  const stage = guardWrite(paths.dir, () => {
    fs.mkdirSync(paths.dir, { recursive: true });
    return fs.mkdtempSync(path.join(paths.dir, '.extract-'));
  });
  const staged = path.join(stage, 'rules.json');
  const text = jsonText(data);
  try {
    guardWrite(staged, () => fs.writeFileSync(staged, text));
    const readBack = parseJson(
      guardWrite(staged, () => fs.readFileSync(staged, 'utf8'), 'read back'),
      staged,
    );
    const recheck = checkRulesData({ skill, data: readBack, skillMd });
    if (!recheck.ok)
      throw new Error(
        `the written rules fail their checks: ${recheck.errors[0]}${recheck.errors.length > 1 ? ` (and ${recheck.errors.length - 1} more)` : ''}`,
      );
    try {
      fs.linkSync(staged, paths.rules);
    } catch (error) {
      if (error.code === 'EEXIST') return { written: false, reason: 'exists' };
      // A file system without hard links: a copy that still refuses to replace a file.
      try {
        fs.copyFileSync(staged, paths.rules, fs.constants.COPYFILE_EXCL);
      } catch (copyError) {
        if (copyError.code === 'EEXIST')
          return { written: false, reason: 'exists' };
        throw new WriterWriteError(paths.rules, copyError);
      }
    }
    return { written: true, file: paths.rules, text };
  } finally {
    // The stage is a temporary folder: a failed removal leaves it behind and must not end the job after rules.json
    // is in place.
    try {
      fs.rmSync(stage, { recursive: true, force: true });
    } catch {
      // left behind
    }
  }
}

// ---- running ---------------------------------------------------------------------------------------------------

/** One call's record on disk. The reply is kept when the call succeeded, cut to RAW_TEXT_CHARS. */
function callRecord({
  skill,
  attempt,
  number,
  result,
  problems,
  accepted,
  now,
  redactor,
}) {
  return {
    skill,
    stage: STAGE,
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
            redactor(String(result.text || ''), {
              maxChars: RAW_TEXT_CHARS,
            }),
          ),
        }
      : {}),
    ts: now().toISOString(),
  };
}

/**
 * Extracts the rules of one skill. `call(job, attempt, prompt, meta)` returns { ok, text, usd, ms, error, cutOff }
 * (createExtractCall); `meta` is { repair: true } for a call that carries a rejected reply. Returns
 * { skill, status, usd, calls, counts?, warnings?, reason? } where status is written, exists or failed. Throws a fatal
 * CallError on a credential failure, and rethrows any error that is fatal (a spend stop, a ledger error).
 */
async function extractSkill({
  job,
  layout,
  call,
  attempts = ATTEMPTS,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  delayMs = retryDelayMs,
  now = () => new Date(),
  redactor = redact,
}) {
  const { skill, skillMd } = job;
  const paths = writerPaths(layout, skill);
  let number = callsOnDisk(paths);
  let made = 0;
  let previous = null;
  let usd = 0;
  let anyOk = false;
  let lastKind = null;
  let lastReason = 'no call was made';
  const keep = (record) =>
    writeAtomic(paths.rawFile(record.call), jsonText(record));
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (fs.existsSync(paths.rules))
      return { skill, status: 'exists', usd, calls: made };
    if (attempt > 1) await sleep(delayMs(attempt));
    const prompt = buildPrompt(job, { previous });
    const bytes = Buffer.byteLength(prompt, 'utf8');
    // writer-job.js refuses such a skill before any call; this guards a direct caller.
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
    if (!result.ok) {
      keep(
        callRecord({
          skill,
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
      // A block or a call that can never work gives the same answer again: the skill ends here.
      if (kind === 'refusal' || kind === 'permanent') break;
      continue;
    }
    anyOk = true;
    const check = checkReply({ skill, text: result.text, skillMd });
    let problems = check.errors;
    let wrote = null;
    if (check.ok) {
      try {
        wrote = writeRulesFile({ paths, skill, data: check.data, skillMd });
      } catch (error) {
        if (error instanceof WriterWriteError) throw error;
        problems = [String(error.message)];
      }
    }
    const accepted = Boolean(wrote && wrote.written);
    keep(
      callRecord({
        skill,
        attempt,
        number,
        result,
        problems,
        accepted,
        now,
        redactor,
      }),
    );
    if (wrote && !wrote.written)
      return { skill, status: 'exists', usd, calls: made };
    if (accepted) {
      writeAtomic(
        paths.check,
        jsonText({
          skill,
          skill_md_sha256: sha256(skillMd),
          calls: made,
          usd: Number(usd.toFixed(6)),
          counts: check.counts,
          warnings: check.warnings.map(printable),
          ts: now().toISOString(),
        }),
      );
      if (fs.existsSync(paths.failed))
        guardWrite(paths.failed, () => fs.rmSync(paths.failed));
      return {
        skill,
        status: 'written',
        usd,
        calls: made,
        counts: check.counts,
        warnings: check.warnings,
      };
    }
    lastReason = `${problems.length} problem(s), first: ${printable(problems[0] || 'none')}`;
    previous = { text: String(result.text || ''), problems };
  }
  writeAtomic(
    paths.failed,
    jsonText({
      skill,
      usd: Number(usd.toFixed(6)),
      reason: lastReason,
      any_reply: anyOk,
      ts: now().toISOString(),
    }),
  );
  return {
    skill,
    status: 'failed',
    usd,
    calls: made,
    reason: lastReason,
    anyOk,
    blocked: !anyOk && lastKind === 'refusal',
  };
}

/**
 * Runs the extract step for `jobs` ([{ skill, skillMd }]), `concurrency` skills at a time. A skill that already has a
 * rules file is skipped without a call. Returns { written, exists, failed: [{ skill, reason }], usd }. A fatal error
 * (credentials, a spend stop, a ledger error, a file that cannot be written, or SYSTEMIC_AFTER skills in a row with
 * no reply, see the file header) stops the step. It is thrown after the calls in flight finish; files already
 * written are kept, and the error carries `partial` with the results so far, the USD of every call made included.
 */
async function runExtract({
  jobs,
  layout,
  call,
  concurrency = 1,
  systemicAfter = SYSTEMIC_AFTER,
  log = () => {},
  redactor = redact,
  ...options
}) {
  const results = { written: [], exists: [], failed: [], usd: 0 };
  const breaker = createBreaker({ after: systemicAfter, redact: redactor });
  const work = async (job) => {
    const state = skillState(layout, job.skill, job.skillMd);
    if (state !== 'pending') {
      results.exists.push(job.skill);
      log(
        state === 'stale'
          ? `${job.skill}: rules.json was made from another SKILL.md; skipped, no call (move it aside to extract again)`
          : `${job.skill}: rules.json is on disk; skipped, no call`,
      );
      return;
    }
    // Spend is added per call, so a call paid just before a fatal error is still in `partial`.
    const countedCall = async (...callArgs) => {
      const result = await call(...callArgs);
      results.usd += Number(result.usd) || 0;
      return result;
    };
    const outcome = await extractSkill({
      job,
      layout,
      call: countedCall,
      redactor,
      ...options,
    });
    if (outcome.status === 'written') {
      results.written.push(job.skill);
      breaker.recordSuccess();
      const { useful, generic, style } = outcome.counts;
      log(
        `${job.skill}: written after ${outcome.calls} call(s), USD ${outcome.usd.toFixed(2)}; ${useful} useful, ${generic} generic, ${style} style`,
      );
    } else if (outcome.status === 'exists') {
      results.exists.push(job.skill);
      log(`${job.skill}: a rules file appeared meanwhile and was kept`);
    } else {
      results.failed.push({ skill: job.skill, reason: outcome.reason });
      log(`${job.skill}: NOT written: ${outcome.reason}`);
      // A reply that fails its checks means the backend works. A provider block also means it answered, so it
      // neither counts nor resets the streak (as in retry.js). A skill with no reply for any other reason counts.
      if (outcome.anyOk) breaker.recordSuccess();
      else if (!outcome.blocked) breaker.recordFailure(outcome.reason);
    }
  };
  try {
    const settled = await pool(jobs, concurrency, work);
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
  REPAIR_ALLOWANCE_BYTES,
  WriterWriteError,
  writeAtomic,
  REWORDING,
  EXAMPLE_RULES,
  writerPaths,
  skillState,
  flaggedLabels,
  buildPrompt,
  writeRulesFile,
  extractSkill,
  runExtract,
};
