// SPDX-License-Identifier: Apache-2.0
/**
 * What the page shows for an operation the server does not serve. These run
 * against the stub and against a real server alike: the session a test
 * answers with lists fewer operations than the run's own, and a server that
 * already serves fewer loses nothing more.
 */
import { expectNoAccessibilityViolations } from '../support/accessibility';
import { expect, openWithout, test } from '../support/fixtures';

const LIBRARY_OPERATIONS = [
  'listLibrary',
  'getLibraryWorkflow',
  'copyLibraryWorkflow',
];

const LIBRARY_REASON =
  'This version of Konductor does not have the recipe library yet.';
const CREATE_REASON =
  'This version of Konductor cannot create a recipe from the page yet.';
const NO_LIVE_OUTPUT =
  'This version of Konductor does not report the output of a stage. The state of each stage is read again while the run goes on.';
const EVERY_UNAVAILABLE = [
  ...LIBRARY_OPERATIONS,
  'createWorkflow',
  'getRunEvents',
];

test('says the Library is not in this version instead of showing a 404', async ({
  page,
}) => {
  const canvas = await openWithout(page, LIBRARY_OPERATIONS);
  await canvas.selectTab('Library');

  await expect(page.getByTestId('library-unavailable')).toHaveText(
    LIBRARY_REASON,
  );
  await expect(page.getByText('There is no such path.')).toBeHidden();
});

test('greys New recipe when the server cannot create one', async ({ page }) => {
  const canvas = await openWithout(page, ['createWorkflow']);
  await canvas.selectTab('Library');

  const button = page.getByRole('button', { name: 'New recipe' });
  await expect(button).toHaveAttribute('aria-disabled', 'true');
  await button.hover();
  await expect(page.getByRole('tooltip')).toContainText(CREATE_REASON);
});

test('says the output of a stage is not reported, and still follows the run', async ({
  page,
}) => {
  const canvas = await openWithout(page, ['getRunEvents']);
  await canvas.selectTab('Run');

  await expect(page.getByTestId('no-live-progress-note')).toHaveText(
    NO_LIVE_OUTPUT,
  );

  await canvas.startRun('Add a greeting');
  // The run is read through `GET /api/runs/{id}` to its end, on the stub and
  // on a real server alike, and the header offers Run again.
  await expect(page.getByTestId('run-progress')).toContainText('Run passed.', {
    timeout: 30_000,
  });
  await expect(canvas.runOpener).toBeVisible();
  await expect(page.getByTestId('run-follow-error')).toBeHidden();
  await expect(page.getByText('There is no such path.')).toBeHidden();

  await canvas.selectTab('Runs');
  await expect(page.getByTestId('runs-row').first()).toBeVisible();
});

test('has no accessibility violations in the unavailable states in both themes', async ({
  page,
}) => {
  const canvas = await openWithout(page, EVERY_UNAVAILABLE);

  // The Run view is a tab of the canvas and the Library is a place of the top
  // bar, which replaces those tabs, so the Run view is read before the
  // Library and the theme is switched between them.
  await canvas.selectTab('Run');
  await expect(page.getByTestId('no-live-progress-note')).toBeVisible();
  await expectNoAccessibilityViolations(page);

  await canvas.switchTheme();
  await expect(page.getByTestId('no-live-progress-note')).toBeVisible();
  await expectNoAccessibilityViolations(page);

  await canvas.selectTab('Library');
  await expect(page.getByTestId('library-unavailable')).toBeVisible();
  await expectNoAccessibilityViolations(page);

  await canvas.switchTheme();
  await expect(page.getByTestId('library-unavailable')).toBeVisible();
  await expectNoAccessibilityViolations(page);
});
