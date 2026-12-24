// SPDX-License-Identifier: Apache-2.0
import { expect, openWith, test } from '../support/fixtures';
import {
  answerRunWith,
  passed,
  runRow,
  running,
  waiting,
} from '../support/run-routes';
import { STOP_REQUESTED } from '../../src/run-view/run-stop';

// A run that waits for a person reads as a run that goes on, and the runs list says that it waits.
const EVENTS = [running(1, 'draft'), passed(2, 'draft'), waiting(3, 'review')];

test('reads a stage that waits for a person as running, and offers Stop run', async ({
  page,
}) => {
  await answerRunWith(page, EVENTS, [runRow('waiting')], { finished: false });
  const asked: unknown[] = [];
  await page.route('**/api/runs/*/stop', (route) => {
    asked.push(route.request().postDataJSON());
    return route.fulfill({ status: 202, json: { run: { status: 'waiting' } } });
  });
  const canvas = await openWith(page, ['stopRun']);
  await canvas.selectTab('Run');
  await canvas.startRun();

  await expect(page.getByTestId('run-progress')).toContainText(
    'Running review.',
  );
  await expect(canvas.stopRun).toBeEnabled();
  await canvas.stopRun.click();

  await expect(page.getByTestId('run-going-note')).toHaveText(STOP_REQUESTED);
  expect(asked).toEqual([{}]);
});

test('lists a run that waits for a person as waiting, and offers no Resume', async ({
  page,
}) => {
  await answerRunWith(page, EVENTS, [runRow('waiting')], { finished: false });
  const canvas = await openWith(page, ['stopRun', 'resumeRun']);
  await canvas.selectTab('Run');
  await canvas.startRun();
  await canvas.selectTab('Runs');

  const row = page.getByTestId('runs-row').first();
  await expect(row).toContainText('Waiting for a person');
  await expect(row.getByTestId('runs-row-duration')).toHaveCount(0);

  await page.getByRole('button', { name: /^Open run / }).click();

  await expect(page.getByTestId('runs-opened-state')).toHaveText(
    'Waiting for a person',
  );
  await expect(page.getByRole('button', { name: 'Resume' })).toHaveCount(0);
});
