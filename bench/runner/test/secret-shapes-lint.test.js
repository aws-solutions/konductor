// SPDX-License-Identifier: Apache-2.0
'use strict';

// No key-shaped text in tracked files under bench/ (12-22: GitHub push protection blocked push 54329d730 on a fake
// Stripe test key in a signed baseline task, and the owner had to allow it). The shapes are bench/core/fake-secrets.js
// KEY_SHAPES: Stripe sk_/rk_ live and test keys, AWS access key ids (AWS documentation's EXAMPLE ids left out), GitHub
// tokens, private key headers. A task that needs a secret writes {{FAKE_SECRET:<kind>}}, which the bench expands only
// when it hands the task to the agent and the judges. secret-shapes-allow.json lists the strings already in git, per
// file and shape with a count; it may only shrink: a new string fails, and so does an entry the files no longer need.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { keyShapesIn, expandFakeSecrets } = require('../../core/fake-secrets.js');

const REPO = path.join(__dirname, '..', '..', '..');
const ALLOW = require('./secret-shapes-allow.json');

/** `{ "<file>|<shape>": count }` of the key-shaped strings in `files` (paths relative to REPO). */
function countsOf(files) {
  const counts = {};
  for (const f of files) {
    const buf = fs.readFileSync(path.join(REPO, f));
    if (buf.includes(0)) continue;
    for (const { shape } of keyShapesIn(buf.toString('utf8'))) counts[`${f}|${shape}`] = (counts[`${f}|${shape}`] || 0) + 1;
  }
  return counts;
}

/** What is over the allowlist, and what the allowlist holds that the files no longer need. */
function compare(counts, allow) {
  const allowed = Object.fromEntries(allow.map((e) => [`${e.file}|${e.shape}`, e.count]));
  const over = Object.entries(counts).filter(([k, n]) => n > (allowed[k] || 0)).map(([k, n]) => `${k}: ${n} found, ${allowed[k] || 0} allowed`);
  const stale = Object.entries(allowed).filter(([k, n]) => (counts[k] || 0) < n).map(([k, n]) => `${k}: ${counts[k] || 0} found, ${n} allowed`);
  return { over, stale };
}

test('no tracked file under bench/ holds key-shaped text beyond secret-shapes-allow.json, and the list holds nothing stale', () => {
  const ls = spawnSync('git', ['ls-files', '-z', 'bench'], { cwd: REPO, encoding: 'utf8', maxBuffer: 1 << 28 });
  assert.equal(ls.status, 0, ls.stderr);
  // Regular files only: a symlink or a submodule entry is not text of its own.
  const files = ls.stdout.split('\0').filter(Boolean).filter((f) => fs.lstatSync(path.join(REPO, f), { throwIfNoEntry: false })?.isFile());
  const { over, stale } = compare(countsOf(files), ALLOW.entries);
  assert.deepEqual(over, [], 'key-shaped text: write {{FAKE_SECRET:<kind>}} instead (bench/core/fake-secrets.js KINDS)');
  assert.deepEqual(stale, [], 'lower or remove these allowlist entries: the list only shrinks');
});

test('the lint finds each shape, fake keys from placeholders included, and passes the placeholder', () => {
  const kinds = ['stripe_test', 'stripe_live', 'stripe_restricted', 'aws_access_key_id', 'github_token', 'private_key'];
  const text = kinds.map((k) => expandFakeSecrets(`{{FAKE_SECRET:${k}}}`)).join('\n');
  assert.deepEqual(keyShapesIn(text).map((s) => s.shape).sort(), ['aws_access_key_id', 'github_token', 'private_key', 'stripe_key', 'stripe_key', 'stripe_key']);
  assert.deepEqual(keyShapesIn(kinds.map((k) => `{{FAKE_SECRET:${k}}}`).join('\n')), []);
  assert.deepEqual(compare({ 'a|stripe_key': 2 }, [{ file: 'a', shape: 'stripe_key', count: 1 }]).over, ['a|stripe_key: 2 found, 1 allowed']);
  assert.deepEqual(compare({}, [{ file: 'a', shape: 'stripe_key', count: 1 }]).stale, ['a|stripe_key: 0 found, 1 allowed']);
});

test('the signed baseline line the owner allowed on GitHub is on the list, with its reason', () => {
  const e = ALLOW.entries.find((x) => x.file === 'bench/baselines/adversarial-code-review-pass-security/tasks-a.json');
  assert.deepEqual([e.shape, e.count, e.line], ['stripe_key', 1, 42]);
  assert.match(e.why, /owner allowed .*54329d730/);
});
