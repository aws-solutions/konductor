// SPDX-License-Identifier: Apache-2.0
'use strict';

// The facts of a run's real change, for the Review gate check (plan-call.js reviewGateCheck): how many files and lines
// the whole request changed, and whether the agent made a branch or a merge. Free: reads git and the stream only.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const MAX_READ = 1 << 20;
const BRANCH_RE = /\bgit\s+(?:-C\s+\S+\s+)?(?:branch\s+[^-\s]|checkout\s+-b\b|switch\s+-c\b|worktree\s+add\b)/;
const MERGE_RE = /\bgit\s+(?:-C\s+\S+\s+)?merge\b/;

const git = (cwd, args) => spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 1 << 26 });

/**
 * { files, lines } of the work tree `cwd` against its first commit: tracked changes (added plus deleted lines) and
 * untracked files not ignored. Null when `cwd` is not a git work tree.
 * shortcut: an untracked file counts its newline-terminated lines up to 1 MiB; a bigger file counts as 1.
 */
function gitDiffFacts(cwd) {
  const root = git(cwd, ['rev-list', '--max-parents=0', 'HEAD']);
  if (root.status !== 0 || !root.stdout.trim()) return null;
  const base = root.stdout.split('\n')[0];
  const num = git(cwd, ['diff', '--numstat', base]);
  if (num.status !== 0) return null;
  const files = new Set();
  let lines = 0;
  for (const row of num.stdout.split('\n').filter(Boolean)) {
    const [add, del, ...name] = row.split('\t');
    files.add(name.join('\t'));
    lines += (Number(add) || 0) + (Number(del) || 0);
  }
  const fresh = git(cwd, ['ls-files', '--others', '--exclude-standard', '-z']);
  for (const name of fresh.stdout.split('\0').filter(Boolean)) {
    files.add(name);
    try {
      const file = path.join(cwd, name);
      lines += fs.statSync(file).size > MAX_READ ? 1 : fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).length;
    } catch { lines += 1; }
  }
  return { files: files.size, lines };
}

/** { branches, merges }: how many shell commands in `commands` made a branch or worktree, or ran `git merge`. */
function gitMoves(commands) {
  return { branches: commands.filter((c) => BRANCH_RE.test(c)).length, merges: commands.filter((c) => MERGE_RE.test(c)).length };
}

module.exports = { gitDiffFacts, gitMoves };
