// SPDX-License-Identifier: Apache-2.0
'use strict';

// bench/scripts/split-check.js: after a skill is split into a core file and references/, does every quote its frozen
// baseline rules take from the skill still appear in the loaded unit? Free: no model.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tmp, write } = require('./helpers.js');
const { checkSkill, checkAll, render } = require('../../scripts/split-check.js');

/** A repo with skills/widget (core + one reference) and a baseline whose rules quote it. */
function repo(dir, { core, reference, quotes }) {
  write(path.join(dir, 'skills/widget/SKILL.md'), core);
  if (reference !== undefined) write(path.join(dir, 'skills/widget/references/detail.md'), reference);
  const rules = quotes.map((q, i) => ({ id: `widget-r0${i + 1}`, source_quote: q }));
  write(path.join(dir, 'baselines/widget/rules.json'), JSON.stringify({ skill: 'widget', rules }));
  return { skillsDir: path.join(dir, 'skills'), baselinesDir: path.join(dir, 'baselines') };
}

test('a quote that stays in SKILL.md is kept, one that moved to a reference is moved, one that is gone is missing', () => {
  const dir = tmp();
  try {
    const where = repo(dir, {
      core: '# Widget\nRun the full suite.\nRead references/detail.md when you grade.\n',
      reference: 'Score from 0 to 100.\n',
      quotes: ['Run the  FULL suite.', 'Score from 0 to 100.', 'Delete the cache.'],
    });
    const r = checkSkill({ ...where, skill: 'widget' });
    assert.deepEqual(r.rules.map((x) => x.where), ['kept', 'moved', 'missing']);
    assert.deepEqual(r.missing, ['widget-r03']);
    assert.equal(r.ok, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a skill whose quotes are all in the unit passes, and the text is compared without case or spacing', () => {
  const dir = tmp();
  try {
    const where = repo(dir, { core: 'Alpha  beta\ngamma\n', quotes: ['alpha beta gamma'] });
    const r = checkSkill({ ...where, skill: 'widget' });
    assert.equal(r.ok, true);
    assert.deepEqual(r.rules.map((x) => x.where), ['kept']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('checkAll reads every baseline folder, and a skill with no SKILL.md is reported instead of crashing', () => {
  const dir = tmp();
  try {
    const where = repo(dir, { core: 'one\n', quotes: ['one'] });
    write(path.join(dir, 'baselines/gone/rules.json'), JSON.stringify({ skill: 'gone', rules: [{ id: 'gone-r01', source_quote: 'x' }] }));
    const all = checkAll(where);
    assert.deepEqual(all.map((r) => [r.skill, r.ok]), [['gone', false], ['widget', true]]);
    assert.match(all[0].error, /no SKILL\.md/);
    assert.match(render(all), /gone\s+ERROR/);
    assert.match(render(all), /widget\s+ok/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
