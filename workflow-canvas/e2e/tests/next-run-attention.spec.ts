// SPDX-License-Identifier: Apache-2.0
import { expectNoAccessibilityViolations } from '../support/accessibility';
import { expect, test } from '../support/fixtures';
import { refuseRunsWith } from '../support/run-routes';
import type { WorkflowCanvasPage } from '../support/workflow-canvas-page';

const FIX = 'Run `konductor flow trust hello` in a terminal, then try again.';

// The stub's recipe runs `draft` first, so that is the stage nothing can
// start at and the stage the pattern marks.
const FIRST = 'draft';

/** Asks for a run that the server refuses because the recipe is not trusted. */
async function refusedForTrust(canvas: WorkflowCanvasPage): Promise<void> {
  await refuseRunsWith(canvas.page, 409, {
    error:
      'This recipe is not trusted yet, and flow view cannot ask in its terminal.',
    code: 'trust_required',
    fix: FIX,
  });
  await canvas.selectTab('Run');
  await canvas.startRun();
  await canvas.page.getByTestId('trust-command').waitFor();
}

test('says in three places that the recipe is waiting for the person', async ({
  canvas,
}) => {
  await refusedForTrust(canvas);
  await canvas.page.getByRole('button', { name: 'Close', exact: true }).click();

  // The notice in the floor bar, above the drawing.
  await expect(canvas.attentionNotice).toContainText(
    'This recipe is waiting for you: trust it to run',
  );
  await expect(canvas.attentionAction).toContainText('Trust this recipe');

  // The ribbon on the card of the stage nothing can start at, and no other.
  await expect(canvas.attentionRibbon(FIRST)).toHaveText('waiting for you');
  await expect(canvas.attentionRibbon('review')).toHaveCount(0);
  await expect(canvas.stageCard(FIRST)).toHaveAttribute(
    'data-attention',
    'true',
  );

  // The first row of the Stages list, outlined.
  await expect(canvas.stageRow(FIRST)).toHaveAttribute('data-waiting', 'true');
  await expect(canvas.stageRow(FIRST)).toContainText('waiting for you');
  await expect(
    canvas.page.getByTestId('stages-list').locator('li').first(),
  ).toContainText(FIRST);
});

test('opens the trust dialog again from the notice', async ({ canvas }) => {
  await refusedForTrust(canvas);
  await canvas.page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(canvas.page.getByTestId('trust-dialog')).toBeHidden();

  await canvas.attentionAction.click();

  await expect(canvas.page.getByTestId('trust-dialog')).toBeVisible();
  await expect(canvas.page.getByTestId('trust-command')).toHaveText(
    'konductor flow trust hello',
  );
});

test('opens the trust dialog from the waiting row of the Stages list', async ({
  canvas,
}) => {
  await refusedForTrust(canvas);
  await canvas.page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(canvas.page.getByTestId('trust-dialog')).toBeHidden();

  // The row says the same words as the notice, so pressing it does the same
  // thing. Before a run it is the only row with anything to open.
  await canvas.stageRow(FIRST).click();

  await expect(canvas.page.getByTestId('trust-dialog')).toBeVisible();
  await expect(canvas.page.getByTestId('trust-command')).toHaveText(
    'konductor flow trust hello',
  );
  await expect(
    canvas.page.getByTestId('run-stages-only').getByRole('button'),
  ).toHaveCount(1);
});

test('says what is waiting once, in one sentence', async ({ canvas }) => {
  await refusedForTrust(canvas);

  // The refusal the person is waited on for is announced as the attention
  // sentence alone, in the page's own noun, and the red alert that said the
  // same thing in the server's words is not drawn for it.
  await expect(canvas.runAlert).toHaveText(
    'This recipe is waiting for you: trust it to run',
  );
  await expect(canvas.runError).toHaveCount(0);
  await expect(canvas.runLiveStatus).not.toContainText('waiting for you');
});

test('lays the notice over no card of the drawing, in either mode', async ({
  canvas,
}) => {
  await refusedForTrust(canvas);
  await canvas.page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(canvas.attentionNotice).toBeVisible();

  await canvas.expectNoticeClearOfDrawing();

  await canvas.switchTheme();
  await expect(canvas.attentionNotice).toBeVisible();

  await canvas.expectNoticeClearOfDrawing();
});

test('keeps the glow a steady outline under reduced motion', async ({
  canvas,
}) => {
  await refusedForTrust(canvas);
  await canvas.page.getByRole('button', { name: 'Close', exact: true }).click();

  // The whole suite runs with `reducedMotion: 'reduce'`, so this is the
  // setting the pattern must hold under: the outline stands and nothing moves.
  const body = canvas.stageCard(FIRST).locator('.wf-node-body');
  await expect(body).toHaveCSS('animation-name', 'none');
  await expect(body).toHaveCSS('stroke-width', '3px');
});

test('the waiting-for-you pattern has no axe violations in either mode', async ({
  canvas,
}) => {
  await refusedForTrust(canvas);
  await canvas.page.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(canvas.attentionNotice).toBeVisible();

  await expectNoAccessibilityViolations(canvas.page);

  await canvas.switchTheme();
  await expect(canvas.attentionNotice).toBeVisible();

  await expectNoAccessibilityViolations(canvas.page);
});
