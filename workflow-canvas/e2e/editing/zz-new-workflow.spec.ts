// SPDX-License-Identifier: Apache-2.0
import { expect, test } from '../support/fixtures';

const WIZARD = { name: /New recipe: Step/ } as const;

test('creates a workflow from a starter, edits it, saves and runs it', async ({
  canvas,
}) => {
  await canvas.page.getByRole('button', { name: 'Library' }).click();
  await canvas.page.getByRole('button', { name: 'New recipe' }).click();

  const wizard = canvas.page.getByRole('dialog', WIZARD);
  await wizard.getByLabel('Recipe name').fill('new-workflow-e2e');
  await wizard.getByLabel('Outcome').fill('The change is drafted and reviewed');
  await wizard.getByRole('radio', { name: /Draft then review/ }).check();
  await wizard.getByRole('button', { name: 'Next' }).click();
  await expect(wizard.getByText('new-workflow-e2e.yml')).toBeVisible();
  await wizard.getByRole('button', { name: 'Create' }).click();

  await expect(canvas.title.locator('.wf-title-file')).toHaveText(
    'new-workflow-e2e',
  );
  await expect(canvas.page.getByRole('tab', { name: 'Design' })).toBeFocused();
  await expect(canvas.page.getByTestId('node-stage-draft')).toBeVisible();
  await expect(canvas.page.getByTestId('node-stage-review')).toBeVisible();

  await canvas.page.getByRole('tab', { name: 'Run' }).click();
  await canvas.page.getByLabel('Goal').fill('Draft and review the change');
  await canvas.page.getByRole('button', { name: 'Run', exact: true }).click();
  const trust = canvas.page.getByTestId('trust-dialog');
  await expect(trust).toBeVisible();
  await expect(canvas.page.getByTestId('trust-command')).toHaveText(
    'konductor flow trust new-workflow-e2e',
  );
  await trust.getByRole('button', { name: 'Close', exact: true }).click();

  await canvas.page.getByRole('tab', { name: 'Design' }).click();
  await canvas.page.getByRole('tab', { name: 'Properties' }).click();
  const properties = canvas.page.getByRole('tabpanel', { name: 'Properties' });
  await properties.getByLabel('name', { exact: true }).fill('write-it');
  await canvas.page.getByRole('button', { name: 'Save' }).click();
  await expect(canvas.page.getByTestId('save-status')).toContainText('Saved');

  await canvas.page.reload();
  await expect(canvas.title.locator('.wf-title-file')).toHaveText(
    'new-workflow-e2e',
  );
  await expect(canvas.page.getByTestId('node-stage-write-it')).toBeVisible();
});

test('creates the starter that passes a file between stages', async ({
  canvas,
}) => {
  await canvas.page.getByRole('button', { name: 'Library' }).click();
  await canvas.page.getByRole('button', { name: 'New recipe' }).click();

  const wizard = canvas.page.getByRole('dialog', WIZARD);
  await wizard.getByLabel('Recipe name').fill('build-test-fix-e2e');
  await wizard.getByLabel('Outcome').fill('The change ships with its tests');
  await wizard.getByRole('radio', { name: /Build, test and fix/ }).check();
  await wizard.getByRole('button', { name: 'Next' }).click();
  await wizard.getByRole('button', { name: 'Create' }).click();

  await expect(canvas.title.locator('.wf-title-file')).toHaveText(
    'build-test-fix-e2e',
  );
  for (const stage of ['build', 'test', 'fix']) {
    await expect(canvas.page.getByTestId(`node-stage-${stage}`)).toBeVisible();
  }
  // The canvas draws stages only from a view, and the server answers with no
  // view for a text its check refuses. The line between the stages is the
  // `{test.report}` reference read back from the file the server wrote.
  await expect(
    canvas.page.getByRole('group', {
      name: 'Output report from stage test to stage fix',
    }),
  ).toBeVisible();
});
