// SPDX-License-Identifier: Apache-2.0
import { STUB_LAUNCH_CODE } from '../../playwright.shared';
import { expectNoAccessibilityViolations } from '../support/accessibility';
import { expect, openWith, openWithout, test } from '../support/fixtures';
import {
  answerRunWith,
  consoleLine,
  olderRunRow,
  passed,
  runPassed,
  runRow,
  running,
  type RunEventBody,
} from '../support/run-routes';
import { SAMPLE_TEXT } from '../support/stub-workflow';
import type { WorkflowCanvasPage } from '../support/workflow-canvas-page';
import type { Page } from '@playwright/test';

const RUN_ID = '20261024-0412-a7b3c';

const WHOLE_RUN: readonly RunEventBody[] = [
  running(1, 'draft'),
  consoleLine(2, 'draft', 1, 'Reading the goal'),
  passed(3, 'draft'),
  running(4, 'review'),
  passed(5, 'review'),
  runPassed(6),
];

const openRun = (canvas: WorkflowCanvasPage, runId: string) =>
  canvas.page.getByRole('button', { name: `Open run ${runId}` });

// Runs a run, so the stub lists it, then opens the Runs place.
async function ranThenRuns(
  canvas: WorkflowCanvasPage,
  row: ReturnType<typeof olderRunRow> = runRow('passed'),
  params?: Readonly<Record<string, string>>,
): Promise<void> {
  await answerRunWith(
    canvas.page,
    WHOLE_RUN,
    [row],
    params === undefined ? {} : { params },
  );
  await canvas.selectTab('Run');
  await canvas.startRun();
  await expect(canvas.runStatus).toContainText('Run passed.');
  await canvas.selectTab('Runs');
}

test('opens Runs from the top bar as its own place', async ({ canvas }) => {
  await canvas.selectTab('Runs');

  await canvas.expectTabLoaded('Runs');
  await expect(canvas.title).toHaveText('Runs of hello');
  await expect(canvas.breadcrumbs).toContainText('Runs');
  await expect(canvas.page.getByRole('tab', { name: 'Design' })).toHaveCount(0);
});

test('lists a past run with its state, local start time, id, length, harness and goal', async ({
  canvas,
}) => {
  await ranThenRuns(canvas);

  const row = canvas.page.getByTestId('runs-row').first();
  await expect(row).toContainText('Passed');
  await expect(row).toContainText(RUN_ID);
  // The browser of these tests is set to UTC.
  await expect(row).toContainText('Oct 24, 2026, 4:12:05 AM UTC');
  await expect(row.getByTestId('runs-row-duration')).toHaveText('Took 0:44');
  await expect(row.getByTestId('runs-row-harness')).toHaveText('kiro-cli');
  await expect(row.getByTestId('runs-row-goal')).toContainText(
    'Add a greeting to the README',
  );
  await expect(canvas.page.getByTestId('runs-duration-note')).toHaveCount(0);
});

test('says to open a run for its length when the server lists no end', async ({
  canvas,
}) => {
  await ranThenRuns(canvas, olderRunRow('passed'));

  const row = canvas.page.getByTestId('runs-row').first();
  await expect(row).toContainText('Passed');
  await expect(row).not.toContainText('Running for');
  await expect(row.getByTestId('runs-row-duration')).toHaveCount(0);
  await expect(row.getByTestId('runs-row-harness')).toHaveCount(0);
  await expect(canvas.page.getByTestId('runs-duration-note')).toContainText(
    'Open a run to see how long it took.',
  );
});

test('gives a running row no figure that would go stale', async ({
  canvas,
}) => {
  await canvas.page.route('**/api/runs', (route) =>
    route.fulfill({ json: { runs: [runRow('running')] } }),
  );
  await canvas.open(STUB_LAUNCH_CODE);
  await canvas.selectTab('Runs');

  const row = canvas.page.getByTestId('runs-row').first();
  await expect(row).toContainText('Running');
  await expect(row).not.toContainText('Running for');
  await expect(row.getByTestId('runs-row-duration')).toHaveCount(0);
});

test('opens a past run on its floor, with how long it took', async ({
  canvas,
}) => {
  await ranThenRuns(canvas);

  await openRun(canvas, RUN_ID).click();

  await expect(canvas.stageCard('draft')).toContainText('Passed');
  await expect(canvas.stageCard('review')).toContainText('Passed');
  await expect(canvas.runStatus).toContainText('Run passed.');
  await expect(canvas.page.getByTestId('runs-duration')).toContainText('Took');
  await expect(
    canvas.page.getByRole('heading', { name: 'Past runs' }),
  ).toHaveCount(0);
});

test('names the recipe in the head of a past run, with its Details', async ({
  canvas,
}) => {
  await ranThenRuns(canvas);

  await openRun(canvas, RUN_ID).click();

  await expect(canvas.page.getByTestId('runs-opened-recipe')).toHaveText(
    'hello',
  );
  const details = canvas.page.getByTestId('run-details');
  await details.getByRole('button', { name: 'Details' }).click();
  await expect(details).toContainText(RUN_ID);
  await expect(details).toContainText('Exit code0');
  await expect(details).toContainText('Oct 24, 2026, 4:12:05 AM UTC');
  await expect(
    details.getByRole('button', { name: 'Copy run id' }),
  ).toBeVisible();
});

// Opens the past run and its Details.
async function openDetails(canvas: WorkflowCanvasPage) {
  await openRun(canvas, RUN_ID).click();
  const details = canvas.page.getByTestId('run-details');
  await details.getByRole('button', { name: 'Details' }).click();
  return details;
}

test('lists the params a past run started with in its Details, long ones wrapped', async ({
  canvas,
}) => {
  const long = 'csv-export-'.repeat(60);
  await ranThenRuns(canvas, runRow('passed'), {
    goal: 'Add a greeting to the README',
    feature: long,
    note: '<b>not bold</b>',
  });
  await expect(canvas.page.getByTestId('runs-row').first()).not.toContainText(
    'csv-export',
  );

  const details = await openDetails(canvas);

  const list = details.getByTestId('run-details-params');
  await expect(list.getByRole('listitem')).toHaveText([
    `feature ${long}`,
    'note <b>not bold</b>',
  ]);
  await expect(list.locator('b')).toHaveCount(0);
  const fits = await list.evaluate(
    (element) => element.scrollWidth <= element.clientWidth,
  );
  expect(fits).toBe(true);
  await expectNoAccessibilityViolations(canvas.page);
});

test('keeps a long goal, a long name and a value of two lines in their own columns of the Details', async ({
  canvas,
}) => {
  const goal = 'G'.repeat(2048);
  await ranThenRuns(canvas, runRow('passed'), {
    goal,
    notes: 'Keep the header row.\nQuote every field that holds a comma.',
    ['a' + 'b'.repeat(63)]: 'v'.repeat(300),
  });

  const details = await openDetails(canvas);

  const goalBox = details.getByRole('region', { name: 'Goal' });
  await expect(goalBox).toHaveText(goal);
  expect(
    await goalBox.evaluate((box) => box.scrollHeight > box.clientHeight),
  ).toBe(true);
  const height = (await details.boundingBox())?.height ?? Infinity;
  expect(height).toBeLessThan(800);
  // A value's second line starts under the value, not under the name.
  const list = details.getByTestId('run-details-params');
  expect(await list.evaluate((l) => l.scrollWidth <= l.clientWidth)).toBe(true);
  // A long name wraps in its column and does not run into its value.
  const named = list.getByRole('listitem').last();
  const name = await named.locator('code').boundingBox();
  const nameEnd = (name?.x ?? 0) + (name?.width ?? Infinity);
  const longValueLeft =
    (await named.locator('.wf-run-param-value').boundingBox())?.x ?? 0;
  expect(nameEnd).toBeLessThanOrEqual(longValueLeft);
  const item = list.getByRole('listitem').first();
  const itemLeft = (await item.boundingBox())?.x ?? 0;
  const valueLeft =
    (await item.locator('.wf-run-param-value').boundingBox())?.x ?? 0;
  expect(valueLeft).toBeGreaterThan(itemLeft + 8);
  await expectNoAccessibilityViolations(canvas.page);
});

test('rings the goal and the params boxes when the keyboard reaches them', async ({
  canvas,
}) => {
  await ranThenRuns(canvas, runRow('passed'), { goal: 'Add', x: 'y' });
  const details = await openDetails(canvas);

  await details.getByRole('button', { name: 'Copy run id' }).focus();
  await canvas.page.keyboard.press('Tab');
  await expect(details.getByRole('region', { name: 'Goal' })).toBeFocused();
  await expect(details.getByRole('region', { name: 'Goal' })).toHaveCSS(
    'outline-style',
    'solid',
  );
  await canvas.page.keyboard.press('Tab');
  const list = details.getByRole('list', { name: 'Params' });
  await expect(list).toBeFocused();
  await expect(list).toHaveCSS('outline-style', 'solid');
});

test('says a past run had no param but its goal', async ({ canvas }) => {
  await ranThenRuns(canvas, runRow('passed'), { goal: 'Add' });

  const details = await openDetails(canvas);

  await expect(details).toContainText('ParamsNone besides the goal');
});

test('has no Params in the Details of a run an older server sends', async ({
  canvas,
}) => {
  await ranThenRuns(canvas);

  const details = await openDetails(canvas);

  await expect(details).toContainText('Exit code0');
  await expect(details).not.toContainText('Params');
});

test('shows the newest past run on the Run view of a page with none', async ({
  canvas,
}) => {
  // The page reads the list of runs as it loads, so the answer is in place
  // before the reload.
  await answerRunWith(canvas.page, WHOLE_RUN, [runRow('passed')]);
  await canvas.page.reload();
  await canvas.title.waitFor();

  await canvas.selectTab('Run');

  await expect(canvas.runStatus).toContainText('Run passed.');
  await expect(canvas.stageCard('review')).toContainText('Passed');
});

test('reads no events again for the run the page already follows', async ({
  canvas,
}) => {
  const reads: string[] = [];
  canvas.page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (/^\/api\/runs\/[^/]+\/events$/.test(path)) reads.push(path);
  });
  await ranThenRuns(canvas);
  const followed = reads.length;

  await openRun(canvas, RUN_ID).click();
  await expect(canvas.stageCard('draft')).toContainText('Passed');
  await expect(canvas.page.getByTestId('runs-duration')).toContainText('Took');

  // The floor here is drawn from the follower the page already keeps, so no
  // second long poll goes out for the same run.
  expect(reads).toHaveLength(followed);
});

test('picks a stage of a past run and reads its streamed output', async ({
  canvas,
}) => {
  await ranThenRuns(canvas);
  await openRun(canvas, RUN_ID).click();

  await canvas.stageCard('draft').click();

  await expect(canvas.stageOutput('draft')).toContainText('Reading the goal');
});

test('comes back to the list of runs', async ({ canvas }) => {
  await ranThenRuns(canvas);
  await openRun(canvas, RUN_ID).click();
  await expect(canvas.stageCard('draft')).toBeVisible();

  await canvas.page.getByRole('button', { name: 'All runs' }).click();

  await expect(canvas.page.getByTestId('runs-row')).toHaveCount(1);
});

test('puts the keyboard on the run it opened', async ({ canvas }) => {
  await ranThenRuns(canvas);

  await openRun(canvas, RUN_ID).click();

  await expect(
    canvas.page.getByRole('region', { name: `Run ${RUN_ID}` }),
  ).toBeFocused();
});

test('gives the keyboard back to the row it came from', async ({ canvas }) => {
  await ranThenRuns(canvas);
  await openRun(canvas, RUN_ID).click();
  await expect(canvas.stageCard('draft')).toBeVisible();

  await canvas.page.getByRole('button', { name: 'All runs' }).click();

  await expect(openRun(canvas, RUN_ID)).toBeFocused();
});

test('says a workflow with no run has none', async ({ canvas }) => {
  // The page reads the list of runs as it loads, so the answer is in place
  // before the reload rather than after the first read.
  await canvas.page.route('**/api/runs', (route) =>
    route.fulfill({ json: { runs: [] } }),
  );
  await canvas.page.reload();
  await canvas.title.waitFor();
  await canvas.selectTab('Runs');

  await expect(canvas.page.getByText('No runs yet.')).toBeVisible();
  await expect(canvas.page.getByTestId('runs-row')).toHaveCount(0);
});

test('keeps the canvas view it left when it comes back', async ({ canvas }) => {
  await canvas.selectTab('Run');
  await canvas.selectTab('Runs');

  await canvas.page.getByRole('button', { name: 'Canvas' }).click();

  await canvas.expectTabShown('Run');
});

test('reads the list of runs again whenever the place is opened', async ({
  canvas,
}) => {
  const reads: string[] = [];
  canvas.page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/api/runs') reads.push('read');
  });
  await canvas.selectTab('Run');
  const before = reads.length;

  await canvas.selectTab('Runs');

  await expect.poll(() => reads.length).toBeGreaterThan(before);
});

// A run of another window, or one from before the file was last saved: the
// page never started it, so it has no file of that run to draw.
const OTHER_RUN = '20261024-0400-b9c1d';

// Lists only a run the page did not start, which ran draft and plan. With no
// `more`, the row is an older server's, with no end and no harness.
async function routeOnlyOtherRun(
  page: Page,
  more: { finished_at?: string; harness?: string } = {},
): Promise<void> {
  await page.route('**/api/runs', (route) =>
    route.fulfill({
      json: {
        runs: [
          {
            run_id: OTHER_RUN,
            started_at: '2026-10-24T04:00:00Z',
            status: 'passed',
            goal: 'Add a greeting to the README',
            goal_truncated: false,
            ...more,
          },
        ],
      },
    }),
  );
  // The run ran a stage the saved file no longer has, and never named review.
  await page.route('**/api/runs/*/events*', (route) =>
    route.fulfill({
      json: {
        events: [passed(1, 'draft'), passed(2, 'plan'), runPassed(3)],
        next: 3,
        finished: true,
      },
    }),
  );
}

async function listOnlyOtherRun(
  canvas: WorkflowCanvasPage,
  more: { finished_at?: string; harness?: string } = {},
): Promise<void> {
  await routeOnlyOtherRun(canvas.page, more);
  await canvas.page.reload();
  await canvas.title.waitFor();
  await canvas.selectTab('Runs');
}

test('says a run it did not start is drawn against the file saved now', async ({
  canvas,
}) => {
  await listOnlyOtherRun(canvas);

  await openRun(canvas, OTHER_RUN).click();

  const note = canvas.page.getByTestId('run-file-note');
  await expect(note).toContainText('the recipe as it is saved now');
  await expect(note).toContainText('stages the file no longer has: plan');
});

test('claims no state for a stage such a run never named', async ({
  canvas,
}) => {
  await listOnlyOtherRun(canvas);
  await openRun(canvas, OTHER_RUN).click();

  await canvas.stageCard('review').click();

  await expect(canvas.page.getByTestId('run-stage-panel')).toContainText(
    'This run reported nothing for this stage',
  );
  await expect(canvas.stageCard('review')).not.toContainText('Not run');
});

test('shows the harness a past run used, not the one of this session', async ({
  canvas,
}) => {
  // The run ran on another harness than the session this page is in.
  await canvas.page.route(`**/api/runs/${OTHER_RUN}`, (route) =>
    route.fulfill({
      json: { run: { run_id: OTHER_RUN, harness: 'claude-code', checks: {} } },
    }),
  );
  await listOnlyOtherRun(canvas);
  await openRun(canvas, OTHER_RUN).click();

  await canvas.stageCard('draft').click();

  const agent = canvas.page.getByRole('tabpanel', { name: 'Agent' });
  await expect(agent).toContainText('claude-code');
  await expect(agent).not.toContainText('kiro-cli');
});

// The Run view shows this run too, as the newest of the list, and reads it
// for its checks, so the reads are refused rather than counted: a harness
// taken from a read would then say it could not be read.
test('takes the harness of a past run from its row, even when the run cannot be read', async ({
  canvas,
}) => {
  await canvas.page.route(`**/api/runs/${OTHER_RUN}`, (route) =>
    route.fulfill({ status: 404, json: { error: 'No such run.' } }),
  );
  await listOnlyOtherRun(canvas, {
    finished_at: '2026-10-24T04:00:44Z',
    harness: 'claude',
  });
  await openRun(canvas, OTHER_RUN).click();

  await canvas.stageCard('draft').click();

  const agent = canvas.page.getByRole('tabpanel', { name: 'Agent' });
  await expect(agent).toContainText('claude');
  await expect(agent).not.toContainText(
    'The harness this run used could not be read',
  );
});

test('says the harness is the current setting when the run cannot be read', async ({
  canvas,
}) => {
  await canvas.page.route(`**/api/runs/${OTHER_RUN}`, (route) =>
    route.fulfill({ status: 404, json: { error: 'No such run.' } }),
  );
  await listOnlyOtherRun(canvas);
  await openRun(canvas, OTHER_RUN).click();

  await canvas.stageCard('draft').click();

  const agent = canvas.page.getByRole('tabpanel', { name: 'Agent' });
  await expect(agent).toContainText('kiro-cli');
  await expect(agent).toContainText(
    'The harness this run used could not be read',
  );
});

test('the Runs place has no axe violations in either mode', async ({
  canvas,
}) => {
  await ranThenRuns(canvas);
  await openRun(canvas, RUN_ID).click();
  await expect(canvas.stageCard('draft')).toBeVisible();

  await expectNoAccessibilityViolations(canvas.page);

  await canvas.switchTheme();
  await expect(canvas.stageCard('draft')).toBeVisible();

  await expectNoAccessibilityViolations(canvas.page);
});

test('says an opened live run is no longer followed, and follows it again', async ({
  canvas,
}) => {
  await answerRunWith(canvas.page, WHOLE_RUN, [runRow('running')]);
  // A refused events read ends the follower the page keeps, with no retry.
  let refuse = true;
  await canvas.page.route('**/api/runs/*/events*', (route) =>
    refuse
      ? route.fulfill({ status: 400, json: { error: 'The read was refused.' } })
      : route.fulfill({
          json: { events: WHOLE_RUN, next: 6, finished: true },
        }),
  );
  await canvas.selectTab('Run');
  await canvas.startRun();
  await expect(canvas.page.getByTestId('run-follow-error')).toContainText(
    'The read was refused.',
  );

  await canvas.selectTab('Runs');
  await openRun(canvas, RUN_ID).click();

  const alert = canvas.page.getByTestId('runs-follow-error');
  await expect(alert).toContainText('The run is no longer followed.');
  await expect(alert).toContainText('The read was refused.');

  refuse = false;
  await alert.getByRole('button', { name: 'Follow again' }).click();

  await expect(alert).toHaveCount(0);
  await expect(canvas.stageCard('review')).toContainText('Passed');
});

// The file that run used: the sample with review renamed plan, as it was
// before a later save renamed it back.
const RUN_FILE = SAMPLE_TEXT.replace('- name: review', '- name: plan');

// Opens the Runs place on a server that serves the file a run used.
async function runsServingTheRunFile(
  page: Page,
  answer: { status?: number; json: unknown },
): Promise<WorkflowCanvasPage> {
  await routeOnlyOtherRun(page);
  await page.route(`**/api/runs/${OTHER_RUN}/workflow`, (route) =>
    route.fulfill(answer),
  );
  const canvas = await openWith(page, ['getRunWorkflow']);
  await canvas.selectTab('Runs');
  return canvas;
}

test('draws a past run from the file it used, and says the saved one differs', async ({
  page,
}) => {
  const canvas = await runsServingTheRunFile(page, {
    json: { text: RUN_FILE, changed: true },
  });

  await openRun(canvas, OTHER_RUN).click();

  await expect(canvas.page.getByTestId('run-file-note')).toHaveText(
    'This is the recipe this run used. The file saved now under the same name differs from it, or the server could not compare the two.',
  );
  await expect(canvas.stageCard('plan')).toContainText('Passed');
  await expect(canvas.stageCard('review')).toHaveCount(0);
});

test('says nothing of the file when the server says it is unchanged', async ({
  page,
}) => {
  const canvas = await runsServingTheRunFile(page, {
    json: { text: RUN_FILE, changed: false },
  });

  await openRun(canvas, OTHER_RUN).click();

  await expect(canvas.stageCard('plan')).toContainText('Passed');
  await expect(canvas.page.getByTestId('run-file-note')).toHaveCount(0);
});

test('keeps the file saved now and its note for a run that kept no copy', async ({
  page,
}) => {
  const canvas = await runsServingTheRunFile(page, {
    status: 404,
    json: {
      error: 'This run did not keep a copy of its workflow.',
      code: 'workflow_not_kept',
    },
  });

  await openRun(canvas, OTHER_RUN).click();

  const note = canvas.page.getByTestId('run-file-note');
  await expect(note).toContainText('the recipe as it is saved now');
  await expect(note).toContainText('stages the file no longer has: plan');
});

test('asks for no copy on a server that does not list the call', async ({
  page,
}) => {
  const asked: string[] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/workflow') && request.url().includes('/runs/'))
      asked.push(request.url());
  });
  await routeOnlyOtherRun(page);
  const canvas = await openWithout(page, ['getRunWorkflow']);
  await canvas.selectTab('Runs');

  await openRun(canvas, OTHER_RUN).click();

  await expect(canvas.page.getByTestId('run-file-note')).toContainText(
    'the recipe as it is saved now',
  );
  expect(asked).toEqual([]);
});
