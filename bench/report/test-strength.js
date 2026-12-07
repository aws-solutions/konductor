// SPDX-License-Identifier: Apache-2.0
'use strict';

// Test strength (method 6a of reports/fable-konductor-quality-plan-v5-2026-11-30.md): how well an arm's OWN tests guard
// its work. For each run workspace (copied to scratch), the code files of the bench's answer sets replace the agent's,
// the agent's tests stay, and the agent's test command runs:
//   lazy, shallow  wrong answers: a strong suite fails on them ("caught");
//   alt            an independent correct answer: a suite that fails on it is tied to one design ("brittle").
// The answers were written by the bench before any run, so neither arm shaped them. Nothing is written into a run folder.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { copyTree } = require('./spec-probes.js');
const { layout } = require('../runner/lib/paths.js');

const TIMEOUT_MS = 180000;
// A test file the agent wrote: under test/, tests/ or __tests__/, or named *.test.* or test_*.py. These are never replaced.
const isTestPath = (rel) => /(^|\/)(test|tests|__tests__)\//.test(rel) || /\.test\.[cm]?[jt]s$/.test(rel) || /(^|\/)test_[^/]*\.py$/.test(rel);

/** The test command of a workspace: package.json scripts.test, else Python unittest when tests/ holds .py files. */
function testCommand(ws) {
  const pkg = path.join(ws, 'package.json');
  if (fs.existsSync(pkg)) {
    const cmd = JSON.parse(fs.readFileSync(pkg, 'utf8')).scripts?.test;
    if (cmd) return { argv: ['sh', '-c', cmd], kind: 'node' };
  }
  const t = path.join(ws, 'tests');
  if (fs.existsSync(t) && fs.readdirSync(t).some((f) => f.endsWith('.py'))) return { argv: ['python3', '-m', 'unittest', 'discover', '-s', 'tests', '-t', '.'], kind: 'python' };
  return null;
}

/** { total, failed } from node --test or unittest output; null when no count is printed. */
function parseCounts(text, kind) {
  if (kind === 'python') {
    const ran = text.match(/^Ran (\d+) tests?/m);
    if (!ran) return null;
    const f = text.match(/^FAILED \(([^)]*)\)/m);
    const n = (k) => Number((f?.[1].match(new RegExp(`${k}=(\\d+)`)) || [0, 0])[1]);
    return { total: Number(ran[1]), failed: f ? n('failures') + n('errors') : 0 };
  }
  const last = (re) => { const all = [...text.matchAll(re)]; return all.length ? Number(all[all.length - 1][1]) : null; };
  const total = last(/^\S*\s*tests (\d+)$/gm);
  const failed = last(/^\S*\s*fail (\d+)$/gm);
  return total === null || failed === null ? null : { total, failed };
}

// NODE_TEST_CONTEXT would make a child `node --test` report to a parent test runner instead of printing its counts.
function cleanEnv() {
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  return { ...env, PYTHONDONTWRITEBYTECODE: '1', NODE_OPTIONS: '' };
}

function runTests(ws) {
  const cmd = testCommand(ws);
  if (!cmd) return { error: 'no test command' };
  const r = spawnSync(cmd.argv[0], cmd.argv.slice(1), { cwd: ws, encoding: 'utf8', timeout: TIMEOUT_MS, env: cleanEnv() });
  if (r.error && r.error.code === 'ETIMEDOUT') return { error: 'timeout' };
  const counts = parseCounts(`${r.stdout}\n${r.stderr}`, cmd.kind);
  if (!counts) return { error: `no test count (exit ${r.status})` };
  return counts;
}

const isCode = (rel) => /\.(c|m)?js$|\.ts$|\.py$/.test(rel);

/**
 * Copies every non-test file of answer dir `from` over `ws`. Returns how many code files it brought; an answer with none
 * (a plan or a document only, as in t12-parallel-backlog's lazy answer) cannot test the agent's tests and is skipped.
 */
function overlayCode(from, ws) {
  let n = 0;
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(from, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(r);
      else if (e.isFile() && !isTestPath(r)) {
        fs.mkdirSync(path.dirname(path.join(ws, r)), { recursive: true });
        fs.copyFileSync(path.join(from, r), path.join(ws, r));
        if (isCode(r)) n++;
      }
    }
  };
  walk('');
  return n;
}

/**
 * The strength row of one workspace: its own test run, then one run per answer set that has code files.
 * answersDir is bench/<suite>/answers/<task-id>. Returns { own, sets: { [name]: { failed, total, error, verdict } } }.
 */
function strengthOf(workspace, answersDir) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'test-strength-'));
  try {
    const base = path.join(tmp, 'own');
    copyTree(workspace, base);
    const own = runTests(base);
    const sets = {};
    const names = fs.existsSync(answersDir) ? fs.readdirSync(answersDir).filter((d) => fs.statSync(path.join(answersDir, d)).isDirectory()).sort() : [];
    for (const s of names) {
      const ws = path.join(tmp, s);
      copyTree(base, ws);
      if (!overlayCode(path.join(answersDir, s), ws)) continue;
      const r = runTests(ws);
      const verdict = r.error ? 'no result' : s === 'alt' ? (r.failed ? 'brittle' : 'accepts') : (r.failed ? 'caught' : 'missed');
      sets[s] = { ...r, verdict };
    }
    return { own, sets };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** bench/<suite>/answers/<task-id> for a task id, looked up beside its task file under scenarios/* and complex; null if none. */
function answersDirOf(taskId, root = path.resolve(__dirname, '..')) {
  const l = layout(root);
  const dirs = [l.dir('complex'), ...fs.readdirSync(l.scenarios, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(l.scenarios, e.name))];
  for (const d of dirs) if (fs.existsSync(path.join(d, `${taskId}.json`)) && fs.existsSync(path.join(d, 'answers', taskId))) return path.join(d, 'answers', taskId);
  return null;
}

module.exports = { strengthOf, testCommand, parseCounts, isTestPath, overlayCode, answersDirOf };
