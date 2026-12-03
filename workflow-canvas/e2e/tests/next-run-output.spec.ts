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

// Enough lines for the output box to scroll in the 1280x800 viewport.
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

const box = (canvas: WorkflowCanvasPage) =>
  canvas.page.getByTestId('run-harness-output');
const jump = (canvas: WorkflowCanvasPage) =>
  canvas.page.getByTestId('run-output-jump');

async function ranWithLines(canvas: WorkflowCanvasPage): Promise<void> {
  await answerRunWith(canvas.page, MANY_LINES, [runRow('running')], {
    finished: false,
  });
  await canvas.selectTab('Run');
  await canvas.startRun();
  await expect(canvas.stageOutput('draft')).toBeVisible();
}

test('streams the output of the stage at work, with nothing to type into', async ({
  canvas,
}) => {
  await ranWithLines(canvas);

  await expect(box(canvas)).toContainText('Live only, not saved.');
  await expect(canvas.stageOutput('draft')).toContainText('Step 1 of draft');
  await expect(box(canvas).getByRole('textbox')).toHaveCount(0);
});

test('names the stage, its state and what it is doing above the output', async ({
  canvas,
}) => {
  await ranWithLines(canvas);

  await expect(canvas.page.getByText('Agent view')).toBeVisible();
  await expect(canvas.stageState('draft')).toHaveText('Running');
  await expect(canvas.stageTile('Doing now')).toContainText('Step 40 of draft');
  await expect(canvas.stageTile('Harness')).toContainText('kiro-cli');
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
  const lines = canvas.stageOutput('draft');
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
  const lines = canvas.stageOutput('draft');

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
  const lines = canvas.stageOutput('draft');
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

test('keeps the keyboard on the lines when the box lands at its end on its own', async ({
  canvas,
}) => {
  await ranWithLines(canvas);
  const lines = canvas.stageOutput('draft');
  await scrollToFirstLine(lines);
  const control = jump(canvas);
  await control.focus();

  // The box can reach its end with no press of the control, as when the
  // lines stop overflowing; the scroll event is what the box acts on.
  await lines.evaluate((box) => {
    box.scrollTop = box.scrollHeight;
    box.dispatchEvent(new Event('scroll'));
  });

  await expect(control).toHaveCount(0);
  await expect(lines).toBeFocused();
});

// The draft scrolled up with the keyboard on Jump to latest, as a person
// reading back leaves it, before the run moves on to `review`.
async function onJumpWhenRunMovesOn(
  canvas: WorkflowCanvasPage,
  review: readonly RunEventBody[],
): Promise<void> {
  await ranWithLines(canvas);
  await scrollToFirstLine(canvas.stageOutput('draft'));
  await jump(canvas).focus();
  await thenAnswerWith(canvas, [
    ...MANY_LINES,
    passed(42, 'draft'),
    running(43, 'review'),
    ...review,
  ]);
  await expect(canvas.stageDetail('review')).toBeVisible();
  await expect(jump(canvas)).toHaveCount(0);
}

test('hands the keyboard on Jump to latest to the lines of the next stage', async ({
  canvas,
}) => {
  await onJumpWhenRunMovesOn(canvas, [
    consoleLine(44, 'review', 1, 'Reading PLAN.md'),
  ]);

  await expect(canvas.stageOutput('review')).toBeFocused();
});

test('keeps the keyboard in the output box when the run moves on', async ({
  canvas,
}) => {
  await answerRunWith(
    canvas.page,
    [running(1, 'draft'), consoleLine(2, 'draft', 1, 'Writing PLAN.md')],
    [runRow('running')],
    { finished: false },
  );
  await canvas.selectTab('Run');
  await canvas.startRun();
  await canvas.stageOutput('draft').focus();

  await thenAnswerWith(canvas, [
    running(1, 'draft'),
    consoleLine(2, 'draft', 1, 'Writing PLAN.md'),
    passed(3, 'draft'),
    running(4, 'review'),
    consoleLine(5, 'review', 1, 'Reading PLAN.md'),
  ]);

  await expect(canvas.stageOutput('review')).toBeFocused();
});

test('hands the keyboard in the output box to the title when the next stage is quiet', async ({
  canvas,
}) => {
  await answerRunWith(
    canvas.page,
    [running(1, 'draft'), consoleLine(2, 'draft', 1, 'Writing PLAN.md')],
    [runRow('running')],
    { finished: false },
  );
  await canvas.selectTab('Run');
  await canvas.startRun();
  await canvas.stageOutput('draft').focus();

  await thenAnswerWith(canvas, [
    running(1, 'draft'),
    consoleLine(2, 'draft', 1, 'Writing PLAN.md'),
    passed(3, 'draft'),
    running(4, 'review'),
  ]);
  await expect(canvas.stageDetail('review')).toBeVisible();

  await expect(
    box(canvas).getByRole('heading', { name: 'Harness output' }),
  ).toBeFocused();
});

test('hands the keyboard on Jump to latest to the title while the next stage is quiet', async ({
  canvas,
}) => {
  await onJumpWhenRunMovesOn(canvas, []);

  await expect(
    box(canvas).getByRole('heading', { name: 'Harness output' }),
  ).toBeFocused();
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

test('shows where the keyboard is in the output box, in either mode', async ({
  canvas,
}) => {
  await ranWithLines(canvas);
  const lines = canvas.stageOutput('draft');

  await expectDressedAndRinged(canvas, lines);

  await canvas.switchTheme();
  await expect(lines).toBeVisible();

  await expectDressedAndRinged(canvas, lines);
});

test('streams the output of the stage picked in the drawing', async ({
  canvas,
}) => {
  await answerRunWith(canvas.page, WHOLE_RUN);
  await canvas.selectTab('Run');
  await canvas.startRun();
  await expect(canvas.runStatus).toContainText('Run passed.');

  await canvas.stageCard('review').click();

  await expect(canvas.stageDetail('review')).toBeVisible();
  await expect(canvas.stageOutput('review')).toContainText('Reading PLAN.md');

  await canvas.stageCard('draft').click();

  await expect(canvas.stageDetail('draft')).toBeVisible();
  await expect(canvas.stageOutput('draft')).toContainText('Step 1 of draft');
});

test('reads the run once: the cards and the panel share those lines', async ({
  canvas,
}) => {
  const reads: string[] = [];
  canvas.page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (/^\/api\/runs\/[^/]+\/events$/.test(path)) reads.push(path);
  });
  await answerRunWith(canvas.page, WHOLE_RUN);
  await canvas.selectTab('Run');
  await canvas.startRun();
  await expect(canvas.runStatus).toContainText('Run passed.');
  const after = reads.length;

  await canvas.stageCard('draft').click();
  await expect(canvas.stageOutput('draft')).toContainText('Step 1 of draft');
  await expect(canvas.stageCardLines('draft')).toContainText(
    'Step 40 of draft',
  );
  await canvas.stageTab('YAML').click();
  await canvas.stageTab('Agent').click();

  // One source: switching stage and tab fetches nothing of its own, and the
  // old console dock along the foot is gone.
  expect(reads).toHaveLength(after);
  await expect(canvas.page.getByTestId('run-console-dock')).toHaveCount(0);
  await expect(box(canvas)).toHaveCount(1);
});

test('the Agent view has no axe violations in either mode', async ({
  canvas,
}) => {
  await ranWithLines(canvas);

  await expectNoAccessibilityViolations(canvas.page);

  await canvas.switchTheme();
  await expect(canvas.stageOutput('draft')).toBeVisible();

  await expectNoAccessibilityViolations(canvas.page);
});
