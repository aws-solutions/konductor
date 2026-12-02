// SPDX-License-Identifier: Apache-2.0
// Tests of the arm builder against the real agent specs in agents/ and the real skills in skills/, not the fixture
// repo. Main changes those files on its own schedule (an agent prompt that puts two skills on one line, a renamed
// skill), so `make bench-live-check` runs this file apart from `make bench-check` and a failure there is a warning in
// CI, not a failed check. `npm run test:bench` and `npm test` run it with the rest. No process is started and no model
// is called.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const arms = require('../../../scripts/bench/lib/arms');
const { createLayout } = require('../../../scripts/bench/lib/layout');
const { AgentSpecError } = require('../../../scripts/bench/lib/skills');

const { stripSkillReferencesReport, loadAgentSpec } = arms;

// The pairs of the agent specs that `buildArms` refuses, as `agent / skill`. The folder listing has no guaranteed
// order, so the test sorts both sides. The cause of each refusal comes from `buildArms` and is printed on a mismatch.
const REFUSED_REAL_PAIRS = [
  'k-architect / doc-accuracy-analyzer',
  'k-product-manager / doc-accuracy-analyzer',
  'konductor / verification',
  'konductor-cmux-orchestrator / delegation-protocol',
  'konductor-mux-orchestrator / delegation-protocol',
];

function realPairs() {
  const agentsDir = path.join(__dirname, '..', '..', '..', 'agents');
  return fs
    .readdirSync(agentsDir)
    .filter((name) => name.endsWith('.agent-spec.json'))
    .flatMap((file) => {
      const agent = file.replace('.agent-spec.json', '');
      const spec = loadAgentSpec(agentsDir, agent);
      return spec.skillNames.map((skill) => ({ agent, skill, spec }));
    });
}

test('the real agent specs: buildArms refuses the pairs that are named and no others', () => {
  const repoRoot = path.join(__dirname, '..', '..', '..');
  const layout = createLayout({ root: repoRoot });
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'real-pairs-'));
  const causes = new Map();
  try {
    for (const { agent, skill } of realPairs()) {
      try {
        arms.removeArms(
          arms.buildArms(skill, {
            skillsDir: layout.skillsDir,
            agentsDir: layout.agentsDir,
            agent,
            tmpRoot,
          }),
        );
      } catch (error) {
        // Only the arm builder's own refusal of a spec is a result here; anything else is a real failure.
        if (!(error instanceof AgentSpecError)) throw error;
        causes.set(`${agent} / ${skill}`, error.message);
      }
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
  const refused = [...causes.keys()].sort();
  assert.deepEqual(
    refused,
    [...REFUSED_REAL_PAIRS].sort(),
    `the pairs buildArms refuses changed. If an agent prompt in agents/ now puts two declared skills on one line, give each skill a line of its own there; if the refusal is intended, edit REFUSED_REAL_PAIRS in tests/scripts/bench/arms.test.js. Causes:\n${[...causes].map(([pair, message]) => `  ${pair}: ${message}`).join('\n')}`,
  );
});

test('the real agent specs: no line of a without prompt is a fragment of the skill that was removed', () => {
  // A line that was changed (a sentence cut) must not start with the tail of a skill's own entry ("- Use when ...",
  // "- Loads automatically ...") or with a pronoun for it ("Its SKILL.md ..."), and must not hold a SKILL.md.
  const fragment =
    /^\s*(?:[-*+]\s+|\d+\.\s+)?(?:It|Its|This|These|They|Their|Those|Use when|Use after|Use before|Use for|Use to|Use as|Loads?|Operates|Derives)\b/;
  let changedLines = 0;
  for (const { agent, skill, spec } of realPairs()) {
    const original = new Set(spec.prompt.split('\n'));
    const report = stripSkillReferencesReport(spec.prompt, skill);
    for (const line of report.text.split('\n')) {
      if (original.has(line)) continue;
      changedLines += 1;
      assert.doesNotMatch(line, fragment, `${agent} / ${skill}: ${line}`);
      assert.doesNotMatch(line, /SKILL\.md/, `${agent} / ${skill}: ${line}`);
    }
  }
  assert.ok(changedLines > 0, 'the check saw no changed line');
});
