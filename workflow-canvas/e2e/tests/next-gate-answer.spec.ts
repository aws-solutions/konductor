// SPDX-License-Identifier: Apache-2.0
import { expectNoAccessibilityViolations } from '../support/accessibility';
import { expect, openWith, test } from '../support/fixtures';
import { answerGateRun, type GateBody } from '../support/run-routes';

const REVIEW: GateBody = {
  kind: 'human_review',
  answer_open: true,
  instruction: 'Look at the draft and say if it can go on.',
  outcome: 'The draft is read.',
  note_path: 'NOTE.md',
};

const INPUT: GateBody = {
  kind: 'human_input',
  answer_open: true,
  instruction: 'Say what is in scope.',
  questions: [
    { name: 'area', path: 'AREA.md' },
    { name: 'limit', path: 'LIMIT.md' },
  ],
};

async function startWaiting(
  page: Parameters<typeof openWith>[0],
  gate: GateBody,
  {
    dark = false,
    ...options
  }: Parameters<typeof answerGateRun>[2] & {
    dark?: boolean;
  } = {},
) {
  const calls = await answerGateRun(page, gate, options);
  const canvas = await openWith(page, ['answerStage']);
  if (dark) await canvas.switchTheme();
  await canvas.selectTab('Run');
  await canvas.startRun();
  await expect(page.getByTestId('run-gate-form')).toBeVisible();
  return calls;
}

test('shows what a review asks, with the time left, and approves it with a note', async ({
  page,
}) => {
  const calls = await startWaiting(page, REVIEW);

  await expect(page.getByTestId('run-gate-outcome')).toHaveText(
    'The draft is read.',
  );
  await expect(page.getByTestId('run-gate-instruction')).toHaveText(
    'Look at the draft and say if it can go on.',
  );
  await expect(page.getByTestId('run-gate-time')).toHaveText(
    /^Time left 5\d:\d\d$/,
  );
  await page.getByLabel('Note').fill('Fine.');
  await page.getByTestId('run-gate-approve').click();

  await expect(page.getByTestId('run-gate-form')).toHaveCount(0);
  expect(calls).toEqual([
    { stage: 'review', body: { decision: 'approve', note: 'Fine.' } },
  ]);
});

test('rejects a review that has no note path, with no note field', async ({
  page,
}) => {
  const calls = await startWaiting(page, { ...REVIEW, note_path: undefined });

  await expect(page.getByLabel('Note')).toHaveCount(0);
  await page.getByTestId('run-gate-reject').click();

  await expect(page.getByTestId('run-gate-form')).toHaveCount(0);
  expect(calls).toEqual([{ stage: 'review', body: { decision: 'reject' } }]);
});

test('sends an input, an empty text for a question left alone', async ({
  page,
}) => {
  const calls = await startWaiting(page, INPUT);
  const send = page.getByTestId('run-gate-send');

  await page.getByLabel('area').fill('The CLI.');
  await send.click();

  await expect(page.getByTestId('run-gate-form')).toHaveCount(0);
  expect(calls).toEqual([
    {
      stage: 'review',
      body: { answers: { area: 'The CLI.', limit: '' } },
    },
  ]);
});

test('shows a refused answer and keeps what was typed', async ({ page }) => {
  const calls = await startWaiting(page, REVIEW, {
    refuse: [
      {
        status: 422,
        body: {
          error: 'That note has a character it refuses.',
          code: 'bad_answer',
        },
      },
    ],
  });

  await page.getByLabel('Note').fill('A note.');
  await page.getByTestId('run-gate-approve').click();

  await expect(page.getByTestId('run-gate-status')).toHaveText(
    'That note has a character it refuses.',
  );
  await expect(page.getByLabel('Note')).toHaveValue('A note.');
  await page.getByTestId('run-gate-approve').click();
  await expect(page.getByTestId('run-gate-form')).toHaveCount(0);
  expect(calls).toHaveLength(2);
});

test('draws no controls and says where to answer when the server cannot take the answer', async ({
  page,
}) => {
  await startWaiting(page, { ...REVIEW, answer_open: false });

  await expect(page.getByTestId('run-gate-not-open')).toBeVisible();
  await expect(page.getByTestId('run-gate-approve')).toHaveCount(0);
  await expect(page.getByTestId('run-gate-reject')).toHaveCount(0);
  await expect(page.getByTestId('run-gate-instruction')).toBeVisible();
});

test('says the form is not available when the server could not check the workflow of the run, and keeps following', async ({
  page,
}) => {
  const calls = await answerGateRun(
    page,
    { kind: 'unknown', answer_open: false },
    { gateStage: 'review' },
  );
  const canvas = await openWith(page, ['answerStage']);
  await canvas.selectTab('Run');
  await canvas.startRun();
  await canvas.stageCard('review').click();

  await expect(page.getByTestId('run-gate-unverified')).toContainText(
    'Waiting for a person. The form is not available',
  );
  await expect(page.getByTestId('run-gate-approve')).toHaveCount(0);
  await expect(page.getByTestId('run-gate-reject')).toHaveCount(0);
  // The notice of the floor stops asking for an answer.
  await expect(page.getByTestId('attention-notice')).toContainText(
    'this page has no form for it',
  );
  await expect(canvas.runStatus).toContainText('Running review.');
  expect(calls).toEqual([]);
});

test('goes on to the next stage once the answer is taken', async ({ page }) => {
  const calls = await startWaiting(page, REVIEW, {
    gateStage: 'draft',
    next: 'review',
  });

  await page.getByTestId('run-gate-approve').click();

  await expect(page.getByTestId('run-gate-form')).toHaveCount(0);
  await expect(page.getByTestId('run-progress')).toContainText(
    'Running review.',
  );
  await expect(page.getByTestId('node-stage-draft')).toContainText(/passed/i);
  expect(calls).toHaveLength(1);
});

test('rejects a review with a note', async ({ page }) => {
  const calls = await startWaiting(page, REVIEW);

  await page.getByLabel('Note').fill('Needs work.');
  await page.getByTestId('run-gate-reject').click();

  await expect(page.getByTestId('run-gate-form')).toHaveCount(0);
  expect(calls).toEqual([
    { stage: 'review', body: { decision: 'reject', note: 'Needs work.' } },
  ]);
});

test('says when the time of the wait is up', async ({ page }) => {
  await startWaiting(page, REVIEW, { ends: '2020-01-01T00:00:00Z' });

  await expect(page.getByTestId('run-gate-time')).toContainText(
    'The time is up',
  );
});

test('keeps the keyboard on the button that was pressed while the answer is on its way', async ({
  page,
}) => {
  await startWaiting(page, REVIEW);
  // Registered after the route that takes the answer, so it runs first and hands the call on late.
  await page.route('**/api/runs/*/stages/*/answer', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await route.fallback();
  });
  const approve = page.getByTestId('run-gate-approve');
  await approve.focus();

  await approve.click();

  await expect(page.getByTestId('run-gate-status')).toHaveText('Sending.');
  await expect(approve).toBeFocused();
});

test('takes the form away when the gate times out, and reads the stage as blocked', async ({
  page,
}) => {
  await startWaiting(page, REVIEW, { expireAfterMs: 2500 });

  await expect(page.getByTestId('run-gate-form')).toHaveCount(0);
  await expect(page.getByTestId('node-stage-review')).toContainText(/blocked/i);
});

for (const [name, gate] of [
  ['a review', REVIEW],
  ['an input', INPUT],
] as const) {
  for (const dark of [false, true]) {
    test(`the form of ${name} has no axe violations${dark ? ' in the dark mode' : ''}`, async ({
      page,
    }) => {
      await startWaiting(page, gate, { dark });

      await expectNoAccessibilityViolations(page);
    });
  }
}

test('the form has no axe violations while it shows a refused answer', async ({
  page,
}) => {
  await startWaiting(page, REVIEW, {
    refuse: [
      {
        status: 422,
        body: {
          error: 'That note has a character it refuses.',
          code: 'bad_answer',
        },
      },
    ],
  });
  await page.getByTestId('run-gate-approve').click();
  await expect(
    page.getByTestId('run-gate-status').getByRole('alert'),
  ).toHaveText('That note has a character it refuses.');

  await expectNoAccessibilityViolations(page);
});

test('the form has no axe violations when the server cannot take the answer', async ({
  page,
}) => {
  await startWaiting(page, { ...REVIEW, answer_open: false });

  await expectNoAccessibilityViolations(page);
});
