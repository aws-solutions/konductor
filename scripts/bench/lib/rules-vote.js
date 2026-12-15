// SPDX-License-Identifier: Apache-2.0
/**
 * The vote step of the rules writer: three blind judge seats vote on each candidate rule of a skill's rules.json
 * (rules-extract.js). PAID when its `call` is a model call (createVoteCall); this module makes no call itself.
 *
 * Blinding. The prompt of one vote carries the rules file's request_context and the rule's scenario_hint and outcome,
 * and nothing else: the skill name, source_quote, why and class stay on disk. Before any call those texts go through
 * the extract step's checks (rules-extract-checks.js checkRulesData, which runs the leak gates of writer-gates.js);
 * any problem refuses the skill, so no vote is paid for on a text that could reveal the skill.
 *
 * The rule a vote keeps: at least 2 of the 3 seats endorse it and fewer than 2 call it style only (keptFrom).
 *
 * The writer's family. The model that wrote the rules may also hold a seat, or share its family with one (the default
 * writer is the `anthropic` seat's model). The summary names those seats (`writer_seats`) and marks each rule whose
 * outcome turns on their vote (`writer_decided`: flipping those seats' endorse would flip `kept`). Such a rule is a
 * 2 of 3 keep or a 1 of 3 drop, and the owner's approval flags it, so the writer's family never decides a rule alone.
 *
 * Binding. Every vote file records the SHA-256 of the exact bytes of the rules.json it voted on. A vote whose hash is
 * not the current file's is not a finished vote, so an edit to the rules after the vote voids it and the next run
 * votes again. The summary records the same hash.
 *
 * Files, under bench/out/writer/<skill>/ (ignored by git):
 *
 *   votes/<rule id>.<seat>.json   one call: the vote, the seat's model, USD, the rules hash, an error when it failed
 *   vote.json                     the summary: per rule the votes, the counts and `kept` (null while a seat is
 *                                 missing). Its { skill_md_sha256, rules } is the `votes` input of rules-baseline.js
 *   rule-list.md                  the same, for a person: kept, dropped and pending rules with each seat's reason
 *
 * Each seat runs in a pool of its own width (judge_concurrency, judge_concurrency_by_seat), so a slow seat does not
 * hold the others. A failed call is tried again up to ATTEMPTS times; a credential failure is fatal, and so is a vote
 * file that cannot be written (every further call would be paid and lost). Each seat has a breaker, counted as the
 * judge job counts judgments: SYSTEMIC_AFTER votes in a row on one seat that got no reply on any try stop the step.
 * A vote that ended on a call that can never work counts. A provider block neither counts nor resets the streak (as
 * in retry.js), and any reply, a vote or not, resets it, because the seat answered. A failed vote is written with
 * its error, so the next run tries it again. The vote never asks for a reasoning effort: a yes or no needs none, and
 * the default of each model is what the seat was tested with.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const { printable } = require('./baseline-manifest');
const { sha256 } = require('./provenance');
const { parseJson } = require('./read-file');
const { redact } = require('./redact');
const { checkRulesData, parseJsonReply } = require('./rules-extract-checks');
const { createPools } = require('./pool');
const {
  CallError,
  SYSTEMIC_AFTER,
  classifyError,
  createBreaker,
  retryDelayMs,
} = require('./retry');
const { writeAtomic, writerPaths } = require('./rules-extract');

/** Ledger stage of every call of this step. */
const STAGE = 'rules-vote';
/** Tries per vote within one run. */
const ATTEMPTS = 3;
/** The kept rule, in words, for the summary and the list. */
const KEPT_RULE =
  'kept = endorsed by at least 2 of 3 seats AND style only for fewer than 2 of 3';
const REASON_CHARS = 600;
const ERROR_CHARS = 400;
const RAW_TEXT_CHARS = 2000;
/** A rule id, which goes into a vote file's name. Seat names are checked by config.js. */
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;

/** A rules file that cannot be voted on. `problems` lists every reason. */
class VoteInputError extends Error {
  constructor(skill, problems) {
    super(
      `${skill}: the rules cannot be voted on:\n  ${problems.join('\n  ')}`,
    );
    this.name = 'VoteInputError';
    this.skill = skill;
    this.problems = problems;
  }
}

const jsonText = (value) => `${JSON.stringify(value, null, 2)}\n`;

const votesDir = (paths) => path.join(paths.dir, 'votes');
const voteFile = (paths, ruleId, seat) =>
  path.join(votesDir(paths), `${ruleId}.${seat}.json`);
const summaryFile = (paths) => path.join(paths.dir, 'vote.json');
const listFile = (paths) => path.join(paths.dir, 'rule-list.md');

/** A region prefix of a model id, as in `us.anthropic.claude-...`. */
const REGION_PREFIX = /^(?:us|eu|apac|jp|au|ca|global|us-gov)\./;

/** The family of a model id: its provider segment after any region prefix (`us.anthropic.claude-x` is `anthropic`). */
const familyOf = (modelId) =>
  String(modelId).replace(REGION_PREFIX, '').split('.')[0];

/** The seats whose model is of the writer model's family, in seat order. [] when there is no writer model. */
const writerSeatsOf = (seats, writerModel) =>
  writerModel
    ? seats
        .filter(({ model }) => familyOf(model) === familyOf(writerModel))
        .map(({ seat }) => seat)
    : [];

/**
 * True when the writer's seats decide the rule: with their endorse flipped, the kept outcome flips. `votes` is
 * { seat: vote } with every seat's finished vote.
 */
function writerDecided(votes, writerSeats) {
  if (!writerSeats.length) return false;
  const given = Object.values(votes);
  const flipped = Object.entries(votes).map(([seat, vote]) =>
    writerSeats.includes(seat) ? { ...vote, endorse: !vote.endorse } : vote,
  );
  return keptFrom(given) !== keptFrom(flipped);
}

/** The judge seats of the settings, in order: [{ seat, model }]. */
const seatsOf = (config) =>
  Object.entries(config.models.judges).map(([seat, model]) => ({
    seat,
    model,
  }));

/**
 * The rules of a skill, read and checked for a vote: { text, rulesSha256, data }. `text` is the exact file text, whose
 * hash binds the votes. Throws VoteInputError when the file is missing, is not JSON, was made from another SKILL.md
 * than `skillMd`, or fails any check of the extract step (a leak in a text a seat would see included).
 */
function loadForVote({ layout, skill, skillMd }) {
  const paths = writerPaths(layout, skill);
  if (!fs.existsSync(paths.rules))
    throw new VoteInputError(skill, [
      `no rules.json at ${paths.rules}; run the extract step first`,
    ]);
  const text = fs.readFileSync(paths.rules, 'utf8');
  let data;
  try {
    data = parseJson(text, paths.rules);
  } catch (error) {
    throw new VoteInputError(skill, [printable(error.message)]);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data))
    throw new VoteInputError(skill, [
      'rules.json is not a rules object; move it aside and run the rules job again',
    ]);
  // checkRulesData also refuses another SKILL.md's rules; this message says what to do, so its own is left out.
  const madeElsewhere = data.skill_md_sha256 !== sha256(skillMd);
  const problems = madeElsewhere
    ? [
        'rules.json was made from another SKILL.md than the one at hand; move it aside and run the rules job again',
      ]
    : [];
  const check = checkRulesData({ skill, data, skillMd });
  problems.push(
    ...check.errors.filter(
      (error) => !(madeElsewhere && error.startsWith('skill_md_sha256')),
    ),
  );
  if (problems.length) throw new VoteInputError(skill, problems.map(printable));
  for (const rule of data.rules)
    if (!SAFE_NAME.test(rule.id))
      throw new VoteInputError(skill, [
        `rule id ${JSON.stringify(rule.id)} is not a plain name`,
      ]);
  return { text, rulesSha256: sha256(text), data };
}

/** The prompt of one vote. The only texts of the rules file in it are request_context, scenario_hint and outcome. */
function buildPrompt({ requestContext, scenarioHint, outcome }) {
  return [
    'You are reviewing one requirement for answers to a kind of request.',
    '',
    'The request context:',
    String(requestContext).trim(),
    '',
    'The kind of request:',
    String(scenarioHint).trim(),
    '',
    'The outcome in question:',
    String(outcome).trim(),
    '',
    'Question: Would a careful expert want an answer to this kind of request to meet this outcome?',
    '',
    'Reply with one JSON object and nothing else:',
    '{ "endorse": true or false, "style_only": true or false, "reason": "at most 2 sentences" }',
    '"endorse" is true when a careful expert would want an answer to meet the outcome.',
    '"style_only" is true only when the outcome is about wording or format and has no effect on how useful the answer is.',
    'Do not use any tool. Answer from your own judgment.',
  ].join('\n');
}

/** { endorse, style_only, reason } from a reply, or null when the reply is not that shape. */
function parseVote(text) {
  const parsed = parseJsonReply(String(text || ''));
  if (parsed.error) return null;
  const vote = parsed.value;
  if (
    !vote ||
    typeof vote !== 'object' ||
    typeof vote.endorse !== 'boolean' ||
    typeof vote.style_only !== 'boolean' ||
    typeof vote.reason !== 'string'
  )
    return null;
  return {
    endorse: vote.endorse,
    style_only: vote.style_only,
    reason: vote.reason.trim().slice(0, REASON_CHARS),
  };
}

/** The rule a vote keeps: endorsed by at least 2 seats and style only for fewer than 2. */
function keptFrom(votes) {
  const endorse = votes.filter((vote) => vote.endorse).length;
  const styleOnly = votes.filter((vote) => vote.style_only).length;
  return endorse >= 2 && styleOnly < 2;
}

/**
 * The finished vote in `file` for the rules with hash `rulesSha256` by `model`, or null: missing, failed, made for
 * other rules bytes, or made by another model than the seat has now (a changed seat votes again).
 */
function readVote(file, rulesSha256, model) {
  if (!fs.existsSync(file)) return null;
  try {
    const record = parseJson(fs.readFileSync(file, 'utf8'), file);
    if (
      !record ||
      record.error ||
      record.rules_sha256 !== rulesSha256 ||
      (model !== undefined && record.model !== model)
    )
      return null;
    const { vote } = record;
    if (
      !vote ||
      typeof vote.endorse !== 'boolean' ||
      typeof vote.style_only !== 'boolean'
    )
      return null;
    return record;
  } catch {
    return null;
  }
}

/** Every vote of a skill, in rule and seat order: { skill, rule, requestContext, seat, model, file, done }. */
function planVotes({ layout, skill, loaded, seats }) {
  const paths = writerPaths(layout, skill);
  const jobs = [];
  for (const rule of loaded.data.rules)
    for (const { seat, model } of seats) {
      const file = voteFile(paths, rule.id, seat);
      jobs.push({
        skill,
        rule,
        requestContext: loaded.data.request_context,
        rulesSha256: loaded.rulesSha256,
        seat,
        model,
        file,
        done: readVote(file, loaded.rulesSha256, model) !== null,
      });
    }
  return jobs;
}

/** The record of one vote, for its file. `usd` is the cost of every try of the vote, not only the last. */
function voteRecord({ job, attempt, result, vote, usd, now, redactor }) {
  return {
    skill: job.skill,
    rule_id: job.rule.id,
    seat: job.seat,
    model: job.model,
    rules_sha256: job.rulesSha256,
    attempt,
    vote: vote
      ? { ...vote, reason: redactor(vote.reason, { maxChars: REASON_CHARS }) }
      : null,
    usd: Number(Number(usd ?? result.usd ?? 0).toFixed(6)),
    ms: result.ms ?? null,
    error: result.ok
      ? vote
        ? null
        : 'the reply is not a vote'
      : redactor(String(result.error || 'call failed'), {
          maxChars: ERROR_CHARS,
        }),
    // The reply only when it could not be read, to see why.
    ...(result.ok && !vote
      ? {
          raw_text: redactor(String(result.text || ''), {
            maxChars: RAW_TEXT_CHARS,
          }),
        }
      : {}),
    ts: now().toISOString(),
  };
}

/**
 * Runs the votes of `jobs` that are not done. `call(job, attempt, prompt)` returns { ok, text, usd, ms, error }
 * (createVoteCall). `widths` is { seat: width }, `defaultWidth` the width of any other seat. Returns
 * { written, failed: [{ skill, rule, seat, reason }], usd }. Each seat has a breaker of its own: `systemicAfter`
 * votes in a row on one seat with no reply on any try stop the step, whatever the other seats do (see the header).
 * A fatal error stops every seat from starting more votes; it is thrown once the calls in flight on every seat have
 * finished, with `partial` holding the results, so a vote that was paid for is always counted.
 */
async function runVotes({
  jobs,
  call,
  widths = {},
  defaultWidth = 1,
  attempts = ATTEMPTS,
  systemicAfter = SYSTEMIC_AFTER,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  delayMs = retryDelayMs,
  now = () => new Date(),
  log = () => {},
  redactor = redact,
}) {
  const results = { written: 0, failed: [], usd: 0 };
  const breakers = new Map();
  const breakerOf = (seat) => {
    if (!breakers.has(seat))
      breakers.set(
        seat,
        createBreaker({
          after: systemicAfter,
          redact: redactor,
          unit: `votes on seat ${seat}`,
        }),
      );
    return breakers.get(seat);
  };
  const pools = createPools({ widths, defaultWidth });
  const work = async (job) => {
    let record = null;
    let voteUsd = 0;
    let answered = false;
    let blocked = false;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      if (attempt > 1) await sleep(delayMs(attempt));
      const result = await call(
        job,
        attempt,
        buildPrompt({
          requestContext: job.requestContext,
          scenarioHint: job.rule.scenario_hint,
          outcome: job.rule.outcome,
        }),
      );
      results.usd += Number(result.usd) || 0;
      voteUsd += Number(result.usd) || 0;
      if (!result.ok) {
        const kind = classifyError(new Error(String(result.error || '')));
        if (kind === 'credential')
          throw new CallError(
            'credential',
            `AWS credentials missing or expired: ${redactor(String(result.error || ''), { maxChars: ERROR_CHARS })}`,
            attempt,
          );
        record = voteRecord({
          job,
          attempt,
          result,
          vote: null,
          usd: voteUsd,
          now,
          redactor,
        });
        blocked = kind === 'refusal';
        if (kind === 'refusal' || kind === 'permanent') break;
        continue;
      }
      answered = true;
      blocked = false;
      const vote = parseVote(result.text);
      record = voteRecord({
        job,
        attempt,
        result,
        vote,
        usd: voteUsd,
        now,
        redactor,
      });
      if (vote) break;
    }
    writeAtomic(job.file, jsonText(record));
    const label = `${job.skill} ${job.rule.id} ${job.seat}`;
    if (record.vote) {
      results.written += 1;
      log(
        `${label}: endorse=${record.vote.endorse} style_only=${record.vote.style_only}`,
      );
    } else {
      results.failed.push({
        skill: job.skill,
        rule: job.rule.id,
        seat: job.seat,
        reason: record.error,
      });
      log(`${label}: no vote: ${record.error}`);
    }
    // The vote as a whole is counted, after its tries, so a short outage that a retry outlasts does not stop the
    // step. It runs after the vote is in `results`, because a full streak throws here.
    if (answered) breakerOf(job.seat).recordSuccess();
    else if (!blocked)
      breakerOf(job.seat).recordFailure(`${job.rule.id}: ${record.error}`);
  };
  const bySeat = new Map();
  for (const job of jobs.filter((entry) => !entry.done)) {
    if (!bySeat.has(job.seat)) bySeat.set(job.seat, []);
    bySeat.get(job.seat).push(job);
  }
  try {
    // allSettled: a seat that stops first must not end the step while another seat still has paid calls in flight.
    const settled = await Promise.allSettled(
      [...bySeat].map(([seat, list]) => pools.run(seat, list, work)),
    );
    const rejected = settled.find((outcome) => outcome.status === 'rejected');
    if (rejected) throw rejected.reason;
    for (const outcome of settled)
      for (const entry of outcome.value) if (entry.error) throw entry.error;
  } catch (error) {
    results.usd = Number(results.usd.toFixed(6));
    error.partial = results;
    throw error;
  }
  results.usd = Number(results.usd.toFixed(6));
  return results;
}

/**
 * The summary of a skill's votes: { skill, skill_md_sha256, rules_sha256, rule, seats, writer_model, writer_seats,
 * totals, rules }. Each rule has its votes per seat, the endorse and style-only counts, `kept` (null with `pending`
 * naming the seats while a seat has no finished vote for these exact rules, because a missing vote can still change
 * the outcome) and `writer_decided`. `writerModel` is the model that wrote the rules.
 */
function summarize({ layout, skill, loaded, seats, writerModel = null }) {
  const paths = writerPaths(layout, skill);
  const writerSeats = writerSeatsOf(seats, writerModel);
  const totals = { rules: 0, kept: 0, dropped: 0, pending: 0 };
  const rules = loaded.data.rules.map((rule) => {
    const votes = {};
    const pending = [];
    for (const { seat, model } of seats) {
      const record = readVote(
        voteFile(paths, rule.id, seat),
        loaded.rulesSha256,
        model,
      );
      if (record) votes[seat] = { ...record.vote, model: record.model };
      else pending.push(seat);
    }
    const given = Object.values(votes);
    const kept = pending.length ? null : keptFrom(given);
    totals.rules += 1;
    if (kept === null) totals.pending += 1;
    else if (kept) totals.kept += 1;
    else totals.dropped += 1;
    return {
      id: rule.id,
      class: rule.class,
      outcome: rule.outcome,
      endorse: given.filter((vote) => vote.endorse).length,
      style_only: given.filter((vote) => vote.style_only).length,
      kept,
      writer_decided: kept !== null && writerDecided(votes, writerSeats),
      votes,
      ...(pending.length ? { pending } : {}),
    };
  });
  return {
    skill,
    skill_md_sha256: loaded.data.skill_md_sha256,
    rules_sha256: loaded.rulesSha256,
    rule: KEPT_RULE,
    seats: seats.map(({ seat }) => seat),
    writer_model: writerModel,
    writer_seats: writerSeats,
    totals,
    rules,
  };
}

/** rule-list.md: the kept, dropped and pending rules of a skill, each with every seat's reason. */
function renderList(summary) {
  const seatCount = summary.seats.length;
  const lines = [
    `# Rule vote: ${summary.skill}`,
    '',
    `Rule: ${summary.rule}.`,
    '',
    `Seats: ${summary.seats.join(', ')}. Rules: ${summary.totals.rules}; kept ${summary.totals.kept}, dropped ${summary.totals.dropped}, pending ${summary.totals.pending}.`,
    '',
    ...(summary.writer_seats && summary.writer_seats.length
      ? [
          `The writer's family holds ${summary.writer_seats.join(', ')}; a rule its vote decided is marked.`,
          '',
        ]
      : []),
  ];
  const entry = (rule) => {
    const out = [
      `- **${rule.id}** (${rule.class}): ${rule.outcome}`,
      `  - votes: endorse ${rule.endorse}/${seatCount}, style only ${rule.style_only}/${seatCount}${rule.pending ? `; no finished vote from ${rule.pending.join(', ')}` : ''}${rule.writer_decided ? "; decided by the writer's family" : ''}`,
    ];
    for (const seat of summary.seats) {
      const vote = rule.votes[seat];
      if (vote)
        out.push(
          `  - ${seat}: ${vote.endorse ? 'endorse' : 'reject'}${vote.style_only ? ', style only' : ''}. ${vote.reason}`,
        );
    }
    return out;
  };
  for (const [title, pick] of [
    ['Kept', (rule) => rule.kept === true],
    ['Dropped', (rule) => rule.kept === false],
    ['Pending', (rule) => rule.kept === null],
  ]) {
    const list = summary.rules.filter(pick);
    if (!list.length) continue;
    lines.push(`## ${title}`, '');
    for (const rule of list) lines.push(...entry(rule));
    lines.push('');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

/**
 * The vote summary of a skill, for a step that builds on the kept rules: vote.json, but only when it was made from
 * the exact rules.json bytes on disk now (`rules_sha256`) and from `skillMd`, and has no pending rule. An edit to
 * rules.json after the vote leaves the old vote.json in place until the next vote job; this reader refuses it, so the
 * kept flags of other rules are never read as current. It is for the task writer step that follows. Throws
 * VoteInputError naming the reason.
 */
function loadVoteSummary({ layout, skill, skillMd }) {
  const paths = writerPaths(layout, skill);
  const file = summaryFile(paths);
  if (!fs.existsSync(paths.rules) || !fs.existsSync(file))
    throw new VoteInputError(skill, [
      'no rules.json or vote.json; run the rules and vote jobs first',
    ]);
  const rulesSha256 = sha256(fs.readFileSync(paths.rules, 'utf8'));
  let summary;
  try {
    summary = parseJson(fs.readFileSync(file, 'utf8'), file);
  } catch (error) {
    throw new VoteInputError(skill, [printable(error.message)]);
  }
  const problems = [];
  if (
    !summary ||
    typeof summary !== 'object' ||
    !summary.totals ||
    typeof summary.totals !== 'object' ||
    !Array.isArray(summary.rules)
  )
    problems.push('vote.json is not a vote summary; run the vote job again');
  else if (summary.rules_sha256 !== rulesSha256)
    problems.push(
      'vote.json was made from other rules.json bytes than the file on disk; run the vote job again',
    );
  else if (summary.skill_md_sha256 !== sha256(skillMd))
    problems.push(
      'vote.json was made from another SKILL.md than the one at hand',
    );
  else if (summary.totals.pending)
    problems.push(
      `${summary.totals.pending} rule(s) have no finished vote from every seat; run the vote job again`,
    );
  if (problems.length) throw new VoteInputError(skill, problems);
  return summary;
}

/** Writes vote.json and rule-list.md for a skill and returns the summary. */
function writeSummary(options) {
  const summary = summarize(options);
  const paths = writerPaths(options.layout, options.skill);
  writeAtomic(summaryFile(paths), jsonText(summary));
  writeAtomic(listFile(paths), renderList(summary));
  return summary;
}

module.exports = {
  STAGE,
  ATTEMPTS,
  KEPT_RULE,
  VoteInputError,
  seatsOf,
  voteFile,
  summaryFile,
  listFile,
  loadForVote,
  buildPrompt,
  parseVote,
  keptFrom,
  familyOf,
  writerSeatsOf,
  writerDecided,
  readVote,
  planVotes,
  voteRecord,
  runVotes,
  summarize,
  renderList,
  writeSummary,
  loadVoteSummary,
};
