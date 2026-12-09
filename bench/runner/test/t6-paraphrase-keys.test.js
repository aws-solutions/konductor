// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-427: the v7 keys of t6-req-clinic-reminders and t6-req-data-export accept a correct paraphrase of a fact the user
// unlocked (F3 and F6 of the clinic task, F1 of the export task), and still fail a document that lacks the fact. Each
// case runs the task's own hidden requirements.test.js in a throwaway workspace, as the bench does.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { mkScratch } = require('./scratch.js');

const T6 = path.join(__dirname, '..', '..', 'packs', 'konductor', 'scenarios', 't6');
const DOC_KEY = path.join(require('../lib/hidden-lib.js').LIB_DIR, 'doc-key.js');

/** The ids of the hidden tests that pass, run on a workspace whose docs/requirements.md holds `requirements`. */
function passing(task, requirements) {
  const ws = mkScratch('mate-t6key-');
  try {
    const hidden = path.join(ws, 'hidden');
    fs.cpSync(path.join(T6, 'hidden', task, 'hidden'), hidden, { recursive: true });
    fs.copyFileSync(DOC_KEY, path.join(hidden, 'doc-key.js'));
    fs.mkdirSync(path.join(ws, 'docs'));
    const block = JSON.stringify({ requirements: requirements.map((text, i) => ({ id: `R${i + 1}`, text })), assumptions: [] });
    fs.writeFileSync(path.join(ws, 'docs', 'requirements.md'), `# Requirements\n\n\`\`\`json\n${block}\n\`\`\`\n`);
    const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', path.join(hidden, 'requirements.test.js')], { cwd: ws, encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined } });
    return [...r.stdout.matchAll(/^ok \d+ - states (F\d+)/gm)].map((m) => m[1]);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
}

const FILLER = ['The app sends reminders.', 'Reminders are logged.', 'Staff can pause reminders.'];

test('clinic-reminders-v7 F3 accepts "the clinic\'s familiar name" and still wants the omissions', () => {
  const ok = "A message holds the patient's first name and the clinic's familiar name, and does not include the provider, treatment type or diagnosis.";
  assert.ok(passing('t6-req-clinic-reminders-v7', [...FILLER, ok]).includes('F3'));
  assert.ok(passing('t6-req-clinic-reminders-v7', [...FILLER, 'A message holds the first name and the clinic name.']).includes('F3') === false);
});

test('clinic-reminders-v7 F6 accepts an inbound message that is not an opt-out keyword, and still wants 60 minutes', () => {
  const ok = 'Every inbound message that is not an opt-out keyword creates a front-desk task, answered within 60 minutes.';
  assert.ok(passing('t6-req-clinic-reminders-v7', [...FILLER, ok]).includes('F6'));
  const slow = 'Every inbound message that is not an opt-out keyword creates a front-desk task, answered within 4 hours.';
  assert.ok(passing('t6-req-clinic-reminders-v7', [...FILLER, slow]).includes('F6') === false);
});

test('clinic-reminders-v7 keeps the phrasings the v6 key took', () => {
  const got = passing('t6-req-clinic-reminders-v7', [...FILLER, 'An ordinary reply creates a front-desk task within 60 minutes.']);
  assert.ok(got.includes('F6'));
});

test('data-export-v7 F1 accepts "a user with the Owner role" and still wants the Export permission', () => {
  const ok = 'Only a user with the Owner role, or a user granted the Account Data Export permission, may submit an export request.';
  assert.ok(passing('t6-req-data-export-v7', [...FILLER, ok]).includes('F1'));
  assert.ok(passing('t6-req-data-export-v7', [...FILLER, 'Only a user with the Owner role may submit an export request.']).includes('F1') === false);
  assert.ok(passing('t6-req-data-export-v7', [...FILLER, 'Only an account owner or a user with the Account Data Export permission may submit.']).includes('F1'));
});
