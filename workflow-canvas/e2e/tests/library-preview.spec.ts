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

test('shows a read-only preview with its description and no components, Add, Save, Undo, Redo, Delete stage, Move up or Move down', async ({
  canvas,
}) => {
  const { page } = canvas;
  await openPreview(page);

  await expect(
    page.getByText(
      'Review a pull request for security, integrity, and schema risks.',
    ),
  ).toBeVisible();
  await expect(page.getByTestId('read-only-note')).toContainText(
    'Copy and edit this recipe to change it.',
  );
  await expect(page.getByRole('region', { name: 'Components' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Add agent-/ })).toHaveCount(
    0,
  );
  for (const name of ['Save', 'Undo', 'Redo']) {
    await expect(page.getByRole('button', { name })).toHaveCount(0);
  }
  await page.getByRole('tab', { name: 'Properties' }).click();
  const properties = page.getByRole('tabpanel', { name: 'Properties' });
  await expect(properties.getByLabel('name', { exact: true })).toHaveValue(
    'ingest',
  );
  for (const name of ['Delete stage', 'Move up', 'Move down']) {
    await expect(properties.getByRole('button', { name })).toHaveCount(0);
  }
  await expectNoAccessibilityViolations(page);
});

test('shows the first stage of a preview on the first screen at 720 pixels', async ({
  canvas,
}) => {
  const { page } = canvas;
  await page.setViewportSize({ width: 720, height: 900 });
  await openPreview(page);

  await expect(page.getByTestId('node-stage-ingest')).toBeInViewport();
});
