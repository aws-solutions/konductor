// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-472: every bench.js command and flag, and every scripts/bench/job.js flag, is named on at least one docs page, so a
// new command or flag cannot ship with no page. bench-docs.test.js checks the other direction (a page's commands use
// real flags). Flags left out on purpose are listed in docs-cover-cli-baseline.json, which may only shrink: a listed
// flag that a page now names fails the test until it is removed from the list.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { FLAGS } = require('../lib/cli-flags.js');

const BENCH = path.join(__dirname, '..', '..');
const REPO = path.join(BENCH, '..');
const BASELINE_FILE = path.join(__dirname, 'docs-cover-cli-baseline.json');
// The size of the baseline. It may only go down: it was 43 when the test was made, and 0 once those flags were
// documented.
const BASELINE_MAX = 0;

/** The text of every docs page: bench/README.md, scripts/bench/README.md and bench/docs/**, without the dated records. */
function docsText() {
  const pages = [path.join(BENCH, 'README.md'), path.join(REPO, 'scripts', 'bench', 'README.md')];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (!['history', 'studies'].includes(e.name)) walk(p); } else if (e.name.endsWith('.md')) pages.push(p);
    }
  };
  walk(path.join(BENCH, 'docs'));
  return pages.map((p) => fs.readFileSync(p, 'utf8')).join('\n');
}

/** True when `text` names `--flag` as a whole flag (`--cap` is not named by `--cap-usd`). */
const namesFlag = (text, flag) => new RegExp(`--${flag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z0-9-])`).test(text);

/** The flags `node scripts/bench/job.js --help` lists. */
function jobFlags() {
  const r = spawnSync(process.execPath, [path.join(REPO, 'scripts', 'bench', 'job.js'), '--help'], { encoding: 'utf8' });
  return [...new Set([...String(r.stdout).matchAll(/--([a-z][a-z0-9-]*)/g)].map((m) => m[1]))];
}

test('namesFlag matches a whole flag only', () => {
  assert.equal(namesFlag('run with --cap 5', 'cap'), true);
  assert.equal(namesFlag('run with --cap-usd 5', 'cap'), false);
  assert.equal(namesFlag('no flag here', 'cap'), false, 'a flag removed from every page is caught');
});

test('every bench.js command is named on a docs page', () => {
  const text = docsText();
  assert.deepEqual(Object.keys(FLAGS).filter((cmd) => !text.includes(cmd)), []);
});

test('every bench.js flag is named on a docs page, except the shrink-only baseline', () => {
  const text = docsText();
  // Each entry is { flag, reason }: a flag left out of the docs needs a written reason.
  const entries = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8')).flags;
  for (const e of entries) assert.ok(e && typeof e.flag === 'string' && typeof e.reason === 'string' && e.reason.trim(), `baseline entry without a reason: ${JSON.stringify(e)}`);
  const baseline = entries.map((e) => e.flag);
  assert.ok(baseline.length <= BASELINE_MAX, `the baseline grew to ${baseline.length}; it may only shrink (max ${BASELINE_MAX})`);
  const missing = [...new Set(Object.values(FLAGS).flat())].filter((f) => !namesFlag(text, f));
  assert.deepEqual(missing.filter((f) => !baseline.includes(f)), [], 'a flag no docs page names: document it (or, only when it is internal, list it)');
  assert.deepEqual(baseline.filter((f) => !missing.includes(f)), [], 'a listed flag is now documented: remove it from docs-cover-cli-baseline.json');
});

test('every scripts/bench/job.js flag is named on a docs page', () => {
  const text = docsText();
  const flags = jobFlags();
  assert.ok(flags.length >= 10, `job.js --help listed ${flags.length} flags`);
  assert.deepEqual(flags.filter((f) => !namesFlag(text, f)), []);
});
