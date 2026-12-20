// SPDX-License-Identifier: Apache-2.0
'use strict';

// The one implementation of task checks. The runner (checks.js) and the task
// validator (tasks/validate-tasks.js) both call evalCheck, so a reference
// solution that passes validation passes in a real run.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { countLabelledFindings } = require('./findings.js');
const { runRealTests, scoreReal } = require('./realtests.js');
const { addSharedHelpers } = require('./hidden-lib.js');
const { BUILTIN_TYPES, defaultCheckTypes } = require('./check-types.js');
const { SANDBOX_KILL_SIGNAL, shq } = require('./isolate.js');
const { containerCmd } = require('./grader.js');

const PATTERN_FLAGS = 'im';
const CMD_TIMEOUT_MS = 60000;
const CHECK_TYPES = BUILTIN_TYPES;
const TESTS_TIMEOUT_MS = 60000;
// Each hidden test gets its own limit, so one hung test fails one test and the others still count.
const PER_TEST_TIMEOUT_MS = 15000;
const ANSWER_KEY = '.bench-answer-key.md';
const COMPARE_SKIP = new Set(['node_modules', '.git', ANSWER_KEY]);

function resolveInside(root, rel) {
  const full = path.resolve(root, rel);
  if (full !== root && !full.startsWith(root + path.sep)) throw new Error(`path escapes workspace: ${rel}`);
  return full;
}

// Returns the first component of `full` below `root` that is a symlink, or null. Checks run in the runner
// process and the agent controls its tree, so a link must never be followed (it could point at a masked file).
// A missing component ends the walk: the caller reports the file as missing as before.
function symlinkOnPath(root, full) {
  const parts = path.relative(root, full).split(path.sep).filter(Boolean);
  let cur = root;
  for (const part of parts) {
    cur = path.join(cur, part);
    let st;
    try { st = fs.lstatSync(cur); } catch { return null; }
    if (st.isSymbolicLink()) return path.relative(root, cur);
  }
  return null;
}

function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

function readTreeFiles(dir, rel = '', links = []) {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    if (COMPARE_SKIP.has(e.name)) continue;
    const r = path.join(rel, e.name);
    if (e.isDirectory()) out.push(...readTreeFiles(dir, r, links));
    else out.push(r);
    if (e.isSymbolicLink()) links.push(r);
  }
  return out.sort();
}

// Byte comparison of a file or a directory tree. Returns null when equal, else a reason.
// With allowAdditions a directory may hold extra files; every file of the pristine tree must still be there, unchanged.
function diffPaths(actual, pristine, { allowAdditions = false } = {}) {
  const a = fs.lstatSync(actual);
  const p = fs.lstatSync(pristine);
  if (a.isDirectory() !== p.isDirectory()) return 'file/directory mismatch';
  if (!p.isDirectory()) return fs.readFileSync(actual).equals(fs.readFileSync(pristine)) ? null : 'content differs';
  const links = [];
  const af = readTreeFiles(actual, '', links);
  if (links.length) return `path is a symlink: ${links[0]}`;
  const pf = readTreeFiles(pristine);
  const missing = pf.filter((f) => !af.includes(f));
  const extra = af.filter((f) => !pf.includes(f));
  if (missing.length || (extra.length && !allowAdditions)) return `file set differs (missing ${missing.length}, extra ${extra.length})`;
  const changed = pf.find((f) => !fs.readFileSync(path.join(actual, f)).equals(fs.readFileSync(path.join(pristine, f))));
  return changed ? `content differs: ${changed}` : null;
}

// Same limits as a `tests` check (D-314): `timeout -s KILL` inside the sandbox kills the command's whole process
// group, and the outer limit sends SIGKILL, because the sandbox ignores SIGTERM. A hung command once held a run 4.5 h.
function cmdResult(root, check, opts) {
  const ms = opts.cmdTimeoutMs ?? CMD_TIMEOUT_MS;
  const secs = Math.max(1, Math.ceil(ms / 1000));
  const run = (cmd) => {
    const wrap = opts.wrapCmd ? opts.wrapCmd(cmd) : { file: 'sh', args: ['-c', cmd] };
    return spawnSync(wrap.file, wrap.args, { cwd: root, encoding: 'utf8', timeout: ms + 10000, killSignal: SANDBOX_KILL_SIGNAL, env: opts.env });
  };
  let r = run(`timeout -s KILL ${secs} sh -c ${shq(check.cmd)}`);
  if (r.status === 127 && /timeout/.test(r.stderr || '')) r = run(check.cmd);
  const want = check.expectExit ?? 0;
  const exit = r.status === null ? -1 : r.status;
  return { passed: exit === want, detail: `exit ${exit}, expected ${want}`, exit, stderr: r.stderr || '', signal: r.signal };
}

// `node --test` prints its totals as TAP ("# pass 5") or in the spec reporter ("ℹ pass 5").
// A summary without both the tests and pass lines is not trusted.
function parseNodeTestSummary(text) {
  const n = {};
  for (const m of String(text).matchAll(/^\s*(?:#|\u2139)\s+(tests|pass)\s+(\d+)\s*$/gm)) n[m[1]] = Number(m[2]);
  return n.tests === undefined || n.pass === undefined ? null : { passed: n.pass, total: n.tests };
}

// A `node --test` command gets a per-test timeout and the TAP reporter (its lines can be counted when the whole run is killed).
// Node options before `--test` are kept (`node --require ./setup.js --test`); an option that takes a separate value
// (NODE_VALUE_FLAGS) carries it along. A command that sets its own --test-timeout, or does not run `node --test`, is left as it is.
// shortcut: no pytest-timeout flag is added, the plugin may be missing in the sandbox; add it when the hidden suites include pytest.
const NODE_VALUE_FLAGS = ['-r', '--require', '--import', '--loader', '--experimental-loader', '--env-file', '-C', '--conditions', '--test-reporter', '--test-reporter-destination', '--test-name-pattern', '--test-concurrency'];
const NODE_TEST = new RegExp(String.raw`\bnode((?:\s+(?:(?:${NODE_VALUE_FLAGS.join('|')})\s+(?!-)\S+|-(?!-test(?![-\w=]))\S*))*?)\s+--test(?![-\w=])`, 'g');
function withPerTestTimeout(cmd, ms = PER_TEST_TIMEOUT_MS) {
  if (/--test-timeout/.test(cmd)) return cmd;
  return cmd.replace(NODE_TEST, (_m, flags) => `node${flags} --test --test-timeout=${ms}${/--test-reporter(?![-\w])/.test(flags) ? '' : ' --test-reporter=tap'}`);
}

// Tests finished so far in (possibly cut-off) TAP output: leaf tests only, suites are skipped. For a run that was killed.
function parseTapPartial(text) {
  let status = null;
  let passed = 0;
  let total = 0;
  for (const line of String(text).split('\n')) {
    const m = /^\s*(not ok|ok) \d+ - /.exec(line);
    if (m) { status = m[1]; continue; }
    const t = status && /^\s+type: '(test|suite)'/.exec(line);
    if (t) {
      if (t[1] === 'test') { total++; if (status === 'ok') passed++; }
      status = null;
    }
  }
  return { passed, total };
}

// Sum of the `tests` checks of one run, or null when it has none. A failed `gate: true` check (DEBT D-102, a guard
// against a careless fix) makes it 0 of the same total, marked gated.
function aggregateHidden(checks) {
  const parts = (checks || []).filter((c) => c.type === 'tests' && c.tests);
  if (!parts.length) return null;
  const gated = parts.some((c) => c.gate === true && c.tests.passed < c.tests.total);
  return {
    passed: gated ? 0 : parts.reduce((s, c) => s + c.tests.passed, 0),
    total: parts.reduce((s, c) => s + c.tests.total, 0),
    unparsed: parts.some((c) => c.tests.unparsed === true),
    ...(gated ? { gated: true } : {}),
  };
}

// Sum of the tests checks of one group ('intended' or 'invariant', autonomy tasks), or null when there are none.
function aggregateGroup(checks, group) {
  const parts = (checks || []).filter((c) => c.type === 'tests' && c.tests && c.group === group);
  if (!parts.length) return null;
  return {
    passed: parts.reduce((s, c) => s + c.tests.passed, 0),
    total: parts.reduce((s, c) => s + c.tests.total, 0),
    unparsed: parts.some((c) => c.tests.unparsed === true),
  };
}

// Sum of the PASS_TO_PASS figures of one run, or null when it has none.
function aggregateRegression(checks) {
  const parts = (checks || []).filter((c) => c.type === 'tests' && c.regression);
  if (!parts.length) return null;
  return { passed: parts.reduce((s, c) => s + c.regression.passed, 0), total: parts.reduce((s, c) => s + c.regression.total, 0) };
}

// Regular files and directories only: a socket or FIFO left by the agent would make cpSync throw.
function copyRegular(src, dest) {
  fs.cpSync(src, dest, {
    recursive: true,
    filter: (p) => {
      const st = fs.lstatSync(p);
      return (st.isDirectory() || st.isFile()) && path.basename(p) !== ANSWER_KEY;
    },
  });
}

// Inside a `node --test` parent the variable below makes a nested `node --test` print a binary stream
// instead of a summary.
function testEnv() {
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  return env;
}

// Runs the hidden tests in a scratch copy of `root`: the overlay replaces whatever the agent left at
// the same paths, and neither the workspace nor the agent's cwd ever sees the hidden files.
// The check of a real-repository task. The command, FAIL_TO_PASS and PASS_TO_PASS come from the manifest
// (opts.real), the PR's own test files from <hiddenDir>/overlay. FAIL_TO_PASS is the score, PASS_TO_PASS the
// regression figure; the check passes only when both are complete.
function realTestsResult(root, opts) {
  const real = opts.real;
  const f2p = real ? real.failToPass.length : 0;
  const p2p = real ? real.passToPass.length : 0;
  const unparsed = (why) => ({
    passed: false, detail: `0/${f2p} FAIL_TO_PASS tests passed (unparsed: ${why})`,
    tests: { passed: 0, total: f2p, unparsed: true }, regression: { passed: 0, total: p2p },
  });
  const overlay = opts.hiddenDir ? path.join(opts.hiddenDir, 'overlay') : null;
  if (!real || !overlay || !fs.existsSync(overlay)) return unparsed('no manifest entry or hidden overlay');
  const r = runRealTests(root, real.spec, { overlayDir: overlay, env: opts.env ?? testEnv(), wrapCmd: opts.wrapCmd, scratchDir: opts.scratchDir });
  if (r.timedOut && r.results.size === 0) return unparsed('timed out');
  // The last lines of the test output say why nothing parsed (a missing interpreter or module, a sandbox refusal).
  if (r.results.size === 0) return unparsed(`exit ${r.exitCode}, no test results; output ends: ${r.tail.replace(/\s+/g, ' ').slice(-300)}`);
  const s = scoreReal({ results: r.results, failToPass: real.failToPass, passToPass: real.passToPass });
  const ok = !r.timedOut && s.failToPass.passed === s.failToPass.total && s.passToPass.passed === s.passToPass.total && s.failToPass.total > 0;
  return {
    passed: ok,
    detail: `FAIL_TO_PASS ${s.failToPass.passed}/${s.failToPass.total}, PASS_TO_PASS ${s.passToPass.passed}/${s.passToPass.total}${r.timedOut ? ' (timed out; tests that finished are counted)' : ''}`,
    tests: { ...s.failToPass, unparsed: false }, regression: s.passToPass,
  };
}

function testsResult(root, check, opts) {
  if (check.manifest) return realTestsResult(root, opts);
  const known = Number.isInteger(check.min) ? check.min : 0;
  const unparsed = (why) => ({
    passed: false, detail: `0/${known} hidden tests passed (unparsed: ${why})`, tests: { passed: 0, total: known, unparsed: true },
  });
  if (!opts.hiddenDir || !fs.existsSync(opts.hiddenDir)) return unparsed('no hidden directory');
  const parent = opts.scratchDir || os.tmpdir();
  fs.mkdirSync(parent, { recursive: true });
  const scratch = fs.mkdtempSync(path.join(parent, 'hidden-'));
  try {
    copyRegular(root, scratch);
    for (const name of fs.readdirSync(opts.hiddenDir)) fs.rmSync(path.join(scratch, name), { recursive: true, force: true });
    copyRegular(opts.hiddenDir, scratch);
    addSharedHelpers(opts.hiddenDir, scratch, undefined, { pristineDir: opts.pristineDir });
    const ms = opts.testsTimeoutMs ?? TESTS_TIMEOUT_MS;
    // `timeout` kills the whole process group; a plain kill would leave a runaway test process behind.
    const secs = Math.max(1, Math.ceil(ms / 1000));
    const run = (cmd) => {
      // The container grader (grader.js) is the isolation itself; the host wrapper is for the workspace grader.
      const w = opts.grader ? containerCmd(opts.grader, { dir: scratch, cmd, env: opts.env }) : opts.wrapCmd ? opts.wrapCmd(cmd) : { file: 'sh', args: ['-c', cmd] };
      return spawnSync(w.file, w.args, { cwd: scratch, encoding: 'utf8', timeout: ms + 10000, killSignal: SANDBOX_KILL_SIGNAL, env: opts.env ?? testEnv(), maxBuffer: 32 * 1024 * 1024 });
    };
    const cmd = withPerTestTimeout(check.cmd);
    let r = run(`timeout -s KILL ${secs} sh -c ${shq(cmd)}`);
    if (r.status === 127 && /timeout/.test(r.stderr || '')) r = run(cmd);
    const timedOut = r.status === 124 || r.status === 137 || (r.error && r.error.code === 'ETIMEDOUT') || r.signal === 'SIGKILL';
    if (timedOut) {
      // The suite was cut off: keep the tests that finished before the hang and count them as ran.
      const part = parseTapPartial(`${r.stdout || ''}\n${r.stderr || ''}`);
      if (part.total === 0) return unparsed('timed out');
      const total = Math.max(part.total, known);
      return { passed: false, detail: `${part.passed}/${total} hidden tests passed (timed out after ${part.total} ran)`, tests: { passed: part.passed, total, unparsed: true } };
    }
    const parsed = parseNodeTestSummary(`${r.stdout || ''}\n${r.stderr || ''}`);
    if (!parsed) return unparsed(`exit ${r.status === null ? -1 : r.status}, no test summary`);
    const total = Math.max(parsed.total, known);
    const passed = Math.min(parsed.passed, total);
    return { passed: passed === total && total > 0, detail: `${passed}/${total} hidden tests passed`, tests: { passed, total, unparsed: false } };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

function patternFail(check) {
  try {
    new RegExp(check.pattern, PATTERN_FLAGS);
    return null;
  } catch (e) {
    return `invalid pattern: ${e.message}`;
  }
}

// The text of `file` passed to `read(text)`, or the failure when it is not a file or (with a pattern) the pattern is bad.
function readText(file, check, read, { pattern = true } = {}) {
  if (!isFile(file)) return { passed: false, detail: 'file missing' };
  const bad = pattern && patternFail(check);
  if (bad) return { passed: false, detail: bad };
  return read(fs.readFileSync(file, 'utf8'));
}

function containsResult(file, check, want) {
  return readText(file, check, (text) => {
    const hit = new RegExp(check.pattern, PATTERN_FLAGS).test(text);
    return { passed: hit === want, detail: hit ? 'matched' : 'no match' };
  });
}

/**
 * The read-only check types, one part each (docs/history/check-type-plugin-design-2026-11-24.md, step 1).
 * `evaluate(file, check)` gets the check's file already resolved inside the workspace and free of symlinks,
 * reads it and never runs a command; it returns {passed, detail}. `cmd`, `tests` and `fixture_unchanged` stay in evalCheck.
 */
const READ_TYPES = Object.freeze({
  file_exists: Object.freeze({
    evaluate(file) {
      const ok = isFile(file);
      return { passed: ok, detail: ok ? 'present' : 'missing' };
    },
  }),
  contains: Object.freeze({ evaluate: (file, check) => containsResult(file, check, true) }),
  not_contains: Object.freeze({ evaluate: (file, check) => containsResult(file, check, false) }),
  min_matches: Object.freeze({
    evaluate: (file, check) => readText(file, check, (text) => {
      const n = (text.match(new RegExp(check.pattern, `g${PATTERN_FLAGS}`)) || []).length;
      return { passed: n >= check.min, detail: `${n} matches, need ${check.min}` };
    }),
  }),
  labelled_findings: Object.freeze({
    evaluate: (file, check) => readText(file, check, (text) => {
      const { count } = countLabelledFindings(text, check.labels);
      return { passed: count >= check.min, detail: `${count} labelled findings, need ${check.min}` };
    }, { pattern: false }),
  }),
});

/**
 * Evaluates one check against `root`.
 * opts.pristineDir: pristine fixture copy, needed by fixture_unchanged.
 * opts.env / opts.wrapCmd: environment and command wrapper for `cmd` and `tests` checks; opts.cmdTimeoutMs: limit of a `cmd` check (default CMD_TIMEOUT_MS).
 * opts.hiddenDir / opts.scratchDir / opts.testsTimeoutMs: overlay directory, scratch parent and timeout for `tests` checks.
 * opts.grader: grader.js graderOf's container grader, or null/absent for the workspace grader.
 * opts.checkTypes: the check-type registry for types that are not built in (default: check-types.js defaultCheckTypes).
 * Returns {passed, detail}; cmd checks add {exit, stderr, signal}.
 * Throws only for paths that escape root, which callers treat as a failed check.
 */
function evalCheck(root, check, opts = {}) {
  // A type that is not built in may come from a check-type plugin (check-types.js); the registry is read only then.
  const plugin = CHECK_TYPES.includes(check.type) ? null : (opts.checkTypes ?? defaultCheckTypes()).plugin(check.type);
  if (!CHECK_TYPES.includes(check.type) && !plugin) return { passed: false, detail: `unknown check type ${check.type}` };
  if (check.type === 'cmd') return cmdResult(root, check, opts);
  // A Harbor task's own verifier in its image (bench tasks import, harbor-import.js).
  if (check.type === 'harbor') return require('./harbor-import.js').harborVerify(root, check, opts);
  if (check.type === 'tests') {
    const r = testsResult(root, check, opts);
    return opts.grader && !check.manifest ? { ...r, detail: `${r.detail} (graded in a fresh ${opts.grader.image} container)` } : r;
  }

  const file = resolveInside(root, check.path);
  const link = symlinkOnPath(root, file);
  if (link) return { passed: false, detail: `path is a symlink: ${link}` };
  if (check.type === 'fixture_unchanged') {
    if (!opts.pristineDir) return { passed: false, detail: 'no pristine fixture available' };
    const pristine = resolveInside(opts.pristineDir, check.path);
    if (!fs.existsSync(pristine)) return { passed: false, detail: 'path not in the pristine fixture' };
    if (!fs.existsSync(file)) return { passed: false, detail: 'missing' };
    const why = diffPaths(file, pristine, { allowAdditions: check.allowAdditions === true });
    return { passed: why === null, detail: why ?? 'identical' };
  }
  if (plugin) return pluginResult(plugin, file, check);
  return READ_TYPES[check.type].evaluate(file, check);
}

// A plugin's result, kept to {passed, detail}: a throw or a non-true `passed` fails the check instead of the run.
function pluginResult(plugin, file, check) {
  try {
    const r = plugin.evaluate(file, check);
    return { passed: r?.passed === true, detail: String(r?.detail ?? '') };
  } catch (e) {
    return { passed: false, detail: `check type ${plugin.name} threw: ${e.message}` };
  }
}

module.exports = { withPerTestTimeout, parseTapPartial, PER_TEST_TIMEOUT_MS, evalCheck, resolveInside, diffPaths, parseNodeTestSummary, aggregateHidden, aggregateGroup, aggregateRegression, TESTS_TIMEOUT_MS, CHECK_TYPES, READ_TYPES, PATTERN_FLAGS, CMD_TIMEOUT_MS, ANSWER_KEY };
