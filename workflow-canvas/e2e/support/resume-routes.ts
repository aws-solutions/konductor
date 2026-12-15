// SPDX-License-Identifier: Apache-2.0
import { expect, type Page } from '@playwright/test';
import {
  blocked,
  passed,
  runBody,
  runFinished,
  runRow,
  running,
  type RunEventBody,
} from './run-routes';
import type { WorkflowCanvasPage } from './workflow-canvas-page';

export const OLD_ID = '20261024-0412-a7b3c';
export const NEW_ID = '20261024-0501-k3m9q';

const OLD_EVENTS: readonly RunEventBody[] = [
  passed(1, 'draft'),
  blocked(2, 'review', 'STOPPED'),
  runFinished(3, 'halted'),
];

// The new run carries `draft` and is at work on `review`.
const NEW_EVENTS: readonly RunEventBody[] = [
  passed(1, 'draft'),
  running(2, 'review'),
];

export interface Resume {
  readonly status: number;
  readonly json: Record<string, unknown>;
}

const RESUMED: Resume = {
  status: 202,
  json: { run_id: NEW_ID, resumed_from: OLD_ID },
};

/** The refusal of a resume after a declared output changed. */
export const OUTPUTS_CHANGED: Resume = {
  status: 409,
  json: {
    error: 'The output `DRAFT.md` of stage `draft` changed.',
    code: 'cannot_resume',
    reason: 'outputs_changed',
  },
};

/**
 * Answers the calls of a halted run and of the run a resume starts from it:
 * the list has the halted one, each run reads and streams its own state, and
 * the resume answers with `resume`. The posts it was sent are counted.
 */
export async function answerResumable(
  page: Page,
  resume: Resume = RESUMED,
): Promise<{ posts: () => number }> {
  let posts = 0;
  await page.route('**/api/runs', (route) =>
    route.fulfill({ json: { runs: [runRow('halted')] } }),
  );
  await page.route('**/api/runs/*', (route) => {
    const id = new URL(route.request().url()).pathname.split('/').at(-1);
    const old = runBody(
      {
        draft: { status: 'passed' },
        review: { status: 'blocked', reason: 'STOPPED' },
      },
      'halted',
    );
    if (id !== NEW_ID) return route.fulfill({ json: old });
    const fresh = runBody(
      { draft: { status: 'passed' }, review: { status: 'running' } },
      'running',
    );
    return route.fulfill({
      json: {
        run: { ...fresh.run, run_id: NEW_ID, resumed_from: OLD_ID },
      },
    });
  });
  await page.route('**/api/runs/*/events*', (route) => {
    const id = new URL(route.request().url()).pathname.split('/').at(-2);
    const events = id === NEW_ID ? NEW_EVENTS : OLD_EVENTS;
    return route.fulfill({
      json: {
        events,
        next: events.at(-1)?.seq ?? 0,
        finished: id !== NEW_ID,
      },
    });
  });
  await page.route('**/api/runs/*/resume', (route) => {
    posts += 1;
    return route.fulfill({ status: resume.status, json: resume.json });
  });
  return { posts: () => posts };
}

/** Opens the halted run in the Runs place. */
export async function openHalted(canvas: WorkflowCanvasPage): Promise<void> {
  await canvas.selectTab('Runs');
  await canvas.page.getByRole('button', { name: `Open run ${OLD_ID}` }).click();
  await expect(canvas.page.getByTestId('runs-opened-state')).toHaveText(
    'Halted',
  );
}
