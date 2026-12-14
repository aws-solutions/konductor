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
    .getByRole('button', { name: 'Copy and edit', exact: true })
    .click();
  const dialog = canvas.page.getByRole('dialog');
  await dialog.getByLabel('Recipe name').fill('library-e2e-copy');
  await dialog.getByRole('button', { name: 'Create copy' }).click();

  await expect(canvas.title.locator('.wf-title-file')).toHaveText(
    'library-e2e-copy',
  );
  await expect(canvas.page.getByRole('tab', { name: 'Design' })).toBeFocused();

  await canvas.page.getByRole('tab', { name: 'Run' }).click();
  await canvas.openGoal();
  await canvas.goal.fill('Review this change');
  // The shipped review workflow needs the change to review.
  await canvas.page.getByLabel('diff_input').fill('main...HEAD');
  await canvas.runButton.click();
  const trust = canvas.page.getByTestId('trust-dialog');
  await expect(trust).toBeVisible();
  await expect(canvas.page.getByTestId('trust-command')).toHaveText(
    'konductor flow trust library-e2e-copy',
  );
  await trust.getByRole('button', { name: 'Close', exact: true }).click();

  await canvas.page.getByRole('tab', { name: 'Design' }).click();
  await canvas.page.getByRole('tab', { name: 'Properties' }).click();
  // Later stages read this stage's outputs, and the rename takes those
  // references with it.
  const name = canvas.page.getByRole('textbox', { name: 'name', exact: true });
  await name.fill('read-change');
  await name.press('Enter');
  const links = canvas.page.getByRole('group', {
    name: /^Output .* from stage /,
  });
  await expect(
    canvas.page.getByRole('group', { name: / from stage read-change to / }),
  ).not.toHaveCount(0);
  await expect(
    canvas.page.getByRole('group', { name: / from stage ingest to / }),
  ).toHaveCount(0);
  const drawn = await links.count();
  await canvas.page.getByRole('button', { name: 'Save' }).click();
  await expect(canvas.page.getByTestId('save-status')).toContainText('Saved');

  await canvas.page.reload();
  await expect(canvas.title.locator('.wf-title-file')).toHaveText(
    'library-e2e-copy',
  );
  await expect(canvas.page.getByTestId('node-stage-read-change')).toBeVisible();
  await expect(links).toHaveCount(drawn);
  await canvas.page.getByRole('tab', { name: 'YAML' }).click();
  const text = await canvas.page
    .getByRole('tabpanel', { name: 'YAML' })
    .getByRole('textbox')
    .inputValue();
  expect(text).toContain('{read-change.changes}');
  // A comment is not a reference, so the file's own comments keep the name.
  const stale = text
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#'))
    .filter((line) => line.includes('{ingest.'));
  expect(stale).toEqual([]);
});
