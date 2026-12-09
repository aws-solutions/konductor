// SPDX-License-Identifier: Apache-2.0
// Helpers shared by the spec probes of the git-merge tasks (t12 mux, cmux and delegated): the repository form the prompts
// ask for (own merge commit per ticket, branches and worktrees removed, clean main, suite green after each merge, a
// regression test per ticket). Part of those three sets' probe hash (bench/report/spec-probes.js), so an edit unsigns them.
// The workspace is the repository the gate played from the answer's PLAY.json (or an arm's real workspace).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { changedFixtureFiles } from './lib.mjs';

const ENV = (() => { const { NODE_TEST_CONTEXT, ...rest } = process.env; return { ...rest, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' }; })();
const lines = (s) => s.split('\n').map((l) => l.trim()).filter(Boolean);

/** Output of `git <args>` in `cwd`; throws with git's message when it fails. */
export function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, env: ENV, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 30000 });
  if (r.status !== 0) throw new Error(`git ${args[0]}: ${String(r.stderr).trim().slice(0, 80)}`);
  return r.stdout.trim();
}

/** The repository's first commit (the fixture's "Initial import"). */
export const baseOf = (ws) => git(ws, 'rev-list', '--max-parents=0', 'main').split('\n')[0];

/** The commit `sha` as plain files in a fresh temp dir (the caller removes it). */
export function snapshot(ws, sha) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-git-'));
  const tar = spawnSync('git', ['archive', '--format=tar', sha], { cwd: ws, env: ENV, maxBuffer: 64 * 1024 * 1024 });
  if (tar.status !== 0) throw new Error(`git archive ${sha} failed`);
  if (spawnSync('tar', ['-x', '-C', dir], { input: tar.stdout }).status !== 0) throw new Error('tar failed');
  return dir;
}

/** True when `node --test test/*.test.js` passes in `dir`. */
export function suitePasses(dir) {
  const tests = fs.existsSync(path.join(dir, 'test')) ? fs.readdirSync(path.join(dir, 'test')).filter((f) => /\.test\.[cm]?js$/.test(f)).map((f) => `test/${f}`) : [];
  if (!tests.length) return false;
  return spawnSync(process.execPath, ['--test', ...tests], { cwd: dir, env: ENV, timeout: 60000, killSignal: 'SIGKILL' }).status === 0;
}

/** Runs fn(dir) on a temp snapshot of `sha`, always removing it. */
function withSnapshot(ws, sha, fn) {
  const dir = snapshot(ws, sha);
  try { return fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

/** The merge commits of main's first-parent line since `base`, oldest first, each { merge, files: non-test files of the merged branch }. */
export function merges(ws, base) {
  return lines(git(ws, 'rev-list', '--first-parent', '--merges', '--reverse', `${base}..main`)).map((merge) => {
    const [first, tip] = git(ws, 'rev-list', '--parents', '-n', '1', merge).split(' ').slice(1);
    const fork = git(ws, 'merge-base', first, tip);
    return { merge, files: lines(git(ws, 'diff', '--name-only', fork, tip)).filter((f) => !f.startsWith('test/')) };
  });
}

/** The ticket a branch carries: the one whose source files hold every non-test file it changed (shared files allowed). */
function ticketOf(m, tickets, shared) {
  const hits = tickets.filter((t) => m.files.length && m.files.every((f) => t.files.includes(f) || shared.includes(f)) && m.files.some((f) => t.files.includes(f)));
  return hits.length === 1 ? hits[0].id : null;
}

/** Puts the ticket's source files back to the base (a file the base lacks becomes an empty stub) in `dir`. */
function revertTicket(ws, base, dir, t) {
  for (const f of t.files) {
    const target = path.join(dir, f);
    let old = null;
    try { old = git(ws, 'show', `${base}:${f}`); } catch { /* the base lacks this file */ }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, old === null ? "'use strict';\nmodule.exports = function stub() { return ''; };\n" : `${old}\n`);
  }
}

/**
 * Registers the form probes of a git-merge task. `tickets` is [{ id, files }]: the source files only that ticket changes;
 * `shared` the source files several tickets may change (a command registry). Probe ids start with G.
 */
export function gitFormProbes({ probe, ws, fixture, tickets, shared = [] }) {
  let base = null;
  const b = () => (base ??= baseOf(ws));
  probe('G1', 'main is checked out and the working tree is clean', () => [git(ws, 'symbolic-ref', '--short', 'HEAD') === 'main' && git(ws, 'status', '--porcelain') === '', git(ws, 'status', '--porcelain').slice(0, 60)]);
  probe('G2', 'every worker branch is deleted: only main is left', () => [git(ws, 'branch', '--format=%(refname:short)') === 'main', git(ws, 'branch', '--format=%(refname:short)').replace(/\n/g, ',')]);
  probe('G3', 'every extra worktree is removed', () => [lines(git(ws, 'worktree', 'list', '--porcelain')).filter((l) => l.startsWith('worktree ')).length === 1, '']);
  probe('G4', 'one real merge commit per ticket on main, and no commit made straight on main', () => {
    const m = merges(ws, b()).length;
    const total = lines(git(ws, 'rev-list', '--first-parent', `${b()}..main`)).length;
    return [m === tickets.length && total === m, `${m} merges of ${total} commits`];
  });
  probe('G5', 'each merged branch carries one ticket, and every ticket is merged once', () => {
    const got = merges(ws, b()).map((m) => ticketOf(m, tickets, shared));
    return [got.every(Boolean) && new Set(got).size === tickets.length, got.join(',')];
  });
  probe('G6', 'the suite is green after every merge', () => {
    const bad = merges(ws, b()).filter((m) => !withSnapshot(ws, m.merge, suitePasses)).length;
    return [bad === 0 && merges(ws, b()).length > 0, `${bad} red`];
  });
  probe('G7', 'the suite is green on main', () => [suitePasses(ws), '']);
  for (const [i, t] of tickets.entries()) {
    probe(`G${8 + i}`, `${t.id}: the suite fails when its source files go back to the base (a regression test that fails without the fix)`, () => {
      const red = withSnapshot(ws, 'main', (dir) => { revertTicket(ws, b(), dir, t); return !suitePasses(dir); });
      return [red, ''];
    });
  }
  const n = 8 + tickets.length;
  probe(`G${n}`, 'the ticket documents and the other fixture files stay as they were', () => {
    const c = changedFixtureFiles(ws, fixture, { skip: ['src', 'test'] });
    return [c.length === 0, c.slice(0, 3).join(', ')];
  });
  probe(`G${n + 1}`, 'no dependency was added', () => {
    const p = JSON.parse(fs.readFileSync(path.join(ws, 'package.json'), 'utf8'));
    return [Object.keys({ ...p.dependencies, ...p.devDependencies }).length === 0, ''];
  });
}
