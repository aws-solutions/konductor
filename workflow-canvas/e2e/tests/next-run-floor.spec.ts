// SPDX-License-Identifier: Apache-2.0
import { expect, test } from '../support/fixtures';
import {
  answerRunWith,
  blocked,
  consoleLine,
  passed,
  runFinished,
  runPassed,
  runRow,
  running,
  type RunEventBody,
} from '../support/run-routes';
import type { WorkflowCanvasPage } from '../support/workflow-canvas-page';

const FIRST_STAGE: readonly RunEventBody[] = [
  running(1, 'draft'),
  consoleLine(2, 'draft', 1, 'Reading the goal'),
];

const WHOLE_RUN: readonly RunEventBody[] = [
  ...FIRST_STAGE,
  passed(3, 'draft'),
  running(4, 'review'),
  consoleLine(5, 'review', 1, 'Reading PLAN.md'),
  passed(6, 'review'),
  runPassed(7),
];

// Answers the events of the run again, so the next long poll brings the rest
// of them: a route registered later wins over the one of `answerRunWith`.
async function thenAnswerWith(
  canvas: WorkflowCanvasPage,
  events: readonly RunEventBody[],
  finished = true,
): Promise<void> {
  await canvas.page.route('**/api/runs/*/events*', (route) =>
    route.fulfill({
      json: { events, next: events.at(-1)?.seq ?? 0, finished },
    }),
  );
}

// Starts a run whose first stage is at work and does not end.
async function startFirstStage(canvas: WorkflowCanvasPage): Promise<void> {
  await answerRunWith(canvas.page, FIRST_STAGE, [runRow('running')], {
    finished: false,
  });
  await canvas.selectTab('Run');
  await canvas.runButton.click();
}

test('draws the workflow in Run mode, with nothing on it to edit', async ({
  canvas,
}) => {
  await canvas.selectTab('Run');

  await canvas.expectWorkflowDrawn();
  await expect(canvas.page.getByText('No run yet.')).toBeVisible();
  await expect(canvas.node('node-intent')).toContainText('params 1');
  await expect(
    canvas.page.getByRole('button', { name: /edit declared parameters/ }),
  ).toHaveCount(0);
  await expect(
    canvas.page.getByRole('button', { name: /edit acceptance checks/ }),
  ).toHaveCount(0);
  await expect(
    canvas.page.getByRole('region', { name: 'Components' }),
  ).toHaveCount(0);
  await expect(canvas.stageCardLines('draft')).toHaveCount(0);
});

test('moves the state of each stage on its card as the run goes', async ({
  canvas,
}) => {
  await startFirstStage(canvas);

  await expect(canvas.stageCard('draft')).toContainText('Running');
  await expect(canvas.stageCardLines('draft')).toContainText(
    'Reading the goal',
  );
  await expect(canvas.stageCard('review')).toContainText('Queued');

  await thenAnswerWith(canvas, WHOLE_RUN);

  await expect(canvas.stageCard('draft')).toContainText('Passed');
  await expect(canvas.stageCard('review')).toContainText('Passed');
  await expect(canvas.stageCardLines('review')).toContainText(
    'Reading PLAN.md',
  );
  await expect(canvas.runStatus).toContainText('Run passed.');
});

test('keeps the run-order edges drawn through the whole run', async ({
  canvas,
}) => {
  await canvas.selectTab('Run');
  await expect(canvas.edges).toHaveCount(2);

  await startFirstStage(canvas);
  await expect(canvas.stageCard('draft')).toContainText('Running');
  await expect(canvas.edges).toHaveCount(2);

  await thenAnswerWith(canvas, WHOLE_RUN);
  await expect(canvas.runStatus).toContainText('Run passed.');

  await expect(canvas.edges).toHaveCount(2);
});

test('opens the detail and the console of a stage picked in the drawing', async ({
  canvas,
}) => {
  await answerRunWith(canvas.page, WHOLE_RUN);
  await canvas.selectTab('Run');

  await canvas.runButton.click();
  await expect(canvas.runStatus).toContainText('Run passed.');

  await canvas.stageCard('review').click();

  await expect(
    canvas.nodeNamed(
      'Stage review, agent k-quality-assurance, harness kiro-cli, passed, selected',
    ),
  ).toBeVisible();
  await expect(canvas.stageDetail('review')).toContainText('State: Passed');
  await expect(canvas.stageConsole('review')).toContainText('Reading PLAN.md');

  await canvas.stageCard('draft').click();

  await expect(canvas.stageConsole('draft')).toContainText('Reading the goal');
});

test('shows the stage that stopped the run as blocked, with its reason', async ({
  canvas,
}) => {
  await answerRunWith(canvas.page, [
    blocked(1, 'draft', 'OUTPUT_MISSING'),
    runFinished(2, 'halted'),
  ]);
  await canvas.selectTab('Run');

  await canvas.runButton.click();

  await expect(canvas.stageCard('draft')).toContainText('Blocked');
  await expect(canvas.stageCard('review')).toContainText('Not run');
  await expect(canvas.stageDetail('draft')).toContainText(
    'A file that the stage must leave behind does not exist.',
  );
});

test('draws the run again after a reload, from the events alone', async ({
  canvas,
}) => {
  await startFirstStage(canvas);
  await expect(canvas.stageCard('draft')).toContainText('Running');

  await canvas.page.reload();
  await canvas.title.waitFor();
  await canvas.selectTab('Run');

  await expect(canvas.stageCard('draft')).toContainText('Running');
  await expect(canvas.stageCardLines('draft')).toContainText(
    'Reading the goal',
  );
});

test('holds the bar of the stage at work still when motion is reduced', async ({
  canvas,
}) => {
  await startFirstStage(canvas);
  const bar = canvas.stageCard('draft').locator('.wf-run-bar-fill');
  await expect(bar).toBeVisible();

  await expect(bar).toHaveCSS('animation-name', 'none');
});

test.describe('without a motion preference', () => {
  test.use({ reducedMotion: 'no-preference' });

  test('sweeps the bar of the stage at work', async ({ canvas }) => {
    await startFirstStage(canvas);
    const bar = canvas.stageCard('draft').locator('.wf-run-bar-fill');
    await expect(bar).toBeVisible();

    await expect(bar).toHaveCSS('animation-name', 'wf-run-sweep');
  });
});
