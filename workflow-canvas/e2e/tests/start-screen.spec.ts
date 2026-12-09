// SPDX-License-Identifier: Apache-2.0
import { expect, test, type Page } from '@playwright/test';
import { STUB_LAUNCH_CODE } from '../../playwright.shared';
import { expectNoAccessibilityViolations } from '../support/accessibility';
import { sharedSession } from '../support/session';
import { WorkflowCanvasPage } from '../support/workflow-canvas-page';

const START = { level: 1, name: 'How do you want to start?' } as const;

// The `canvas` fixture leaves the start screen at once, so these open the
// page themselves.
async function openFresh(page: Page): Promise<WorkflowCanvasPage> {
  await page.route('**/api/session', (route) =>
    route.fulfill({ json: sharedSession() }),
  );
  await page.goto(`/#${STUB_LAUNCH_CODE}`);
  await expect(page.getByRole('heading', START)).toBeVisible();
  return new WorkflowCanvasPage(page);
}

test('opens on the start screen, and keeping the recipe draws it', async ({
  page,
}) => {
  const canvas = await openFresh(page);
  for (const title of [
    'Blank',
    'Copy from Library',
    'Start from Library',
    'Open yours',
  ]) {
    await expect(page.getByRole('heading', { name: title })).toBeVisible();
  }
  await expect(page.getByRole('tab', { name: 'Design' })).toHaveCount(0);

  await page.getByRole('button', { name: 'Keep editing hello' }).click();
  await canvas.expectWorkflowDrawn();
});

test('goes back to the recipe on a reload, not to the start screen', async ({
  page,
}) => {
  const canvas = await openFresh(page);
  await canvas.keepOpenedRecipe();
  await canvas.expectWorkflowDrawn();

  await page.reload();

  await canvas.expectWorkflowDrawn();
  await expect(page.getByRole('heading', START)).toHaveCount(0);
});

test('hands both Library choices over to the Library', async ({ page }) => {
  await openFresh(page);
  for (const choice of ['Copy from Library', 'Start from Library']) {
    await page.getByRole('button', { name: choice }).click();
    await expect(
      page.getByRole('heading', { name: 'Recipe Library' }),
    ).toBeVisible();
    await page
      .getByRole('navigation', { name: 'Places' })
      .getByRole('button', { name: 'Canvas' })
      .click();
    await expect(page.getByRole('heading', START)).toBeVisible();
  }
});

test('asks only for a name to start blank', async ({ page }) => {
  await openFresh(page);
  await page.getByRole('button', { name: 'Start blank' }).click();
  const dialog = page.getByRole('dialog', { name: 'Blank recipe' });
  await expect(dialog.getByLabel('Recipe name')).toBeVisible();
  await expect(dialog.getByRole('textbox')).toHaveCount(1);
});

test('has no accessibility violations on the start screen in both themes', async ({
  page,
}) => {
  const canvas = await openFresh(page);
  await expectNoAccessibilityViolations(page);

  await canvas.switchTheme();
  await expectNoAccessibilityViolations(page);
});
