// SPDX-License-Identifier: Apache-2.0
'use strict';

// A row's pinned skill tree (row field pinSkills {checkout, ref, prs}). The row's "with skill" text is read from the worktree
// <workspace>/worktrees/<checkout>, which a start moves to `ref` (for example origin/main), and the row waits until every pull
// request in `prs` is merged into that ref. A merge is found by its commit message: "(#N)" (a squash merge) or "Merge pull
// request #N" (a merge commit). The owner can start without a missing merge with --override-merged; the record says so.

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

/** Why a pinSkills row waits, or null when every PR is merged into its ref. */
function pinReason(row, ws, git = runGit) {
  const missing = unmergedPrs(row, ws, git);
  if (!missing.length) return null;
  const { checkout, ref } = row.pinSkills;
  return `waits for PR ${missing.map((n) => `#${n}`).join(', ')} merged into ${ref} (worktrees/${checkout}); --override-merged starts without it`;
}

/** Fetches the ref's branch from its remote (origin/main: git fetch origin main); throws when git fails. */
function fetchPin(row, ws, git = runGit) {
  const { ref } = row.pinSkills;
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
