// SPDX-License-Identifier: Apache-2.0
// The settings of run-sheet row 57 (owner 12-12, "Add Fable's 3 fixes, then test"): baselines_root (a run reads its
// tasks, rules and buckets from another folder, so held-out tasks never touch the frozen baselines), context_files
// (named context files of the skills checkout are added to both arms' agent prompt, so a core-rules clause reaches
// the one-turn Kiro rig) and read_b_stale_rules (reading B runs on rules written for an older SKILL.md, for judging
// stored answers against the skill's own old rules).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { loadConfig } = require('../../../scripts/bench/lib/config');
const { createLayout } = require('../../../scripts/bench/lib/layout');
const { loadBaseline } = require('../../../scripts/bench/lib/baseline');
const { applyConfigToLayout } = require('../../../scripts/bench/lib/layout-config');
const { buildArms, removeArms } = require('../../../scripts/bench/lib/arms');
const helpers = require('./helpers');

const SKILL = 'brew-log';
const settingsFile = (dir, changes) => {
  const file = path.join(dir, 'settings.json');
  helpers.write(file, helpers.settingsWith(changes));
  return file;
};

test('the example holds the row-57 settings at their off defaults, and a file without them still loads', () =>
  helpers.withTmp((dir) => {
    const example = helpers.exampleConfig();
    assert.deepEqual([example.baselines_root, example.context_files, example.read_b_stale_rules], [null, null, false]);
    const old = loadConfig({ file: settingsFile(dir, { baselines_root: undefined, context_files: undefined, read_b_stale_rules: undefined }) });
    assert.deepEqual([old.baselines_root, old.context_files, old.read_b_stale_rules], [null, null, false]);
  }));

test('the row-57 settings are checked: a path, a list of plain file names, a true or false', () =>
  helpers.withTmp((dir) => {
    const load = (changes) => loadConfig({ file: settingsFile(dir, changes) });
    assert.throws(() => load({ baselines_root: '' }), /baselines_root: must be null or a non-empty path/);
    assert.throws(() => load({ context_files: [] }), /context_files: must be null or a non-empty list of file names/);
    assert.throws(() => load({ context_files: ['../x.md'] }), /context_files: must be null or a non-empty list of file names/);
    assert.throws(() => load({ read_b_stale_rules: 'yes' }), /read_b_stale_rules: must be true or false/);
    const ok = load({ baselines_root: 'bench/heldout/r57', context_files: ['k-core-rules.md'], read_b_stale_rules: true });
    assert.deepEqual([ok.baselines_root, ok.context_files, ok.read_b_stale_rules], ['bench/heldout/r57', ['k-core-rules.md'], true]);
  }));

test('baselines_root moves a skill baseline to another folder (relative to the root); the controls stay where they are', () =>
  helpers.withFixtureCopy((dir) => {
    const held = path.join(dir, 'bench', 'heldout', 'h1');
    fs.cpSync(path.join(dir, 'bench', 'baselines', SKILL), path.join(held, SKILL), { recursive: true });
    const config = { ...helpers.exampleConfig(), baselines_root: 'bench/heldout/h1' };
    const layout = applyConfigToLayout(createLayout({ root: dir }), config);
    assert.equal(layout.baselineDir(SKILL), path.join(held, SKILL));
    assert.equal(layout.baselineDir('convention-control'), path.join(dir, 'scripts', 'bench', 'controls', 'convention-control'));
    assert.ok(loadBaseline(layout, SKILL).batches.length > 0, 'the moved baseline loads');
    fs.rmSync(path.join(dir, 'bench', 'baselines', SKILL), { recursive: true });
    assert.ok(loadBaseline(layout, SKILL).batches.length > 0, 'the frozen folder is not read');
  }));

test('read_b_stale_rules: a batch is read by B on stale rules only when the setting is on; a stale batch still waits', () =>
  helpers.withFixtureCopy((dir) => {
    const md = path.join(dir, 'skills', SKILL, 'SKILL.md');
    fs.appendFileSync(md, '\nOne more line, so the rules were written for an older text.\n');
    const off = loadBaseline(applyConfigToLayout(createLayout({ root: dir }), helpers.exampleConfig()), SKILL);
    assert.equal(off.rulesStale, true);
    assert.deepEqual(off.batches.map((b) => b.read_b), off.batches.map(() => false));
    const on = loadBaseline(applyConfigToLayout(createLayout({ root: dir }), { ...helpers.exampleConfig(), read_b_stale_rules: true }), SKILL);
    assert.equal(on.rulesStale, true, 'still reported as stale');
    assert.deepEqual(on.batches.map((b) => b.read_b), on.batches.map((b) => !b.stale));
  }));

test('context_files adds the named files of the skills checkout to both arms\' agent prompts, the same text in each; off leaves the prompts alone', () =>
  helpers.withFixtureCopy((dir) => {
    fs.mkdirSync(path.join(dir, 'context'));
    fs.writeFileSync(path.join(dir, 'context', 'k-core-rules.md'), '# Core rules\n\nProduce what was asked first.\n');
    const layout = applyConfigToLayout(createLayout({ root: dir }), { ...helpers.exampleConfig(), skills_root: '.', context_files: ['k-core-rules.md'] });
    const agent = 'k-developer';
    const opts = { skillsDir: layout.skillsDir, agentsDir: layout.agentsDir, agent, tmpRoot: dir };
    const plain = buildArms(SKILL, opts);
    const withContext = buildArms(SKILL, { ...opts, contextFiles: layout.contextFiles });
    try {
      const prompt = (arms, arm) => JSON.parse(arms.agentsJson[arm])[agent].prompt;
      for (const arm of ['with', 'without']) {
        assert.ok(!prompt(plain, arm).includes('Produce what was asked first.'));
        assert.ok(prompt(withContext, arm).includes('# Core rules\n\nProduce what was asked first.'), `${arm} arm has the context file`);
      }
      const added = (arm) => prompt(withContext, arm).length - prompt(plain, arm).length;
      assert.equal(added('with'), added('without'), 'both arms gain the same text');
      // A context line that names the skill is cut from the without arm, as the agent prompt's lines are (12-12:
      // k-core-rules.md names code-review, constraints, humanize-writing and persistent-memory).
      fs.writeFileSync(path.join(dir, 'context', 'k-core-rules.md'), `# Core rules\n\nAlways use ${SKILL} for logs.\nKeep answers short.\n`);
      const named = buildArms(SKILL, { ...opts, contextFiles: layout.contextFiles });
      try {
        assert.ok(prompt(named, 'with').includes(`Always use ${SKILL} for logs.`));
        assert.ok(!prompt(named, 'without').includes(`Always use ${SKILL} for logs.`), 'the line that names the skill is cut from the without arm');
        assert.ok(prompt(named, 'without').includes('Keep answers short.'), 'the other context lines stay');
      } finally {
        removeArms(named);
      }
      assert.throws(() => buildArms(SKILL, { ...opts, contextFiles: [path.join(dir, 'context', 'gone.md')] }), /ENOENT|no such file/);
    } finally {
      removeArms(plain);
      removeArms(withContext);
    }
  }));
