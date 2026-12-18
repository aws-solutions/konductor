// SPDX-License-Identifier: Apache-2.0
'use strict';

// AWS account numbers in task prompts (12-18): a baseline task must not carry a real 12-digit account id. The AWS
// documentation example ids (123456789012, 111122223333, 444455556666) are test fixtures and stay allowed. The task
// writer of konductor #704 kept copying an example account number into iam-policy-design tasks, so ours are checked
// by name, and every frozen baseline's task prompts are checked too (cap/baselineverify.js accountNumbersIn).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { accountNumbersIn } = require('../../cap/baselineverify.js');
const { BASELINES_DIR } = require('../../cap/frozen.js');

/** Every task prompt of the store as [skill/file#id, prompt]. */
function prompts() {
  const out = [];
  for (const skill of fs.readdirSync(BASELINES_DIR)) {
    const dir = path.join(BASELINES_DIR, skill);
    if (!fs.statSync(dir).isDirectory()) continue;
    for (const f of fs.readdirSync(dir).filter((n) => /^tasks-.*\.json$/.test(n) && !n.endsWith('.buckets.json'))) {
      const t = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      for (const s of t.scenarios || t.tasks || []) out.push([`${skill}/${f}#${s.id}`, `${s.title || ''}\n${s.prompt || ''}`]);
    }
  }
  return out;
}

test('accountNumbersIn finds 12-digit numbers and leaves the AWS documentation example ids', () => {
  assert.deepEqual(accountNumbersIn('arn:aws:iam::123456789012:role/x and 111122223333, 444455556666'), []);
  assert.deepEqual(accountNumbersIn('arn:aws:iam::918273645501:role/deploy'), ['918273645501']);
  assert.deepEqual(accountNumbersIn('order 1234567890123 and v918273645501x'), [], 'a 13-digit run or a number inside a word is not an account id');
});

test('no task prompt of a frozen baseline names an AWS account number other than a documentation example id', () => {
  const all = prompts();
  const iam = all.filter(([key]) => key.startsWith('iam-policy-design/'));
  assert.ok(iam.length >= 10, `iam-policy-design tasks are read (${iam.length})`);
  assert.ok(iam.some(([, text]) => /\b123456789012\b|\b111122223333\b/.test(text)), 'its prompts do use the documentation ids');
  const found = all.filter(([, text]) => accountNumbersIn(text).length).map(([key]) => key);
  assert.deepEqual(found, []);
});
