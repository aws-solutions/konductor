#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

// After a skill is split into a core file and references/, does every quote that its frozen baseline rules take from
// the skill still appear in the loaded unit (SKILL.md plus its references)? A quote that moved is fine for the
// reader and breaks the baseline verifier, which checks quotes against SKILL.md alone, so this says which. Free: it
// reads files and calls no model.
//
//   node bench/scripts/split-check.js [--repo DIR] [--skills-dir DIR] [--baselines DIR] [--skill a,b] [--json]
//
// --repo is a tree with skills/ and bench/cap/baselines/ (default: this checkout). Exit 1 when a quote is missing
// from the unit or a skill cannot be read, 0 otherwise. A moved quote is reported and does not fail.

const fs = require('node:fs');
const path = require('node:path');
const { normalizeForMatch } = require('../cap/baselineformats.js');

const REPO = path.resolve(__dirname, '..', '..');

const read = (file) => fs.readFileSync(file, 'utf8');

/** The text of SKILL.md and of every references/*.md file of one skill. */
function unitTexts(skillsDir, skill) {
  const root = path.join(skillsDir, skill);
  const core = path.join(root, 'SKILL.md');
  if (!fs.existsSync(core)) throw new Error(`no SKILL.md at ${core}`);
  const refDir = path.join(root, 'references');
  const refs = fs.existsSync(refDir) ? fs.readdirSync(refDir).filter((n) => n.endsWith('.md')).sort() : [];
  return { core: normalizeForMatch(read(core)), references: refs.map((n) => normalizeForMatch(read(path.join(refDir, n)))) };
}

/**
 * Check one skill's baseline quotes against its unit.
 * @param {{ skillsDir: string, baselinesDir: string, skill: string }} o
 * @returns {{ skill: string, ok: boolean, rules: { id: string, where: 'kept'|'moved'|'missing' }[], missing: string[] }}
 */
function checkSkill({ skillsDir, baselinesDir, skill }) {
  const { rules } = JSON.parse(read(path.join(baselinesDir, skill, 'rules.json')));
  const unit = unitTexts(skillsDir, skill);
  const checked = rules.map((rule) => {
    const quote = normalizeForMatch(rule.source_quote);
    const where = unit.core.includes(quote) ? 'kept' : unit.references.some((text) => text.includes(quote)) ? 'moved' : 'missing';
    return { id: rule.id, where };
  });
  const missing = checked.filter((r) => r.where === 'missing').map((r) => r.id);
  return { skill, ok: missing.length === 0, rules: checked, missing };
}

/** checkSkill for each baseline folder (or each name in `only`); a skill that cannot be read is an error entry, not a crash. */
function checkAll({ skillsDir, baselinesDir, only }) {
  const names = only?.length ? only : fs.readdirSync(baselinesDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  return names.map((skill) => {
    try { return checkSkill({ skillsDir, baselinesDir, skill }); } catch (error) { return { skill, ok: false, rules: [], missing: [], error: error.message }; }
  });
}

/** One line per skill: its name, ok or the missing ids, and how many quotes moved. */
function render(results) {
  const width = Math.max(...results.map((r) => r.skill.length), 5);
  return results.map((r) => {
    const moved = r.rules.filter((x) => x.where === 'moved').length;
    const state = r.error ? `ERROR ${r.error}` : r.ok ? 'ok' : `MISSING ${r.missing.join(',')}`;
    return `${r.skill.padEnd(width)}  ${state}${r.error ? '' : `  (${r.rules.length} quotes, ${moved} moved to references)`}`;
  }).join('\n');
}

function main(argv) {
  const flag = (name) => { const i = argv.indexOf(name); return i === -1 ? undefined : argv[i + 1]; };
  const repo = path.resolve(flag('--repo') ?? REPO);
  const results = checkAll({
    skillsDir: path.resolve(flag('--skills-dir') ?? path.join(repo, 'skills')),
    baselinesDir: path.resolve(flag('--baselines') ?? path.join(repo, 'bench', 'cap', 'baselines')),
    only: flag('--skill')?.split(','),
  });
  console.log(argv.includes('--json') ? JSON.stringify(results, null, 2) : render(results));
  return results.every((r) => r.ok) ? 0 : 1;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = { checkSkill, checkAll, render, unitTexts };
