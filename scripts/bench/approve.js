// SPDX-License-Identifier: Apache-2.0
/**
 * The owner's check of the rules writer, for many skills at once (lib/rules-approval.js):
 *
 *   node scripts/bench/approve.js --skills a,b [--out <file>] [--root <dir>]
 *   node scripts/bench/approve.js --skills a,b --by "<name>" [--at <date>] [--root <dir>]
 *
 * Without --by it shows one review page: a table of every skill's state, then each skill's flagged rules with the
 * three votes and their reasons. It is printed, or written to --out. A skill whose vote is done but has no
 * approval.json yet gets one now, as the tasks job would write it, so the page can be read before the tasks job runs.
 *
 * With --by it approves each skill's flagged list as it stands: "approved": true, "approved_by" and "approved_at" (now,
 * or --at, an ISO date) in its approval.json, then checks the approval as the tasks job does. A skill approved already
 * (by a person, or on its own with nothing flagged) is left as it is. A skill whose approval is stale, or whose list
 * is not the vote's, is refused and named; the others are still approved. A skill whose approval.json this very call
 * wrote has not been read yet: it is named, not approved, and the call exits 1; read the page, then run --by again.
 * Each approved skill's flagged rule ids are printed.
 *
 * Offline: no model or AWS call, nothing spent. It writes only approval.json and approval.md under
 * bench/out/writer/<skill>/. Exit codes: 0 done, 1 a skill cannot be shown or approved (each is an `error:` line), 64
 * usage error, 70 internal error, 74 a file that cannot be written.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const { describeFailure } = require('./bench');
const {
  UsageError,
  parseFlags,
  parseSkillSelection,
} = require('./lib/cli-args');
const { createLayout } = require('./lib/layout');
const { SAFE_SEGMENT } = require('./lib/names');
const approval = require('./lib/rules-approval');
const {
  WriterWriteError,
  writeAtomic,
  writerPaths,
} = require('./lib/rules-extract');
const vote = require('./lib/rules-vote');

const USAGE = `Usage: node scripts/bench/approve.js --skills <a,b> [--out <file>] [--root <dir>]
       node scripts/bench/approve.js --skills <a,b> --by "<name>" [--at <date>] [--root <dir>]

Shows the flagged rules of the rules writer for the skills on one page, or, with --by, approves each skill's
flagged list as it stands and records who approved it and when. Offline; nothing is spent.

  --out <file>  write the review page there instead of printing it
  --by <name>   approve, as this person
  --at <date>   the approval date, an ISO date such as 2026-12-15 (default: now)
`;

const jsonText = (value) => `${JSON.stringify(value, null, 2)}\n`;

/**
 * One skill's state: { skill, summary, record, state, problem, written }. `state` is one of waiting, approved, auto,
 * refused. Writes approval.json and approval.md when the vote is done and they are not there yet; `written` is true
 * when this call wrote them.
 */
function readSkill(layout, skill) {
  const skillMdFile = layout.skillMd(skill);
  if (!fs.existsSync(skillMdFile))
    return {
      skill,
      state: 'refused',
      problem: `no SKILL.md at ${skillMdFile}`,
    };
  let summary;
  try {
    summary = vote.loadVoteSummary({
      layout,
      skill,
      skillMd: fs.readFileSync(skillMdFile, 'utf8'),
    });
  } catch (error) {
    if (!(error instanceof vote.VoteInputError)) throw error;
    return { skill, state: 'refused', problem: error.problems.join('; ') };
  }
  let pageWritten = false;
  try {
    const { written } = approval.ensureApproval({ layout, skill, summary });
    pageWritten = written;
    const record = approval.assertApproved({ layout, skill, summary });
    return {
      skill,
      summary,
      record,
      written,
      state: record.auto ? 'auto' : 'approved',
    };
  } catch (error) {
    if (!(error instanceof approval.ApprovalError)) throw error;
    return {
      skill,
      summary,
      written: pageWritten,
      state: error.pending ? 'waiting' : 'refused',
      problem: error.problems.join('; '),
    };
  }
}

const stateText = (entry) =>
  ({
    waiting: 'waits for you',
    approved: `approved by ${entry.record && entry.record.approvedBy} at ${entry.record && entry.record.approvedAt}`,
    auto: 'approved on its own: nothing flagged',
    refused: `cannot be approved: ${entry.problem}`,
    unread: `review page written just now, not approved: ${entry.problem}`,
  })[entry.state];

/** The review page: a table of states, then the approval.md of each skill with flagged rules. */
function renderPage(layout, entries) {
  const lines = [
    '# Flagged rules to approve',
    '',
    'A kept rule becomes a checklist item of the tasks; a dropped rule gets none. To approve every list that waits for you as it stands, run:',
    '',
    `    node scripts/bench/approve.js --skills ${
      entries
        .filter((entry) => entry.state === 'waiting')
        .map((entry) => entry.skill)
        .join(',') || '<none waits>'
    } --by "<your name>"`,
    '',
    '| Skill | Rules | Kept | Flagged | State |',
    '| --- | --- | --- | --- | --- |',
  ];
  for (const entry of entries) {
    const totals = entry.summary ? entry.summary.totals : null;
    const flagged = entry.summary
      ? approval.flaggedRules(entry.summary).length
      : '-';
    lines.push(
      `| \`${entry.skill}\` | ${totals ? totals.rules : '-'} | ${totals ? totals.kept : '-'} | ${flagged} | ${stateText(entry)} |`,
    );
  }
  for (const entry of entries) {
    if (!entry.summary || entry.state === 'auto') continue;
    const file = approval.approvalFiles(writerPaths(layout, entry.skill)).md;
    if (!fs.existsSync(file)) continue;
    const text = fs
      .readFileSync(file, 'utf8')
      .replace(/^## /gm, '### ')
      .replace(/^# Rules to approve: /m, '## ');
    lines.push('', text.trim());
  }
  return `${lines.join('\n')}\n`;
}

/** What --by prints for an approved skill: its state and the ids of its flagged rules. */
function approvedText(entry) {
  const ids = approval.flaggedRules(entry.summary).map((rule) => rule.id);
  return `${stateText(entry)}; flagged rules (${ids.length}): ${ids.join(', ') || 'none'}`;
}

/** Approves one waiting skill and checks the result as the tasks job would. Returns the new entry. */
function approveSkill(layout, entry, { by, at }) {
  const files = approval.approvalFiles(writerPaths(layout, entry.skill));
  const record = JSON.parse(fs.readFileSync(files.json, 'utf8'));
  writeAtomic(
    files.json,
    jsonText({ ...record, approved: true, approved_by: by, approved_at: at }),
  );
  const checked = approval.assertApproved({
    layout,
    skill: entry.skill,
    summary: entry.summary,
  });
  return { ...entry, record: checked, state: 'approved' };
}

/**
 * Runs the command. `io` is { out(text), err(text) }. `now` is the clock (tests). Returns the exit code; never
 * throws.
 */
function main(argv, io, env = process.env, { now = () => new Date() } = {}) {
  try {
    const options = parseFlags(argv, {
      valueFlags: {
        '--skills': 'skills',
        '--root': 'root',
        '--out': 'out',
        '--by': 'by',
        '--at': 'at',
      },
      boolFlags: { '--help': 'help', '-h': 'help' },
    });
    if (options.help) {
      io.out(USAGE);
      return 0;
    }
    if (!options.skills)
      throw new UsageError('--skills is required: name the skills to review');
    const skills = parseSkillSelection(options.skills);
    const unsafe = skills.filter((skill) => !SAFE_SEGMENT.test(skill));
    if (unsafe.length)
      throw new UsageError(
        `--skills: not a skill name: ${unsafe.map((skill) => JSON.stringify(skill)).join(', ')}`,
      );
    if (options.at !== undefined && options.by === undefined)
      throw new UsageError('--at goes with --by');
    if (options.by !== undefined && options.out !== undefined)
      throw new UsageError(
        '--out is for the review page; --by approves and prints what it did',
      );
    if (options.by !== undefined && !approval.isApprover(options.by))
      throw new UsageError(
        '--by must name you: one line of printable text, at most 100 characters',
      );
    const at = options.at === undefined ? now().toISOString() : options.at;
    if (options.by !== undefined && !approval.isApprovalDate(at))
      throw new UsageError(
        `--at must be an ISO date such as 2026-12-15, got ${JSON.stringify(at)}`,
      );
    let layout;
    try {
      layout = createLayout({
        root: options.root && path.resolve(options.root),
      });
    } catch (error) {
      throw new UsageError(error.message);
    }
    let entries = skills.map((skill) => readSkill(layout, skill));
    if (options.by !== undefined)
      entries = entries.map((entry) => {
        if (entry.state !== 'waiting') return entry;
        // A list this call wrote has not been read: approving it would skip the owner's check.
        if (entry.written)
          return {
            ...entry,
            state: 'unread',
            problem: `read ${approval.approvalFiles(writerPaths(layout, entry.skill)).md}, then run --by again`,
          };
        return approveSkill(layout, entry, { by: options.by, at });
      });
    for (const entry of entries)
      if (entry.state === 'refused' || entry.state === 'unread')
        io.err(`error: ${entry.skill}: ${entry.problem}\n`);
    if (options.by !== undefined)
      for (const entry of entries)
        if (entry.state === 'approved' || entry.state === 'auto')
          io.out(`${entry.skill}: ${approvedText(entry)}\n`);
    if (options.by === undefined) {
      const page = renderPage(layout, entries);
      if (options.out) {
        writeAtomic(path.resolve(options.out), page);
        io.out(`wrote ${path.resolve(options.out)}\n`);
      } else io.out(page);
    }
    return entries.some(
      (entry) => entry.state === 'refused' || entry.state === 'unread',
    )
      ? 1
      : 0;
  } catch (error) {
    // A writer file that cannot be written is an I/O error (74), not a bug.
    if (error instanceof WriterWriteError) {
      io.err(`error: ${error.message}\n`);
      return 74;
    }
    const { code, text } = describeFailure(error, {
      debug: env.BENCH_DEBUG === '1',
    });
    io.err(text);
    return code;
  }
}

if (require.main === module)
  process.exitCode = main(process.argv.slice(2), {
    out: (text) => process.stdout.write(text),
    err: (text) => process.stderr.write(text),
  });

module.exports = { main, USAGE };
