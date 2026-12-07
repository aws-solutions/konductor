// SPDX-License-Identifier: Apache-2.0
'use strict';

// B-038: a skill from outside this repository as the subject of `cap keep-prune` (--skill-from). The skill is copied into
// a throwaway tree shaped like the repo (`<stage>/skills/<name>/`), which keep-or-prune then reads as its repo root, and
// is pinned two ways: a git source by the commit it was checked out at, any source by the unit hash (subjectunit.js:
// every file the loaded unit holds). The plan and the record carry the pin, so a later run can tell if the skill moved.
// Free: no model call. A baseline for the skill still comes from --baselines (cap skill-author), and such a record is a draft.

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { subjectManifest } = require('./subjectunit.js');

const GIT_FROM = /^((?:[a-z][a-z0-9+.-]*:\/\/|git@).+)@([0-9a-f]{40})$/;
const NEEDS_SHA = 'a git skill is `<url>@<40-character commit>`: a branch or tag can move, so it is not accepted';

/** `{ kind: 'path', path }` or `{ kind: 'git', url, sha }` for a --skill-from value; throws on a git url without a full commit. */
function parseSkillFrom(from) {
  const m = GIT_FROM.exec(from);
  if (m) return { kind: 'git', url: m[1], sha: m[2] };
  if (/^([a-z][a-z0-9+.-]*:\/\/|git@)/.test(from)) throw new Error(`--skill-from ${from}: ${NEEDS_SHA}`);
  return { kind: 'path', path: path.resolve(from) };
}

function git(args, cwd) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout.trim();
}

/** Checks out `url` at `sha` into `dir` and returns the commit it holds; throws when the checkout is not that commit. */
function checkout({ url, sha }, dir) {
  fs.mkdirSync(dir, { recursive: true });
  git(['init', '-q'], dir);
  try { git(['fetch', '-q', '--depth', '1', url, sha], dir); } catch (e) { throw new Error(`--skill-from ${url}: cannot fetch commit ${sha} (${e.message})`); }
  git(['checkout', '-q', 'FETCH_HEAD'], dir);
  const head = git(['rev-parse', 'HEAD'], dir);
  if (head !== sha) throw new Error(`--skill-from ${url}: the checkout is commit ${head}, not the commit ${sha} named`);
  return head;
}

/** The skill folder inside a checkout: its root, or `skills/<one folder>` when the repo holds skills. */
function skillFolderIn(root) {
  if (fs.existsSync(path.join(root, 'SKILL.md'))) return root;
  const dir = path.join(root, 'skills');
  const found = fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && fs.existsSync(path.join(dir, e.name, 'SKILL.md'))) : [];
  if (found.length !== 1) throw new Error(`the checkout holds ${found.length} skills under skills/ and no SKILL.md at its root; point --skill-from at a repository with exactly one`);
  return path.join(dir, found[0].name);
}

/**
 * Stages the skill `from` under `stageDir`. Returns { repo, name, pin }: `repo` is the staged tree (use it as the repo
 * root), `name` the skill folder's name, and `pin` = { kind, from, commit (git only), unitSha256 }.
 */
function stageSkill({ from, stageDir }) {
  const spec = parseSkillFrom(from);
  let folder;
  let commit = null;
  if (spec.kind === 'git') {
    commit = checkout(spec, path.join(stageDir, 'checkout'));
    folder = skillFolderIn(path.join(stageDir, 'checkout'));
  } else {
    folder = spec.path;
  }
  if (!fs.existsSync(path.join(folder, 'SKILL.md'))) throw new Error(`--skill-from ${from}: ${folder} has no SKILL.md`);
  const name = path.basename(folder);
  const repo = path.join(stageDir, 'repo');
  fs.cpSync(folder, path.join(repo, 'skills', name), { recursive: true, filter: (p) => path.basename(p) !== '.git' });
  const unit = subjectManifest({ skillsDir: path.join(repo, 'skills'), name });
  return { repo, name, pin: { kind: spec.kind, from, ...(commit ? { commit } : {}), unitSha256: unit.sha256 } };
}

module.exports = { parseSkillFrom, stageSkill };
