// SPDX-License-Identifier: Apache-2.0
import type { Page } from '@playwright/test';
import { expectNoAccessibilityViolations } from '../support/accessibility';
import { expect, test } from '../support/editing-fixtures';
import { overwriteWorkflow, SAMPLE_TEXT } from '../support/stub-workflow';

// The same file as the gate spec: a draft, a review that loops back to it, and an input. The Designer makes gates too:
// from the tray, and by changing the kind of a stage. The stub that Playwright starts reads slice 5.
const GATES_TEXT = SAMPLE_TEXT.replace(
  /stages:\n[\s\S]*$/,
  `stages:
  - name: draft
    agent: k-developer
  # The person reads the draft.
  - name: approve
    human_review: Look at the draft.
    outcome: The draft is read.
    outputs:
      note: NOTE.md
    on_fail: draft
  - name: scope
    human_input: Which part should it touch?
    outputs:
      area: AREA.md
      limit: LIMIT.md
`,
);

test.beforeEach(async ({ canvas, designer, request }) => {
  await overwriteWorkflow(request, GATES_TEXT);
  await canvas.page.reload();
  await designer.openProperties();
});

const panelOf = (page: Page) =>
  page.getByRole('tabpanel', { name: 'Properties' });

// The Kind choice is a select in the properties panel. Its button is named by its label and its current value.
const kindButton = (page: Page) =>
  panelOf(page).getByRole('button', { name: /^Kind/ });

test('adds a Human review and a Human input from the tray, and saves them with every other byte kept', async ({
  designer,
}) => {
  const page = designer.page;
  await page.getByRole('button', { name: /Human review/ }).click();
  await page.getByRole('button', { name: /Human input/ }).click();
  await expect(designer.stage('review-1')).toContainText('Human review');
  await expect(designer.stage('input-1')).toContainText('Human input');

  await designer.save.click();
  await designer.expectStatus('Saved');
  await designer.openYaml();
  await expect(page.getByTestId('yaml-text')).toHaveValue(
    `${GATES_TEXT}  - name: review-1
    human_review: Read the work so far and decide.
  - name: input-1
    human_input: Answer the questions.
    outputs:
      answer: input-1.md
`,
  );
});

test('asks before a change of kind, says what goes, and writes the new kind', async ({
  designer,
}) => {
  const page = designer.page;
  await designer.stage('scope').click();
  await kindButton(page).click();
  await page.getByRole('option', { name: /^Human review/ }).click();

  const dialog = page.getByRole('dialog', {
    name: 'Make scope a Human review?',
  });
  await expect(dialog).toContainText('its outputs');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    panelOf(page).getByRole('textbox', { name: 'human_input' }),
  ).toBeVisible();

  await kindButton(page).click();
  await page.getByRole('option', { name: /^Human review/ }).click();
  await dialog.getByRole('button', { name: 'Change the kind' }).click();
  await expect(
    panelOf(page).getByRole('textbox', { name: 'human_review' }),
  ).toHaveValue('Which part should it touch?');

  await designer.save.click();
  await designer.expectStatus('Saved');
  await designer.openYaml();
  await expect(page.getByTestId('yaml-text')).toHaveValue(
    GATES_TEXT.replace('human_input: Which', 'human_review: Which').replace(
      '    outputs:\n      area: AREA.md\n      limit: LIMIT.md\n',
      '',
    ),
  );
});

test('blocks the save of a gate made an agent again until an agent is picked', async ({
  designer,
}) => {
  const page = designer.page;
  await designer.stage('scope').click();
  await kindButton(page).click();
  await page.getByRole('option', { name: /^Agent/ }).click();
  await page.getByRole('button', { name: 'Change the kind' }).click();

  await expect(
    page
      .getByRole('alert')
      .filter({ hasText: 'Pick an agent for the stage scope first.' }),
  ).toBeVisible();
  await expect(designer.save).toBeDisabled();

  await panelOf(page)
    .getByRole('button', { name: /^agent/ })
    .click();
  await page.getByRole('option', { name: /^k-developer/ }).click();
  await designer.save.click();
  await designer.expectStatus('Saved');
  await designer.openYaml();
  await expect(page.getByTestId('yaml-text')).toHaveValue(
    GATES_TEXT.replace(
      '    human_input: Which part should it touch?\n    outputs:\n      area: AREA.md\n      limit: LIMIT.md\n',
      '    agent: k-developer\n',
    ),
  );
});

test('offers no Human input for a stage in a loop body', async ({
  designer,
}) => {
  const page = designer.page;
  await designer.stage('draft').click();
  await kindButton(page).click();

  const option = page.getByRole('option', { name: /^Human input/ });
  await expect(option).toHaveAttribute('aria-disabled', 'true');
  await expect(option).toContainText('cannot be in a loop');
});

test('keeps the page free of accessibility violations with the kind dialog open', async ({
  designer,
}) => {
  const page = designer.page;
  await designer.stage('scope').click();
  await kindButton(page).click();
  await page.getByRole('option', { name: /^Human review/ }).click();
  await expect(
    page.getByRole('dialog', { name: 'Make scope a Human review?' }),
  ).toBeVisible();
  await expectNoAccessibilityViolations(page);
});

test('edits the instruction of a gate added from the tray before the save', async ({
  designer,
}) => {
  const page = designer.page;
  await page.getByRole('button', { name: /Human review/ }).click();
  await designer.stage('review-1').click();
  await panelOf(page)
    .getByRole('textbox', { name: 'human_review' })
    .fill('Check the greeting.');
  await designer.save.click();
  await designer.expectStatus('Saved');
  await designer.openYaml();
  await expect(page.getByTestId('yaml-text')).toHaveValue(
    `${GATES_TEXT}  - name: review-1\n    human_review: Check the greeting.\n`,
  );
});

test('offers no on_fail target whose body would hold a Human input', async ({
  designer,
  request,
  canvas,
}) => {
  await overwriteWorkflow(
    request,
    GATES_TEXT.replace('    on_fail: draft\n', '')
      .replace(/  # The person[\s\S]*?\n  - name: scope\n/, '  - name: scope\n')
      .concat('  - name: approve\n    human_review: Look at the draft.\n'),
  );
  await canvas.page.reload();
  await designer.openProperties();
  const page = designer.page;
  await designer.stage('approve').click();
  await panelOf(page)
    .getByRole('button', { name: /^on_fail/ })
    .click();

  const options = page.getByRole('option');
  await expect(options.filter({ hasText: /^approve/ })).toHaveCount(1);
  await expect(options.filter({ hasText: /^draft/ })).toHaveCount(0);
  await expect(options.filter({ hasText: /^scope/ })).toHaveCount(0);
});

test('edits a Human input added from the tray, its instruction and its answer name, before the save', async ({
  designer,
}) => {
  const page = designer.page;
  await page.getByRole('button', { name: /Human input/ }).click();
  await designer.stage('input-1').click();
  const panel = panelOf(page);
  await panel.getByRole('textbox', { name: 'human_input' }).fill('Which file');
  await panel.getByRole('textbox', { name: 'Question name 1' }).fill('file');
  await designer.save.click();
  await designer.expectStatus('Saved');
  await designer.openYaml();
  await expect(page.getByTestId('yaml-text')).toHaveValue(
    `${GATES_TEXT}  - name: input-1\n    human_input: Which file\n    outputs:\n      file: input-1.md\n`,
  );
});
