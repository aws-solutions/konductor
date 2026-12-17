// SPDX-License-Identifier: Apache-2.0
import type { Page } from '@playwright/test';

/**
 * Holds every flow check the page sends until `release()`, so a test can read
 * the live region before the check of an edit settles and again after.
 */
export async function holdChecks(page: Page): Promise<{ release: () => void }> {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/api/validate', async (route) => {
    await held;
    await route.continue();
  });
  return { release };
}
