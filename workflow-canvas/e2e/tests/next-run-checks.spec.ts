// SPDX-License-Identifier: Apache-2.0
import type { Page } from '@playwright/test';
import { expectNoAccessibilityViolations } from '../support/accessibility';
import { expect, openDeclaringChecks, test } from '../support/fixtures';
import {
  answerRunWith,
  passed,
  runPassed,
  running,
} from '../support/run-routes';
import type { WorkflowCanvasPage } from '../support/workflow-canvas-page';

const RUN_EVENTS = [
  running(1, 'draft'),
  passed(2, 'draft'),
  running(3, 'review'),
  passed(4, 'review'),
  runPassed(5),
];

/**
 * Opens the Run view with the checks declared, answers the run's read with
 * the states given and runs the workflow, which is what makes the page read
 * them: a page with no run reads no run.
 */
async function ranWithChecks(
  page: Page,
  states: Readonly<Record<string, string>>,
): Promise<WorkflowCanvasPage> {
  const canvas = await openDeclaringChecks(page);
  await answerRunWith(canvas.page, RUN_EVENTS, undefined, { checks: states });
  await canvas.startRun();
  await expect(canvas.page.getByTestId('run-progress')).toContainText(
    'Run passed.',
  );
  // The states are behind the count on the floor bar, which opens the list.
  await canvas.checksCount.click();
  return canvas;
}

test('counts the checks on the floor bar and opens the list of them', async ({
  canvas,
}) => {
  await canvas.selectTab('Run');

  // The stub's workflow declares one check and no stage waits for it.
  await expect(canvas.checksCount).toHaveText('Checks 0/1');

  await canvas.checksCount.click();

  await expect(canvas.page.getByText('readme-exists')).toBeVisible();
  await expect(canvas.page.getByText('No stage waits for it.')).toBeVisible();
  await expect(canvas.page.getByTestId('check-state-readme-exists')).toHaveText(
    'Deferred',
  );
});

test('closes the list of checks on Escape', async ({ canvas }) => {
  await canvas.selectTab('Run');
  await canvas.checksCount.click();
  await expect(canvas.page.getByText('readme-exists')).toBeVisible();

  await canvas.page.keyboard.press('Escape');

  await expect(canvas.page.getByText('readme-exists')).toHaveCount(0);
});

test('reads the state from the server once a run has started', async ({
  canvas,
}) => {
  await canvas.selectTab('Run');
  const reads: string[] = [];
  canvas.page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (/^\/api\/runs\/[^/]+$/.test(path)) reads.push(path);
  });

  await canvas.startRun();

  // The stub runs the workflow for real here, and its answer is the state of
  // the one check it declares: no stage waits for it, so it stays deferred.
  await expect.poll(() => reads.length, { timeout: 10_000 }).toBeGreaterThan(0);
  await canvas.checksCount.click();
  await expect(canvas.page.getByTestId('check-state-readme-exists')).toHaveText(
    'Deferred',
  );
});

test('shows no read error after a run whose read reports no check', async ({
  canvas,
}) => {
  await answerRunWith(canvas.page, RUN_EVENTS);
  await canvas.selectTab('Run');

  await canvas.startRun();
  await expect(canvas.page.getByTestId('run-progress')).toContainText(
    'Run passed.',
  );

  await canvas.checksCount.click();
  await expect(canvas.page.getByTestId('check-state-readme-exists')).toHaveText(
    'Deferred',
  );
  await expect(
    canvas.page.getByText('There is no run with this id.'),
  ).toHaveCount(0);
});

test('shows a verified check beside a deferred one', async ({ page }) => {
  const canvas = await ranWithChecks(page, {
    'readme-exists': 'verified',
    'tests-pass': 'deferred',
  });

  await expect(canvas.page.getByTestId('check-state-readme-exists')).toHaveText(
    'Verified',
  );
  await expect(canvas.page.getByTestId('check-state-tests-pass')).toHaveText(
    'Deferred',
  );
  await expect(canvas.page.getByText('Stage draft')).toBeVisible();
});

test('marks the stage with the check it waits for, and no other', async ({
  page,
}) => {
  const canvas = await ranWithChecks(page, {
    'readme-exists': 'verified',
    'tests-pass': 'deferred',
  });

  await expect(canvas.page.getByTestId('stage-check-readme-exists')).toHaveText(
    'readme-exists: Verified',
  );
  await expect(canvas.page.getByTestId('stage-check-tests-pass')).toHaveCount(
    0,
  );
});

test('reads the run for its checks a bounded number of times, never polling', async ({
  page,
}) => {
  const canvas = await openDeclaringChecks(page);
  const reads: string[] = [];
  // How many of the reads have been asked for and not yet answered.
  let reading = 0;
  const isRead = (url: string): boolean =>
    /^\/api\/runs\/[^/]+$/.test(new URL(url).pathname);
  canvas.page.on('request', (request) => {
    if (!isRead(request.url())) return;
    reads.push(new URL(request.url()).pathname);
    reading += 1;
  });
  canvas.page.on('requestfinished', (request) => {
    if (isRead(request.url())) reading -= 1;
  });
  canvas.page.on('requestfailed', (request) => {
    if (isRead(request.url())) reading -= 1;
  });
  await answerRunWith(canvas.page, RUN_EVENTS, undefined, {
    checks: { 'readme-exists': 'verified' },
  });

  await canvas.startRun();
  await expect(canvas.page.getByTestId('run-progress')).toContainText(
    'Run passed.',
  );

  // The events of this run arrive in one page, so the run is read when it
  // starts and when that page changes it: one read per change and no more.
  // The two fall into one when the events are answered before the first read
  // is made. The read after the end starts in an effect, so it can land just
  // after `Run passed.` shows; the count is watched for three seconds rather
  // than taken at that moment. A page that polled once a second would pass
  // two reads well inside that window.
  await expect(
    expect.poll(() => reads.length, { timeout: 3000 }).toBeGreaterThan(2),
  ).rejects.toThrow();
  //
  // The text is on the page before the page asks for its read: the read is
  // made by an effect that runs after the render that shows it, so on a slow
  // machine a read can still be on its way when the count is taken, and it
  // would then be counted as a read that nothing asked for. Two frames and a
  // task go by first, which is when that effect has run, and then every read
  // that was made is answered, so the count is of reads that the change asked
  // for. The load state of the page does not help here: it is reached once,
  // when the page loads.
  await canvas.page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            setTimeout(resolve, 0);
          });
        });
      }),
  );
  await expect.poll(() => reading).toBe(0);
  expect(reads.length).toBeGreaterThanOrEqual(1);
  expect(reads.length).toBeLessThanOrEqual(2);
});

test('has no accessibility violations with the checks shown', async ({
  page,
}) => {
  const canvas = await ranWithChecks(page, {
    'readme-exists': 'verified',
    'tests-pass': 'deferred',
  });

  await expectNoAccessibilityViolations(canvas.page);
});

test('draws the checks in the dark mode', async ({ page }) => {
  const canvas = await ranWithChecks(page, { 'readme-exists': 'verified' });

  // The theme button is outside the list, so pressing it shuts the list, as
  // a click anywhere else does.
  await canvas.switchTheme();
  await expect(canvas.page.getByTestId('run-checks-panel')).toHaveCount(0);
  await canvas.checksCount.click();

  await expect(canvas.page.getByTestId('check-state-readme-exists')).toHaveText(
    'Verified',
  );
});
