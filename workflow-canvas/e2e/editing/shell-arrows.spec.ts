// SPDX-License-Identifier: Apache-2.0
import { expectNoAccessibilityViolations } from '../support/accessibility';
import { expect, test } from '../support/editing-fixtures';
import type { DesignerPage } from '../support/designer-page';
import type { Locator } from '@playwright/test';

// How far above a card the end of its incoming arrow is taken hold of. The
// dot's own hit area is below this, and a data link crossing the gap is above
// it, so this is the band the arrow's end has to itself.
const ARROW_END_REACH = 10;

// Where something is on the page, which a drag is aimed by.
async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box, 'the element is not on the page').not.toBeNull();
  return box!;
}

// The stage names the drawing stacks, top to bottom.
async function order(designer: DesignerPage): Promise<string[]> {
  const names = await designer.graph
    .locator('.wf-node-stage .wf-node-title')
    .allTextContents();
  return names.map((name) => name.trim());
}

// The stage names the text lists, which the drawing must agree with.
async function inText(designer: DesignerPage): Promise<string[]> {
  await designer.openYaml();
  const text = await designer.page.getByTestId('yaml-text').inputValue();
  await designer.openProperties();
  return [...text.matchAll(/^\s*- name: (.+)$/gm)].map((match) =>
    match[1]!.trim(),
  );
}

async function expectOrder(
  designer: DesignerPage,
  names: string[],
): Promise<void> {
  expect(await order(designer)).toEqual(names);
  expect(await inText(designer)).toEqual(names);
}

// The arrow whose accessible name says which nodes it joins.
function arrow(designer: DesignerPage, from: string, to: string) {
  return designer.graph.locator(
    `.react-flow__edge[aria-label="Run order from ${from} to ${to}"]`,
  );
}

async function pickArrow(
  designer: DesignerPage,
  from: string,
  to: string,
): Promise<void> {
  // An arrow is a line one pixel wide. A click lands in the middle of its box,
  // where React Flow keeps the broad path a pointer can hit. The menu may still
  // be open from an earlier pick, so the arrow's class is what shows it was hit.
  const picked = arrow(designer, from, to);
  await picked.click();
  await expect(picked).toHaveClass(/\bselected\b/);
  await expect(menu(designer)).toBeVisible();
}

const menu = (designer: DesignerPage) =>
  designer.page.getByRole('button', { name: 'Arrow actions' });

const note = (designer: DesignerPage) =>
  designer.page.getByTestId('arrow-note');

function undo(designer: DesignerPage) {
  return designer.page
    .getByTestId('floor-bar')
    .getByRole('button', { name: 'Undo' });
}

// The run-order dot on the top or the bottom edge of a card. It has no
// height of its own, so a drag between two of them is aimed by hand.
function dot(designer: DesignerPage, stage: string, side: 'in' | 'out') {
  return designer.graph
    .locator('.react-flow__node-stage', {
      has: designer.page.getByTestId(`node-stage-${stage}`),
    })
    .locator(`.wf-port-${side}`);
}

async function dragTo(
  designer: DesignerPage,
  from: ReturnType<typeof dot>,
  to: ReturnType<typeof dot>,
): Promise<void> {
  await designer.scrollToDrawing();
  const start = await boxOf(from);
  const end = await boxOf(to);
  const mouse = designer.page.mouse;
  await mouse.move(start.x + start.width / 2, start.y);
  await mouse.down();
  await mouse.move(end.x + end.width / 2, end.y, { steps: 12 });
  await mouse.up();
}

// Three stages, so a stage can be cut out from between two others.
async function withThree(designer: DesignerPage): Promise<void> {
  await designer.add.click();
  await expect(designer.stage('agent-1')).toBeVisible();
  await expectOrder(designer, ['draft', 'review', 'agent-1']);
}

test('offers the actions of a run-order arrow when it is picked', async ({
  designer,
}) => {
  await expect(menu(designer)).toHaveCount(0);

  await pickArrow(designer, 'stage draft', 'stage review');

  await expect(note(designer)).toHaveCount(0);
  await expectNoAccessibilityViolations(designer.page);
});

test('cuts the stage an arrow points at out of its place with Delete', async ({
  designer,
}) => {
  await withThree(designer);

  await pickArrow(designer, 'stage draft', 'stage review');
  await designer.page.keyboard.press('Delete');

  // `review` is out from between `draft` and `agent-1`, and runs last.
  await expectOrder(designer, ['draft', 'agent-1', 'review']);
  await expect(designer.page.getByTestId('designer-live')).toContainText(
    'moved to step 3 of 3',
  );

  await undo(designer).click();

  await expectOrder(designer, ['draft', 'review', 'agent-1']);
});

test('takes Backspace for the same ask', async ({ designer }) => {
  await withThree(designer);

  await pickArrow(designer, 'stage draft', 'stage review');
  await designer.page.keyboard.press('Backspace');

  await expectOrder(designer, ['draft', 'agent-1', 'review']);
});

test('leaves the order alone when Delete lands on another arrow', async ({
  designer,
}) => {
  await withThree(designer);
  await pickArrow(designer, 'stage draft', 'stage review');

  // Shift+Tab walks back to the arrow from the intent, which the screen
  // reader announces. The picked arrow is still draft -> review, and the key
  // has to go to the arrow it was pressed on, not that one.
  await designer.page.keyboard.press('Shift+Tab');
  await expect(arrow(designer, 'intent', 'stage draft')).toBeFocused();
  await designer.page.keyboard.press('Delete');

  await expectOrder(designer, ['draft', 'review', 'agent-1']);
  await expect(note(designer)).toHaveCount(0);
});

test('leaves the order alone when Delete lands on Arrow actions', async ({
  designer,
}) => {
  await withThree(designer);
  await pickArrow(designer, 'stage draft', 'stage review');

  await menu(designer).focus();
  await designer.page.keyboard.press('Delete');

  await expectOrder(designer, ['draft', 'review', 'agent-1']);
});

test('leaves the order alone when Delete lands on a floor-bar button', async ({
  designer,
}) => {
  await withThree(designer);
  await pickArrow(designer, 'stage draft', 'stage review');

  await undo(designer).focus();
  await designer.page.keyboard.press('Delete');

  await expectOrder(designer, ['draft', 'review', 'agent-1']);
});

test('says why when the stage an arrow points at already runs last', async ({
  designer,
}) => {
  await pickArrow(designer, 'stage draft', 'stage review');

  await designer.page.keyboard.press('Delete');

  await expect(note(designer)).toContainText('`review` already runs last.');
  await expectOrder(designer, ['draft', 'review']);
  await expectNoAccessibilityViolations(designer.page);
});

test('moves the stage to the end from the arrow’s menu', async ({
  designer,
}) => {
  await withThree(designer);
  await pickArrow(designer, 'stage draft', 'stage review');

  await menu(designer).click();
  await designer.page
    .getByRole('menuitem', { name: 'Move review to the end' })
    .click();

  await expectOrder(designer, ['draft', 'agent-1', 'review']);
});

test('runs the stage after another one from the arrow’s menu', async ({
  designer,
}) => {
  await withThree(designer);
  await pickArrow(designer, 'intent', 'stage draft');

  // The arrow from the intent points at `draft`, so the menu moves `draft`.
  // The stages to run it after are a group of the menu, under that heading.
  await menu(designer).click();
  await expect(designer.page.getByText('Move draft after...')).toBeVisible();
  await designer.page.getByRole('menuitem', { name: 'agent-1' }).click();

  await expectOrder(designer, ['review', 'agent-1', 'draft']);
});

test('runs a stage right after another by joining their run-order dots', async ({
  designer,
}) => {
  await withThree(designer);

  await dragTo(
    designer,
    dot(designer, 'draft', 'out'),
    dot(designer, 'agent-1', 'in'),
  );

  await expectOrder(designer, ['draft', 'agent-1', 'review']);
  await expect(designer.page.getByTestId('designer-live')).toContainText(
    'moved to step 2 of 3',
  );
});

test('runs a stage first by joining the intent to it', async ({ designer }) => {
  await dragTo(
    designer,
    designer.graph.locator('.react-flow__node-intent').locator('.wf-port-out'),
    dot(designer, 'review', 'in'),
  );

  await expectOrder(designer, ['review', 'draft']);

  await undo(designer).click();

  await expectOrder(designer, ['draft', 'review']);
});

test('moves the stage when the end of an arrow is dragged onto another card', async ({
  designer,
}) => {
  await withThree(designer);
  await designer.scrollToDrawing();
  const end = await boxOf(dot(designer, 'review', 'in'));
  const onto = await boxOf(dot(designer, 'agent-1', 'in'));

  // The arrow draft -> review, taken by its end and dropped on agent-1, says
  // agent-1 runs right after draft. The grab is just above the card, where
  // the end of the arrow is: clear of the dot's own hit area below it and of
  // whatever else crosses the gap higher up.
  const mouse = designer.page.mouse;
  await mouse.move(end.x + end.width / 2, end.y - ARROW_END_REACH);
  await mouse.down();
  await mouse.move(onto.x + onto.width / 2, onto.y, { steps: 12 });
  await mouse.up();

  await expectOrder(designer, ['draft', 'agent-1', 'review']);
});

test('refuses an arrow move that would leave a stage reading a later one', async ({
  designer,
}) => {
  const panel = designer.page.getByRole('tabpanel', { name: 'Properties' });
  await panel.getByRole('button', { name: 'Add output' }).click();
  await panel.getByRole('textbox', { name: 'Output name 1' }).fill('notes');
  await panel.getByRole('textbox', { name: 'Output path 1' }).fill('notes.md');
  await panel.getByRole('button', { name: 'Link output to...' }).click();
  await designer.page.getByRole('menuitem', { name: 'review' }).click();
  await expect(designer.stage('review')).toBeVisible();

  // `review` reads `{draft.notes}`, so `draft` cannot be made to run after it.
  await pickArrow(designer, 'intent', 'stage draft');
  await menu(designer).click();
  await designer.page.getByRole('menuitem', { name: 'review' }).click();

  await expect(note(designer)).toContainText('`review` reads `{draft.notes}`');
  await expectOrder(designer, ['draft', 'review']);
});

test('picks an arrow with the keyboard and works its menu', async ({
  designer,
}) => {
  await withThree(designer);
  await arrow(designer, 'stage draft', 'stage review').focus();

  await designer.page.keyboard.press('Enter');

  await expect(menu(designer)).toBeVisible();
  await menu(designer).focus();
  await designer.page.keyboard.press('Enter');
  await designer.page
    .getByRole('menuitem', { name: 'Move review to the end' })
    .click();

  await expectOrder(designer, ['draft', 'agent-1', 'review']);
});

test('leaves the data links to the side dots', async ({ designer }) => {
  // A run-order dot draws no data link: joining two of them reorders, and the
  // summary still counts no output link.
  await dragTo(
    designer,
    dot(designer, 'draft', 'out'),
    dot(designer, 'review', 'in'),
  );

  await expect(designer.page.getByTestId('floor-summary')).toHaveText(
    'recipe · 2 stages · 0 output links',
  );
});

test('draws the arrow into a stage just added, and after a reorder', async ({
  designer,
}) => {
  await expect(arrow(designer, 'stage review', 'stage agent-1')).toHaveCount(0);

  await designer.add.click();

  // The stage that was last has gained a run-order out dot, and the arrow
  // from it to the new stage is drawn.
  await expect(arrow(designer, 'stage review', 'stage agent-1')).toHaveCount(1);

  await designer.page
    .getByRole('tabpanel', { name: 'Properties' })
    .getByRole('button', { name: 'Move up' })
    .click();

  await expectOrder(designer, ['draft', 'agent-1', 'review']);
  await expect(arrow(designer, 'stage agent-1', 'stage review')).toHaveCount(1);
});

// Draws a data link from `draft.notes` to `review`, which is the recipe shape
// a run-order drag has to keep working on.
async function withDataLink(designer: DesignerPage): Promise<void> {
  const panel = designer.page.getByRole('tabpanel', { name: 'Properties' });
  await panel.getByRole('button', { name: 'Add output' }).click();
  await panel.getByRole('textbox', { name: 'Output name 1' }).fill('notes');
  await panel.getByRole('textbox', { name: 'Output path 1' }).fill('notes.md');
  await panel.getByRole('button', { name: 'Link output to...' }).click();
  await designer.page.getByRole('menuitem', { name: 'review' }).click();
  await expect(designer.page.getByTestId('floor-summary')).toHaveText(
    'recipe · 2 stages · 1 output link',
  );
}

test('reconnects a run-order arrow on a recipe that has a data link', async ({
  designer,
}) => {
  await withDataLink(designer);
  await designer.add.click();
  await expectOrder(designer, ['draft', 'review', 'agent-1']);

  // The end of draft -> review, dropped on agent-1, says agent-1 runs right
  // after draft. The data link is not in the way of it.
  await designer.scrollToDrawing();
  const end = await boxOf(dot(designer, 'review', 'in'));
  const onto = await boxOf(dot(designer, 'agent-1', 'in'));
  const mouse = designer.page.mouse;
  await mouse.move(end.x + end.width / 2, end.y - ARROW_END_REACH);
  await mouse.down();
  await mouse.move(onto.x + onto.width / 2, onto.y, { steps: 12 });
  await mouse.up();

  await expectOrder(designer, ['draft', 'agent-1', 'review']);
  await expect(designer.page.getByTestId('floor-summary')).toHaveText(
    'recipe · 3 stages · 1 output link',
  );
});

test('offers no end to drag on a data link', async ({ designer }) => {
  await withDataLink(designer);
  const link = designer.graph.locator('.react-flow__edge.wf-data-edge');
  const arrowToReview = arrow(designer, 'stage draft', 'stage review');

  // A data link is drawn from the prompt that names the output, so neither
  // end of it moves a stage and neither end is offered to drag. An arrow is,
  // at both ends.
  await expect(link).toHaveCount(1);
  await expect(link.locator('[class*="edgeupdater"]')).toHaveCount(0);
  await expect(arrowToReview.locator('[class*="edgeupdater"]')).toHaveCount(2);
});

async function refuseThenPickAnother(designer: DesignerPage): Promise<void> {
  await withDataLink(designer);
  await designer.add.click();

  // `review` reads `{draft.notes}`, so `draft` cannot be made to run after it.
  await pickArrow(designer, 'intent', 'stage draft');
  await menu(designer).click();
  await designer.page.getByRole('menuitem', { name: 'review' }).click();
  await expect(note(designer)).toContainText('`review` reads `{draft.notes}`');

  await pickArrow(designer, 'stage review', 'stage agent-1');
}

test('leaves a refusal beside its own arrow and no other', async ({
  designer,
}) => {
  await refuseThenPickAnother(designer);

  await expect(note(designer)).toHaveCount(0);
});

test.describe('on a short window', () => {
  test.use({ viewport: { width: 1280, height: 640 } });

  test('picks an arrow that starts below the window', async ({ designer }) => {
    await refuseThenPickAnother(designer);

    await expect(note(designer)).toHaveCount(0);
  });
});

test('says why Delete does nothing while the recipe takes no change', async ({
  designer,
}) => {
  // Typing over the whole text freezes every change to the stages.
  await designer.openYaml();
  const box = designer.page.getByTestId('yaml-text');
  await box.fill(`${await box.inputValue()}# typed over\n`);
  await expect(designer.page.getByTestId('stage-keys-frozen')).toBeVisible();
  await designer.openProperties();

  await pickArrow(designer, 'stage draft', 'stage review');
  await designer.page.keyboard.press('Delete');

  // The key is answered rather than swallowed: the reason is beside the arrow
  // and in the live region.
  await expect(note(designer)).toContainText('You edited the YAML.');
  await expect(designer.page.getByTestId('designer-live')).toContainText(
    'You edited the YAML.',
  );
  await expectOrder(designer, ['draft', 'review']);
});
