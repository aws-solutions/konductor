// SPDX-License-Identifier: Apache-2.0
import type { Page } from '@playwright/test';

import { POLL_GAP_MS } from '../../src/run-client/poll-run';

const RUN_ID = '20261024-0412-a7b3c';

/** Makes the page's call to start a run fail with the status and body. */
export async function refuseRunsWith(
  page: Page,
  status: number,
  body: { error: string; code: string; fix?: string },
): Promise<void> {
  await page.route('**/api/run', (route) =>
    route.fulfill({ status, json: body }),
  );
}

/** One event of a run, as `GET /api/runs/{id}/events` sends it. */
export type RunEventBody = Record<string, unknown> & { seq: number };

/** The `stage_state` event of a stage that passed. */
export const passed = (seq: number, stage: string): RunEventBody => ({
  seq,
  type: 'stage_state',
  stage,
  status: 'passed',
});

/** The `stage_state` event of a stage that is at work. */
export const running = (seq: number, stage: string): RunEventBody => ({
  seq,
  type: 'stage_state',
  stage,
  status: 'running',
});

/** One `console` event: line `n` of the standard output of a stage. */
export const consoleLine = (
  seq: number,
  stage: string,
  n: number,
  text: string,
): RunEventBody => ({ seq, type: 'console', stage, n, text });

/** The `stage_state` event of a stage that stopped the run. */
export const blocked = (
  seq: number,
  stage: string,
  reason: string,
): RunEventBody => ({
  seq,
  type: 'stage_state',
  stage,
  status: 'blocked',
  reason,
});

/** The `run_finished` event of a run that ended with the status. */
export const runFinished = (
  seq: number,
  status: 'passed' | 'halted',
): RunEventBody => ({
  seq,
  type: 'run_finished',
  at: '2026-10-24T04:12:49Z',
  status,
  exit_code: status === 'passed' ? 0 : 1,
});

/** The `run_finished` event of a run that passed. */
export const runPassed = (seq: number): RunEventBody =>
  runFinished(seq, 'passed');

/** One row of `GET /api/runs`. */
export function runRow(status: 'running' | 'passed' | 'halted' = 'passed') {
  return {
    run_id: RUN_ID,
    started_at: '2026-10-24T04:12:05Z',
    status,
    goal: 'Add a greeting to the README',
    goal_truncated: false,
  };
}

/** One `stages` entry of `GET /api/runs/{id}`. */
export type RunStageBody = { status: string; reason?: string };

/** The body of `GET /api/runs/{id}` for a run at those stage states. */
export function runBody(
  stages: Record<string, RunStageBody>,
  status: 'running' | 'passed' | 'halted' = 'running',
) {
  const over = status === 'running';
  return {
    run: {
      run_id: RUN_ID,
      workflow: 'hello',
      harness: 'kiro-cli',
      status,
      started_at: '2026-10-24T04:12:05Z',
      finished_at: over ? null : '2026-10-24T04:12:49Z',
      exit_code: over ? null : status === 'passed' ? 0 : 1,
      order: Object.keys(stages),
      stages,
      checks: {},
    },
  };
}

/**
 * Answers the calls of a run that is followed by reading it, for a server
 * that does not serve the event stream: the start is accepted, the past runs
 * are the rows given, and the run reads walk the bodies given, one for each
 * gap the poller waits, with the last one standing for every read after
 * them. The event stream answers the 404 the real server does, so a page
 * that called it anyway would be seen to.
 */
export async function answerRunStates(
  page: Page,
  bodies: readonly ReturnType<typeof runBody>[],
  runs: readonly ReturnType<typeof runRow>[] = [runRow('running')],
): Promise<void> {
  // The body is picked by the time since the first read, not by a count of
  // reads: the poller, the checks reader and the harness reader all call this
  // same path, so a cursor that moved on every request would hand a poll
  // whichever body the other readers had left, and adding or dropping one of
  // their reads would silently remap the sequence. Each body holds the gap
  // the poller waits, and the half gap centres a poll in its own window.
  let firstRead: number | undefined;
  await page.route('**/api/run', (route) =>
    route.fulfill({ status: 202, json: { run_id: RUN_ID } }),
  );
  await page.route('**/api/runs', (route) => route.fulfill({ json: { runs } }));
  await page.route('**/api/runs/*', (route) => {
    firstRead ??= Date.now();
    const gaps = Math.floor(
      (Date.now() - firstRead + POLL_GAP_MS / 2) / POLL_GAP_MS,
    );
    return route.fulfill({
      json: bodies[Math.min(gaps, bodies.length - 1)],
    });
  });
  // Registered last, so it wins over the read above for this path.
  await page.route('**/api/runs/*/events*', (route) =>
    route.fulfill({
      status: 404,
      json: { code: 'not_found', error: 'There is no such path.' },
    }),
  );
}

/**
 * Answers the calls of a run with fixed replies: the start is accepted, the
 * events come in one page, the past runs are the rows given and the run's
 * check states are the map given. The stub
 * runs one run at a time, so this leaves it for the tests that run on it,
 * and a run here never waits the three seconds a stage takes there.
 */
export async function answerRunWith(
  page: Page,
  events: readonly RunEventBody[],
  runs: readonly ReturnType<typeof runRow>[] = [runRow()],
  {
    finished = true,
    checks = {},
  }: {
    readonly finished?: boolean;
    readonly checks?: Readonly<Record<string, string>>;
  } = {},
): Promise<void> {
  await page.route('**/api/run', (route) =>
    route.fulfill({ status: 202, json: { run_id: RUN_ID } }),
  );
  await page.route('**/api/runs', (route) => route.fulfill({ json: { runs } }));
  await page.route('**/api/runs/*', (route) =>
    route.fulfill({ json: { run: { checks } } }),
  );
  // Registered last, so it wins over the list route above for this path.
  await page.route('**/api/runs/*/events*', (route) =>
    route.fulfill({
      json: { events, next: events.at(-1)?.seq ?? 0, finished },
    }),
  );
}
