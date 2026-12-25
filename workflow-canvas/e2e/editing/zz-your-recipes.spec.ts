// SPDX-License-Identifier: Apache-2.0
import { expect, test } from '@playwright/test';
import { WorkflowCanvasPage } from '../support/workflow-canvas-page';

// Opening a recipe moves the root of the server's one session, so this runs
// with the saving specs, last, as the other start screen choices do.

// The stub and the real server both list `hello` (this project, with `gates` beside it on a real server that
// reads the gate keys) and `weekly-notes` (all projects), so the Library test opens the one the page
// is not on.
const HELLO = { name: 'hello', scope: 'this project' };
const OTHER_THAN: Readonly<Record<string, typeof HELLO>> = {
  hello: { name: 'weekly-notes', scope: 'all projects' },
};

test('opens a recipe of the user folder on Design', async ({ page }) => {
  const canvas = new WorkflowCanvasPage(page);
  await canvas.openStartScreen();
  await page
    .getByRole('button', { name: 'Open weekly-notes, all projects' })
    .click();

  await expect(canvas.title.locator('.wf-title-file')).toHaveText(
    'weekly-notes',
  );
  await expect(page.getByRole('tab', { name: 'Design' })).toBeFocused();
  await expect(page.getByTestId('node-stage-draft')).toBeVisible();
});

test('opens one of your recipes from the Library after the start screen', async ({
  page,
}) => {
  const canvas = new WorkflowCanvasPage(page);
  await canvas.openStartScreen();
  const keep = page.getByRole('button', { name: /^Keep editing / });
  const root = (await keep.textContent())?.replace('Keep editing ', '');
  const other = OTHER_THAN[root ?? ''] ?? HELLO;
  await keep.click();
  await page.getByRole('button', { name: 'Library' }).click();
  await page
    .getByRole('button', { name: `Open ${other.name}, ${other.scope}` })
    .click();

  await expect(canvas.title.locator('.wf-title-file')).toHaveText(other.name);
  await expect(page.getByRole('tab', { name: 'Design' })).toBeFocused();
});
