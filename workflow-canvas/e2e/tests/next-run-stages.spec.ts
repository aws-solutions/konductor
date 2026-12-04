// SPDX-License-Identifier: Apache-2.0
import { expectNoAccessibilityViolations } from '../support/accessibility';
import { expect, test } from '../support/fixtures';
import {
  answerRunWith,
  consoleLine,
  passed,
  runRow,
  running,
  type RunEventBody,
} from '../support/run-routes';
import type { WorkflowCanvasPage } from '../support/workflow-canvas-page';

const MID_RUN: readonly RunEventBody[] = [
  running(1, 'draft'),
  consoleLine(2, 'draft', 1, 'Reading the goal'),
  passed(3, 'draft'),
  running(4, 'review'),
  consoleLine(5, 'review', 1, 'Reading PLAN.md'),
];

async function ranToSecondStage(canvas: WorkflowCanvasPage): Promise<void> {
  await answerRunWith(canvas.page, MID_RUN, [runRow('running')], {
    finished: false,
  });
  await canvas.selectTab('Run');
  await canvas.startRun();
  await expect(canvas.runStatus).toContainText('Running review.');
}

test('keeps each pre-run row inside its list, so none is clipped', async ({
  canvas,
}) => {
  await canvas.selectTab('Run');
  const list = canvas.page.getByTestId('run-stages-only');
  await expect(list).toBeVisible();

  const overflow = await list.evaluate((section) => {
    const edge = section.querySelector('ul, ol')?.getBoundingClientRect();
    if (!edge) return [Number.NaN];
    return [...section.querySelectorAll('.wf-stages-row')].map(
      (row) => row.getBoundingClientRect().right - edge.right,
    );
  });

  expect(overflow.length).toBeGreaterThan(0);
  for (const past of overflow) expect(past).toBeLessThanOrEqual(0.5);
});

test('lists the stages of the recipe before a run, with none of them run', async ({
  canvas,
}) => {
  await canvas.selectTab('Run');

  const rows = canvas.page.getByTestId('run-stages-only');
  await expect(rows).toBeVisible();
  await expect(canvas.stageRow('draft')).toContainText('No run yet');
  await expect(canvas.stageRow('draft')).toContainText('Nothing has run yet');
  // No run, so no panel to open on a stage, and nothing on a row to press:
  // the keyboard is not sent through one control per stage for nothing.
  await expect(canvas.page.getByTestId('run-stage-panel')).toHaveCount(0);
  await expect(rows.getByRole('button')).toHaveCount(0);
  await expect(
    rows.getByRole('list', { name: 'Stages of this recipe' }),
  ).toBeVisible();
});

test('lists every stage of a run with its state, latest line and time', async ({
  canvas,
}) => {
  await ranToSecondStage(canvas);

  await canvas.stageTab('Stages').click();

  await expect(canvas.stageRow('draft')).toContainText('Passed');
  await expect(canvas.stageRow('draft')).toContainText('Reading the goal');
  await expect(canvas.stageRow('review')).toContainText('Running');
  await expect(canvas.stageRow('review')).toContainText('Reading PLAN.md');
  // The page times what it watched, so the stage it saw work has a figure.
  await expect(canvas.stageRow('review')).toContainText(/\d+:\d\d/);
});

test('picks a stage from its row, as clicking its card does', async ({
  canvas,
}) => {
  await ranToSecondStage(canvas);
  await canvas.stageTab('Stages').click();

  await canvas.stageRow('draft').click();

  // The row picks the stage: its head is the panel's, and its card in the
  // drawing is the selected one.
  await expect(canvas.stageDetail('draft')).toBeVisible();
  await expect(
    canvas.nodeNamed(
      'Stage draft, step 1 of 2, agent k-developer, harness kiro-cli, passed, selected',
    ),
  ).toBeVisible();

  // Its streamed output is on the Agent tab, which the panel comes back to.
  await canvas.stageTab('Agent').click();
  await expect(canvas.stageOutput('draft')).toContainText('Reading the goal');
});

test('marks the open stage as the current row', async ({ canvas }) => {
  await ranToSecondStage(canvas);

  await canvas.stageTab('Stages').click();

  await expect(canvas.stageRow('review')).toHaveAttribute(
    'aria-current',
    'true',
  );
  await expect(canvas.stageRow('draft')).not.toHaveAttribute(
    'aria-current',
    'true',
  );
});

test('reaches a row from the keyboard and picks it with Enter', async ({
  canvas,
}) => {
  await ranToSecondStage(canvas);
  await canvas.stageTab('Stages').click();

  await canvas.stageRow('draft').focus();
  await canvas.page.keyboard.press('Enter');

  await expect(canvas.stageDetail('draft')).toBeVisible();
  // The panel beside the list is not rebuilt for the picked stage, so the
  // row that was pressed still holds the keyboard.
  await expect(canvas.stageRow('draft')).toBeFocused();
});

test('keeps the keyboard on a row that Tab reached, not on the body', async ({
  canvas,
}) => {
  await ranToSecondStage(canvas);
  await canvas.stageTab('Stages').click();
  await canvas.stageTab('Stages').focus();

  const picked = await canvas.tabToStageRow();
  await canvas.page.keyboard.press('Enter');

  await expect(canvas.page.getByTestId(picked)).toBeFocused();
});

test('the Stages list has no axe violations in either mode', async ({
  canvas,
}) => {
  await ranToSecondStage(canvas);
  await canvas.stageTab('Stages').click();
  await expect(canvas.stageRow('draft')).toBeVisible();

  await expectNoAccessibilityViolations(canvas.page);

  await canvas.switchTheme();
  await expect(canvas.stageRow('draft')).toBeVisible();

  await expectNoAccessibilityViolations(canvas.page);
});
