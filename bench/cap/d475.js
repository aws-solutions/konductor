#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
'use strict';

/**
 * D-475, run-sheet row 71: the frozen baselines whose tasks a Claude model wrote (a task file's `model` names Claude or
 * Anthropic), for run-skill-review.sh's d475 sets. They are re-authored by the rules writer (glm-5 writes, deepseek-3.2
 * reviews, the blind rule vote), in this order of parts:
 *   1 stale and signed, 2 stale and unsigned, 3 fresh and signed, 4 fresh and unsigned.
 * Stale: bench/runner/test/baselines-stale-allow.json; signed: bench/cap/baseline-signoffs.json. Each part has its share
 * of row 71's cap (PART_CAPS, from the 12-18 pricing: 44.6 counted a skill at p90, rounded up); a part's printed cap
 * adds the shares of the parts before it, since all parts book into one ledger. A skill re-authored by
 * a non-Claude writer leaves the list by itself.
 *
 *   node bench/cap/d475.js [-1|-2|-3|-4]   prints the cap, then one skill a line: all parts, or one
 */

const fs = require('node:fs');
const path = require('node:path');

const PART_CAPS = Object.freeze([250, 2100, 350, 50]);
const REPO = path.join(__dirname, '..', '..');

/**
 * The Claude-written skills by part, each sorted by name.
 * @param {string} repo the repository root (its bench/baselines, stale list and sign-offs are read)
 * @returns {string[][]} four lists, parts 1 to 4
 */
function claudeWrittenParts(repo = REPO) {
  const dir = path.join(repo, 'bench', 'baselines');
  const stale = new Set(JSON.parse(fs.readFileSync(path.join(repo, 'bench', 'runner', 'test', 'baselines-stale-allow.json'), 'utf8')).skills);
  const signed = JSON.parse(fs.readFileSync(path.join(repo, 'bench', 'cap', 'baseline-signoffs.json'), 'utf8')).signoffs;
  const isClaude = (skill) => fs.readdirSync(path.join(dir, skill))
    .some((f) => /^tasks-.*\.json$/.test(f) && !f.endsWith('.buckets.json')
      && /claude|anthropic/i.test(String(JSON.parse(fs.readFileSync(path.join(dir, skill, f), 'utf8')).model)));
  // A baseline whose skill no longer ships (no skills/<s>/SKILL.md; 12-18: dynamodb-validation) has nothing to re-author.
  const ships = (s) => fs.existsSync(path.join(repo, 'skills', s, 'SKILL.md'));
  const skills = fs.readdirSync(dir).sort().filter((s) => fs.statSync(path.join(dir, s)).isDirectory() && ships(s) && isClaude(s));
  const part = (s) => (stale.has(s) ? (signed[s] ? 0 : 1) : signed[s] ? 2 : 3);
  return [0, 1, 2, 3].map((p) => skills.filter((s) => part(s) === p));
}

if (require.main === module) {
  const arg = process.argv[2] || '';
  const m = /^(?:-([1-4]))?$/.exec(arg);
  if (!m) {
    process.stderr.write(`d475.js: give no part or -1 to -4, not ${arg}\n`);
    process.exit(64);
  }
  const parts = claudeWrittenParts();
  const i = m[1] ? Number(m[1]) - 1 : null;
  // All parts write one ledger (the d475 work folder), so part i's cap is its share plus the earlier parts' shares.
  const cap = PART_CAPS.slice(0, i === null ? PART_CAPS.length : i + 1).reduce((a, b) => a + b, 0);
  process.stdout.write(`${[cap, ...(i === null ? parts.flat() : parts[i])].join('\n')}\n`);
}

module.exports = { claudeWrittenParts, PART_CAPS };
