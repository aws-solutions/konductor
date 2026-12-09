// SPDX-License-Identifier: Apache-2.0
'use strict';

// bench/ops/arm-build.sh (B-017): the sourced arm builder. Tested here: under_home, and build_cc_arm on a throw-away git repo
// (the other two builders call bench.js cap variant, which its own tests cover).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');

const LIB = path.join(__dirname, '..', '..', 'ops', 'arm-build.sh');

/** Runs `body` in bash after sourcing arm-build.sh with a `stop` that prints "STOP: msg" and exits 3. */
function bash(body, env = {}) {
  const prelude = `stop() { echo "STOP: $*"; exit 3; }; . '${LIB}'; `;
  return spawnSync('bash', ['-c', prelude + body], { encoding: 'utf8', env: { ...process.env, ...env } });
}

function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

test('under_home: true for HOME and below, false elsewhere, and a ../ escape does not count', () => {
  const home = mkScratch('armbuild-home-');
  const other = mkScratch('armbuild-other-');
  const r = bash(`for p in "$HOME/a/b" "$HOME" "$HOME/x/../../elsewhere" "${other}/z"; do under_home "$p" && echo "in:$p" || echo "out:$p"; done`, { HOME: home });
  const lines = r.stdout.trim().split('\n');
  assert.equal(lines[0], `in:${home}/a/b`);
  assert.equal(lines[1], `in:${home}`);
  assert.match(lines[2], /^out:/);
  assert.equal(lines[3], `out:${other}/z`);
});

/** A repo with skills/foo (v1 on main, v2 on the "over" branch) and skills/bar. */
function makeRepo() {
  const repo = mkScratch('armbuild-repo-');
  git(repo, 'init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(repo, 'skills', 'foo'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'skills', 'bar'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'skills', 'foo', 'SKILL.md'), 'foo v1\n');
  fs.writeFileSync(path.join(repo, 'skills', 'bar', 'SKILL.md'), 'bar v1\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'base');
  git(repo, 'checkout', '-q', '-b', 'over');
  fs.writeFileSync(path.join(repo, 'skills', 'foo', 'SKILL.md'), 'foo v2\n');
  fs.mkdirSync(path.join(repo, 'skills', 'foo', 'references'));
  fs.writeFileSync(path.join(repo, 'skills', 'foo', 'references', 'r.md'), 'ref\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'over');
  return repo;
}

test('build_cc_arm: exports the base tree, replaces only the named skill whole, and sets the arm and a stable hash', () => {
  const repo = makeRepo();
  const dir = mkScratch('armbuild-out-');
  const home = mkScratch('armbuild-home-');
  const r = bash(`build_cc_arm '${repo}' '${dir}' x main over foo && echo "$BUILT_ARM $BUILT_HASH"`, { HOME: home });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const [arm, hash] = r.stdout.trim().split(' ');
  assert.equal(arm, `cc-x=dir:${dir}/tree`);
  assert.match(hash, /^[0-9a-f]{64}$/);
  const tree = path.join(dir, 'tree');
  assert.equal(fs.readFileSync(path.join(tree, 'skills', 'foo', 'SKILL.md'), 'utf8'), 'foo v2\n');
  assert.equal(fs.readFileSync(path.join(tree, 'skills', 'foo', 'references', 'r.md'), 'utf8'), 'ref\n');
  assert.equal(fs.readFileSync(path.join(tree, 'skills', 'bar', 'SKILL.md'), 'utf8'), 'bar v1\n');
  const again = bash(`build_cc_arm '${repo}' '${dir}' x main over foo && echo "$BUILT_HASH"`, { HOME: home });
  assert.equal(again.stdout.trim(), hash);
});

test('build_cc_arm: with no overlay ("-") the tree is the base as it is', () => {
  const repo = makeRepo();
  const dir = mkScratch('armbuild-out-');
  const r = bash(`build_cc_arm '${repo}' '${dir}' base main && echo ok`, { HOME: mkScratch('armbuild-home-') });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(fs.readFileSync(path.join(dir, 'tree', 'skills', 'foo', 'SKILL.md'), 'utf8'), 'foo v1\n');
});

test('build_cc_arm: stops on a bad skill name, a skill the overlay lacks, and a tree under HOME', () => {
  const repo = makeRepo();
  const home = mkScratch('armbuild-home-');
  const dir = mkScratch('armbuild-out-');
  const bad = bash(`build_cc_arm '${repo}' '${dir}' x main over 'Foo;rm'`, { HOME: home });
  assert.equal(bad.status, 3);
  assert.match(bad.stdout, /STOP: arm x: bad skill name Foo;rm/);
  const missing = bash(`build_cc_arm '${repo}' '${dir}' x main over nope`, { HOME: home });
  assert.match(missing.stdout, /STOP: arm x: over has no skills\/nope\/SKILL.md/);
  const homed = bash(`build_cc_arm '${repo}' '${dir}' x main`, { HOME: dir });
  assert.match(homed.stdout, /STOP: the arm x is under HOME/);
});
