// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { applyRunEvents, startFollowing } from '../execution/core/run-follow';
import type { RunSummaryRow } from '../execution/core/run-history';
import { runProgress } from '../execution/core/run-progress';
import { runDetails, runParamLines, type RunDetailsInput } from './run-details';

const ZONE = { locale: 'en-US', timeZone: 'UTC' };
const STARTED = Date.parse('2026-10-24T04:12:05Z');

const ROW: RunSummaryRow = {
  run_id: '20261024-0412-a7b3c',
  started_at: '2026-10-24T04:12:05Z',
  finished_at: '2026-10-24T04:12:49Z',
  harness: 'kiro-cli',
  status: 'halted',
  goal: 'Add a greeting',
  goal_truncated: false,
};

const HALTED = applyRunEvents(startFollowing(['draft']), [
  { seq: 1, type: 'stage_state', stage: 'draft', status: 'blocked' },
  {
    seq: 2,
    type: 'run_finished',
    status: 'halted',
    exit_code: 1,
    at: '2026-10-24T04:12:49Z',
  },
]);

function detailsOf(over: Partial<RunDetailsInput> = {}) {
  const shown = runDetails({
    harness: 'kiro-cli',
    row: ROW,
    run: HALTED,
    progress: runProgress(HALTED, { startedAt: STARTED }, () => STARTED),
    checks: [
      { id: 'readme-exists', state: 'deferred', verified: false, stages: [] },
      { id: 'builds', state: 'verified', verified: true, stages: ['draft'] },
    ],
    params: undefined,
    fileOfThisRun: true,
    fileChanged: false,
    zone: ZONE,
    ...over,
  });
  return Object.fromEntries(shown.map((line) => [line.label, line.value]));
}

describe('runDetails', () => {
  it('says what the server sent of a run that has ended', () => {
    expect(detailsOf()).toEqual({
      Harness: 'kiro-cli',
      Started: 'Oct 24, 2026, 4:12:05 AM UTC',
      Finished: 'Oct 24, 2026, 4:12:49 AM UTC',
      Took: '0:44',
      'Exit code': '1',
      Checks: 'readme-exists: Deferred, builds: Verified',
      'Recipe file': 'The same as the file saved now under the same name.',
      Goal: 'Add a greeting',
    });
  });

  it('says a run still going has no end, time or exit code yet', () => {
    const going = startFollowing(['draft']);
    const shown = detailsOf({
      row: { ...ROW, status: 'running', finished_at: null },
      run: going,
      progress: runProgress(going, { startedAt: 0 }, () => 5_000),
      checks: [],
    });

    expect(shown.Finished).toBe('Still running');
    expect(shown.Took).toBe('Still running');
    expect(shown['Exit code']).toBe('None while it runs');
    expect(shown.Checks).toBe('None declared');
  });

  it('says the checks are not known until a read of them has answered', () => {
    expect(detailsOf({ checks: undefined }).Checks).toBe('Not known');
  });

  it('says Not known for what the page has not got', () => {
    const shown = detailsOf({
      harness: undefined,
      row: undefined,
      run: undefined,
      progress: undefined,
    });

    expect(shown.Harness).toBe('Not known');
    expect(shown.Started).toBe('Not known');
    expect(shown.Finished).toBe('Not known');
    expect(shown.Took).toBe('Not known');
    expect(shown['Exit code']).toBe('Not known');
    expect(shown.Goal).toBe('Not known');
  });

  it('says what the recipe file was compared with', () => {
    expect(detailsOf({ fileChanged: true })['Recipe file']).toBe(
      'Differs from the file saved now under the same name, or the server could not compare the two.',
    );
    expect(detailsOf({ fileOfThisRun: false })['Recipe file']).toBe(
      'Not read. The page could not get it.',
    );
  });

  it('gives the goal as the list has it, cut or empty', () => {
    expect(detailsOf({ row: { ...ROW, goal_truncated: true } }).Goal).toBe(
      'Add a greeting… (cut short by the list)',
    );
    expect(detailsOf({ row: { ...ROW, goal: '' } }).Goal).toBe('No goal');
  });

  it('gives the goal the run kept, whole, over the one the list cut', () => {
    const cut = { ...ROW, goal_truncated: true };
    expect(
      detailsOf({ row: cut, params: { goal: 'Add a greeting to the README' } })
        .Goal,
    ).toBe('Add a greeting to the README');
    expect(detailsOf({ params: { goal: '' } }).Goal).toBe('No goal');
    expect(detailsOf({ row: undefined, params: { goal: 'Add' } }).Goal).toBe(
      'Add',
    );
  });
});

describe('runParamLines', () => {
  it('lists every param but the goal, in the order given', () => {
    expect(
      runParamLines({ ticket: 'T-42', goal: 'Triage', feature: 'CSV' }),
    ).toEqual([
      { name: 'ticket', value: 'T-42' },
      { name: 'feature', value: 'CSV' },
    ]);
  });

  it('lists none for a run with only its goal', () => {
    expect(runParamLines({ goal: 'Triage' })).toEqual([]);
  });

  it('has nothing to list when the server gave no params', () => {
    expect(runParamLines(undefined)).toBeUndefined();
  });
});
