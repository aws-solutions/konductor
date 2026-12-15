// SPDX-License-Identifier: Apache-2.0
/**
 * The owner's check between the vote and the task writer. Tasks are built only on rules a person has looked at where
 * the vote alone is not enough to trust, so the step lists the flagged rules and waits for the owner to approve them.
 *
 * A rule is flagged when:
 *   - it is a kept style rule: the seats keep it, but whether the team wants that convention is a person's call;
 *   - it was kept by exactly 2 of 3 seats: one seat disagreed;
 *   - it was dropped with exactly 1 of 3 seats endorsing it: one seat wanted it;
 *   - it was dropped although 2 or 3 seats endorse it, because 2 seats call it style only: that is a style call too.
 * A rule every seat kept, or every seat dropped, is not flagged.
 *
 * The approval holds the list it was written with, and the check recomputes the list from the vote: an approval whose
 * list is not the vote's (a file written by hand, or edited) is refused, so the owner's check cannot be skipped.
 *
 * Files, under bench/out/writer/<skill>/ (ignored by git):
 *   approval.md     for the owner: the flagged rules, each with the three votes and reasons, and what to do
 *   approval.json   { skill, basis, flagged, approved, auto } where `basis` is the SHA-256 of the rules.json bytes and of
 *                   the vote.json bytes the list was made from
 *
 * The files are written once and never replaced, so the owner always reads the list before approving it. The owner
 * approves by setting "approved": true in approval.json. A skill with no flagged rule is approved on its own, with
 * "auto": true. When rules.json or vote.json changes after the files are written, the approval is stale and the task
 * writer refuses it: move both files aside and run the step again.
 *
 * This module makes no model call and reads only the writer folder.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const { printable } = require('./baseline-manifest');
const { sha256 } = require('./provenance');
const { parseJson } = require('./read-file');
const { writeAtomic, writerPaths } = require('./rules-extract');
const { summaryFile } = require('./rules-vote');

/** A skill whose approval cannot be used yet. `problems` lists every reason; `pending` is true when a person must act. */
class ApprovalError extends Error {
  constructor(skill, problems, { pending = false } = {}) {
    super(`${skill}: ${problems.join('; ')}`);
    this.name = 'ApprovalError';
    this.skill = skill;
    this.problems = problems;
    this.pending = pending;
  }
}

const jsonText = (value) => `${JSON.stringify(value, null, 2)}\n`;
const approvalFiles = (paths) => ({
  json: path.join(paths.dir, 'approval.json'),
  md: path.join(paths.dir, 'approval.md'),
});

/** The reasons a rule of the vote summary is flagged, or an empty list. */
function flagReasons(rule) {
  // Every flag reads the endorse count, so a vote without it cannot pass as one with nothing to flag.
  if (!Number.isInteger(rule.endorse) || rule.endorse < 0 || rule.endorse > 3)
    throw new ApprovalError(String(rule.id), [
      `the vote of ${rule.id} has no endorse count from 0 to 3; run the vote job again`,
    ]);
  const reasons = [];
  if (rule.kept === true && rule.class === 'style')
    reasons.push(
      "kept style rule: whether the team wants this convention is a person's call",
    );
  if (rule.kept === true && rule.endorse === 2)
    reasons.push('kept by 2 of 3 seats');
  if (rule.kept === false && rule.endorse === 1)
    reasons.push('dropped with 1 of 3 seats endorsing it');
  if (rule.kept === false && rule.endorse >= 2)
    reasons.push(
      `dropped as style only by ${rule.style_only} seats although ${rule.endorse} of 3 endorse it`,
    );
  return reasons;
}

/** The flagged rules of a vote summary: [{ id, class, kept, outcome, reasons, votes }]. */
function flaggedRules(summary) {
  return summary.rules
    .map((rule) => ({ rule, reasons: flagReasons(rule) }))
    .filter(({ reasons }) => reasons.length)
    .map(({ rule, reasons }) => ({
      id: rule.id,
      class: rule.class,
      kept: rule.kept,
      outcome: rule.outcome,
      reasons,
      votes: rule.votes,
    }));
}

/** approval.md for the owner. */
function renderApproval({ skill, flagged, auto }) {
  const lines = [`# Rules to approve: ${skill}`, ''];
  if (auto) {
    lines.push(
      'No rule is flagged: every rule was kept by all three seats or dropped by all three. The rules are approved on their own.',
    );
    return `${lines.join('\n')}\n`;
  }
  lines.push(
    `${flagged.length} rule(s) need a look before tasks are written for them. A kept rule becomes a checklist item of the tasks; a dropped rule gets none.`,
    '',
    'To approve the list as it is, set "approved": true in approval.json beside this file. To change a rule, edit rules.json, move approval.json, approval.md and vote.json aside, and run the vote again.',
    '',
  );
  for (const rule of flagged) {
    lines.push(
      `## ${rule.id} (${rule.class}, ${rule.kept ? 'kept' : 'dropped'})`,
      '',
      rule.outcome,
      '',
      `Flagged: ${rule.reasons.join('; ')}.`,
      '',
    );
    for (const [seat, vote] of Object.entries(rule.votes))
      lines.push(
        `- ${seat}: ${vote.endorse ? 'endorse' : 'reject'}${vote.style_only ? ', style only' : ''}. ${vote.reason}`,
      );
    lines.push('');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

/** The SHA-256 of the two files an approval is made from: { rules_sha256, vote_sha256 }. */
function basisOf(paths) {
  return {
    rules_sha256: sha256(fs.readFileSync(paths.rules, 'utf8')),
    vote_sha256: sha256(fs.readFileSync(summaryFile(paths), 'utf8')),
  };
}

/**
 * Writes approval.json and approval.md for a skill when they do not exist yet. `summary` is the vote summary the task
 * writer reads (rules-vote.js loadVoteSummary). Returns { written, approved, auto, flagged } from the files now on
 * disk. Never replaces a file.
 */
function ensureApproval({ layout, skill, summary }) {
  const paths = writerPaths(layout, skill);
  const files = approvalFiles(paths);
  if (fs.existsSync(files.json))
    return { written: false, ...readApprovalFile(skill, files.json) };
  const flagged = flaggedRules(summary);
  const auto = flagged.length === 0;
  const record = {
    skill,
    basis: basisOf(paths),
    flagged: flagged.map(({ id, reasons }) => ({ id, reasons })),
    approved: auto,
    auto,
  };
  // The .md goes first: an approval.json on disk always has its list beside it.
  writeAtomic(files.md, renderApproval({ skill, flagged, auto }));
  writeAtomic(files.json, jsonText(record));
  return { written: true, approved: auto, auto, flagged: record.flagged };
}

function readApprovalFile(skill, file) {
  let record;
  try {
    record = parseJson(fs.readFileSync(file, 'utf8'), file);
  } catch (error) {
    throw new ApprovalError(skill, [printable(error.message)]);
  }
  if (
    !record ||
    typeof record !== 'object' ||
    record.skill !== skill ||
    !record.basis ||
    !Array.isArray(record.flagged) ||
    typeof record.approved !== 'boolean'
  )
    throw new ApprovalError(skill, [
      `${file} is not an approval file; move it and approval.md aside and run the step again`,
    ]);
  return {
    approved: record.approved,
    auto: record.auto === true,
    flagged: record.flagged,
    basis: record.basis,
  };
}

/**
 * Throws ApprovalError unless the skill's approval is current and approved: written from the rules.json and vote.json
 * now on disk, holding the flagged list that `summary` (the vote summary) gives, and with "approved": true. `pending`
 * is set on the error when the owner still has to approve.
 */
function assertApproved({ layout, skill, summary }) {
  const paths = writerPaths(layout, skill);
  const files = approvalFiles(paths);
  if (!fs.existsSync(files.json))
    throw new ApprovalError(skill, [
      'no approval.json; run the tasks job to write it',
    ]);
  const record = readApprovalFile(skill, files.json);
  const basis = basisOf(paths);
  if (
    record.basis.rules_sha256 !== basis.rules_sha256 ||
    record.basis.vote_sha256 !== basis.vote_sha256
  )
    throw new ApprovalError(skill, [
      'the approval is stale: rules.json or vote.json changed after it was written; move approval.json and approval.md aside and run the step again',
    ]);
  const expected = flaggedRules(summary)
    .map((rule) => rule.id)
    .sort();
  const listed = record.flagged.map((rule) => rule && rule.id).sort();
  if (
    expected.length !== listed.length ||
    expected.some((id, index) => id !== listed[index]) ||
    (record.auto && expected.length)
  )
    throw new ApprovalError(skill, [
      `approval.json lists ${listed.length ? listed.join(', ') : 'no rule'} as flagged, but the vote flags ${expected.length ? expected.join(', ') : 'none'}; move approval.json and approval.md aside and run the step again`,
    ]);
  if (!record.approved)
    throw new ApprovalError(
      skill,
      [
        `${record.flagged.length} flagged rule(s) wait for the owner: read ${files.md}, then set "approved": true in ${files.json}`,
      ],
      { pending: true },
    );
  return record;
}

module.exports = {
  ApprovalError,
  approvalFiles,
  flagReasons,
  flaggedRules,
  renderApproval,
  ensureApproval,
  assertApproved,
};
