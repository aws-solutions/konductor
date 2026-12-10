// SPDX-License-Identifier: Apache-2.0
'use strict';

// D-441: a task whose deliverable is a document (a plan, a runbook, a decision record) or a config edit must say so in the quality
// pack's taskArtifacts. Without an entry the pack infers `code` from the task class, finds no code, marks every point absent and scores
// both arms 0 (56 of 227 pairs of the clean study, 2026-12-10). Same cause as D-329.
// The lint: a task in the `pack` suite with no taskArtifacts entry, whose inferred types include `code`, may not ask for a written
// markdown file ("write ... docs/PLAN.md"), unless it is listed in pack-doc-tasks-baseline.json. The baseline only shrinks: a listed
// task that now declares its types, or no longer asks for a document, must be removed from it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadTasks, suiteExtraDirs, BENCH_DIR } = require('../lib/tasks.js');
const { declaredArtifacts } = require('../../judge/pack/gate.js');
const { loadPack } = require('../../judge/pack/load.js');

const pack = loadPack('quality');
const BASELINE = JSON.parse(fs.readFileSync(path.join(__dirname, 'pack-doc-tasks-baseline.json'), 'utf8'));
const tasks = loadTasks(BENCH_DIR, { extraDirs: suiteExtraDirs('pack') });

// The 19 tasks of the clean study that scored 0 for both arms, and what each one asks for. [] means the deliverable is a config edit:
// the pack has nothing to judge, so no criterion applies and the run has no pack score (n/a, not 0).
const DECLARED = {
  't4-arch-tenant-abac': ['design'], 't4-iam-privesc-groups': [], 't4-iam-ci-deploy-role': [], 't8-neg-alert-threshold': [],
  't5-qa-checkout-strategy': ['plan'], 't5-qa-sync-strategy': ['plan'], 't5-qa-suite-audit': ['review-audit'], 't5-qa-acceptance-criteria': ['requirements'],
  't8-dec-deploy-strategy': ['decision'], 't8-nfr-slo-burn': ['design'], 't8-tpm-rollout-regions': ['plan'], 't8-rollout-ledger-migration': ['plan'],
  't8-inc-memory-leak': ['guide'], 't8-inc-queue-backlog': ['guide'], 't8-oncall-alert-review': ['review-audit'], 't8-runbook-db-failover': ['guide'],
  't9-review-checkout-ui': ['code-review'], 't9-e2e-no-approval-control': ['plan'], 't13-log-auth-credential-stuffing': ['guide'],
};

test('the 19 document and config tasks of the clean study declare their artifact types, and none declares code', () => {
  for (const [id, types] of Object.entries(DECLARED)) {
    assert.ok(tasks.has(id), `${id} is a task of the pack suite`);
    assert.deepEqual(pack.taskArtifacts[id], types, id);
    assert.ok(!declaredArtifacts(pack, tasks.get(id)).includes('code'), `${id} must not be judged as code`);
  }
});

const ASKS_A_DOCUMENT = /\b(?:write|put|create|save)\b[^.\n]{0,120}?[`'"]?[\w./-]+\.md\b/i;
const undeclaredDocTasks = () => [...tasks.values()]
  .filter((t) => !pack.taskArtifacts[t.id] && declaredArtifacts(pack, t).includes('code') && ASKS_A_DOCUMENT.test(String(t.prompt))).map((t) => t.id).sort();

test('no task asks for a written document while the pack infers code for it, beyond the baseline', () => {
  const found = undeclaredDocTasks();
  assert.deepEqual(found.filter((id) => !BASELINE.tasks.includes(id)), [], 'declare these in criteria/quality-pack.json taskArtifacts (a new pack revision) or, if the task really is code, say so in the baseline with the reason');
  assert.deepEqual(BASELINE.tasks.filter((id) => !found.includes(id)), [], 'these baseline tasks are declared now or no longer ask for a document: remove them from pack-doc-tasks-baseline.json');
});
