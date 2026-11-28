// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { RunSummaryRow } from './run-history';
import type { RunProgress } from './run-progress';
import { hasEnded, openedState, rowOf, runDurationLabel } from './runs-place';

const rows: RunSummaryRow[] = [
  {
    run_id: '20261024-0412-a7b3c',
    started_at: '2026-10-24T04:12:05Z',
    status: 'passed',
    goal: 'Add a greeting',
    goal_truncated: false,
  },
  {
    run_id: '20261024-0430-k2m9q',
    started_at: '2026-10-24T04:30:11Z',
    status: 'running',
    goal: '',
    goal_truncated: false,
  },
];

describe('runDurationLabel', () => {
  it.each([
    [0, 'Took 0:00'],
    [44_000, 'Took 0:44'],
    [3_723_000, 'Took 1:02:03'],
  ])('says a run that passed in %i ms %s', (elapsedMs, text) => {
    expect(
      runDurationLabel({
        passed: 1,
        total: 1,
        outcome: 'passed',
        elapsedMs,
      }),
    ).toBe(text);
  });

  it('says how long a run that ended with no last event took', () => {
    expect(
      runDurationLabel({ passed: 1, total: 1, ended: true, elapsedMs: 5_000 }),
    ).toBe('Took 0:05');
  });

  it('says how long a run that still goes on has been running', () => {
    expect(runDurationLabel({ passed: 0, total: 2, elapsedMs: 9_000 })).toBe(
      'Running for 0:09',
    );
  });

  it('has nothing to say before there is a run to time', () => {
    expect(runDurationLabel(undefined)).toBeUndefined();
  });
});

describe('hasEnded', () => {
  it.each([
    ['passed', true],
    ['halted', true],
    ['running', false],
  ] as const)('says a %s run has ended: %s', (status, ended) => {
    expect(hasEnded({ ...rows[0]!, status })).toBe(ended);
  });

  it('says nothing has ended for a run the list does not hold', () => {
    expect(hasEnded(undefined)).toBe(false);
  });
});

describe('rowOf', () => {
  it('finds the run by its id', () => {
    expect(rowOf(rows, '20261024-0430-k2m9q')?.status).toBe('running');
  });

  it.each([
    ['an id the list does not hold', 'gone'],
    ['no id at all', undefined],
  ])('has nothing for %s', (_what, runId) => {
    expect(rowOf(rows, runId)).toBeUndefined();
  });
});

describe('openedState', () => {
  const row = (status: RunSummaryRow['status']): RunSummaryRow => ({
    run_id: '20261024-0412-a7b3c',
    started_at: '2026-10-24T04:12:05Z',
    status,
    goal: 'Add a greeting',
    goal_truncated: false,
  });
  const progress = (over: Partial<RunProgress> = {}): RunProgress => ({
    passed: 1,
    total: 2,
    elapsedMs: 1000,
    ...over,
  });

  it('is the outcome of the run the events report', () => {
    expect(
      openedState(progress({ outcome: 'passed' }), row('running')),
    ).toEqual({ word: 'Passed', token: 'passed' });
    expect(
      openedState(progress({ outcome: 'halted' }), row('running')),
    ).toEqual({ word: 'Halted', token: 'halted' });
  });

  it('is Ended for a run whose events stop without saying how', () => {
    expect(openedState(progress({ ended: true }), row('running'))).toEqual({
      word: 'Ended',
      token: 'ended',
    });
  });

  it('is the row of the list while the run reports nothing of its own', () => {
    expect(openedState(progress(), row('running'))).toEqual({
      word: 'Running',
      token: 'running',
    });
    expect(openedState(undefined, row('halted'))).toEqual({
      word: 'Halted',
      token: 'halted',
    });
  });

  it('is nothing at all without a row or a run', () => {
    expect(openedState(undefined, undefined)).toBeUndefined();
  });
});
