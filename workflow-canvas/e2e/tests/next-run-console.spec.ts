// SPDX-License-Identifier: Apache-2.0
import { expectNoAccessibilityViolations } from '../support/accessibility';
import { expect, test } from '../support/fixtures';
import {
  answerRunWith,
  consoleLine,
  passed,
  runPassed,
  runRow,
  running,
  type RunEventBody,
} from '../support/run-routes';
import type { WorkflowCanvasPage } from '../support/workflow-canvas-page';

// Enough lines for the dock to scroll in the 1280x800 viewport.
const MANY_LINES: readonly RunEventBody[] = [
  running(1, 'draft'),
  ...Array.from({ length: 40 }, (_, index) =>
    consoleLine(index + 2, 'draft', index + 1, `Step ${index + 1} of draft`),
  ),
];

const WHOLE_RUN: readonly RunEventBody[] = [
  ...MANY_LINES,
  passed(42, 'draft'),
  running(43, 'review'),
  consoleLine(44, 'review', 1, 'Reading PLAN.md'),
  passed(45, 'review'),
  runPassed(46),
];

const dock = (canvas: WorkflowCanvasPage) =>
  canvas.page.getByTestId('run-console-dock');
const dockLines = (canvas: WorkflowCanvasPage, stage: string) =>
  canvas.page.getByRole('region', { name: `Console dock of ${stage}` });
const jump = (canvas: WorkflowCanvasPage) =>
  canvas.page.getByTestId('run-console-jump');

async function ranWithLines(canvas: WorkflowCanvasPage): Promise<void> {
  await answerRunWith(canvas.page, MANY_LINES, [runRow('running')], {
    finished: false,
  });
  await canvas.selectTab('Run');
  await canvas.runButton.click();
  await expect(dock(canvas)).toContainText('Console: draft');
}

test('docks the console of the stage at work, with nothing to type into', async ({
  canvas,
}) => {
  await ranWithLines(canvas);

  await expect(dock(canvas)).toContainText('Live only, not saved.');
  await expect(dockLines(canvas, 'draft')).toContainText('Step 1 of draft');
  await expect(dock(canvas).getByRole('textbox')).toHaveCount(0);
});

test('keeps the dock on its last line as lines arrive', async ({ canvas }) => {
  await ranWithLines(canvas);
  const lines = dockLines(canvas, 'draft');

  await expect(lines).toContainText('Step 40 of draft');
  const atEnd = await lines.evaluate(
    (box) => box.scrollHeight - box.clientHeight - box.scrollTop <= 4,
  );

  expect(atEnd).toBe(true);
  await expect(jump(canvas)).toHaveCount(0);
});

test('offers Jump to latest after a scroll up, and goes back on it', async ({
  canvas,
}) => {
  await ranWithLines(canvas);
  const lines = dockLines(canvas, 'draft');

  await lines.evaluate((box) => {
    box.scrollTop = 0;
    box.dispatchEvent(new Event('scroll'));
  });
  await expect(jump(canvas)).toBeVisible();

  await jump(canvas).click();

  await expect(jump(canvas)).toHaveCount(0);
  const atEnd = await lines.evaluate(
    (box) => box.scrollHeight - box.clientHeight - box.scrollTop <= 4,
  );
  expect(atEnd).toBe(true);
});

test('docks the console of the stage picked in the drawing', async ({
  canvas,
}) => {
  await answerRunWith(canvas.page, WHOLE_RUN);
  await canvas.selectTab('Run');
  await canvas.runButton.click();
  await expect(canvas.runStatus).toContainText('Run passed.');

  await canvas.stageCard('review').click();

  await expect(dock(canvas)).toContainText('Console: review');
  await expect(dockLines(canvas, 'review')).toContainText('Reading PLAN.md');

  await canvas.stageCard('draft').click();

  await expect(dock(canvas)).toContainText('Console: draft');
  await expect(dockLines(canvas, 'draft')).toContainText('Step 1 of draft');
});

test('reads one run for the dock and the Console tab alike', async ({
  canvas,
}) => {
  const reads: string[] = [];
  canvas.page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (/^\/api\/runs\/[^/]+\/events$/.test(path)) reads.push(path);
  });
  await answerRunWith(canvas.page, WHOLE_RUN);
  await canvas.selectTab('Run');
  await canvas.runButton.click();
  await expect(canvas.runStatus).toContainText('Run passed.');
  const after = reads.length;

  await canvas.stageTab('Console').click();
  await expect(canvas.stageConsole('draft')).toContainText('Step 1 of draft');
  await expect(dockLines(canvas, 'draft')).toContainText('Step 1 of draft');

  expect(reads.length).toBe(after);
});

test('the console dock has no axe violations in either mode', async ({
  canvas,
}) => {
  await ranWithLines(canvas);

  await expectNoAccessibilityViolations(canvas.page);

  await canvas.switchTheme();
  await expect(dock(canvas)).toContainText('Console: draft');

  await expectNoAccessibilityViolations(canvas.page);
});
