// SPDX-License-Identifier: Apache-2.0
// Fake secrets as placeholders (bench/core/fake-secrets.js): a task stores {{FAKE_SECRET:<kind>}}, and only the text
// handed to the agent and the judges holds a fake key. 12-22: push 54329d730 was blocked by GitHub push protection on
// a fake Stripe test key in a signed baseline. No model call.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const fake = require('../../../bench/core/fake-secrets.js');
const tasks = require('../../../scripts/bench/lib/tasks');
const gates = require('../../../scripts/bench/lib/writer-gates');
const author = require('../../../bench/cap/skillauthor.js');

const STORED = 'Review this config:\n    apiKey = "{{FAKE_SECRET:stripe_test}}"\n    other = "{{FAKE_SECRET:stripe_test:second}}"';

test('a placeholder becomes a fake key of its kind, the same each time, and the stored text holds no key shape', () => {
  assert.deepEqual(fake.keyShapesIn(STORED), []);
  const out = fake.expandFakeSecrets(STORED);
  assert.equal(out, fake.expandFakeSecrets(STORED), 'deterministic');
  const keys = fake.keyShapesIn(out);
  assert.deepEqual(keys.map((k) => k.shape), ['stripe_key', 'stripe_key']);
  assert.notEqual(keys[0].value, keys[1].value, 'two labels, two keys');
  assert.doesNotMatch(out, /FAKE_SECRET/);
  for (const kind of Object.keys(fake.KINDS)) {
    const shapes = fake.keyShapesIn(fake.expandFakeSecrets(`x {{FAKE_SECRET:${kind}}} y`));
    assert.equal(shapes.length, 1, `${kind} expands to one shape the lint and gate catch`);
  }
  assert.throws(() => fake.expandFakeSecrets('{{FAKE_SECRET:stripe_tset}}'), /unknown fake secret kind/);
  assert.deepEqual(fake.unknownPlaceholders('{{FAKE_SECRET:stripe_tset}} {{FAKE_SECRET:github_token}}'), ['{{FAKE_SECRET:stripe_tset}}']);
  assert.equal(fake.expandFakeSecrets('no placeholder'), 'no placeholder');
});

test('AWS documentation example ids are not key shapes; a real-shaped id is', () => {
  assert.deepEqual(fake.keyShapesIn(['AKIA', 'IOSFODNN7', 'EXAMPLE'].join('')), []);
  assert.equal(fake.keyShapesIn(['AKIA', 'ABCDEFGHIJKLMNOP'].join('')).length, 1);
});

test('the agent and the judges get the fake key; the task hash and the stored task keep the placeholder', () => {
  const task = { id: 't-1', prompt: STORED, rubric: ['flags the key {{FAKE_SECRET:stripe_test}}'] };
  assert.equal(tasks.subjectRequest(task), fake.expandFakeSecrets(STORED));
  const judge = tasks.judgeRequest(task);
  assert.equal(judge.request, fake.expandFakeSecrets(STORED));
  assert.deepEqual(judge.checklist, [fake.expandFakeSecrets(task.rubric[0])]);
  assert.equal(task.prompt, STORED, 'the task is not changed');
  assert.equal(tasks.taskSha256(task), tasks.taskSha256({ id: 't-1', prompt: STORED }));
  assert.notEqual(tasks.taskSha256(task), tasks.taskSha256({ id: 't-1', prompt: tasks.subjectRequest(task) }), 'the hash covers the placeholder form');
  const plain = { id: 't-2', prompt: 'no secret here', rubric: ['a check'] };
  assert.equal(tasks.subjectRequest(plain), 'no secret here', 'a task with no placeholder is handed over as stored');
});

test('the writers\' gate refuses a key shape push protection blocks and an unknown placeholder, and names the placeholder', () => {
  const key = ['sk', 'test', '4eC39HqLyjWDarjtT1zdp7dc'].join('_');
  const found = gates.sensitiveFindings('t-1', `apiKey = "${key}"`);
  assert.ok(found.some((f) => /stripe_key/.test(f) && /\{\{FAKE_SECRET:<kind>\}\}/.test(f)), found.join('\n'));
  assert.ok(!found.join('\n').includes(key), 'a finding never repeats the value');
  assert.deepEqual(gates.sensitiveFindings('t-1', STORED), [], 'the placeholder passes');
  assert.ok(gates.sensitiveFindings('t-1', '{{FAKE_SECRET:stripe_tset}}').some((f) => /unknown fake secret/.test(f)));
  const notes = author.taskScanNotes({ id: 'x-a-1', prompt: `use ${key}` });
  assert.ok(notes.some((n) => /\{\{FAKE_SECRET:stripe_test\}\}/.test(n)), notes.join('\n'));
  assert.deepEqual(author.taskScanNotes({ id: 'x-a-1', prompt: STORED }), []);
});

test('the baseline writer and fix prompts tell writers to plant secrets as placeholders', () => {
  for (const p of [author.writePrompt('x', [], ['i'], [], 's'), author.fixPrompt('x', [], [], 's')]) {
    assert.match(p, /\{\{FAKE_SECRET:stripe_test\}\}/);
    for (const kind of Object.keys(fake.KINDS)) assert.match(p, new RegExp(kind));
    assert.deepEqual(fake.keyShapesIn(p), [], 'the prompt itself holds no key');
  }
});
