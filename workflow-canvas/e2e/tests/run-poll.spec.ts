// SPDX-License-Identifier: Apache-2.0
/**
 * How the Run view follows a run on a server that does not serve the event
 * stream. The session a test answers with leaves `getRunEvents` out, and the
 * run is read through `GET /api/runs/{id}` instead, which reports the state
 * of every stage and the end of the run but no console line.
 */
import { expectNoAccessibilityViolations } from '../support/accessibility';
import { expect, openWithout, test } from '../support/fixtures';
import { answerRunStates, runBody, runRow } from '../support/run-routes';

const RUN_ID = '20261024-0412-a7b3c';

const NO_EVENTS = ['getRunEvents'];

const NO_OUTPUT =
  'This version of Konductor does not report the output of a stage.';

const QUEUED = runBody({
  draft: { status: 'pending' },
  review: { status: 'pending' },
});

const DRAFTING = runBody({
  draft: { status: 'running' },
  review: { status: 'pending' },
});

const REVIEWING = runBody({
  draft: { status: 'passed' },
  review: { status: 'running' },
});

const PASSED = runBody(
  { draft: { status: 'passed' }, review: { status: 'passed' } },
  'passed',
);

const HALTED = runBody(
  {
    draft: { status: 'passed' },
    review: { status: 'blocked', reason: 'RESULT_MISSING' },
  },
  'halted',
);

test('follows a run to Passed by reading the run', async ({ page }) => {
  const script = await answerRunStates(page, [
    QUEUED,
    DRAFTING,
    REVIEWING,
    PASSED,
  ]);
  const canvas = await openWithout(page, NO_EVENTS);
  await canvas.selectTab('Run');

  await expect(page.getByTestId('no-live-progress-note')).toContainText(
    NO_OUTPUT,
  );

  await canvas.startRun('Add a greeting');

  await expect(canvas.stageCard('draft')).toContainText('Queued');
  await script.next();

  await expect(canvas.stageCard('draft')).toContainText('Running');
  await expect(canvas.stageCard('review')).toContainText('Queued');
  await script.next();

  await expect(canvas.stageCard('draft')).toContainText('Passed');
  await expect(canvas.stageCard('review')).toContainText('Running');
  await script.next();

  await expect(canvas.stageCard('review')).toContainText('Passed');
  await expect(page.getByTestId('run-progress')).toContainText('Run passed.');
  // The run ended, so the header offers Run again rather than a Stop run
  // that nothing could act on.
  await expect(canvas.runOpener).toBeVisible();
  await expect(canvas.stopRun).toBeHidden();
  await expect(page.getByTestId('run-follow-error')).toBeHidden();
  await expect(page.getByText('There is no such path.')).toBeHidden();
  await expectNoAccessibilityViolations(page);

  await canvas.switchTheme();
  await expectNoAccessibilityViolations(page);
});

test('follows a run to Blocked and says which stage stopped it', async ({
  page,
}) => {
  const script = await answerRunStates(page, [DRAFTING, HALTED]);
  const canvas = await openWithout(page, NO_EVENTS);
  await canvas.selectTab('Run');

  await canvas.startRun('Add a greeting');

  await expect(canvas.stageCard('draft')).toContainText('Running');
  await script.next();

  await expect(canvas.stageCard('review')).toContainText('Blocked');
  await expect(page.getByTestId('run-progress')).toContainText('review');
  await expect(canvas.runOpener).toBeVisible();
  await expect(canvas.stopRun).toBeHidden();
});

test('says in the Agent view that no output is reported, in Run and in Runs', async ({
  page,
}) => {
  await answerRunStates(page, [DRAFTING]);
  const canvas = await openWithout(page, NO_EVENTS);
  await canvas.selectTab('Run');

  await canvas.startRun('Add a greeting');

  const box = page.getByTestId('run-harness-output');
  await expect(box.getByText(NO_OUTPUT)).toHaveCount(1);
  await expect(box).not.toContainText('Live only, not saved.');
  await expect(canvas.stageCard('draft')).toContainText('No output reported');
  await expect(
    page.getByText('Started, and has printed nothing yet.'),
  ).toHaveCount(0);
  await page.getByRole('tab', { name: 'Stages' }).click();
  await expect(page.getByTestId('stages-list')).toContainText('At work.');
  await page.getByRole('tab', { name: 'Agent' }).click();

  await canvas.selectTab('Runs');
  await page.getByRole('button', { name: `Open run ${RUN_ID}` }).click();

  await expect(box.getByText(NO_OUTPUT)).toHaveCount(1);
  await expect(box).not.toContainText('Live only, not saved.');
});

test('shows the stage states of a past run opened from Runs', async ({
  page,
}) => {
  await answerRunStates(page, [PASSED], [runRow('passed')]);
  const canvas = await openWithout(page, NO_EVENTS);
  await canvas.selectTab('Runs');

  await page.getByRole('button', { name: `Open run ${RUN_ID}` }).click();

  await expect(canvas.stageCard('draft')).toContainText('Passed');
  await expect(canvas.stageCard('review')).toContainText('Passed');
  await expect(canvas.stageCard('draft')).not.toContainText('Not reported');
  await expect(page.getByText('There is no such path.')).toBeHidden();
});
