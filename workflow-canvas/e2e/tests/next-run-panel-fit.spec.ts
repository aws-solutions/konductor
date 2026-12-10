// SPDX-License-Identifier: Apache-2.0
import { expect, test, type Locator, type Page } from '@playwright/test';
import { openDeclaringChecks, openDeclaringParams } from '../support/fixtures';

// A browser in half a screen is the common narrow case, and 375 is narrower
// than the panel itself.
const NARROW_WIDTHS = [375, 480, 640, 720, 960] as const;

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('the panel has no box');
  return box;
}

async function expectInsideWindow(page: Page, panel: Locator) {
  const box = await boxOf(panel);
  const size = page.viewportSize()!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(size.width);
  expect(box.y + box.height).toBeLessThanOrEqual(size.height);
}

for (const width of NARROW_WIDTHS) {
  test(`keeps the Run panel inside a window ${width} px wide`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const canvas = await openDeclaringParams(page);

    await expectInsideWindow(page, canvas.goalPanel);
    await expect(canvas.page.getByText('Goal', { exact: true })).toBeInViewport(
      { ratio: 1 },
    );
  });
}

for (const width of [480, 960] as const) {
  test(`scrolls the Run panel inside itself in a short window ${width} px wide`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 420 });
    const canvas = await openDeclaringParams(page);
    await expectInsideWindow(page, canvas.goalPanel);
    await canvas.page.getByLabel('diff_input').fill('the.diff');

    await canvas.runButton.scrollIntoViewIfNeeded();

    await expect(canvas.runButton).toBeInViewport({ ratio: 1 });
    await expectInsideWindow(page, canvas.goalPanel);
    const panel = await boxOf(canvas.goalPanel);
    const run = await boxOf(canvas.runButton);
    expect(run.y + run.height).toBeLessThanOrEqual(panel.y + panel.height);
    await expect(canvas.runButton).toBeEnabled();
  });
}

test('keeps an open Run panel inside the window as the window narrows', async ({
  page,
}) => {
  const canvas = await openDeclaringParams(page);

  await page.setViewportSize({ width: 480, height: 420 });

  await expectInsideWindow(page, canvas.goalPanel);
});

test('keeps the list of checks inside a narrow window', async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 900 });
  const canvas = await openDeclaringChecks(page);

  await canvas.checksCount.click();

  await expectInsideWindow(page, page.getByTestId('run-checks-panel'));
});

test('opens the Run panel under the right end of Run in a wide window', async ({
  page,
}) => {
  const canvas = await openDeclaringParams(page);

  const panel = await boxOf(canvas.goalPanel);
  const opener = await boxOf(canvas.runOpener);
  expect(panel.width).toBe(370);
  expect(panel.x + panel.width).toBeCloseTo(opener.x + opener.width, 0);
});
