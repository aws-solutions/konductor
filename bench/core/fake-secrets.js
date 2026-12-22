// SPDX-License-Identifier: Apache-2.0
'use strict';

// Fake secrets that never sit in git (12-22: GitHub push protection blocked push 54329d730 on a fake Stripe test key in
// a signed baseline task). A task that plants a secret stores a placeholder, {{FAKE_SECRET:<kind>}} or
// {{FAKE_SECRET:<kind>:<label>}}, and the bench swaps it for a fake key of that kind only when it hands the text to the
// agent or a judge (scripts/bench/lib/tasks.js). So the stored file, its sign-off digest and its task hash all hold the
// placeholder, and git holds no key-shaped text. The same label always gives the same key, so a rerun sees the same
// text; two labels give two keys. KEY_SHAPES are the shapes push protection blocks, for the writers' gate and the lint
// (bench/runner/test/secret-shapes-lint.test.js). Each prefix below is built from parts, so this file has none either.
// Built-ins only.

const crypto = require('node:crypto');

const PLACEHOLDER = /\{\{FAKE_SECRET:([a-z_]+)(?::([A-Za-z0-9_-]{1,40}))?\}\}/g;
const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const B64 = `${ALNUM}+/`;

/** `n` characters of `alphabet`, fixed by `seed`. */
function charsOf(seed, n, alphabet) {
  let out = '';
  for (let i = 0; out.length < n; i += 1) {
    for (const byte of crypto.createHash('sha256').update(`${seed}:${i}`).digest()) if (out.length < n) out += alphabet[byte % alphabet.length];
  }
  return out;
}

const stripe = (head, mode) => (seed) => [head, mode, charsOf(seed, 24, ALNUM)].join('_');
const pem = (seed) => {
  const tag = ['RSA', 'PRIVATE', 'KEY'].join(' ');
  const body = charsOf(seed, 256, B64).match(/.{1,64}/g).join('\n');
  return [`-----${'BEGIN'} ${tag}-----`, body, `-----${'END'} ${tag}-----`].join('\n');
};

/** The kinds a placeholder may name, each with the fake it becomes. */
const KINDS = Object.freeze({
  stripe_test: stripe('sk', 'test'),
  stripe_live: stripe('sk', 'live'),
  stripe_restricted: stripe('rk', 'test'),
  aws_access_key_id: (seed) => ['AK', 'IA', charsOf(seed, 16, UPPER)].join(''),
  github_token: (seed) => ['gh', 'p_', charsOf(seed, 36, ALNUM)].join(''),
  private_key: pem,
});

/** The key shapes GitHub push protection blocks (and the bench refuses in what it stores). */
const KEY_SHAPES = Object.freeze([
  { name: 'stripe_key', pattern: /\b[rs]k_(?:live|test)_[0-9A-Za-z]{24,}/g },
  // AWS documentation's own example ids end in EXAMPLE; they are left out (keyShapesIn).
  { name: 'aws_access_key_id', pattern: /(?<![A-Z0-9])AKIA[0-9A-Z]{16}(?![A-Z0-9])/g },
  { name: 'github_token', pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22,})/g },
  { name: 'private_key', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
]);

/** The key-shaped strings in `text`: [{ shape, value, index }], in shape order. */
function keyShapesIn(text) {
  const out = [];
  for (const { name, pattern } of KEY_SHAPES) {
    for (const m of String(text).matchAll(pattern)) if (!m[0].endsWith('EXAMPLE')) out.push({ shape: name, value: m[0], index: m.index });
  }
  return out;
}

/** The placeholders in `text` whose kind is not in KINDS, as written. */
const unknownPlaceholders = (text) => [...String(text).matchAll(PLACEHOLDER)].filter((m) => !KINDS[m[1]]).map((m) => m[0]);

/** `text` with each placeholder swapped for its fake key. Throws on a kind not in KINDS, so a typo never reaches a model. */
function expandFakeSecrets(text) {
  if (typeof text !== 'string') return text;
  return text.replace(PLACEHOLDER, (whole, kind, label = '') => {
    if (!KINDS[kind]) throw new Error(`${whole}: unknown fake secret kind; use one of ${Object.keys(KINDS).join(', ')}`);
    return KINDS[kind](`${kind}:${label}`);
  });
}

module.exports = { KINDS, KEY_SHAPES, PLACEHOLDER, keyShapesIn, unknownPlaceholders, expandFakeSecrets };
