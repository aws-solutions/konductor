// SPDX-License-Identifier: Apache-2.0
import type { Page } from '@playwright/test';
import { expectNoAccessibilityViolations } from '../support/accessibility';
import { expect, test } from '../support/fixtures';

const READY = 'Adversarial pull request review';

async function openPreview(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Library' }).click();
  await expect(page.getByText(READY)).toBeVisible();
  await page.getByRole('button', { name: `Open ${READY}` }).click();
  await expect(page.getByTestId('read-only-note')).toBeVisible();
}

test('keeps the tray on a read-only preview, greyed, with the way on', async ({
  canvas,
}) => {
  await openPreview(canvas.page);

  const tray = canvas.page.getByTestId('components-tray');
  await expect(tray).toBeVisible();
  await expect(tray).toHaveAttribute('data-dead', 'true');
  await expect(canvas.page.getByTestId('tray-hint')).toHaveText(
    'Copy and edit this recipe to change it',
  );
  await expect(
    tray.getByRole('button', { name: /k-developer/ }),
  ).toHaveAttribute('draggable', 'false');
  await expectNoAccessibilityViolations(canvas.page);
});
