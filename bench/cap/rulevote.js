// SPDX-License-Identifier: Apache-2.0
'use strict';

// The blind rule vote of `cap skill-author --vote`: after the writer's rules step, three judge seats vote on each rule,
// and a rule is kept when at least 2 of the 3 endorse it and fewer than 2 call it style only. Ported from konductor
// #674 by michaelin-96 (scripts/bench/lib/rules-vote.js: the prompt, the kept rule, the per-rule record and the list
// for a person), with two changes. The seats are three judge families, none of them the writer's (#674 let the writer
// seat vote on its own rules), taken from the calibrated panel (bench/judge/calibrated-panel.json). And the vote
// approves nothing: every baseline still needs the owner's signed approval (the existing sign-off), even when all
// seats agree (#674 auto-approved a skill with no flagged rule).
//
// Blinding: a seat sees the request context, the rule's scenario hint and its outcome, nothing else. Before any call
// those texts go through the leak gates (writer-gates.js leakCheck) and the sensitive-text scan
// (rules-extract-checks.js rulesSensitiveProblems): a leaking request context refuses the vote, a leaking rule is
// dropped unseen. Each vote is one paid call through the caller of cap/skillauthor.js, so it is spend-checked,
// counted in the ledger and read back on a rerun (steps/vote.<rule>.<seat>.json).

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { familyOf } = require('../judge/family.js');
const { OUTAGE_BACKOFF_MS } = require('../judge/outage.js');
const { leakCheck } = require('../../scripts/bench/lib/writer-gates.js');
const { rulesSensitiveProblems } = require('../../scripts/bench/lib/rules-extract-checks.js');

const PANEL_FILE = path.join(__dirname, '..', 'judge', 'calibrated-panel.json');
const SEATS = 3;
const REASON_CHARS = 600;
const KEPT_RULE = 'kept = endorsed by at least 2 of 3 seats and style only for fewer than 2 of 3';

/** The exit code of an outage stop: the judge job's systemic stop (scripts/bench/job.js STOP_EXIT_CODES), so rows read both alike. */
const OUTAGE_EXIT = 9;

/** A vote seat still unavailable after the outage waits; its message says where a rerun resumes. */
class SeatOutage extends Error {}
SeatOutage.prototype.exitCode = OUTAGE_EXIT;

/** How the vote waits (synchronous, as the paid calls are); tests swap `sleep`. */
const clock = { sleep: (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms), now: () => Date.now() };

/**
 * One seat's vote on one rule, with the judges' outage handling (bench/judge/outage.js, as scripts/bench/lib/judge-job.js
 * waitOutOutage): a reply that failed for a provider outage (`error.outage`, set by cap/paidcall.js) is asked again in a new
 * counted call after 2, 5 and 10 min; then the seat stops with SeatOutage. Any other error is thrown at once.
 */
function askSeat({ call, step, seat, prompt, sleep = clock.sleep, log = console.error }) {
  const since = new Date(clock.now()).toISOString().slice(11, 16);
  let last;
  for (let n = 0; n <= OUTAGE_BACKOFF_MS.length; n++) {
    if (n) {
      log(`  ${seat} unavailable: waiting ${OUTAGE_BACKOFF_MS[n - 1] / 60000} min before asking ${step} again (try ${n} of ${OUTAGE_BACKOFF_MS.length})`);
      sleep(OUTAGE_BACKOFF_MS[n - 1]);
    }
    try {
      return call(step, seat, prompt, readVote);
    } catch (e) {
      if (!e.outage) throw e;
      last = e;
    }
  }
  throw new SeatOutage(`seat ${seat} unavailable after waits of 2, 5 and 10 min (since ${since} UTC) on ${step}: ${last.message}. The saved votes stay; a rerun resumes from ${step}`);
}

/** The seats of the vote: the judges of the calibrated panel file, in its order. */
function voteSeats(file = PANEL_FILE) {
  return JSON.parse(fs.readFileSync(file, 'utf8')).calibrated.map((c) => c.judge);
}

/** Throws unless `seats` are 3 seats of 3 families, none the writer's. */
function assertSeats(seats, writer) {
  const families = seats.map(familyOf);
  if (seats.length !== SEATS || new Set(families).size !== SEATS) {
    throw new Error(`the rule vote needs three judge families, got ${seats.join(', ')} (${families.join(', ')})`);
  }
  const same = seats.filter((s) => familyOf(s) === familyOf(writer));
  if (same.length) throw new Error(`the rule vote seat ${same.join(', ')} is of the family of the writer ${writer} (${familyOf(writer)}): a family never votes on its own rules`);
}

/** The prompt of one vote (#674's text). The only rule texts in it are the request context, the hint and the outcome. */
function votePrompt({ requestContext, scenarioHint, outcome }) {
  return [
    'You are reviewing one requirement for answers to a kind of request.', '',
    'The request context:', String(requestContext).trim(), '',
    'The kind of request:', String(scenarioHint).trim(), '',
    'The outcome in question:', String(outcome).trim(), '',
    'Question: Would a careful expert want an answer to this kind of request to meet this outcome?', '',
    'Reply with one JSON object and nothing else:',
    '{ "endorse": true or false, "style_only": true or false, "reason": "at most 2 sentences" }',
    '"endorse" is true when a careful expert would want an answer to meet the outcome.',
    '"style_only" is true only when the outcome is about wording or format and has no effect on how useful the answer is.',
    'Do not use any tool. Answer from your own judgment.',
  ].join('\n');
}

/** A vote reply: { endorse, style_only, reason }; throws when it is not that shape (the caller sets the reply aside). */
function readVote(j) {
  if (!j || typeof j.endorse !== 'boolean' || typeof j.style_only !== 'boolean' || typeof j.reason !== 'string') {
    throw new Error('the reply is not a vote of { endorse, style_only, reason }');
  }
  return { endorse: j.endorse, style_only: j.style_only, reason: j.reason.trim().slice(0, REASON_CHARS) };
}

/** Why a rule is dropped by its votes, or null when it is kept (#674's keptFrom). */
function dropReason(votes) {
  const endorse = votes.filter((v) => v.endorse).length;
  const style = votes.filter((v) => v.style_only).length;
  if (endorse < 2) return `vote: endorsed by ${endorse} of ${votes.length}`;
  if (style >= 2) return `vote: style only for ${style} of ${votes.length}`;
  return null;
}

const idOf = (skill, n) => `${skill}-r${String(n).padStart(2, '0')}`;

/** The leak and sensitive-text problems of the vote's texts: { context: [...], byRule: Map(index -> [...]) }. */
function gateProblems(skill, skillMd, ruleSet) {
  const rules = ruleSet.rules.map((r, i) => ({ id: idOf(skill, i + 1), source_quote: r.q, class: r.c, outcome: r.o, why: r.w ?? '', scenario_hint: r.h }));
  const data = { skill, skill_md_sha256: crypto.createHash('sha256').update(skillMd).digest('hex'), request_context: ruleSet.request_context, rules };
  // The source quote and why stay on disk, so only the texts a seat sees are scanned for sensitive text here.
  const shown = { ...data, rules: rules.map(({ id, outcome, scenario_hint }) => ({ id, outcome, scenario_hint })) };
  const problems = [...leakCheck(skill, data, skillMd), ...rulesSensitiveProblems(shown)];
  const byRule = new Map();
  const context = [];
  for (const p of problems) {
    const i = rules.findIndex((r) => p.includes(r.id));
    if (i < 0) context.push(p);
    else byRule.set(i, [...(byRule.get(i) ?? []), p]);
  }
  return { context, byRule };
}

/** rule-list.md: the kept and dropped rules with each seat's vote and reason, for the person who signs the baseline. */
function ruleList(skill, record) {
  const kept = record.rules.filter((r) => r.kept);
  const lines = [`# ${skill}: rule vote`, '', `${kept.length} kept, ${record.rules.length - kept.length} dropped. Seats: ${record.seats.join(', ')} (writer ${record.writer}). ${KEPT_RULE}.`, '',
    'The vote approves nothing: the baseline needs the owner\'s signed approval (name and time), even when every seat agrees.', ''];
  for (const r of record.rules) {
    lines.push(`## ${r.kept ? 'kept' : 'dropped'}: ${r.outcome}`, '', `Quote: ${r.quote}`, ...(r.why ? ['', `Why dropped: ${r.why}`] : []), '');
    for (const [seat, v] of Object.entries(r.votes)) lines.push(`- ${seat}: ${v.endorse ? 'yes' : 'no'}${v.style_only ? ' (style only)' : ''}. ${v.reason}`);
    lines.push('');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

/**
 * Votes on the rules of `ruleSet` ({ request_context, rules: [{ q, c, o, w, h }], dropped }). `call(step, model,
 * prompt, parse)` is cap/skillauthor.js callerOf (a paid, resumable call); `seats` the three seat models; `writer` the
 * writer model. Writes vote.json and rule-list.md in `workDir`. Returns { rules: the kept rules, dropped: [{ q, why }] }.
 * Throws before any call when the seats break the family rule or the request context fails a gate.
 */
function voteRules({ skill, skillMd, ruleSet, call, seats = voteSeats(), writer = 'glm-5', workDir, sleep }) {
  assertSeats(seats, writer);
  const gates = gateProblems(skill, skillMd, ruleSet);
  if (gates.context.length) throw new Error(`${skill}: the request_context fails the leak gates, so no seat may see it:\n  ${gates.context.join('\n  ')}`);
  const record = { skill, writer, writer_family: familyOf(writer), seats, kept_rule: KEPT_RULE, rules: [] };
  ruleSet.rules.forEach((rule, i) => {
    const entry = { n: i + 1, quote: rule.q, outcome: rule.o, votes: {}, kept: false, why: null };
    if (gates.byRule.has(i)) entry.why = `leak gate: ${gates.byRule.get(i).join('; ')}`;
    else {
      const prompt = votePrompt({ requestContext: ruleSet.request_context, scenarioHint: rule.h, outcome: rule.o });
      for (const seat of seats) entry.votes[seat] = askSeat({ call, step: `vote.r${String(i + 1).padStart(2, '0')}.${seat}`, seat, prompt, sleep });
      entry.why = dropReason(Object.values(entry.votes));
      entry.kept = entry.why === null;
    }
    record.rules.push(entry);
  });
  fs.writeFileSync(path.join(workDir, 'vote.json'), `${JSON.stringify(record, null, 2)}\n`);
  fs.writeFileSync(path.join(workDir, 'rule-list.md'), ruleList(skill, record));
  return {
    rules: ruleSet.rules.filter((_, i) => record.rules[i].kept),
    dropped: record.rules.filter((r) => !r.kept).map((r) => ({ q: r.quote, why: r.why })),
  };
}

module.exports = { SEATS, KEPT_RULE, OUTAGE_EXIT, SeatOutage, clock, voteSeats, assertSeats, gateProblems, votePrompt, readVote, dropReason, voteRules };
