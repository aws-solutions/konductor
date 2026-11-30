// SPDX-License-Identifier: Apache-2.0
import { expectNoAccessibilityViolations } from '../support/accessibility';
import { expect, test } from '../support/fixtures';
import {
  answerRunWith,
  blocked,
  consoleLine,
  passed,
  runFinished,
  runPassed,
  runRow,
  running,
  type RunEventBody,
} from '../support/run-routes';
import type { WorkflowCanvasPage } from '../support/workflow-canvas-page';

const WHOLE_RUN: readonly RunEventBody[] = [
  running(1, 'draft'),
  consoleLine(2, 'draft', 1, 'Reading the goal'),
  passed(3, 'draft'),
  running(4, 'review'),
  consoleLine(5, 'review', 1, 'Reading PLAN.md'),
  passed(6, 'review'),
  runPassed(7),
];

const tab = (canvas: WorkflowCanvasPage, name: string) =>
  canvas.page.getByRole('tab', { name });
const tabPanel = (canvas: WorkflowCanvasPage, name: string) =>
  canvas.page.getByRole('tabpanel', { name });

// Runs the whole run and waits for it to pass, with `draft` picked.
async function ranToEnd(canvas: WorkflowCanvasPage): Promise<void> {
  await answerRunWith(canvas.page, WHOLE_RUN);
  await canvas.selectTab('Run');
  await canvas.runButton.click();
  await expect(canvas.runStatus).toContainText('Run passed.');
  await canvas.stageCard('draft').click();
}

test('counts the passed stages and the one at work above the drawing', async ({
  canvas,
}) => {
  await answerRunWith(
    canvas.page,
    [running(1, 'draft'), passed(2, 'draft'), running(3, 'review')],
    [runRow('running')],
    { finished: false },
  );
  await canvas.selectTab('Run');

  await canvas.runButton.click();

  await expect(canvas.page.getByTestId('run-count-passed')).toHaveText(
    '1 of 2 passed',
  );
  await expect(canvas.page.getByTestId('run-count-working')).toHaveText(
    '1 working',
  );
  await expect(canvas.page.getByTestId('run-count-blocked')).toHaveCount(0);
});

test('counts the stage that stopped the run', async ({ canvas }) => {
  await answerRunWith(canvas.page, [
    blocked(1, 'draft', 'RESULT_MISSING'),
    runFinished(2, 'halted'),
  ]);
  await canvas.selectTab('Run');

  await canvas.runButton.click();

  await expect(canvas.page.getByTestId('run-count-blocked')).toHaveText(
    '1 blocked',
  );
  await expect(canvas.page.getByTestId('run-count-working')).toHaveCount(0);
});

test('opens the picked stage on its agent, and moves between its tabs', async ({
  canvas,
}) => {
  await ranToEnd(canvas);

  await expect(tab(canvas, 'Agent')).toHaveAttribute('aria-selected', 'true');
  await expect(tabPanel(canvas, 'Agent')).toContainText('k-developer');
  await expect(tabPanel(canvas, 'Agent')).toContainText('kiro-cli');

  await tab(canvas, 'Console').click();
  await expect(tabPanel(canvas, 'Console')).toContainText('Reading the goal');

  await tab(canvas, 'Output').click();
  await expect(tabPanel(canvas, 'Output')).toContainText(
    'This stage declares no output.',
  );

  await tab(canvas, 'YAML').click();
  await expect(tabPanel(canvas, 'YAML')).toContainText('- name: draft');
  await expect(tabPanel(canvas, 'YAML')).toContainText('Read-only.');
  await expect(tabPanel(canvas, 'YAML').getByRole('textbox')).toHaveCount(0);
});

test('reaches the tabs of the picked stage from the keyboard', async ({
  canvas,
}) => {
  await ranToEnd(canvas);

  await tab(canvas, 'Agent').focus();
  await canvas.page.keyboard.press('ArrowRight');
  await expect(tab(canvas, 'Console')).toHaveAttribute('aria-selected', 'true');
  await canvas.page.keyboard.press('ArrowRight');
  await expect(tab(canvas, 'Output')).toHaveAttribute('aria-selected', 'true');
  await canvas.page.keyboard.press('ArrowRight');
  await expect(tab(canvas, 'YAML')).toHaveAttribute('aria-selected', 'true');
  await expect(tabPanel(canvas, 'YAML')).toContainText('- name: draft');
});

test('follows the pick in the drawing with the panel of that stage', async ({
  canvas,
}) => {
  await ranToEnd(canvas);
  await tab(canvas, 'YAML').click();
  await expect(tabPanel(canvas, 'YAML')).toContainText('- name: draft');

  await canvas.stageCard('review').click();

  await expect(canvas.stageDetail('review')).toContainText('State: Passed');
  // The tab that was chosen stays chosen, on the stage now picked.
  await expect(tabPanel(canvas, 'YAML')).toContainText('- name: review');
  await tab(canvas, 'Agent').click();
  await expect(tabPanel(canvas, 'Agent')).toContainText('k-quality-assurance');
});

test('the run panel has no axe violations in either mode', async ({
  canvas,
}) => {
  await ranToEnd(canvas);
  await tab(canvas, 'YAML').click();
  await expect(tabPanel(canvas, 'YAML')).toContainText('- name: draft');

  await expectNoAccessibilityViolations(canvas.page);

  await canvas.switchTheme();
  await expect(tabPanel(canvas, 'YAML')).toContainText('- name: draft');

  await expectNoAccessibilityViolations(canvas.page);
});
