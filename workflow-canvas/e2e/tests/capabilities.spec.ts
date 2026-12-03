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
const NO_LIVE_PROGRESS =
  'This version of Konductor does not report live progress. Open Runs to see how the run ended.';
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

test('says live progress is not available and follows nothing', async ({
  page,
}) => {
  const canvas = await openWithout(page, ['getRunEvents']);
  await canvas.selectTab('Run');

  await expect(page.getByTestId('no-live-progress-note')).toHaveText(
    NO_LIVE_PROGRESS,
  );

  await canvas.startRun('Add a greeting');
  // Nothing was followed, so there is no banner saying the run is no longer
  // followed and no Follow again button that cannot work. The run started,
  // and the Runs place is where it is read.
  await expect(page.getByTestId('run-follow-error')).toBeHidden();
  await expect(page.getByText('There is no such path.')).toBeHidden();
  // Run is off for the life of the page; its reason, which says where the
  // outcome is, is asserted in src/run-view/use-run-controller.test.ts.
  await expect(canvas.runButton).toHaveAttribute('aria-disabled', 'true');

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
