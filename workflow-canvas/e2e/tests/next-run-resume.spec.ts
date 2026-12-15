// SPDX-License-Identifier: Apache-2.0
import { expectNoAccessibilityViolations } from '../support/accessibility';
import { expect, openWithout, test } from '../support/fixtures';
import {
  answerResumable,
  NEW_ID,
  OLD_ID,
  openHalted,
  OUTPUTS_CHANGED,
} from '../support/resume-routes';
import { runBody, running } from '../support/run-routes';
import type { WorkflowCanvasPage } from '../support/workflow-canvas-page';

const resumeButton = (canvas: WorkflowCanvasPage) =>
  canvas.page.getByRole('button', { name: 'Resume' });

test('resumes a stopped run and follows the new one, which links back', async ({
  canvas,
}) => {
  const { posts } = await answerResumable(canvas.page);
  await openHalted(canvas);

  await resumeButton(canvas).click();

  const region = canvas.page.getByRole('region', { name: `Run ${NEW_ID}` });
  await expect(region).toBeFocused();
  await expect(canvas.stageCard('review')).toContainText('Running');
  await expect(canvas.page.getByTestId('runs-resumed-from')).toHaveText(
    `Resumed from ${OLD_ID}`,
  );
  expect(posts()).toBe(1);

  await canvas.page.getByRole('button', { name: OLD_ID, exact: true }).click();
  await expect(
    canvas.page.getByRole('region', { name: `Run ${OLD_ID}` }),
  ).toBeFocused();
});

const REFUSALS = [
  {
    name: 'outputs_changed',
    resume: OUTPUTS_CHANGED,
    says: 'A file that an earlier stage made has changed since that stage passed',
    fix: 'Put the file back as it was, or start a new run with Run.',
  },
  {
    name: 'params_not_kept',
    resume: {
      status: 409,
      json: {
        error: 'This run did not keep its params.',
        code: 'cannot_resume',
        reason: 'params_not_kept',
      },
    },
    says: 'This run did not keep the values it was started with',
    fix: 'Start a new run with Run instead.',
  },
  {
    name: 'workflow_changed',
    resume: {
      status: 409,
      json: {
        error: 'The workflow changed since this run started.',
        code: 'cannot_resume',
        reason: 'workflow_changed',
      },
    },
    says: 'The recipe has changed since this run started.',
    fix: 'Put the recipe back as it was, or start a new run with Run.',
  },
  {
    name: 'invalid_workflow',
    resume: {
      status: 422,
      json: { error: 'The workflow has errors.', code: 'invalid_workflow' },
    },
    says: 'The recipe this run used no longer passes the checks.',
    fix: 'Open it in Design to see what is wrong',
  },
  {
    name: 'trust_required',
    resume: {
      status: 409,
      json: {
        error:
          'This recipe is not trusted yet, and flow view cannot ask in its terminal.',
        code: 'trust_required',
        fix: 'Run `konductor flow trust hello` in a terminal in the project folder, then press Run again.',
      },
    },
    says: 'The recipe is not trusted yet.',
    fix: 'Run konductor flow trust hello in a terminal in the project folder, then press Resume again.',
  },
  {
    name: 'trust_pending',
    resume: {
      status: 409,
      json: {
        error: 'A trust question is already open in the terminal of flow view.',
        code: 'trust_pending',
      },
    },
    says: 'The terminal where flow view runs is asking whether to trust the recipe.',
    fix: 'Answer it there, then press Resume again.',
  },
  {
    name: 'trust_declined',
    resume: {
      status: 409,
      json: {
        error:
          'You answered no in the flow view terminal, so it will not ask about this version of the recipe again until flow view restarts.',
        code: 'trust_declined',
        fix: 'Run `konductor flow trust hello` in a terminal in the project folder, then press Run again.',
      },
    },
    says: 'The recipe was not trusted in the terminal where flow view runs.',
    fix: 'Run konductor flow trust hello in a terminal in the project folder, then press Resume again.',
  },
] as const;

for (const refusal of REFUSALS) {
  test(`says a ${refusal.name} refusal in plain words, with the fix`, async ({
    canvas,
  }) => {
    await answerResumable(canvas.page, refusal.resume);
    await openHalted(canvas);

    await resumeButton(canvas).click();

    const alert = canvas.page.getByTestId('runs-resume-error');
    await expect(alert).toContainText('The run could not be resumed');
    await expect(alert).toContainText(refusal.says);
    await expect(alert).toContainText(refusal.fix);
    await expect(alert).not.toContainText(refusal.name);
    await expect(canvas.page.getByTestId('run-live-status')).toContainText(
      refusal.says,
    );
    await expect(resumeButton(canvas)).toBeFocused();
    await expect(
      canvas.page.getByRole('region', { name: `Run ${OLD_ID}` }),
    ).toBeVisible();
  });
}

test('passes the accessibility checks with a refusal on show', async ({
  canvas,
}) => {
  await answerResumable(canvas.page, OUTPUTS_CHANGED);
  await openHalted(canvas);
  await resumeButton(canvas).click();
  await expect(canvas.page.getByTestId('runs-resume-error')).toBeVisible();

  await expectNoAccessibilityViolations(canvas.page);
});

test('offers no Resume and no link on a server without resumeRun', async ({
  page,
}) => {
  const reads: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (path === `/api/runs/${OLD_ID}`) reads.push(path);
  });
  await answerResumable(page);
  const canvas = await openWithout(page, ['resumeRun']);
  // The Run view shows the newest ended run of the list, this one, and reads
  // its checks. Those reads are made by the time it says how the run ended.
  await canvas.selectTab('Run');
  await expect(canvas.runStatus).toContainText('Run halted');
  reads.length = 0;
  await openHalted(canvas);
  await expect(canvas.stageCard('review')).toContainText('Blocked');

  await expect(resumeButton(canvas)).toHaveCount(0);
  await expect(page.getByTestId('runs-resumed-from')).toHaveCount(0);
  // The run's own read is only for its harness, which the row has here.
  expect(reads).toEqual([]);
});

test('keeps Resume off, with the reason, while a run of the recipe is going', async ({
  canvas,
}) => {
  const going = '20261024-0600-g0ing';
  const { posts } = await answerResumable(canvas.page);
  // Registered after the routes above, so these win for the run started here.
  await canvas.page.route('**/api/run', (route) =>
    route.fulfill({ status: 202, json: { run_id: going } }),
  );
  await canvas.page.route(`**/api/runs/${going}`, (route) =>
    route.fulfill({
      json: runBody({
        draft: { status: 'running' },
        review: { status: 'pending' },
      }),
    }),
  );
  await canvas.page.route(`**/api/runs/${going}/events*`, (route) =>
    route.fulfill({
      json: { events: [running(1, 'draft')], next: 1, finished: false },
    }),
  );
  await canvas.selectTab('Run');
  await canvas.startRun();
  await expect(canvas.stopRun).toBeVisible();

  await openHalted(canvas);

  await expect(resumeButton(canvas)).toHaveAttribute('aria-disabled', 'true');
  await expect(canvas.page.getByTestId('runs-resume-off')).toHaveText(
    'Another run is going. Resume is on again once it ends.',
  );
  await resumeButton(canvas).focus();
  await expect(resumeButton(canvas)).toBeFocused();
  expect(posts()).toBe(0);
});
