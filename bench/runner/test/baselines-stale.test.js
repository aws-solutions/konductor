// SPDX-License-Identifier: Apache-2.0
'use strict';

// Known-stale frozen baselines (12-18): a baseline is stale when its rules.json records a SKILL.md hash that the repo's
// skills/<skill>/SKILL.md no longer has (cap/baselineverify.js readSkillBaseline, rulesStale). Reading B waits for a
// stale skill, so a new one must be seen. baselines-stale-allow.json lists the skills known to be stale; the list may
// only shrink: a skill that turns stale and is not listed fails, and a listed skill that is fresh again must be removed.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { readSkillBaseline } = require('../../cap/baselineverify.js');
const { BASELINES_DIR } = require('../../cap/frozen.js');

const SKILLS_DIR = path.join(__dirname, '..', '..', '..', 'skills');
const ALLOW_FILE = path.join(__dirname, 'baselines-stale-allow.json');

/** The skills of the store whose rules are stale against `skillsDir`, sorted. */
function staleSkills(dir, skillsDir) {
  return fs.readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && fs.existsSync(path.join(dir, e.name, 'rules.json')))
    .map((e) => readSkillBaseline({ dir, skillsDir, skill: e.name }))
    .filter((b) => b.rulesStale && !b.skillMissing)
    .map((b) => b.skill)
    .sort();
}

test('every stale frozen baseline is on the allow list, and every listed skill is still stale', () => {
  const allow = JSON.parse(fs.readFileSync(ALLOW_FILE, 'utf8'));
  assert.ok(typeof allow._comment === 'string' && allow._comment.length > 20, 'the allow list says why it exists');
  const listed = [...allow.skills].sort();
  assert.deepEqual(listed, [...new Set(listed)], 'no skill is listed twice');
  const stale = staleSkills(BASELINES_DIR, SKILLS_DIR);
  assert.deepEqual(stale.filter((s) => !listed.includes(s)), [], 'newly stale: refresh the baseline, or list it with the reason');
  assert.deepEqual(listed.filter((s) => !stale.includes(s)), [], 'fresh again: remove it from baselines-stale-allow.json');
});

test('a SKILL.md edit makes its baseline stale, and an unknown skill folder is not called stale', () => {
  const { tmp } = require('./helpers.js');
  const root = tmp();
  const dir = path.join(root, 'b');
  const skills = path.join(root, 'skills');
  const skill = staleSkills(BASELINES_DIR, SKILLS_DIR)[0] === 'about-konductor' ? 'threat-modeling' : 'about-konductor';
  fs.cpSync(path.join(BASELINES_DIR, skill), path.join(dir, skill), { recursive: true });
  fs.mkdirSync(path.join(skills, skill), { recursive: true });
  const rules = JSON.parse(fs.readFileSync(path.join(dir, skill, 'rules.json'), 'utf8'));
  // A SKILL.md whose hash is not the recorded one reads stale; with no skill folder at all, the skill is missing, not stale.
  fs.writeFileSync(path.join(skills, skill, 'SKILL.md'), `---\nname: ${skill}\n---\nchanged ${rules.skill_md_sha256}\n`);
  assert.deepEqual(staleSkills(dir, skills), [skill]);
  fs.rmSync(path.join(skills, skill), { recursive: true });
  assert.deepEqual(staleSkills(dir, skills), []);
});
