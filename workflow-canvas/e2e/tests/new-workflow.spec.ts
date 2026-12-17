// SPDX-License-Identifier: Apache-2.0
import type { Page } from '@playwright/test';
import { expectNoAccessibilityViolations } from '../support/accessibility';
import { expect, test } from '../support/fixtures';
import { answerRunWith, runRow, running } from '../support/run-routes';

const WIZARD = { name: /New recipe: Step/ } as const;

async function openWizard(page: Page) {
  await page.getByRole('button', { name: 'Library' }).click();
  const button = page.getByRole('button', { name: 'New recipe' });
  await expect(button).toBeVisible();
  await button.click();
  return page.getByRole('dialog', WIZARD);
}

async function fillDetails(page: Page, name: string, outcome: string) {
  const wizard = page.getByRole('dialog', WIZARD);
  await wizard.getByLabel('Recipe name').fill(name);
  await wizard.getByLabel('Outcome').fill(outcome);
  await wizard.getByRole('button', { name: 'Next' }).click();
  return wizard;
}

test('shows the file and the YAML it will write before creating it', async ({
  canvas,
}) => {
  const wizard = await openWizard(canvas.page);
  await expect(wizard.getByText('New recipe: Step 1')).toBeVisible();
  await expect(wizard.getByRole('button', { name: 'Previous' })).toBeHidden();

  await fillDetails(canvas.page, 'wizard-preview', 'Ship the change safely');

  await expect(wizard.getByText('New recipe: Step 2')).toBeVisible();
  await expect(wizard.getByText('wizard-preview.yml')).toBeVisible();
  const yaml = wizard.getByTestId('new-workflow-yaml');
  await expect(yaml).not.toBeEditable();
  await expect(yaml).toHaveValue(/name: wizard-preview/);
  await expect(yaml).toHaveValue(/outcome: Ship the change safely/);
  await expect(
    wizard.getByText('konductor flow trust wizard-preview'),
  ).toBeVisible();

  await wizard.getByRole('button', { name: 'Previous' }).click();
  await expect(wizard.getByLabel('Recipe name')).toHaveValue('wizard-preview');
});

test('writes the stages of the starter that was picked', async ({ canvas }) => {
  const wizard = await openWizard(canvas.page);
  await wizard.getByLabel('Recipe name').fill('wizard-starter');
  await wizard.getByLabel('Outcome').fill('Ship the change safely');
  await wizard.getByRole('radio', { name: /Build, test and fix/ }).check();
  await wizard.getByRole('button', { name: 'Next' }).click();

  const yaml = wizard.getByTestId('new-workflow-yaml');
  await expect(yaml).toHaveValue(/- name: build/);
  await expect(yaml).toHaveValue(/\{test\.report}/);
  await expect(yaml).toHaveValue(/done_when:/);
});

test('holds the details step until the name and the outcome are right', async ({
  canvas,
}) => {
  const wizard = await openWizard(canvas.page);
  const next = wizard.getByRole('button', { name: 'Next' });
  await expect(next).toBeDisabled();
  await expect(wizard.getByLabel('Recipe name')).toBeFocused();
  await expect(wizard.getByText('Enter a recipe name.')).toHaveCount(0);

  await wizard.getByLabel('Recipe name').fill('Bad Name');
  await wizard.getByLabel('Outcome').fill('Ship the change safely');
  await expect(
    wizard.getByText(
      'Use 1 to 64 lowercase letters, numbers, or hyphens, starting with a letter or number.',
    ),
  ).toBeVisible();
  await expect(next).toBeDisabled();

  await wizard.getByLabel('Recipe name').fill('wizard-rules');
  await expect(next).toBeEnabled();
});

test('reports a name clash, and drops it once the name changes', async ({
  canvas,
}) => {
  const wizard = await openWizard(canvas.page);
  await fillDetails(canvas.page, 'hello', 'Ship the change safely');
  await wizard.getByRole('button', { name: 'Create' }).click();

  const clash = wizard.getByText('A workflow with this name already exists.');
  await expect(clash).toBeVisible();
  await expect(wizard.getByTestId('new-workflow-yaml')).toBeVisible();

  // The refusal was about `hello`; another name is a different question.
  await wizard.getByRole('button', { name: 'Previous' }).click();
  await wizard.getByLabel('Recipe name').fill('wizard-free-name');
  await wizard.getByRole('button', { name: 'Next' }).click();

  await expect(clash).toBeHidden();
  await expect(wizard.getByText('wizard-free-name.yml')).toBeVisible();
});

test('refuses a new recipe when the server lists no agent', async ({
  canvas,
}) => {
  await canvas.page.route('**/api/agents', (route) =>
    route.fulfill({ json: { agents: [] } }),
  );
  await canvas.page.reload();

  const wizard = await openWizard(canvas.page);
  // The sentence is in the alert and again in the hidden text the disabled
  // Create button points at, so the visible one is the first.
  const reason = wizard
    .getByText('There is no agent for the first stage of a new recipe.')
    .first();
  await expect(reason).toBeVisible();

  await fillDetails(canvas.page, 'wizard-no-agents', 'Ship the change safely');

  await expect(reason).toBeVisible();
  await expect(wizard.getByRole('button', { name: 'Create' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
});

test('keeps New recipe unavailable while a run is active', async ({
  canvas,
}) => {
  // The run is held at its first stage by a fixed answer, as the Library
  // tests hold it: a run on the stub passes draft in a moment.
  await answerRunWith(canvas.page, [running(1, 'draft')], [runRow('running')], {
    finished: false,
  });
  await canvas.selectTab('Run');
  await canvas.startRun();
  await expect(canvas.runStatus).toContainText('Running draft.');

  await canvas.page.getByRole('button', { name: 'Library' }).click();
  const button = canvas.page.getByRole('button', { name: 'New recipe' });
  await expect(button).toHaveAttribute('aria-disabled', 'true');
  await button.hover();
  await expect(canvas.page.getByRole('tooltip')).toContainText(
    'A run is already active in this workspace.',
  );
});

test('has no accessibility violations in the wizard in both themes', async ({
  canvas,
}) => {
  const wizard = await openWizard(canvas.page);
  await expectNoAccessibilityViolations(canvas.page);
  await fillDetails(canvas.page, 'wizard-axe', 'Ship the change safely');
  await expectNoAccessibilityViolations(canvas.page);

  // The theme button is in the top bar, which the open dialog covers.
  await wizard.getByRole('button', { name: 'Cancel' }).click();
  await canvas.switchTheme();

  await openWizard(canvas.page);
  await expectNoAccessibilityViolations(canvas.page);
  await fillDetails(canvas.page, 'wizard-axe', 'Ship the change safely');
  await expectNoAccessibilityViolations(canvas.page);
});
