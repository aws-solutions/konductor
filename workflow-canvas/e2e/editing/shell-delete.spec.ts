// SPDX-License-Identifier: Apache-2.0
import { expectNoAccessibilityViolations } from '../support/accessibility';
import { expect, test } from '../support/editing-fixtures';
import type { DesignerPage } from '../support/designer-page';

// The card React Flow draws a stage on, which is what takes the keys. The
// node id is the draft id of the stage, so the card is found by the stage it
// holds rather than by that id.
function card(designer: DesignerPage, name: string) {
  return designer.graph.locator('.react-flow__node-stage', {
    has: designer.page.getByTestId(`node-stage-${name}`),
  });
}

const live = (designer: DesignerPage) =>
  designer.page.getByTestId('designer-live');

function undo(designer: DesignerPage) {
  return designer.page
    .getByTestId('floor-bar')
    .getByRole('button', { name: 'Undo' });
}

test('deletes the stage of the card the key was pressed on, by mouse', async ({
  designer,
}) => {
  await card(designer, 'draft').click();

  await designer.page.keyboard.press('Delete');

  await expect(card(designer, 'draft')).toHaveCount(0);
  await expect(designer.stage('review')).toBeVisible();
  await expect(live(designer)).toContainText(
    'Deleted stage draft. Undo brings it back.',
  );
  await designer.expectStatus('Unsaved changes');
  await expectNoAccessibilityViolations(designer.page);
});

test('deletes the stage the keyboard walked to, and takes Backspace too', async ({
  designer,
}) => {
  // Tab reaches a card without the pointer, which is the keyboard path to it.
  await card(designer, 'review').focus();
  await expect(card(designer, 'review')).toBeFocused();

  await designer.page.keyboard.press('Backspace');

  await expect(card(designer, 'review')).toHaveCount(0);
  await expect(designer.stage('draft')).toBeVisible();
});

test('moves the focus to the card that took the deleted one’s place', async ({
  designer,
}) => {
  await card(designer, 'draft').focus();

  await designer.page.keyboard.press('Delete');

  await expect(card(designer, 'review')).toBeFocused();
});

test('moves the focus to the card before it when the last card goes', async ({
  designer,
}) => {
  // `review` is the last card in run order and `draft` is still there, so
  // there is no card to take its place and the focus falls back to `draft`.
  await card(designer, 'review').focus();
  await designer.page.keyboard.press('Delete');

  await expect(card(designer, 'review')).toHaveCount(0);
  await expect(designer.stage('draft')).toBeVisible();
  await expect(card(designer, 'draft')).toBeFocused();
});

test('brings a stage deleted by key back with Undo', async ({ designer }) => {
  await card(designer, 'draft').click();
  await designer.page.keyboard.press('Delete');
  await expect(card(designer, 'draft')).toHaveCount(0);

  await undo(designer).click();

  await expect(designer.stage('draft')).toBeVisible();
  await expect(designer.stage('review')).toBeVisible();
  await designer.expectStatus('No changes');
});

test('refuses the last stage and says why where the person can read it', async ({
  designer,
}) => {
  await card(designer, 'draft').click();
  await designer.page.keyboard.press('Delete');
  await expect(designer.stage('review')).toBeVisible();

  await card(designer, 'review').click();
  await designer.page.keyboard.press('Delete');

  await expect(designer.stage('review')).toBeVisible();
  await expect(designer.page.getByTestId('delete-refused')).toContainText(
    'A recipe needs at least one stage.',
  );
  await expect(live(designer)).toContainText(
    'A recipe needs at least one stage.',
  );
  await expectNoAccessibilityViolations(designer.page);
});

test('deletes a character, never a stage, for Backspace in a name field', async ({
  designer,
}) => {
  await designer.name.click();
  await designer.name.press('End');

  await designer.page.keyboard.press('Backspace');

  await expect(designer.name).toHaveValue('draf');
  await designer.name.press('Enter');
  await expect(designer.graph.locator('.react-flow__node-stage')).toHaveCount(
    2,
  );
  await expect(designer.stage('draf')).toBeVisible();
  await expect(designer.stage('review')).toBeVisible();
});

test('deletes nothing for Delete pressed in a box a person types in', async ({
  designer,
}) => {
  await designer.name.focus();

  await designer.page.keyboard.press('Delete');

  await expect(designer.stage('draft')).toBeVisible();
  await expect(designer.graph.locator('.react-flow__node-stage')).toHaveCount(
    2,
  );
});

test('shows Properties on a click, with Delete stage and the moves in view', async ({
  designer,
}) => {
  const page = designer.page;
  await designer.openYaml();
  await expect(designer.yamlTab).toHaveAttribute('aria-selected', 'true');

  // The first card is the picked one when the page opens, so this is the
  // click that used to leave the panel on YAML.
  await card(designer, 'draft').click();

  await expect(designer.propertiesTab).toHaveAttribute('aria-selected', 'true');
  const panel = page.getByRole('tabpanel', { name: 'Properties' });
  await expect(
    panel.getByRole('button', { name: 'Delete stage' }),
  ).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Move down' })).toBeVisible();
});

test('shows Properties for the card chosen with the keyboard', async ({
  designer,
}) => {
  await designer.openYaml();
  await card(designer, 'review').focus();

  await designer.page.keyboard.press('Enter');

  await expect(designer.propertiesTab).toHaveAttribute('aria-selected', 'true');
  await expect(designer.name).toHaveValue('review');
});

test('keeps the text typed in the YAML pane when a card asks for its keys', async ({
  designer,
}) => {
  const box = designer.page.getByTestId('yaml-text');
  await designer.openYaml();
  const typed = `${await box.inputValue()}# typed over\n`;
  await box.fill(typed);

  // The click is a deliberate ask, and it takes the focus off the box first,
  // so Properties comes forward; what was typed is still there to go back to.
  await card(designer, 'review').click();
  await expect(designer.propertiesTab).toHaveAttribute('aria-selected', 'true');
  await designer.openYaml();

  await expect(box).toHaveValue(typed);
});

test('deletes a stage with the button in Properties, as before', async ({
  designer,
}) => {
  await designer.remove.click();

  await expect(card(designer, 'draft')).toHaveCount(0);
  await expect(live(designer)).toContainText(
    'Deleted stage draft. Undo brings it back.',
  );
});
