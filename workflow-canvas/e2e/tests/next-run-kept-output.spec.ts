// SPDX-License-Identifier: Apache-2.0
import { expectNoAccessibilityViolations } from '../support/accessibility';
import { expect, openWithout, test } from '../support/fixtures';
import {
  answerKeptOutputWith,
  answerRunWith,
  consoleLine,
  passed,
  runPassed,
  runRow,
  running,
  type RunEventBody,
} from '../support/run-routes';
import type { WorkflowCanvasPage } from '../support/workflow-canvas-page';

const RUN_ID = '20261024-0412-a7b3c';

const WHOLE_RUN: readonly RunEventBody[] = [
  running(1, 'draft'),
  consoleLine(2, 'draft', 1, 'Reading the goal'),
  passed(3, 'draft'),
  running(4, 'review'),
  passed(5, 'review'),
  runPassed(6),
];

async function ranThenPickDraft(canvas: WorkflowCanvasPage): Promise<void> {
  await canvas.selectTab('Run');
  await canvas.startRun();
  await expect(canvas.runStatus).toContainText('Run passed.', {
    timeout: 30_000,
  });
  await canvas.stageCard('draft').click();
}

test('shows the output a stage kept under a label for each kind', async ({
  canvas,
}) => {
  await answerRunWith(canvas.page, WHOLE_RUN, [runRow('passed')]);
  await answerKeptOutputWith(canvas.page, [
    { kind: 'final', text: 'Wrote DRAFT.md with a greeting.' },
    { kind: 'stderr', text: 'warning: README.md was read twice' },
    { kind: 'tool', text: 'fs_write DRAFT.md' },
  ]);
  await ranThenPickDraft(canvas);

  const kept = canvas.keptOutput('draft');
  await expect(kept).toContainText('Final message');
  await expect(kept).toContainText('Wrote DRAFT.md with a greeting.');
  await expect(kept).toContainText('Error output');
  await expect(kept).toContainText('fs_write DRAFT.md');
  // The live lines stay beside it.
  await expect(canvas.stageOutput('draft')).toContainText('Reading the goal');
  await expectNoAccessibilityViolations(canvas.page);
});

test('reads it again for a past run opened from Runs', async ({ canvas }) => {
  await answerRunWith(canvas.page, WHOLE_RUN, [runRow('passed')]);
  await answerKeptOutputWith(canvas.page, [
    { kind: 'final', text: 'Wrote DRAFT.md with a greeting.' },
  ]);
  await ranThenPickDraft(canvas);
  await expect(canvas.keptOutput('draft')).toBeVisible();

  await canvas.selectTab('Runs');
  await canvas.page.getByRole('button', { name: `Open run ${RUN_ID}` }).click();
  await canvas.stageCard('draft').click();

  await expect(canvas.keptOutput('draft')).toContainText(
    'Wrote DRAFT.md with a greeting.',
  );
});

test('says quietly that a stage kept no output', async ({ canvas }) => {
  await answerRunWith(canvas.page, WHOLE_RUN, [runRow('passed')]);
  await ranThenPickDraft(canvas);

  const section = canvas.page.getByTestId('run-kept-output');
  await expect(section).toContainText('This stage kept no output.');
  await expect(section.getByRole('alert')).toHaveCount(0);
  await expect(section.locator('[aria-live]')).toHaveCount(0);
});

test('reads none on a server that does not serve it', async ({ page }) => {
  const canvas = await openWithout(page, ['getStageOutput']);
  const reads: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/output')) reads.push(request.url());
  });
  await answerRunWith(page, WHOLE_RUN, [runRow('passed')]);
  await ranThenPickDraft(canvas);

  await expect(canvas.stageOutput('draft')).toContainText('Reading the goal');
  await expect(page.getByTestId('run-kept-output')).toHaveCount(0);
  expect(reads).toEqual([]);
});

// No route of the test answers here, so the stub or the real server runs the
// recipe and keeps what its stages gave back.
test('reads what a stage of a real run kept, and again after a reload', async ({
  canvas,
}) => {
  await ranThenPickDraft(canvas);
  await expect(canvas.keptOutput('draft')).toContainText('Final message');

  await canvas.page.reload();
  await canvas.expectWorkflowDrawn();
  await canvas.selectTab('Runs');
  await canvas.page
    .getByRole('button', { name: /^Open run / })
    .first()
    .click();
  await canvas.stageCard('draft').click();

  await expect(canvas.keptOutput('draft')).toContainText('Final message');
});
