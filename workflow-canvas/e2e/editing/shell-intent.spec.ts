// SPDX-License-Identifier: Apache-2.0
import { expect, test } from '../support/editing-fixtures';

const SAMPLE_OUTCOME = 'Add a greeting to the README';
const NEW_OUTCOME = 'Say hello in the README';

test('edits the intent outcome from its card, saves it and reads it back', async ({
  designer,
}) => {
  const { page } = designer;
  const card = page.getByTestId('node-intent');
  const title = page.locator('.wf-title-outcome');
  await card.click({ position: { x: 40, y: 12 } });
  const panel = page.getByRole('tabpanel', { name: 'Properties' });
  const outcome = panel.getByRole('textbox', { name: 'outcome' });
  await expect(outcome).toHaveValue(SAMPLE_OUTCOME);

  await outcome.fill(NEW_OUTCOME);
  await expect(card).toContainText(NEW_OUTCOME);
  await expect(title).toHaveText(NEW_OUTCOME);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('save-status')).toContainText('Saved');

  await page.reload();
  await expect(page.getByTestId('node-intent')).toContainText(NEW_OUTCOME);
  await expect(title).toHaveText(NEW_OUTCOME);
});

test('draws an outcome typed over the YAML once it checks, before a save', async ({
  designer,
}) => {
  const { page } = designer;
  await page.getByRole('tab', { name: 'YAML' }).click();
  const box = page.getByRole('tabpanel', { name: 'YAML' }).getByRole('textbox');
  const text = await box.inputValue();
  await box.fill(
    text.replace(`  outcome: ${SAMPLE_OUTCOME}`, `  outcome: ${NEW_OUTCOME}`),
  );

  await expect(page.getByTestId('node-intent')).toContainText(NEW_OUTCOME);
  await expect(page.locator('.wf-title-outcome')).toHaveText(NEW_OUTCOME);
  await expect(page.getByTestId('save-status')).toContainText(
    'Unsaved changes',
  );
});
