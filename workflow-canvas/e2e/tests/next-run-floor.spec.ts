// SPDX-License-Identifier: Apache-2.0
import { expect, openDeclaringOutputs, test } from '../support/fixtures';
import {
  answerRunWith,
  blocked,
  consoleLine,
  passed,
  passedWithOutputs,
  runFinished,
  runPassed,
  runRow,
  running,
  type RunEventBody,
} from '../support/run-routes';
import type { WorkflowCanvasPage } from '../support/workflow-canvas-page';

const FIRST_STAGE: readonly RunEventBody[] = [
  running(1, 'draft'),
  consoleLine(2, 'draft', 1, 'Reading the goal'),
];

const WHOLE_RUN: readonly RunEventBody[] = [
  ...FIRST_STAGE,
  passed(3, 'draft'),
  running(4, 'review'),
  consoleLine(5, 'review', 1, 'Reading PLAN.md'),
  passed(6, 'review'),
  runPassed(7),
];

// Answers the events of the run again, so the next long poll brings the rest
// of them: a route registered later wins over the one of `answerRunWith`.
async function thenAnswerWith(
  canvas: WorkflowCanvasPage,
  events: readonly RunEventBody[],
  finished = true,
): Promise<void> {
  await canvas.page.route('**/api/runs/*/events*', (route) =>
    route.fulfill({
      json: { events, next: events.at(-1)?.seq ?? 0, finished },
    }),
  );
}

// Starts a run whose first stage is at work and does not end.
async function startFirstStage(canvas: WorkflowCanvasPage): Promise<void> {
  await answerRunWith(canvas.page, FIRST_STAGE, [runRow('running')], {
    finished: false,
  });
  await canvas.selectTab('Run');
  await canvas.startRun();
}

test('draws the workflow in Run mode, with nothing on it to edit', async ({
  canvas,
}) => {
  await canvas.selectTab('Run');

  await canvas.expectWorkflowDrawn();
  // Before a run the side of the floor lists the recipe's stages, each
  // saying it has not run; the Agent view goes there once there is a run.
  await expect(canvas.page.getByTestId('run-stages-only')).toBeVisible();
  await expect(canvas.stageRow('draft')).toContainText('No run yet');
  await expect(canvas.node('node-intent')).toContainText('params 1');
  await expect(
    canvas.page.getByRole('button', { name: /edit declared parameters/ }),
  ).toHaveCount(0);
  await expect(
    canvas.page.getByRole('button', { name: /edit acceptance checks/ }),
  ).toHaveCount(0);
  await expect(
    canvas.page.getByRole('region', { name: 'Components' }),
  ).toHaveCount(0);
  // The card keeps the room a run needs, and says it has none yet.
  await expect(canvas.stageCard('draft')).toContainText('No run yet');
  await expect(canvas.stageCardLines('draft')).toHaveText(
    'Nothing has run yet',
  );
});

test('reads the file and what it holds above the run drawing, with Fit', async ({
  canvas,
}) => {
  await canvas.selectTab('Run');
  const bar = canvas.page.getByTestId('floor-bar');

  await expect(bar).toContainText('hello');
  await expect(canvas.page.getByTestId('floor-summary')).toHaveText(
    'recipe · 2 stages · 0 output links',
  );
  await expect(bar.getByRole('button', { name: 'Fit' })).toBeVisible();
  await expect(bar.getByRole('button', { name: 'Undo' })).toHaveCount(0);
  await expect(bar.getByRole('button', { name: 'Redo' })).toHaveCount(0);
  // The flow check reads the text being edited in Design, which this view
  // does not hold.
  await expect(canvas.page.getByTestId('yaml-check-status')).toHaveCount(0);
});

test('moves the state of each stage on its card as the run goes', async ({
  canvas,
}) => {
  await startFirstStage(canvas);

  await expect(canvas.stageCard('draft')).toContainText('Running');
  await expect(canvas.stageCardLines('draft')).toContainText(
    'Reading the goal',
  );
  await expect(canvas.stageCard('review')).toContainText('Queued');

  await thenAnswerWith(canvas, WHOLE_RUN);

  await expect(canvas.stageCard('draft')).toContainText('Passed');
  await expect(canvas.stageCard('review')).toContainText('Passed');
  await expect(canvas.stageCardLines('review')).toContainText(
    'Reading PLAN.md',
  );
  await expect(canvas.runStatus).toContainText('Run passed.');
});

test('keeps the run-order edges drawn through the whole run', async ({
  canvas,
}) => {
  await canvas.selectTab('Run');
  await expect(canvas.edges).toHaveCount(2);

  await startFirstStage(canvas);
  await expect(canvas.stageCard('draft')).toContainText('Running');
  await expect(canvas.edges).toHaveCount(2);

  await thenAnswerWith(canvas, WHOLE_RUN);
  await expect(canvas.runStatus).toContainText('Run passed.');

  await expect(canvas.edges).toHaveCount(2);
});

// Makes the second stage read an output of the first, so the drawing carries
// a data edge as well as its run-order edges.
async function linkTheStages(canvas: WorkflowCanvasPage): Promise<void> {
  await canvas.page.route('**/api/workflow', async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const reply = await route.fetch();
    const body = (await reply.json()) as {
      view: { stages: Record<string, unknown>[] };
    };
    const [first, second, ...rest] = body.view.stages;
    await route.fulfill({
      json: {
        ...body,
        view: {
          ...body.view,
          stages: [
            { ...first, outputs: { design: 'DESIGN.md' } },
            {
              ...second,
              prompt: 'Read {draft.design}.',
              prompt_file: undefined,
            },
            ...rest,
          ],
        },
      },
    });
  });
  await canvas.page.reload();
  await canvas.title.waitFor();
}

test('offers nothing to edit on the drawing: no data port and no link menu', async ({
  canvas,
}) => {
  await linkTheStages(canvas);
  await canvas.selectTab('Run');
  // A read-only edge is a graphic, not a group a person can act on, so it is
  // found by its label rather than by an interactive role.
  const link = canvas.graph.locator(
    '.react-flow__edge[aria-label="Output design from stage draft to stage review"]',
  );
  await expect(link).toBeAttached();

  // The ports anchor the link, so they stay in place and show nothing.
  await expect(canvas.graph.locator('.wf-data-port').first()).toBeHidden();
  await expect(canvas.graph.locator('.wf-data-port-quiet')).toHaveCount(4);

  await link.click();

  await expect(
    canvas.page.getByRole('button', { name: 'Link actions' }),
  ).toHaveCount(0);
});

test('tells the keyboard that choosing a stage shows its details', async ({
  canvas,
}) => {
  await canvas.selectTab('Run');

  await expect(
    canvas.page.locator('[id^="react-flow__node-desc"]').first(),
  ).toContainText('show its details');
});

test('opens the Agent view of a stage picked in the drawing', async ({
  canvas,
}) => {
  await answerRunWith(canvas.page, WHOLE_RUN);
  await canvas.selectTab('Run');

  await canvas.startRun();
  await expect(canvas.runStatus).toContainText('Run passed.');

  await canvas.stageCard('review').click();

  await expect(
    canvas.nodeNamed(
      'Stage review, step 2 of 2, agent k-quality-assurance, harness kiro-cli, passed, selected',
    ),
  ).toBeVisible();
  await expect(canvas.stageState('review')).toHaveText('Passed');
  await expect(canvas.stageOutput('review')).toContainText('Reading PLAN.md');

  await canvas.stageCard('draft').click();

  await expect(canvas.stageOutput('draft')).toContainText('Reading the goal');
});

test('shows the stage that stopped the run as blocked, with its reason', async ({
  canvas,
}) => {
  await answerRunWith(canvas.page, [
    blocked(1, 'draft', 'OUTPUT_MISSING'),
    runFinished(2, 'halted'),
  ]);
  await canvas.selectTab('Run');

  await canvas.startRun();

  await expect(canvas.stageCard('draft')).toContainText('Blocked');
  await expect(canvas.stageCard('review')).toContainText('Not run');
  await expect(canvas.stageDetail('draft')).toContainText(
    'A file that the stage must leave behind does not exist.',
  );
});

test('names the declared files of the stage that halted the run, and says so at the end', async ({
  page,
}) => {
  const canvas = await openDeclaringOutputs(page);
  await answerRunWith(page, [
    blocked(1, 'draft', 'OUTPUT_MISSING'),
    runFinished(2, 'halted'),
  ]);

  await canvas.startRun();

  const why =
    'A file that the stage must leave behind does not exist. The file is one of these: GREETING.md, NOTES.md.';
  await expect(canvas.stageDetail('draft')).toContainText(why);
  await expect(page.getByTestId('run-end-line')).toHaveText(
    `Run halted at draft. ${why}`,
  );
});

test('says how a passed run ended, and never shows the result line', async ({
  canvas,
}) => {
  const result =
    'KONDUCTOR_RESULT {"status": "success", "outputs": ["README.md"]}';
  await answerRunWith(canvas.page, [
    running(1, 'draft'),
    consoleLine(2, 'draft', 1, 'Writing README.md'),
    consoleLine(3, 'draft', 2, result),
    passedWithOutputs(4, 'draft', ['README.md']),
    running(5, 'review'),
    consoleLine(6, 'review', 1, result),
    passedWithOutputs(7, 'review', []),
    runPassed(8),
  ]);
  await canvas.selectTab('Run');

  await canvas.startRun();

  await expect(canvas.page.getByTestId('run-end-line')).toHaveText(
    'Run passed with 2 stages. Paths reported: README.md.',
  );
  await canvas.stageCard('draft').click();
  await expect(canvas.stageCardLines('draft')).toHaveText('Writing README.md');
  await expect(canvas.stageTile('Doing now')).toContainText('Finished.');
  await expect(canvas.stageOutput('draft')).toContainText('Writing README.md');
  await canvas.stageTab('Stages').click();
  await expect(canvas.stageRow('draft')).toContainText('Finished.');
  await expect(canvas.page.getByText(/KONDUCTOR_RESULT/)).toHaveCount(0);
});

test('draws the run again after a reload, from the events alone', async ({
  canvas,
}) => {
  await startFirstStage(canvas);
  await expect(canvas.stageCard('draft')).toContainText('Running');

  await canvas.page.reload();
  await canvas.title.waitFor();
  await canvas.selectTab('Run');

  await expect(canvas.stageCard('draft')).toContainText('Running');
  await expect(canvas.stageCardLines('draft')).toContainText(
    'Reading the goal',
  );
});

// How much of its track the bar of a stage at work fills. A full track is
// how a finished stage reads, so a working one must stay a band.
async function barShare(canvas: WorkflowCanvasPage): Promise<number> {
  return canvas
    .stageCard('draft')
    .locator('.wf-run-bar-fill')
    .evaluate((fill) => {
      const track = fill.parentElement;
      return track === null
        ? 1
        : fill.getBoundingClientRect().width /
            track.getBoundingClientRect().width;
    });
}

test('holds the bar of the stage at work still when motion is reduced', async ({
  canvas,
}) => {
  await startFirstStage(canvas);
  const bar = canvas.stageCard('draft').locator('.wf-run-bar-fill');
  await expect(bar).toBeVisible();

  await expect(bar).toHaveCSS('animation-name', 'none');
  const share = await barShare(canvas);
  expect(share).toBeGreaterThan(0.1);
  expect(share).toBeLessThan(0.8);
});

test.describe('without a motion preference', () => {
  test.use({ reducedMotion: 'no-preference' });

  test('sweeps the bar of the stage at work', async ({ canvas }) => {
    await startFirstStage(canvas);
    const bar = canvas.stageCard('draft').locator('.wf-run-bar-fill');
    await expect(bar).toBeVisible();

    await expect(bar).toHaveCSS('animation-name', 'wf-run-sweep');
    const share = await barShare(canvas);
    expect(share).toBeLessThan(0.8);
  });
});
