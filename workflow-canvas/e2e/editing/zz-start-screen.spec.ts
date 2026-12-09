// SPDX-License-Identifier: Apache-2.0
import { expect, test } from '@playwright/test';
import { STUB_LAUNCH_CODE } from '../../playwright.shared';
import { sharedSession } from '../support/session';
import { WorkflowCanvasPage } from '../support/workflow-canvas-page';

const READY = 'Adversarial pull request review';

test.beforeEach(async ({ page }) => {
  await page.route('**/api/session', (route) =>
    route.fulfill({ json: sharedSession() }),
  );
  await page.goto(`/#${STUB_LAUNCH_CODE}`);
});

test('creates a blank recipe from its name and opens it on Design', async ({
  page,
}) => {
  const canvas = new WorkflowCanvasPage(page);
  await page.getByRole('button', { name: 'Start blank' }).click();
  const dialog = page.getByRole('dialog', { name: 'Blank recipe' });
  await dialog.getByLabel('Recipe name').fill('start-blank-e2e');
  await dialog.getByRole('button', { name: 'Create' }).click();

  await expect(canvas.title.locator('.wf-title-file')).toHaveText(
    'start-blank-e2e',
  );
  await expect(page.getByRole('tab', { name: 'Design' })).toBeFocused();
  await expect(page.getByTestId('node-stage-agent-1')).toBeVisible();
});

test('starts from a Library recipe on Run, with the command to trust it', async ({
  page,
}) => {
  const canvas = new WorkflowCanvasPage(page);
  await page.getByRole('button', { name: 'Start from Library' }).click();
  await page.getByRole('button', { name: `Start from ${READY}` }).click();
  const dialog = page.getByRole('dialog', { name: 'Start from this recipe' });
  await dialog.getByLabel('Recipe name').fill('start-library-e2e');
  await dialog.getByRole('button', { name: 'Create copy' }).click();

  await expect(canvas.title.locator('.wf-title-file')).toHaveText(
    'start-library-e2e',
  );
  await expect(page.getByRole('tab', { name: 'Run' })).toBeFocused();
  await expect(page.getByText('Trust it before the first run')).toBeVisible();
  await expect(
    page.getByText('konductor flow trust start-library-e2e'),
  ).toBeVisible();
});
