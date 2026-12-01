// SPDX-License-Identifier: Apache-2.0
import { expect, test } from '../support/fixtures';

const READY = 'Adversarial pull request review';

test('copies a library workflow, edits it, and saves the copy', async ({
  canvas,
}) => {
  await canvas.page.getByRole('button', { name: 'Library' }).click();
  await canvas.page.getByRole('button', { name: `Open ${READY}` }).click();
  await expect(canvas.page.getByTestId('read-only-note')).toBeVisible();

  await canvas.page
    .getByRole('button', { name: 'Start from', exact: true })
    .click();
  const dialog = canvas.page.getByRole('dialog');
  await dialog.getByLabel('Workflow name').fill('library-e2e-copy');
  await dialog.getByRole('button', { name: 'Create copy' }).click();

  await expect(canvas.title.locator('.wf-title-file')).toHaveText(
    'library-e2e-copy',
  );
  await expect(canvas.page.getByRole('tab', { name: 'Design' })).toBeFocused();

  await canvas.page.getByRole('tab', { name: 'Run' }).click();
  await canvas.page.getByLabel('Goal').fill('Review this change');
  // The shipped review workflow needs the change to review.
  await canvas.page.getByLabel('diff_input').fill('main...HEAD');
  await canvas.page.getByRole('button', { name: 'Run', exact: true }).click();
  const trust = canvas.page.getByTestId('trust-dialog');
  await expect(trust).toBeVisible();
  await expect(canvas.page.getByTestId('trust-command')).toHaveText(
    'konductor flow trust library-e2e-copy',
  );
  await trust.getByRole('button', { name: 'Close', exact: true }).click();

  await canvas.page.getByRole('tab', { name: 'Design' }).click();
  await canvas.page.getByRole('tab', { name: 'Properties' }).click();
  // The prompt, not the stage name: later stages name this one's outputs, so
  // renaming it alone would leave those references pointing at nothing and
  // the editor would refuse the save.
  await canvas.page
    .getByRole('textbox', { name: 'prompt', exact: true })
    .fill('Read the change and write down what it touches.');
  await canvas.page.getByRole('button', { name: 'Save' }).click();
  await expect(canvas.page.getByTestId('save-status')).toContainText('Saved');

  await canvas.page.reload();
  await expect(canvas.title.locator('.wf-title-file')).toHaveText(
    'library-e2e-copy',
  );
  await expect(canvas.page.getByTestId('node-stage-ingest')).toBeVisible();
  await canvas.page.getByRole('tab', { name: 'Properties' }).click();
  await expect(
    canvas.page.getByRole('textbox', { name: 'prompt', exact: true }),
  ).toHaveValue('Read the change and write down what it touches.');
});
