// SPDX-License-Identifier: Apache-2.0
import { expectNoAccessibilityViolations } from '../support/accessibility';
import { expect, test } from '../support/editing-fixtures';

test('puts the file, the summary, Undo, Redo, the flow check and Fit on the floor bar', async ({
  designer,
}) => {
  const bar = designer.page.getByTestId('floor-bar');
  await expect(bar).toContainText('hello');
  await expect(designer.page.getByTestId('floor-summary')).toHaveText(
    'recipe · 2 stages · 0 output links',
  );
  await expect(bar.getByRole('button', { name: 'Undo' })).toBeVisible();
  await expect(bar.getByRole('button', { name: 'Redo' })).toBeVisible();
  await expect(bar.getByRole('button', { name: 'Fit' })).toBeVisible();
  await expect(bar.getByTestId('yaml-check-status')).toBeVisible();
  // The tray column no longer carries them.
  await expect(
    designer.page
      .getByRole('region', { name: 'Components' })
      .getByRole('button', { name: 'Undo' }),
  ).toHaveCount(0);
  await expectNoAccessibilityViolations(designer.page);
  await designer.page.getByRole('button', { name: /^Theme:/ }).click();
  await expectNoAccessibilityViolations(designer.page);
});

test('steps the edit history from the floor bar', async ({ designer }) => {
  const bar = designer.page.getByTestId('floor-bar');
  await designer.rename('drafting');
  await expect(designer.stage('drafting')).toBeVisible();

  await bar.getByRole('button', { name: 'Undo' }).click();

  // A stage edit undone shows the earlier text while the stages on the page
  // stay as they are, which the view says in its own note.
  await expect(designer.page.getByTestId('earlier-text-note')).toBeVisible();

  await bar.getByRole('button', { name: 'Redo' }).click();

  await expect(designer.page.getByTestId('earlier-text-note')).toHaveCount(0);
});

test('counts an output link in the summary', async ({ designer }) => {
  const panel = designer.page.getByRole('tabpanel', { name: 'Properties' });
  await panel.getByRole('button', { name: 'Add output' }).click();
  await panel.getByRole('textbox', { name: 'Output name 1' }).fill('notes');
  await panel.getByRole('textbox', { name: 'Output path 1' }).fill('notes.md');
  await panel.getByRole('button', { name: 'Link output to...' }).click();
  await designer.page.getByRole('menuitem', { name: 'review' }).click();

  await expect(designer.page.getByTestId('floor-summary')).toHaveText(
    'recipe · 2 stages · 1 output link',
  );
});

test('leaves the map to look at, with the view changed from the keyboard', async ({
  designer,
}) => {
  const map = designer.graph.getByRole('img', {
    name: 'Map of the whole drawing',
  });
  await expect(map).toBeVisible();
  // The map is only looked at: nothing inside it takes focus, so it asks for
  // no keys of its own.
  expect(
    await map.evaluate(
      (node) =>
        (node.hasAttribute('tabindex') ? 1 : 0) +
        node.querySelectorAll('[tabindex], button').length,
    ),
  ).toBe(0);

  // The view is changed by key instead: the zoom controls and Fit take focus,
  // and Enter works them.
  const zoomIn = designer.graph.getByRole('button', { name: /zoom in/i });
  await zoomIn.focus();
  await expect(zoomIn).toBeFocused();
  await designer.page.keyboard.press('Enter');
  await expect(designer.stage('draft')).toBeVisible();

  const fit = designer.page
    .getByTestId('floor-bar')
    .getByRole('button', { name: 'Fit' });
  await fit.focus();
  await expect(fit).toBeFocused();
  await designer.page.keyboard.press('Enter');

  await expect(designer.stage('draft')).toBeVisible();
  await expect(designer.stage('review')).toBeVisible();
});

test('shows the map of the drawing and fits the view', async ({ designer }) => {
  await expect(
    designer.graph.getByRole('img', { name: 'Map of the whole drawing' }),
  ).toBeVisible();

  await designer.page
    .getByTestId('floor-bar')
    .getByRole('button', { name: 'Fit' })
    .click();

  await expect(designer.stage('draft')).toBeVisible();
  await expect(designer.stage('review')).toBeVisible();
});
