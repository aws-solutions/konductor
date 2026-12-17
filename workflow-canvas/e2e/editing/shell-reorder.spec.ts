// SPDX-License-Identifier: Apache-2.0
import { expectNoAccessibilityViolations } from '../support/accessibility';
import { expect, test } from '../support/editing-fixtures';
import type { DesignerPage } from '../support/designer-page';

// The stage names in the order the drawing stacks them, top to bottom.
async function order(designer: DesignerPage): Promise<string[]> {
  const cards = designer.graph.locator('.wf-node-stage .wf-node-title');
  const names = await cards.allTextContents();
  return names.map((name) => name.trim());
}

// Where the drawing starts on the page, so a drag can be aimed at a height
// inside it.
async function graphTop(designer: DesignerPage): Promise<number> {
  return (await designer.graph.boundingBox())?.y ?? 0;
}

test('gives a stage card a grip that says it can be dragged', async ({
  designer,
}) => {
  const grip = designer.page.getByTestId('stage-grip-draft');
  await expect(grip).toHaveAttribute('draggable', 'true');
  await expect(grip).toHaveAttribute(
    'title',
    /Drag to another place in the order/,
  );
  // The card itself is not draggable: a drag from anywhere on it would take
  // the pointer away from the data dots, which draw the output links.
  await expect(designer.stage('draft')).not.toHaveAttribute(
    'draggable',
    'true',
  );
});

test('drags a stage by its grip to a new place, which the text follows', async ({
  designer,
}) => {
  expect(await order(designer)).toEqual(['draft', 'review']);
  await designer.scrollToDrawing();
  const draft = await designer.stage('draft').boundingBox();

  // Drag the grip of the second card to the top of the first one.
  await designer.page.getByTestId('stage-grip-review').dragTo(designer.graph, {
    targetPosition: {
      x: 150,
      y: Math.max(1, (draft?.y ?? 0) + 4 - (await graphTop(designer))),
    },
  });

  expect(await order(designer)).toEqual(['review', 'draft']);
  await designer.expectStatus('Unsaved changes');
  await designer.openYaml();
  const text = await designer.page.getByTestId('yaml-text').inputValue();
  expect(text.indexOf('name: review')).toBeLessThan(
    text.indexOf('name: draft'),
  );
});

test('drags a stage to the end of the order', async ({ designer }) => {
  await designer.scrollToDrawing();
  const review = await designer.stage('review').boundingBox();
  const top = await graphTop(designer);

  await designer.page.getByTestId('stage-grip-draft').dragTo(designer.graph, {
    targetPosition: {
      x: 150,
      y: (review?.y ?? 0) + (review?.height ?? 0) + 20 - top,
    },
  });

  expect(await order(designer)).toEqual(['review', 'draft']);
});

test('moves a stage with the keyboard, and back again', async ({
  designer,
}) => {
  await designer.openProperties();
  const panel = designer.page.getByRole('tabpanel', { name: 'Properties' });
  const up = panel.getByRole('button', { name: 'Move up' });
  const down = panel.getByRole('button', { name: 'Move down' });
  // The first stage is picked when the page opens, so it cannot go up.
  await expect(up).toBeDisabled();

  await down.focus();
  await designer.page.keyboard.press('Enter');

  expect(await order(designer)).toEqual(['review', 'draft']);
  await expect(designer.page.getByTestId('designer-live')).toContainText(
    'moved to step 2 of 2',
  );
  await expectNoAccessibilityViolations(designer.page);

  await panel.getByRole('button', { name: 'Move up' }).click();

  expect(await order(designer)).toEqual(['draft', 'review']);
  await designer.expectStatus('No changes');
});

test('refuses a move that would leave a stage reading a later stage', async ({
  designer,
}) => {
  const panel = designer.page.getByRole('tabpanel', { name: 'Properties' });
  await panel.getByRole('button', { name: 'Add output' }).click();
  await panel.getByRole('textbox', { name: 'Output name 1' }).fill('notes');
  await panel.getByRole('textbox', { name: 'Output path 1' }).fill('notes.md');
  await panel.getByRole('button', { name: 'Link output to...' }).click();
  await designer.page.getByRole('menuitem', { name: 'review' }).click();
  await expect(designer.stage('review')).toBeVisible();

  // `review` now reads `{draft.notes}`, so it cannot go first.
  await panel.getByRole('button', { name: 'Move up' }).click();

  const refused = designer.page.getByTestId('move-refused');
  await expect(refused).toContainText('`review` reads `{draft.notes}`');
  await expect(refused).toContainText(
    'its own outputs and those of a stage before it',
  );
  expect(await order(designer)).toEqual(['draft', 'review']);
});

test('saves a move and keeps it over a reload', async ({ designer }) => {
  await designer.openProperties();
  await designer.page
    .getByRole('tabpanel', { name: 'Properties' })
    .getByRole('button', { name: 'Move down' })
    .click();
  expect(await order(designer)).toEqual(['review', 'draft']);

  await designer.save.click();
  await designer.expectStatus('Saved');
  await designer.page.reload();
  await expect(designer.stage('review')).toBeVisible();

  expect(await order(designer)).toEqual(['review', 'draft']);
});

test('takes a move back with Undo', async ({ designer }) => {
  await designer.openProperties();
  await designer.page
    .getByRole('tabpanel', { name: 'Properties' })
    .getByRole('button', { name: 'Move down' })
    .click();
  await designer.openYaml();
  const moved = await designer.page.getByTestId('yaml-text').inputValue();
  expect(moved.indexOf('name: review')).toBeLessThan(
    moved.indexOf('name: draft'),
  );

  await designer.page
    .getByTestId('floor-bar')
    .getByRole('button', { name: 'Undo' })
    .click();

  const back = await designer.page.getByTestId('yaml-text').inputValue();
  expect(back.indexOf('name: draft')).toBeLessThan(
    back.indexOf('name: review'),
  );
});
