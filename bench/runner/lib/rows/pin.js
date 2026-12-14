// SPDX-License-Identifier: Apache-2.0
'use strict';

// A row's pinned skill tree (row field pinSkills {checkout, ref, prs}). The row's "with skill" text is read from the worktree
// <workspace>/worktrees/<checkout>, which a start moves to `ref` (origin/main, or a commit sha), and the row waits until every pull
// request in `prs` is merged into that ref. A merge is found by its commit message: "(#N)" (a squash merge) or "Merge pull
// request #N" (a merge commit). `contains` (optional, [{file, text}]) names a fix whose PR is not open yet by a sentence
// the merged file must hold. The owner can start without a missing merge with --override-merged; the record says so.

const path = require('node:path');
const { spawnSync } = require('node:child_process');

/** Runs git in `dir`: {status, stdout, stderr}. Tests pass a stub of the same shape. */
function runGit(dir, args) {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' };
}

const pinDir = (row, ws) => path.join(ws, 'worktrees', row.pinSkills.checkout);

/** The PRs of `row.pinSkills.prs` that the ref's log does not hold (all of them when the log cannot be read). */
function unmergedPrs(row, ws, git = runGit) {
  const { ref, prs } = row.pinSkills;
  const log = git(pinDir(row, ws), ['log', '--format=%s%n%b', ref]);
  if (log.status !== 0) return [...prs];
  return prs.filter((n) => !new RegExp(`\\(#${n}\\)|pull request #${n}\\b`).test(log.stdout));
}

/**
 * The entries of `row.pinSkills.contains` ({file, text}) whose file at the ref does not hold the text. A fix whose PR is
 * not open yet is named by a sentence of its own text, which holds whatever the merge's commit subject becomes.
 */
function missingTexts(row, ws, git = runGit) {
  return (row.pinSkills.contains || []).filter(({ file, text }) => {
    const shown = git(pinDir(row, ws), ['show', `${row.pinSkills.ref}:${file}`]);
    return shown.status !== 0 || !shown.stdout.includes(text);
  });
}

/** Why a pinSkills row waits (a missing PR first, then a missing text), or null when all are merged. */
function pinReason(row, ws, git = runGit) {
  const { checkout, ref } = row.pinSkills;
  const tail = `merged into ${ref} (worktrees/${checkout}); --override-merged starts without it`;
  const missing = unmergedPrs(row, ws, git);
  if (missing.length) return `waits for PR ${missing.map((n) => `#${n}`).join(', ')} ${tail}`;
  const texts = missingTexts(row, ws, git);
  return texts.length ? `waits for ${texts.map((t) => `"${t.text}" in ${t.file}`).join(', ')} ${tail}` : null;
}

/**
 * Fetches the ref's branch from its remote (origin/main: git fetch origin main); throws when git fails. A ref that is a
 * commit sha (12-14: 56a on today's main) is not fetched; the commit must already be in the skills checkout.
 */
function fetchPin(row, ws, git = runGit) {
  const { ref } = row.pinSkills;
  if (/^[0-9a-f]{7,40}$/.test(ref)) {
    const r = git(pinDir(row, ws), ['cat-file', '-e', `${ref}^{commit}`]);
    if (r.status !== 0) throw new Error(`commit ${ref.slice(0, 12)} is not in worktrees/${row.pinSkills.checkout}: fetch it there first`);
    return;
  }
  const at = ref.indexOf('/');
  const r = git(pinDir(row, ws), ['fetch', ref.slice(0, at), ref.slice(at + 1)]);
  if (r.status !== 0) throw new Error(`git fetch for ${ref} in worktrees/${row.pinSkills.checkout} failed: ${(r.stderr || '').trim()}`);
}

/** Moves the skills worktree to the ref (detached) and returns {checkout, ref, sha, override}; throws when git fails. */
function pinTree(row, ws, override, git = runGit) {
  const { checkout, ref } = row.pinSkills;
  const co = git(pinDir(row, ws), ['checkout', '--detach', ref]);
  if (co.status !== 0) throw new Error(`git checkout ${ref} in worktrees/${checkout} failed: ${(co.stderr || '').trim()}`);
  const sha = git(pinDir(row, ws), ['rev-parse', '--short', 'HEAD']).stdout.trim();
  return { checkout, ref, sha, override: Boolean(override) };
}

module.exports = { unmergedPrs, pinReason, fetchPin, pinTree, runGit };
