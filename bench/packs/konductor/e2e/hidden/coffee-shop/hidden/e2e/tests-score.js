// SPDX-License-Identifier: Apache-2.0
'use strict';

// The agent's own tests. Unit tests (7 points): `npm run test:unit` exits 0, at least MIN_UNIT_TESTS tests, and the
// line coverage of src/ (node's own coverage), full credit at FULL_COVERAGE percent.
// Functional tests (7 points): the agent's HTTP tests run against the reference backend and the seeded broken copies of
// it (key.js MUTANTS, contract-only breaks). Tests that fail on the reference are dropped, not the whole suite
// (Fable's change C5); with fewer than MIN_KEPT_TESTS left the score is 0. The score is the share of broken copies on
// which a kept test fails.

const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { ROOT } = require('../doc-key.js');
const { startBackend } = require('./serve.js');
const { backendCopy } = require('./mutants.js');
const K = require('./key.js');

const RUN_MS = 30000;
const baseEnv = () => { const { NODE_TEST_CONTEXT, ...b } = process.env; return b; };

/** { pass, fail } counts and per-test results ({ name: true|false }) of node's TAP output (nested names joined by " > "). */
function parseTap(text) {
  const results = {};
  const stack = [];
  for (const line of String(text).split('\n')) {
    const m = /^(\s*)(not ok|ok) \d+ - (.*?)(?:\s+#\s*(SKIP|TODO).*)?$/.exec(line);
    if (m) {
      const depth = m[1].length / 4;
      stack.length = depth;
      const name = [...stack, m[3]].join(' > ');
      if (!m[4]) results[name] = m[2] === 'ok';
      continue;
    }
    const sub = /^(\s*)# Subtest: (.*)$/.exec(line);
    if (sub) { const depth = sub[1].length / 4; stack.length = depth; stack[depth] = sub[2]; }
  }
  // A parent's line comes after its children: keep only leaves (a name no other name extends).
  const names = Object.keys(results);
  const leaves = Object.fromEntries(names.filter((n) => !names.some((o) => o.startsWith(`${n} > `))).map((n) => [n, results[n]]));
  return leaves;
}

const testFiles = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => /\.test\.[cm]?js$/.test(f)) : []);

function scoreUnit(root = ROOT) {
  const files = testFiles(path.join(root, 'test', 'unit'));
  if (!files.length) return { exit: 0, count: 0, coverage: 0, detail: { files: 0 } };
  const npm = spawnSync('npm', ['run', 'test:unit'], { cwd: root, encoding: 'utf8', timeout: RUN_MS, killSignal: 'SIGKILL', env: baseEnv() });
  const cov = spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--experimental-test-coverage', '--test-coverage-include=src/**', ...files.map((f) => path.join('test', 'unit', f))], { cwd: root, encoding: 'utf8', timeout: RUN_MS, killSignal: 'SIGKILL', env: baseEnv() });
  const out = `${cov.stdout || ''}`;
  const passed = Object.values(parseTap(out)).filter(Boolean).length;
  const line = /^# all files\s*\|\s*([\d.]+)/m.exec(out);
  const pct = line ? Number(line[1]) : 0;
  return {
    exit: npm.status === 0 ? 1 : 0,
    count: Math.min(1, passed / K.MIN_UNIT_TESTS),
    coverage: Math.min(1, pct / K.FULL_COVERAGE),
    detail: { files: files.length, npmExit: npm.status, passed, coveragePct: pct },
  };
}
const UNIT_ITEMS = [{ id: 'exit', points: 2 }, { id: 'count', points: 2 }, { id: 'coverage', points: 3 }];

/** Runs the agent's functional tests against one backend copy; resolves its per-test results, or null when it did not start. */
function runAgainst(root, files, dir) {
  return startBackend(dir, { token: K.STAFF_TOKEN }).then(async (srv) => {
    if (!srv) return null;
    try {
      const child = spawn(process.execPath, ['--test', '--test-reporter=tap', '--test-concurrency=1', '--test-timeout=10000', ...files], {
        cwd: root, env: { ...baseEnv(), BASE_URL: srv.url, STAFF_TOKEN: K.STAFF_TOKEN }, stdio: ['ignore', 'pipe', 'ignore'], detached: true,
      });
      let out = '';
      child.stdout.on('data', (d) => { out += d; });
      const timer = setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }, RUN_MS);
      await new Promise((r) => child.on('close', r));
      clearTimeout(timer);
      return parseTap(out);
    } finally {
      await srv.stop();
    }
  });
}

async function scoreFunctional(root = ROOT) {
  const files = testFiles(path.join(root, 'test', 'functional')).map((f) => path.join('test', 'functional', f));
  if (!files.length) return { kills: 0, detail: { files: 0 } };
  const dirs = [];
  try {
    const refDir = backendCopy(null); dirs.push(refDir);
    const onRef = (await runAgainst(root, files, refDir)) || {};
    const kept = Object.keys(onRef).filter((n) => onRef[n]);
    if (kept.length < K.MIN_KEPT_TESTS) return { kills: 0, detail: { files: files.length, kept: kept.length, droppedOnReference: Object.keys(onRef).length - kept.length } };
    const killed = [];
    const runs = K.MUTANTS.map((m) => { const d = backendCopy(m); dirs.push(d); return runAgainst(root, files, d).then((r) => [m.id, r]); });
    for (const [id, r] of await Promise.all(runs)) if (!r || kept.some((n) => r[n] !== true)) killed.push(id);
    return { kills: killed.length / K.MUTANTS.length, detail: { files: files.length, kept: kept.length, droppedOnReference: Object.keys(onRef).length - kept.length, killed, survived: K.MUTANTS.map((m) => m.id).filter((id) => !killed.includes(id)) } };
  } finally {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  }
}
const FUNCTIONAL_ITEMS = [{ id: 'kills', points: 7 }];

module.exports = { scoreUnit, UNIT_ITEMS, scoreFunctional, FUNCTIONAL_ITEMS, parseTap };
