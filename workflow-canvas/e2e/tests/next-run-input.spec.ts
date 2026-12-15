// SPDX-License-Identifier: Apache-2.0
import { expectNoAccessibilityViolations } from '../support/accessibility';
import {
  expect,
  openTypingOn,
  openWithout,
  test,
  typingOn,
} from '../support/fixtures';
import {
  answerRunWith,
  consoleLine,
  runBody,
  runRow,
  running,
  type RunEventBody,
} from '../support/run-routes';
import type { WorkflowCanvasPage } from '../support/workflow-canvas-page';

const INPUT = '**/api/runs/*/stages/*/input';

const DRAFT_AT_WORK: readonly RunEventBody[] = [
  running(1, 'draft'),
  consoleLine(2, 'draft', 1, 'Reading the goal'),
];

/** The time limit of the stage, four minutes and 59 seconds after the run starts. */
const ENDS_AT = '2026-10-24T04:17:04Z';

/**
 * Starts a run whose `draft` stage is at work, with the run read answering
 * `input_open` on it as `open` says. Registered after `answerRunWith`, so it
 * wins over that helper's read of the run.
 */
async function runWithDraftAtWork(
  canvas: WorkflowCanvasPage,
  open = true,
): Promise<void> {
  await answerRunWith(canvas.page, DRAFT_AT_WORK, [runRow('running')], {
    finished: false,
  });
  await canvas.page.route('**/api/runs/*', (route) =>
    route.fulfill({
      json: runBody({
        draft: open
          ? { status: 'running', input_open: true, input_ends_at: ENDS_AT }
          : { status: 'running' },
        review: { status: 'pending' },
      }),
    }),
  );
  await canvas.selectTab('Run');
  await canvas.startRun();
  await expect(canvas.stageOutput('draft')).toContainText('Reading the goal');
}

const box = (canvas: WorkflowCanvasPage) =>
  canvas.page.getByRole('textbox', { name: 'Message to the agent of draft' });
const inputStatus = (canvas: WorkflowCanvasPage) =>
  canvas.page.getByTestId('run-stage-input-status');
const inputArea = (canvas: WorkflowCanvasPage) =>
  canvas.page.getByTestId('run-stage-input');

test('sends a message on Enter, and shows it once, as the line the server streams back', async ({
  page,
}) => {
  const canvas = await openTypingOn(page, 'draft');
  const sent: unknown[] = [];
  await page.route(INPUT, async (route) => {
    sent.push(route.request().postDataJSON());
    // The server streams the message back as an `[input]` console line.
    await page.route('**/api/runs/*/events*', (events) =>
      events.fulfill({
        json: {
          events: [
            ...DRAFT_AT_WORK,
            consoleLine(3, 'draft', 2, '[input] Also cover the error path.'),
          ],
          next: 3,
          finished: false,
        },
      }),
    );
    await route.fulfill({ status: 202, json: { queued: 0 } });
  });
  await runWithDraftAtWork(canvas);
  await expect(box(canvas)).toBeEditable();

  await box(canvas).fill('Also cover the error path.');
  await box(canvas).press('Enter');

  await expect(inputStatus(canvas)).toHaveText(
    'Sent. The agent gets it when its current step ends.',
  );
  expect(sent).toEqual([{ text: 'Also cover the error path.' }]);
  await expect(box(canvas)).toHaveValue('');
  await expect(box(canvas)).toBeFocused();
  await expect(
    canvas.stageOutput('draft').getByText('[input] Also cover the error path.'),
  ).toHaveCount(1);
  await expect(inputArea(canvas)).not.toContainText('Also cover');
});

test('adds a line on Shift+Enter, and says how many messages wait ahead', async ({
  page,
}) => {
  const canvas = await openTypingOn(page, 'draft');
  const sent: unknown[] = [];
  await page.route(INPUT, async (route) => {
    sent.push(route.request().postDataJSON());
    await route.fulfill({ status: 202, json: { queued: 1 } });
  });
  await runWithDraftAtWork(canvas);

  await box(canvas).fill('one');
  await box(canvas).press('Shift+Enter');
  await box(canvas).pressSequentially('two');
  await canvas.page.getByTestId('run-stage-input-send').click();

  await expect(inputStatus(canvas)).toHaveText(
    'Queued behind 1 message. They all reach the agent when its current step ends.',
  );
  expect(sent).toEqual([{ text: 'one\ntwo' }]);
  await expect(box(canvas)).toBeFocused();
});

test('refuses a message that starts with a slash on the page, with the server sentence', async ({
  page,
}) => {
  const canvas = await openTypingOn(page, 'draft');
  let calls = 0;
  await page.route(INPUT, async (route) => {
    calls += 1;
    await route.fulfill({ status: 202, json: { queued: 0 } });
  });
  await runWithDraftAtWork(canvas);

  await box(canvas).fill('/compact');
  await box(canvas).press('Enter');

  await expect(inputStatus(canvas)).toHaveText(
    'A typed message may not start with `/` or hold an `@` that does not follow a letter or digit.',
  );
  await expect(box(canvas)).toHaveValue('/compact');
  expect(calls).toBe(0);
});

test('turns off with the server sentence when the stage is ending', async ({
  page,
}) => {
  const canvas = await openTypingOn(page, 'draft');
  const sentence = 'The stage is ending, so the message was not sent.';
  await page.route(INPUT, (route) =>
    route.fulfill({
      status: 409,
      json: { error: sentence, code: 'stage_ending' },
    }),
  );
  await runWithDraftAtWork(canvas);

  await box(canvas).fill('late');
  await box(canvas).press('Enter');

  await expect(box(canvas)).not.toBeEditable();
  await expect(box(canvas)).toBeFocused();
  await expect(inputArea(canvas)).toContainText(sentence);
  await expect(inputStatus(canvas)).toHaveText(sentence);
  await expect(box(canvas)).toHaveValue('late');
});

test('says why the box is off when the server opens no input on a running stage', async ({
  page,
}) => {
  const canvas = await openTypingOn(page, 'draft');
  await runWithDraftAtWork(canvas, false);

  await expect(box(canvas)).not.toBeEditable();
  await expect(inputArea(canvas)).toContainText(
    'Only the claude harness takes typed messages for now.',
  );
});

test('shows the time left on the stage while the box is on', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2026-10-24T04:12:05Z'));
  const canvas = await openTypingOn(page, 'draft');
  await runWithDraftAtWork(canvas);

  await expect(inputArea(canvas)).toContainText('Time left 4:59');
});

test('has no accessibility violations with the box on the Agent tab', async ({
  page,
}) => {
  const canvas = await openTypingOn(page, 'draft');
  await runWithDraftAtWork(canvas);
  await expect(box(canvas)).toBeEditable();

  await expectNoAccessibilityViolations(canvas.page);
});

test('leaves the Agent tab as it was on a server without sendStageInput', async ({
  page,
}) => {
  await typingOn(page, 'draft');
  const canvas = await openWithout(page, ['sendStageInput']);
  await runWithDraftAtWork(canvas);

  await expect(inputArea(canvas)).toHaveCount(0);
});

test('shows no box for a recipe that turns typing on for no stage', async ({
  canvas,
}) => {
  await runWithDraftAtWork(canvas);

  await expect(inputArea(canvas)).toHaveCount(0);
});
