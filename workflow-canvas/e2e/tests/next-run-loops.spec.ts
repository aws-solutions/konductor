// SPDX-License-Identifier: Apache-2.0
import type { Page } from '@playwright/test';
import { expect, test } from '../support/fixtures';
import { openWith } from '../support/fixtures';
import {
  answerRunWith,
  blocked,
  passed,
  runFinished,
  runPassed,
  running,
  type RunEventBody,
} from '../support/run-routes';
import { WorkflowCanvasPage } from '../support/workflow-canvas-page';

// The sample has two stages, `draft` and `review`. These add a loop from
// `review` back to `draft`, and a `wrap-up` stage after it.
async function serveLoop(page: Page, continues = false): Promise<void> {
  await page.route('**/api/workflow', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const reply = await route.fetch();
    const body = (await reply.json()) as {
      view: { stages: Record<string, unknown>[] };
    };
    const [draft, review] = body.view.stages;
    await route.fulfill({
      json: {
        ...body,
        view: {
          ...body.view,
          stages: [
            draft,
            {
              ...review,
              on_fail: 'draft',
              max_iterations: 2,
              ...(continues ? { on_exhausted: 'continue' } : {}),
            },
            { ...review, name: 'wrap-up', agent: 'k-developer' },
          ],
        },
      },
    });
  });
}

const pass = (event: RunEventBody, iteration: number): RunEventBody => ({
  ...event,
  iteration,
});

const repeat = (seq: number): RunEventBody => ({
  seq,
  type: 'loop_repeat',
  entry: 'draft',
  tail: 'review',
  iteration: 2,
  reason: 'CHECK_FAILED',
});

// The review fails its first pass, and the loop sends the run back to `draft`.
const FIRST_PASS: readonly RunEventBody[] = [
  pass(running(1, 'draft'), 1),
  pass(passed(2, 'draft'), 1),
  pass(running(3, 'review'), 1),
  pass(blocked(4, 'review', 'CHECK_FAILED'), 1),
  repeat(5),
  pass(running(6, 'draft'), 2),
  pass(passed(7, 'draft'), 2),
  pass(running(8, 'review'), 2),
];

// Answers each pass of the kept output with its own final message.
async function answerEachPass(page: Page): Promise<void> {
  await page.route('**/api/runs/*/stages/*/output*', (route) => {
    const pass = new URL(route.request().url()).searchParams.get('iteration');
    const text = `Final message of pass ${pass ?? 'newest'}.`;
    const size = text.length + 30;
    return route.fulfill({
      json: {
        size,
        next_offset: size,
        records: [{ kind: 'final', text }],
        finished: true,
      },
    });
  });
}

async function runLoop(
  page: Page,
  events: readonly RunEventBody[],
  operations: readonly string[] = ['stageOutputIteration'],
  continues = false,
): Promise<WorkflowCanvasPage> {
  await serveLoop(page, continues);
  const canvas = await openWith(page, operations);
  await answerRunWith(canvas.page, events);
  await answerEachPass(canvas.page);
  await canvas.selectTab('Run');
  await canvas.startRun();
  return canvas;
}

test('draws the back edge of the loop with its passes', async ({ page }) => {
  await serveLoop(page);
  const canvas = await openWith(page, []);
  const edge = page.locator('.wf-back-edge');
  await expect(edge).toHaveCount(1);
  await expect(edge.getByText('up to 2 passes')).toBeVisible();
  await canvas.selectTab('Run');
  await expect(page.locator('.wf-back-edge')).toHaveCount(1);
});

test('shows the pass of a stage, its earlier pass, and reads each pass of its output', async ({
  page,
}) => {
  const canvas = await runLoop(page, [
    ...FIRST_PASS,
    pass(passed(9, 'review'), 2),
    running(10, 'wrap-up'),
    passed(11, 'wrap-up'),
    runPassed(12),
  ]);
  await expect(canvas.runStatus).toContainText('Run passed.');
  await canvas.stageCard('review').click();
  const panel = page.getByTestId('run-stage-panel');
  await expect(panel.getByText('pass 2 of 2')).toBeVisible();
  await expect(panel.getByRole('list', { name: 'Earlier passes' })).toHaveText(
    'Pass 1: blocked, CHECK_FAILED',
  );
  await expect(canvas.keptOutput('review')).toContainText(
    'Final message of pass newest.',
  );
  await panel.getByRole('button', { name: 'Pass' }).click();
  await page.getByRole('option', { name: 'Pass 1' }).click();
  await expect(canvas.keptOutput('review')).toContainText(
    'Final message of pass 1.',
  );
});

test('offers no pass choice on a server that does not list stageOutputIteration', async ({
  page,
}) => {
  const canvas = await runLoop(
    page,
    [...FIRST_PASS, pass(passed(9, 'review'), 2), runPassed(10)],
    [],
  );
  await expect(canvas.runStatus).toContainText('Run passed.');
  await canvas.stageCard('review').click();
  const panel = page.getByTestId('run-stage-panel');
  await expect(panel.getByText('pass 2 of 2')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Pass' })).toHaveCount(0);
});

test('shows two blocked stages after a loop exhausted with continue, and the sentence for it', async ({
  page,
}) => {
  const canvas = await runLoop(
    page,
    [
      ...FIRST_PASS,
      {
        ...pass(blocked(9, 'review', 'LOOP_EXHAUSTED'), 2),
        detail: 'Last pass ended with CHECK_FAILED.',
      },
      running(10, 'wrap-up'),
      blocked(11, 'wrap-up', 'RESULT_FAILURE'),
      runFinished(12, 'halted'),
    ],
    ['stageOutputIteration'],
    true,
  );
  await expect(canvas.runStatus).toContainText('halted', { ignoreCase: true });
  for (const name of ['review', 'wrap-up']) {
    await expect(canvas.stageCard(name)).toContainText('Blocked');
  }
  await canvas.stageCard('review').click();
  const panel = page.getByTestId('run-stage-panel');
  await expect(
    panel.getByText(
      'The stage failed on the last pass its loop allows, so the loop ran out of passes.',
    ),
  ).toBeVisible();
  await expect(
    panel.getByText('Last pass ended with CHECK_FAILED.'),
  ).toBeVisible();
});
