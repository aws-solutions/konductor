// SPDX-License-Identifier: Apache-2.0
import { expect, test } from '../support/editing-fixtures';
import type { DesignerPage } from '../support/designer-page';

// The stage names the drawing stacks, top to bottom.
async function order(designer: DesignerPage): Promise<string[]> {
  const names = await designer.graph
    .locator('.wf-node-stage .wf-node-title')
    .allTextContents();
  return names.map((name) => name.trim());
}

// The stage names the text holds, in the order it lists them.
async function inText(designer: DesignerPage): Promise<string[]> {
  await designer.openYaml();
  const text = await designer.page.getByTestId('yaml-text').inputValue();
  return [...text.matchAll(/^\s*- name: (.+)$/gm)].map((match) =>
    match[1]!.trim(),
  );
}

// The drawing and the text say the same thing about the stages, which is what
// a step of the history has to leave behind.
async function expectStages(
  designer: DesignerPage,
  names: string[],
): Promise<void> {
  expect(await order(designer)).toEqual(names);
  expect(await inText(designer)).toEqual(names);
  await designer.openProperties();
}

function undo(designer: DesignerPage) {
  return designer.page
    .getByTestId('floor-bar')
    .getByRole('button', { name: 'Undo' });
}

function redo(designer: DesignerPage) {
  return designer.page
    .getByTestId('floor-bar')
    .getByRole('button', { name: 'Redo' });
}

test('takes an added stage back, and brings it forward again', async ({
  designer,
}) => {
  await designer.add.click();
  await expectStages(designer, ['draft', 'review', 'agent-1']);

  await undo(designer).click();

  await expectStages(designer, ['draft', 'review']);

  await redo(designer).click();

  await expectStages(designer, ['draft', 'review', 'agent-1']);
});

// The run-order edges: one from the intent to the first stage, and one from
// each stage to the next, so one per stage. Issue #461's "stages + 1" counts
// the intent as a stage.
const runOrderEdges = (designer: DesignerPage) =>
  designer.graph.locator('.react-flow__edge[aria-label^="Run order from"]');

test('joins each added stage to the one before it', async ({ designer }) => {
  await designer.add.click();
  await designer.add.click();
  await expectStages(designer, ['draft', 'review', 'agent-1', 'agent-2']);

  await expect(runOrderEdges(designer)).toHaveCount(4);
  for (const label of [
    'Run order from stage review to stage agent-1',
    'Run order from stage agent-1 to stage agent-2',
  ]) {
    await expect(
      designer.graph.locator(`.react-flow__edge[aria-label="${label}"]`),
    ).toHaveCount(1);
  }
});

test('takes an added stage and its edge back, and brings both forward again', async ({
  designer,
}) => {
  await designer.add.click();
  await expect(runOrderEdges(designer)).toHaveCount(3);

  await undo(designer).click();

  await expect(designer.stage('agent-1')).toHaveCount(0);
  await expect(runOrderEdges(designer)).toHaveCount(2);

  await redo(designer).click();

  await expect(designer.stage('agent-1')).toBeVisible();
  await expect(runOrderEdges(designer)).toHaveCount(3);
});

test('takes a deleted stage back', async ({ designer }) => {
  await designer.remove.click();
  await expectStages(designer, ['review']);

  await undo(designer).click();

  await expectStages(designer, ['draft', 'review']);
});

test('takes a rename back, in the drawing and in Properties', async ({
  designer,
}) => {
  await designer.rename('drafting');
  await expect(designer.stage('drafting')).toBeVisible();

  await undo(designer).click();

  await expect(designer.stage('draft')).toBeVisible();
  await expect(designer.name).toHaveValue('draft');
  expect(await inText(designer)).toEqual(['draft', 'review']);
  await designer.openProperties();

  await redo(designer).click();

  await expect(designer.name).toHaveValue('drafting');
});

test('takes a reorder back', async ({ designer }) => {
  await designer.page
    .getByRole('tabpanel', { name: 'Properties' })
    .getByRole('button', { name: 'Move down' })
    .click();
  await expectStages(designer, ['review', 'draft']);

  await undo(designer).click();

  await expectStages(designer, ['draft', 'review']);
});

test('takes an added parameter back, with the chip and the rows', async ({
  designer,
}) => {
  const page = designer.page;
  await page
    .getByRole('button', { name: 'params 1, edit declared parameters' })
    .click();
  const panel = page.getByRole('tabpanel', { name: 'Properties' });
  await panel.getByRole('button', { name: 'Add parameter' }).click();
  await expect(
    page.getByRole('button', { name: 'params 2, edit declared parameters' }),
  ).toBeVisible();

  await undo(designer).click();

  await expect(
    page.getByRole('button', { name: 'params 1, edit declared parameters' }),
  ).toBeVisible();
  await expect(panel.getByRole('textbox', { name: 'name' })).toHaveCount(1);
});

test('takes an added output back, with its row and its text', async ({
  designer,
}) => {
  const panel = designer.page.getByRole('tabpanel', { name: 'Properties' });
  await panel.getByRole('button', { name: 'Add output' }).click();
  await panel.getByRole('textbox', { name: 'Output name 1' }).fill('notes');
  await panel.getByRole('textbox', { name: 'Output path 1' }).fill('notes.md');
  await designer.openYaml();
  await expect(designer.page.getByTestId('yaml-text')).toHaveValue(/notes\.md/);
  await designer.openProperties();

  await undo(designer).click();

  await designer.openYaml();
  await expect(designer.page.getByTestId('yaml-text')).toHaveValue(
    /^(?!.*notes\.md)[\s\S]*$/,
  );
  await designer.openProperties();
  await expect(
    panel.getByRole('textbox', { name: 'Output path 1' }),
  ).toHaveValue('');
});

test('steps the history with the keyboard from the drawing', async ({
  designer,
}) => {
  await designer.add.click();
  await expectStages(designer, ['draft', 'review', 'agent-1']);

  await designer.graph.locator('.react-flow__pane').click();
  await designer.page.keyboard.press('ControlOrMeta+z');

  await expectStages(designer, ['draft', 'review']);

  await designer.page.keyboard.press('ControlOrMeta+Shift+z');

  await expectStages(designer, ['draft', 'review', 'agent-1']);
});

test('leaves the shortcut to the box the keys landed in', async ({
  designer,
}) => {
  await designer.add.click();
  await expectStages(designer, ['draft', 'review', 'agent-1']);

  // The name box takes back its own keystrokes, so the recipe does not step
  // out from under the person typing in it.
  await designer.name.focus();
  await designer.page.keyboard.press('ControlOrMeta+z');

  expect(await order(designer)).toEqual(['draft', 'review', 'agent-1']);
});

test('writes the step it is on when Save follows Undo', async ({
  designer,
}) => {
  await designer.rename('drafting');
  await designer.rename('drafted');

  await undo(designer).click();
  await expect(designer.name).toHaveValue('drafting');
  await designer.save.click();
  await designer.expectStatus('Saved');
  await designer.page.reload();

  await expect(designer.stage('drafting')).toBeVisible();
  expect(await inText(designer)).toEqual(['drafting', 'review']);
});

test('leaves nothing to save once every edit is undone', async ({
  designer,
}) => {
  await designer.rename('drafting');
  await designer.expectStatus('Unsaved changes');

  await undo(designer).click();

  await designer.expectStatus('No changes');
  await designer.expectSaveEnabled(false);
});

test('takes a half-filled output row back, and Redo puts it back', async ({
  designer,
}) => {
  const panel = designer.page.getByRole('tabpanel', { name: 'Properties' });
  const rows = panel.getByRole('textbox', { name: /^Output name/ });

  // The row is left empty, so the writer cannot write the draft and Save is
  // shut. The step is still the person's to undo and redo.
  await panel.getByRole('button', { name: 'Add output' }).click();
  await expect(rows).toHaveCount(1);
  await designer.expectSaveEnabled(false);

  await undo(designer).click();

  await expect(rows).toHaveCount(0);
  await expect(redo(designer)).toBeEnabled();

  await redo(designer).click();

  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toHaveValue('');
  await designer.expectSaveEnabled(false);
});
