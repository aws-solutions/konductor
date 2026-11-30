// SPDX-License-Identifier: Apache-2.0
import type { Locator } from '@playwright/test';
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

// Answers the events of the run again, so the next long poll brings more of
// them: a route registered later wins over the one of `answerRunWith`.
async function thenAnswerWith(
  canvas: WorkflowCanvasPage,
  events: readonly RunEventBody[],
): Promise<void> {
  await canvas.page.route('**/api/runs/*/events*', (route) =>
    route.fulfill({
      json: { events, next: events.at(-1)?.seq ?? 0, finished: false },
    }),
  );
}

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

// Whether the box shows its last line, as the follow rule reads it.
const atEnd = (lines: Locator) =>
  lines.evaluate(
    (box) => box.scrollHeight - box.clientHeight - box.scrollTop <= 4,
  );

// Scrolls the box to its first line, as a person reading back does. The box
// has to be taller than its window for that to move anything, so this waits
// for the lines to be laid out, and sends the scroll event with the move: a
// `scrollTop` written from script fires none of its own in every browser.
async function scrollToFirstLine(lines: Locator): Promise<void> {
  await expect(lines).toContainText('Step 40 of draft');
  await expect
    .poll(() => lines.evaluate((box) => box.scrollHeight > box.clientHeight))
    .toBe(true);
  await lines.evaluate((box) => {
    box.scrollTop = 0;
    box.dispatchEvent(new Event('scroll'));
  });
}

test('follows the lines that arrive after it is already scrolling', async ({
  canvas,
}) => {
  await ranWithLines(canvas);
  const lines = dockLines(canvas, 'draft');
  await expect(lines).toContainText('Step 40 of draft');
  expect(await atEnd(lines)).toBe(true);

  // A later poll brings more lines; the box must come with them.
  await thenAnswerWith(canvas, [
    ...MANY_LINES,
    ...Array.from({ length: 10 }, (_, index) =>
      consoleLine(
        index + 42,
        'draft',
        index + 41,
        `Step ${index + 41} of draft`,
      ),
    ),
  ]);

  await expect(lines).toContainText('Step 50 of draft');
  expect(await atEnd(lines)).toBe(true);
  await expect(jump(canvas)).toHaveCount(0);
});

test('stops following once the person has scrolled up, then follows again', async ({
  canvas,
}) => {
  await ranWithLines(canvas);
  const lines = dockLines(canvas, 'draft');

  await scrollToFirstLine(lines);
  await expect(jump(canvas)).toBeVisible();
  const held = await lines.evaluate((box) => box.scrollTop);

  // More lines arrive while the person reads an earlier one.
  await thenAnswerWith(canvas, [
    ...MANY_LINES,
    ...Array.from({ length: 10 }, (_, index) =>
      consoleLine(
        index + 42,
        'draft',
        index + 41,
        `Step ${index + 41} of draft`,
      ),
    ),
  ]);
  await expect(lines).toContainText('Step 50 of draft');

  expect(await lines.evaluate((box) => box.scrollTop)).toBe(held);
  expect(await atEnd(lines)).toBe(false);

  await jump(canvas).click();

  expect(await atEnd(lines)).toBe(true);
  await expect(jump(canvas)).toHaveCount(0);
});

test('keeps the keyboard on the lines after a jump from the keyboard', async ({
  canvas,
}) => {
  await ranWithLines(canvas);
  const lines = dockLines(canvas, 'draft');
  await scrollToFirstLine(lines);
  const control = jump(canvas);
  await expect(control).toBeVisible();
  await control.focus();

  await canvas.page.keyboard.press('Enter');

  // The control takes itself off the page once the box follows again, so the
  // focus has to be somewhere a keyboard can read the lines from.
  await expect(control).toHaveCount(0);
  await expect(lines).toBeFocused();
});

// The box of lines takes its colours, its edge and its focus ring from the
// shared pane scope, all of which it loses if it is mounted outside it.
async function expectDressedAndRinged(
  canvas: WorkflowCanvasPage,
  lines: Locator,
): Promise<void> {
  // Chromium paints a :focus-visible ring only once the page has seen a key,
  // so give it one before reaching the box.
  await canvas.page.keyboard.press('Tab');
  await lines.focus();

  await expect(lines).not.toHaveCSS('outline-style', 'none');
  await expect(lines).not.toHaveCSS('border-style', 'none');
  await expect(lines).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
}

test('shows where the keyboard is in the dock, in either mode', async ({
  canvas,
}) => {
  await ranWithLines(canvas);
  const lines = dockLines(canvas, 'draft');

  await expectDressedAndRinged(canvas, lines);

  await canvas.switchTheme();
  await expect(dock(canvas)).toContainText('Console: draft');

  await expectDressedAndRinged(canvas, lines);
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

  expect(reads).toHaveLength(after);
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
