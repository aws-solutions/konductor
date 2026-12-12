// SPDX-License-Identifier: Apache-2.0
import { expect, test, type Page } from '@playwright/test';
import { expectNoAccessibilityViolations } from '../support/accessibility';
import { WorkflowCanvasPage } from '../support/workflow-canvas-page';
import {
  serverSession,
  sessionWithout,
  sessionWithProject,
} from '../support/session';

const START = { level: 1, name: 'How do you want to start?' } as const;

// The `canvas` fixture leaves the start screen at once, so these open the
// page themselves.
async function openFresh(page: Page): Promise<WorkflowCanvasPage> {
  const canvas = new WorkflowCanvasPage(page);
  await canvas.openStartScreen();
  return canvas;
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

test.describe('your recipes on the start screen', () => {
  test('shows the project folder and lists the other recipes with where each lives', async ({
    page,
  }) => {
    await new WorkflowCanvasPage(page).openStartScreen(sessionWithProject());

    await expect(page.locator('.wf-project')).toHaveText(
      `Project: ${serverSession().project_root}`,
    );
    const yours = page.getByRole('list', { name: 'Your recipes' });
    await expect(
      yours.getByRole('button', { name: 'Open weekly-notes, all projects' }),
    ).toBeVisible();
    await expect(
      yours.getByText('~/.konductor/workflows/weekly-notes.yml'),
    ).toBeVisible();
    await expect(
      yours.getByRole('button', { name: /^Open hello,/ }),
    ).toHaveCount(0);
    await expectNoAccessibilityViolations(page);
  });

  test('shows the command for each recipe on a server that cannot open one', async ({
    page,
  }) => {
    await new WorkflowCanvasPage(page).openStartScreen(
      sessionWithout(['openWorkflow']),
    );

    await expect(
      page.getByText('konductor flow view weekly-notes'),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: /^Open weekly-notes/ }),
    ).toHaveCount(0);
  });

  test('keeps the card as it was on a server that cannot list them', async ({
    page,
  }) => {
    await new WorkflowCanvasPage(page).openStartScreen(
      sessionWithout(['listWorkflows', 'openWorkflow']),
    );

    await expect(
      page.getByText('Keep working on hello, the recipe this page opened on.'),
    ).toBeVisible();
    await expect(page.getByRole('list', { name: 'Your recipes' })).toHaveCount(
      0,
    );
    await expect(page.locator('.wf-project')).toHaveCount(0);
  });
});

test('opens Blank on its name field, with no error until it is typed in', async ({
  page,
}) => {
  await openFresh(page);
  await page.getByRole('button', { name: 'Start blank' }).click();
  const dialog = page.getByRole('dialog', { name: 'Blank recipe' });
  const name = dialog.getByLabel('Recipe name');

  await expect(name).toBeFocused();
  await expect(page.getByText('Enter a recipe name.')).toHaveCount(0);
  await name.fill('Test-Run');
  await expect(dialog.getByText('Use lowercase: test-run')).toBeVisible();
  await name.fill('');
  await expect(dialog.getByText('Enter a recipe name.')).toBeVisible();
});
