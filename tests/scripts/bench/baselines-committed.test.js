// SPDX-License-Identifier: Apache-2.0
// Tests of the baselines committed under bench/baselines/ (the real ones, not the fixture): `plan` can read every skill
// that has one, and each record of bench/exclusions.json names a committed task. They read the committed files and the
// live agents/ and skills/, and change nothing. The manifest and secret scan of the baselines is in
// baselines-manifest.test.js, which reads no agent or skill; the test here adds the per-skill format and SKILL.md
// checks of verifyBaselines, which do.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createLayout } = require('../../../scripts/bench/lib/layout');
const { buildPlan } = require('../../../scripts/bench/lib/plan');
const {
  verifyBaselines,
} = require('../../../scripts/bench/lib/baseline-manifest');
const { buildArms, removeArms } = require('../../../scripts/bench/lib/arms');
const {
  resolveAgent,
  AgentSpecError,
} = require('../../../scripts/bench/lib/skills');
const {
  loadExclusions,
  knownTaskIds,
  unmatchedExclusions,
} = require('../../../scripts/bench/lib/baseline');
const helpers = require('./helpers');

const layout = createLayout();
const skills = fs
  .readdirSync(layout.baselinesDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

/**
 * A batch holds eight tasks as written. A trim of easy tasks removes some, down to the task file format's minimum
 * of five, so a committed batch holds five to eight.
 */
const MAX_TASKS_PER_BATCH = 8;
/** The fewest tasks a task file may hold (formats.js, minScenarios). */
const MIN_TASKS_PER_BATCH = 5;
const BATCHES_PER_SKILL = 2;

// Skills whose chosen agent the arm builder refuses. None today; add a skill here when `plan` shows `invalid agent spec`
// for it.
const SKILLS_WITH_REFUSED_AGENT = [];

// Skills whose rules.json was written from an older SKILL.md, so `plan` shows them as `rules stale`. A SKILL.md edit
// that leaves another skill stale fails here: freeze that skill again from the rules writer, or add it to this list.
const SKILLS_WITH_STALE_RULES = [
  'frontend-review',
  'iam-policy-design',
  'non-functional-requirements',
];

test('every committed baseline passes the per-skill format check against the live skills/', () => {
  const { problems, skillCount } = verifyBaselines(layout);
  assert.deepEqual(problems, []);
  assert.equal(skillCount, skills.length);
});

test('plan reads every committed skill: ready, or rules stale when SKILL.md changed after the rules were frozen', () => {
  const plan = buildPlan({
    layout,
    config: helpers.exampleConfig(),
    skills,
  });
  const refused = plan.skills
    .filter((entry) => entry.status === 'invalid agent spec')
    .map((entry) => entry.skill);
  assert.deepEqual(
    refused,
    SKILLS_WITH_REFUSED_AGENT,
    'the skills whose agent the arm builder refuses changed; edit SKILLS_WITH_REFUSED_AGENT, or give each skill its own line in the agent prompt in agents/',
  );
  for (const entry of plan.skills.filter(
    (row) => !refused.includes(row.skill),
  )) {
    assert.deepEqual(entry.problems, [], entry.skill);
    assert.ok(
      ['ready', 'rules stale'].includes(entry.status),
      `${entry.skill}: ${entry.status}`,
    );
  }
  assert.deepEqual(
    plan.skills
      .filter((entry) => entry.status === 'rules stale')
      .map((entry) => entry.skill)
      .sort(),
    SKILLS_WITH_STALE_RULES,
    'the skills with stale rules changed; freeze the skill again from the rules writer, or edit SKILLS_WITH_STALE_RULES',
  );
});

// The reading A exclusions of bench/exclusions.json. A record added or removed changes this list on purpose.
const EXCLUDED_IDS = [];

test('every record of bench/exclusions.json names a task of a committed baseline, and the plan leaves out exactly those tasks', () => {
  const exclusions = loadExclusions(layout);
  const known = knownTaskIds(layout);
  const recorded = [];
  for (const [batch, entry] of Object.entries(exclusions.batches)) {
    assert.deepEqual(unmatchedExclusions(exclusions, batch, known), [], batch);
    recorded.push(...entry.scenarios.map((record) => record.id));
  }
  assert.deepEqual([...recorded].sort(), EXCLUDED_IDS);
  const plan = buildPlan({ layout, config: helpers.exampleConfig(), skills });
  const left = plan.skills.flatMap((entry) =>
    entry.batches.flatMap((batch) => batch.excluded),
  );
  assert.deepEqual(left.sort(), EXCLUDED_IDS);
});

test('every committed skill has two batches of five to eight tasks, and reading A lacks only the excluded ones', () => {
  const plan = buildPlan({
    layout,
    config: helpers.exampleConfig(),
    skills,
  });
  for (const entry of plan.skills) {
    // A skill whose agent is refused is not planned, so it has no batches here.
    if (SKILLS_WITH_REFUSED_AGENT.includes(entry.skill)) continue;
    assert.equal(entry.batches.length, BATCHES_PER_SKILL, entry.skill);
    for (const batch of entry.batches) {
      assert.ok(
        batch.tasks >= MIN_TASKS_PER_BATCH &&
          batch.tasks <= MAX_TASKS_PER_BATCH,
        `${entry.skill} ${batch.batch} has ${batch.tasks} tasks`,
      );
      assert.equal(
        batch.tasks_a,
        batch.tasks - batch.excluded.length,
        `${entry.skill} ${batch.batch}`,
      );
    }
  }
});

test('plan says invalid agent spec for a committed skill exactly when buildArms refuses the agent that plan chose', () => {
  const plan = buildPlan({ layout, config: helpers.exampleConfig(), skills });
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-arms-'));
  try {
    for (const row of plan.skills) {
      const { agent } = resolveAgent(row.skill, {
        agentsDir: layout.agentsDir,
      });
      let refusal = null;
      try {
        removeArms(
          buildArms(row.skill, {
            skillsDir: layout.skillsDir,
            agentsDir: layout.agentsDir,
            agent,
            tmpRoot,
          }),
        );
      } catch (error) {
        // Only the arm builder's refusal of a spec is a result here; any other error is a real failure.
        if (!(error instanceof AgentSpecError)) throw error;
        refusal = error.message;
      }
      assert.equal(
        row.status === 'invalid agent spec',
        refusal !== null,
        `${row.skill} on ${agent}: plan says ${row.status}, buildArms ${refusal ?? 'builds the arms'}`,
      );
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
