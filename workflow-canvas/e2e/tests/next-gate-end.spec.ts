// SPDX-License-Identifier: Apache-2.0
import type { Page } from '@playwright/test';
import { expect, openWith, test } from '../support/fixtures';
import {
  answerEachPass,
  FIRST_PASS,
  pass,
  serveLoop,
} from '../support/loop-routes';
import {
  answerRunWith,
  blocked,
  passed,
  runBody,
  runFinished,
  running,
  type RunEventBody,
  type RunStageBody,
} from '../support/run-routes';

// The loop of the sample, with its `review` stage served as a Human review.
async function endAt(
  page: Page,
  events: readonly RunEventBody[],
  review: RunStageBody,
  loops = false,
) {
  await serveLoop(page, false, true, loops);
  const canvas = await openWith(page, ['stageOutputIteration']);
  await answerRunWith(page, events);
  await answerEachPass(page);
  await page.route('**/api/runs/*', (route) =>
    route.fulfill({
      json: runBody(
        {
          draft: { status: 'passed', kind: 'agent' },
          review: { kind: 'human_review', ...review },
          'wrap-up': { status: 'pending', kind: 'agent' },
        },
        'halted',
      ),
    }),
  );
  await canvas.selectTab('Run');
  await canvas.startRun();
  await expect(canvas.runStatus).toContainText('Run halted');
  await canvas.stageCard('review').click();
  return canvas;
}

const FIRST_REVIEW = [
  running(1, 'draft'),
  passed(2, 'draft'),
  running(3, 'review'),
];

test('says why a rejected review stopped the run', async ({ page }) => {
  await endAt(
    page,
    [
      ...FIRST_REVIEW,
      blocked(4, 'review', 'REJECTED', 'Rejected by a person.'),
      runFinished(5, 'halted'),
    ],
    { status: 'blocked', reason: 'REJECTED' },
  );
  await expect(
    page.getByTestId('run-stage-panel').locator('.wf-stage-detail-reason'),
  ).toHaveText('A person rejected this stage.');
});

test('says in the pass list that an earlier pass of a review was rejected', async ({
  page,
}) => {
  const rejected = (seq: number, iteration: number) =>
    pass(
      blocked(seq, 'review', 'REJECTED', 'Rejected by a person.'),
      iteration,
    );
  await endAt(
    page,
    [
      ...FIRST_PASS.slice(0, 3),
      rejected(4, 1),
      { ...FIRST_PASS[4]!, reason: 'REJECTED' },
      ...FIRST_PASS.slice(5, 8),
      pass(
        blocked(
          9,
          'review',
          'LOOP_EXHAUSTED',
          'Last pass ended with REJECTED.',
        ),
        2,
      ),
      runFinished(10, 'halted'),
    ],
    { status: 'blocked', reason: 'LOOP_EXHAUSTED' },
    true,
  );
  const panel = page.getByTestId('run-stage-panel');
  await expect(panel.getByRole('list', { name: 'Earlier passes' })).toHaveText(
    'Pass 1: rejected by a person',
  );
  await expect(panel).toContainText('Last pass ended with REJECTED.');
});

test('says why a gate that needed a person stopped the run', async ({
  page,
}) => {
  await endAt(
    page,
    [
      ...FIRST_REVIEW,
      blocked(4, 'review', 'NEEDS_PERSON'),
      runFinished(5, 'halted'),
    ],
    { status: 'blocked', reason: 'NEEDS_PERSON' },
  );
  await expect(
    page.getByTestId('run-stage-panel').locator('.wf-stage-detail-reason'),
  ).toHaveText(
    'This gate needed a person, and none could be asked: the run had no terminal to ask at, the input ended, or the test script had no usable answer for it.',
  );
});

test('shows the detail of a failed gate', async ({ page }) => {
  await endAt(
    page,
    [
      ...FIRST_REVIEW,
      blocked(4, 'review', 'SESSION_FAILED', 'The owner of the run is gone.'),
      runFinished(5, 'halted'),
    ],
    {
      status: 'blocked',
      reason: 'SESSION_FAILED',
      detail: 'The owner of the run is gone.',
    },
  );
  await expect(
    page.getByTestId('run-stage-panel').locator('.wf-stage-detail-reason'),
  ).toHaveText('The owner of the run is gone.');
  await expect(page.getByTestId('run-live-status')).toContainText(
    'The owner of the run is gone.',
  );
});

test('says one plain sentence for a failed gate that has no detail', async ({
  page,
}) => {
  await endAt(
    page,
    [
      ...FIRST_REVIEW,
      blocked(4, 'review', 'SESSION_FAILED'),
      runFinished(5, 'halted'),
    ],
    { status: 'blocked', reason: 'SESSION_FAILED' },
  );
  const reason = page
    .getByTestId('run-stage-panel')
    .locator('.wf-stage-detail-reason');
  await expect(reason).toHaveText(
    'The run ended before this gate got an answer.',
  );
  await expect(reason).not.toContainText('agent was not found');
  await expect(page.getByTestId('run-live-status')).toContainText(
    'The run ended before this gate got an answer.',
  );
  await expect(page.getByTestId('run-live-status')).not.toContainText(
    'agent was not found',
  );
});

test('draws a gate in the run with the person mark and no agent or harness', async ({
  page,
}) => {
  const canvas = await endAt(
    page,
    [
      ...FIRST_REVIEW,
      blocked(4, 'review', 'NEEDS_PERSON'),
      runFinished(5, 'halted'),
    ],
    { status: 'blocked', reason: 'NEEDS_PERSON' },
  );
  const gate = canvas.stageCard('review');
  await expect(gate.locator('.wf-person-badge')).toHaveCount(1);
  await expect(gate).toContainText('Human review · waits for a person');
  await expect(gate).not.toContainText('kiro-cli');
  await expect(gate).not.toContainText('k-quality-assurance');
  const agent = canvas.stageCard('draft');
  await expect(agent.locator('.wf-person-badge')).toHaveCount(0);
  await expect(agent).toContainText('kiro-cli');
});
