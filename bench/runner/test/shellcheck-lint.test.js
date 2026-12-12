// SPDX-License-Identifier: Apache-2.0
'use strict';

// Shellcheck lint (B-017): bench has about 100 shell scripts (ops launchers, kit scripts, study wrappers) and only some of them have
// their own shellcheck test. Every script now counts its shellcheck warnings (severity warning and above); a file may hold no more than
// its count in shellcheck-baseline.json, and the baseline only shrinks. Scripts that a frozen study pins are not rewritten for this, so
// their old warnings sit in the baseline. Task fixtures under packs/ are data and are not checked. shellcheck follows a sourced file
// that carries a `# shellcheck source=PATH` directive (-x), so a variable a library reads from its caller is seen as used.
// shortcut: the counts are those of shellcheck 0.11.0 (the version the baseline names); another version skips this test, since a newer
// shellcheck finds new things. CI installs that version (bench-tests.yml). Move the baseline when the pinned version moves.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const BENCH = path.join(__dirname, '..', '..');
const SKIP_DIRS = new Set(['node_modules', 'packs']);

/** Every *.sh under `dir` (relative to BENCH, / separators), skipping installs and the pack's task fixtures. */
function listScripts(dir = '') {
  const out = [];
  for (const e of fs.readdirSync(path.join(BENCH, dir), { withFileTypes: true })) {
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) out.push(...listScripts(rel)); } else if (e.name.endsWith('.sh')) out.push(rel);
  }
  return out;
}

/** `{ 'ops/x.sh': n }`: warnings per file from shellcheck's gcc-format lines (`path:line:col: warning: text [SCnnnn]`). */
function countByFile(gccOutput) {
  const counts = {};
  for (const line of new Set(gccOutput.split('\n'))) {
    const m = line.match(/^(.+?):\d+:\d+: (?:warning|error): /);
    if (m) counts[m[1]] = (counts[m[1]] || 0) + 1;
  }
  return counts;
}

/** The installed shellcheck's version ("0.11.0"), or null when there is none. */
function shellcheckVersion() {
  const r = spawnSync('shellcheck', ['--version'], { encoding: 'utf8' });
  return r.status === 0 ? (r.stdout.match(/^version: (\S+)/m) || [])[1] || null : null;
}

test('countByFile: counts warning and error lines per file and ignores notes and other text', () => {
  const out = [
    'ops/a.sh:3:5: warning: foo is referenced but not assigned. [SC2154]',
    'ops/a.sh:9:1: error: Couldn\'t parse this. [SC1073]',
    'ops/a.sh:10:1: note: Double quote to prevent globbing. [SC2086]',
    'ops/b.sh:1:1: warning: Tips depend on target shell. [SC2148]',
    'a line that is not a finding',
  ].join('\n');
  assert.deepEqual(countByFile(out), { 'ops/a.sh': 2, 'ops/b.sh': 1 });
});

test('countByFile: a finding in a sourced file that shellcheck reports once per file that sources it counts once', () => {
  const same = 'ops/lib.sh:80:1: warning: X appears unused. [SC2034]';
  assert.deepEqual(countByFile([same, same, 'ops/lib.sh:81:1: warning: Y appears unused. [SC2034]'].join('\n')), { 'ops/lib.sh': 2 });
});

test('listScripts finds the ops launchers and leaves the pack fixtures out', () => {
  const found = listScripts();
  assert.ok(found.length > 50, `found ${found.length}`);
  assert.ok(found.includes('ops/lib.sh'));
  assert.ok(!found.some((f) => f.startsWith('packs/')));
});

test('no bench shell script holds more shellcheck warnings than shellcheck-baseline.json, and the baseline only shrinks', (t) => {
  const baseline = JSON.parse(fs.readFileSync(path.join(__dirname, 'shellcheck-baseline.json'), 'utf8'));
  const have = shellcheckVersion();
  if (!have) return t.skip('shellcheck is not installed (pip install shellcheck-py==0.11.0.1)');
  if (have !== baseline.shellcheck) return t.skip(`the counts are those of shellcheck ${baseline.shellcheck}; this is ${have}`);
  const files = listScripts();
  const r = spawnSync('shellcheck', ['-x', '--source-path=SCRIPTDIR', '-S', 'warning', '-f', 'gcc', ...files], { cwd: BENCH, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  assert.ok(r.status === 0 || r.status === 1, `shellcheck failed: ${r.stderr}`);
  const found = countByFile(r.stdout);
  const over = Object.entries(found).filter(([f, n]) => n > (baseline.files[f] ?? 0)).map(([f, n]) => `${f}: ${n} warnings (allowed ${baseline.files[f] ?? 0}); fix them, run shellcheck ${f}`);
  const stale = Object.entries(baseline.files).filter(([f, n]) => (found[f] ?? 0) < n).map(([f, n]) => `${f}: baseline ${n}, found ${found[f] ?? 0}; lower the baseline`);
  assert.deepEqual([...over, ...stale], []);
});
