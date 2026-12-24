// SPDX-License-Identifier: Apache-2.0
import { expect, test } from '../support/editing-fixtures';

// The stub that Playwright starts reads slice 4, so it saves the loop keys.
test('sets the three loop keys, saves them, and takes them all out with on_fail', async ({
  designer,
}) => {
  const page = designer.page;
  const panel = page.getByRole('tabpanel', { name: 'Properties' });
  const yaml = page.getByTestId('yaml-text');
  await designer.stage('review').click();
  const maxField = panel.getByRole('spinbutton', { name: 'max_iterations' });
  // The other two keys are off until on_fail names a stage.
  await expect(maxField).toBeDisabled();

  await panel.getByRole('button', { name: 'on_fail' }).click();
  await page.getByRole('option', { name: 'draft' }).click();
  await expect(maxField).toBeEnabled();
  await expect(maxField).toHaveAttribute('placeholder', '3');
  await maxField.fill('4');
  await panel.getByText('continue', { exact: true }).click();
  await expect(designer.graph.locator('.wf-back-edge')).toHaveCount(1);
  await expect(
    designer.graph.locator('.wf-back-edge').getByText('up to 4 passes'),
  ).toBeVisible();
  await designer.save.click();
  await designer.expectStatus('Saved');
  await designer.openYaml();
  await expect(yaml).toHaveValue(
    /- name: review\n {4}agent: k-quality-assurance\n(?: {4}.*\n)*? {4}on_fail: draft\n {4}max_iterations: 4\n {4}on_exhausted: continue\n/,
  );

  await designer.openProperties();
  await designer.stage('review').click();
  await panel.getByRole('button', { name: 'on_fail' }).click();
  await page.getByRole('option', { name: 'None' }).click();
  await designer.save.click();
  await designer.expectStatus('Saved');
  await designer.openYaml();
  await expect(yaml).not.toHaveValue(/on_fail|max_iterations|on_exhausted/);
  await expect(designer.graph.locator('.wf-back-edge')).toHaveCount(0);
});

test('writes only on_fail for a loop whose other controls are left alone', async ({
  designer,
}) => {
  const page = designer.page;
  const panel = page.getByRole('tabpanel', { name: 'Properties' });
  await designer.stage('review').click();
  await panel.getByRole('button', { name: 'on_fail' }).click();
  await page.getByRole('option', { name: 'review' }).click();
  await designer.save.click();
  await designer.expectStatus('Saved');
  await designer.openYaml();
  const yaml = page.getByTestId('yaml-text');
  await expect(yaml).toHaveValue(/ {4}on_fail: review\n/);
  await expect(yaml).not.toHaveValue(/max_iterations|on_exhausted/);
  // A stage that is its own entry has a loop drawn on its own card.
  await expect(
    designer.graph.locator('.wf-back-edge').getByText('up to 3 passes'),
  ).toBeVisible();
});
