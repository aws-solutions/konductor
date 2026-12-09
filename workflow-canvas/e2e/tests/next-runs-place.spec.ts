// SPDX-License-Identifier: Apache-2.0
import { STUB_LAUNCH_CODE } from '../../playwright.shared';
import { expectNoAccessibilityViolations } from '../support/accessibility';
import { expect, test } from '../support/fixtures';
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

const openRun = (canvas: WorkflowCanvasPage, runId: string) =>
  canvas.page.getByRole('button', { name: `Open run ${runId}` });

// Runs a run, so the stub lists it, then opens the Runs place.
async function ranThenRuns(
  canvas: WorkflowCanvasPage,
  row: ReturnType<typeof olderRunRow> = runRow('passed'),
): Promise<void> {
  await answerRunWith(canvas.page, WHOLE_RUN, [row]);
  await canvas.selectTab('Run');
  await canvas.startRun();
  await expect(canvas.runStatus).toContainText('Run passed.');
  await canvas.selectTab('Runs');
}

test('opens Runs from the top bar as its own place', async ({ canvas }) => {
  await canvas.selectTab('Runs');

  await canvas.expectTabLoaded('Runs');
  await expect(canvas.title).toHaveText('Runs');
  await expect(canvas.breadcrumbs).toContainText('Runs');
  await expect(canvas.page.getByRole('tab', { name: 'Design' })).toHaveCount(0);
});

test('lists a past run with its state, id, start time, length, harness and goal', async ({
  canvas,
}) => {
  await ranThenRuns(canvas);

  const row = canvas.page.getByTestId('runs-row').first();
  await expect(row).toContainText('Passed');
  await expect(row).toContainText(RUN_ID);
  await expect(row).toContainText('2026-10-24 04:12:05 UTC');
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

// With no `more`, the row is an older server's, with no end and no harness.
async function listOnlyOtherRun(
  canvas: WorkflowCanvasPage,
  more: { finished_at?: string; harness?: string } = {},
): Promise<void> {
  await canvas.page.route('**/api/runs', (route) =>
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
  await canvas.page.route('**/api/runs/*/events*', (route) =>
    route.fulfill({
      json: {
        events: [passed(1, 'draft'), passed(2, 'plan'), runPassed(3)],
        next: 3,
        finished: true,
      },
    }),
  );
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

test('takes the harness of a past run from its row, and reads no run for it', async ({
  canvas,
}) => {
  const reads: string[] = [];
  await canvas.page.route(`**/api/runs/${OTHER_RUN}`, (route) => {
    reads.push(route.request().url());
    return route.fulfill({ status: 404, json: { error: 'No such run.' } });
  });
  await canvas.page.route('**/api/runs', (route) =>
    route.fulfill({
      json: {
        runs: [
          {
            run_id: OTHER_RUN,
            started_at: '2026-10-24T04:00:00Z',
            finished_at: '2026-10-24T04:00:44Z',
            harness: 'claude-code',
            status: 'passed',
            goal: 'Add a greeting to the README',
            goal_truncated: false,
          },
        ],
      },
    }),
  );
  await canvas.page.route('**/api/runs/*/events*', (route) =>
    route.fulfill({
      json: {
        events: [passed(1, 'draft'), runPassed(2)],
        next: 2,
        finished: true,
      },
    }),
  );
  await canvas.open(STUB_LAUNCH_CODE);
  await canvas.selectTab('Runs');
  await openRun(canvas, OTHER_RUN).click();

  await canvas.stageCard('draft').click();

  const agent = canvas.page.getByRole('tabpanel', { name: 'Agent' });
  await expect(agent).toContainText('claude-code');
  await expect(agent).not.toContainText(
    'The harness this run used could not be read',
  );
  expect(reads).toEqual([]);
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
