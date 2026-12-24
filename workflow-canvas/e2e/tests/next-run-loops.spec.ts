// SPDX-License-Identifier: Apache-2.0
import type { Page } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import { openWith } from '../support/fixtures';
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
  runFinished,
  runPassed,
  running,
  type RunEventBody,
} from '../support/run-routes';
import type { WorkflowCanvasPage } from '../support/workflow-canvas-page';

async function runLoop(
  page: Page,
  events: readonly RunEventBody[],
  operations: readonly string[] = ['stageOutputIteration'],
  continues = false,
): Promise<WorkflowCanvasPage> {
  await serveLoop(page, continues);
  const canvas = await openWith(page, operations);
  await answerRunWith(canvas.page, events);
  await answerEachPass(canvas.page);
  await canvas.selectTab('Run');
  await canvas.startRun();
  return canvas;
}

test('draws the back edge of the loop with its passes', async ({ page }) => {
  // The stub is shared by every spec file of a worker and keeps its runs. With
  // one listed, the Run tab draws that run's own copy, which has no loop, so
  // this test lists none and the tab draws the file.
  await page.route('**/api/runs', (route) =>
    route.fulfill({ json: { runs: [] } }),
  );
  await serveLoop(page);
  const canvas = await openWith(page, []);
  const edge = page.locator('.wf-back-edge');
  await expect(edge).toHaveCount(1);
  await expect(edge.getByText('up to 2 passes')).toBeVisible();
  await canvas.selectTab('Run');
  await expect(page.locator('.wf-back-edge')).toHaveCount(1);
});

test('shows the pass of a stage, its earlier pass, and reads each pass of its output', async ({
  page,
}) => {
  const canvas = await runLoop(page, [
    ...FIRST_PASS,
    pass(passed(9, 'review'), 2),
    running(10, 'wrap-up'),
    passed(11, 'wrap-up'),
    runPassed(12),
  ]);
  await expect(canvas.runStatus).toContainText('Run passed.');
  await canvas.stageCard('review').click();
  const panel = page.getByTestId('run-stage-panel');
  await expect(panel.getByText('pass 2 of 2')).toBeVisible();
  await expect(panel.getByRole('list', { name: 'Earlier passes' })).toHaveText(
    'Pass 1: blocked, CHECK_FAILED',
  );
  await expect(canvas.keptOutput('review')).toContainText(
    'Final message of pass newest.',
  );
  await panel.getByRole('button', { name: 'Pass' }).click();
  await page.getByRole('option', { name: 'Pass 1' }).click();
  await expect(canvas.keptOutput('review')).toContainText(
    'Final message of pass 1.',
  );
});

test('offers no pass choice on a server that does not list stageOutputIteration', async ({
  page,
}) => {
  const canvas = await runLoop(
    page,
    [...FIRST_PASS, pass(passed(9, 'review'), 2), runPassed(10)],
    [],
  );
  await expect(canvas.runStatus).toContainText('Run passed.');
  await canvas.stageCard('review').click();
  const panel = page.getByTestId('run-stage-panel');
  await expect(panel.getByText('pass 2 of 2')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Pass' })).toHaveCount(0);
});

test('shows two blocked stages after a loop exhausted with continue, and the sentence for it', async ({
  page,
}) => {
  const canvas = await runLoop(
    page,
    [
      ...FIRST_PASS,
      {
        ...pass(blocked(9, 'review', 'LOOP_EXHAUSTED'), 2),
        detail: 'Last pass ended with CHECK_FAILED.',
      },
      running(10, 'wrap-up'),
      blocked(11, 'wrap-up', 'RESULT_FAILURE'),
      runFinished(12, 'halted'),
    ],
    ['stageOutputIteration'],
    true,
  );
  await expect(canvas.runStatus).toContainText('halted', { ignoreCase: true });
  for (const name of ['review', 'wrap-up']) {
    await expect(canvas.stageCard(name)).toContainText('Blocked');
  }
  await canvas.stageCard('review').click();
  const panel = page.getByTestId('run-stage-panel');
  await expect(
    panel.getByText(
      'The stage failed on the last pass its loop allows, so the loop ran out of passes.',
    ),
  ).toBeVisible();
  await expect(
    panel.getByText('Last pass ended with CHECK_FAILED.'),
  ).toBeVisible();
});
