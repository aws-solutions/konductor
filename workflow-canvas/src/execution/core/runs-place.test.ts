// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { RunSummaryRow } from './run-history';
import type { RunProgress } from './run-progress';
import { applyRunEvents, startFollowing } from './run-follow';
import {
  hasEnded,
  listLacksEnd,
  liveRow,
  openedState,
  rowDurationLabel,
  rowOf,
  runDurationLabel,
  runReadYet,
  waitingForRunEvents,
} from './runs-place';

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

describe('rowDurationLabel', () => {
  const passedRow = rows[0]!;

  it.each([
    ['2026-10-24T04:12:49Z', 'Took 0:44'],
    ['2026-10-24T05:14:08Z', 'Took 1:02:03'],
  ])('says a run that ended at %s %s', (finishedAt, text) => {
    expect(rowDurationLabel({ ...passedRow, finished_at: finishedAt })).toBe(
      text,
    );
  });

  it.each([
    ['no end, from an older server', { ...passedRow }],
    ['a null end', { ...passedRow, finished_at: null }],
    ['an end not of the contract form', { ...passedRow, finished_at: 'soon' }],
    [
      'a start not of the contract form',
      { ...passedRow, started_at: 'then', finished_at: '2026-10-24T04:12:49Z' },
    ],
    [
      'a running status, whatever its end',
      { ...passedRow, status: 'running', finished_at: '2026-10-24T04:12:49Z' },
    ],
  ] as const)('gives no figure for a row with %s', (_, row) => {
    expect(rowDurationLabel(row)).toBeUndefined();
  });
});

describe('listLacksEnd', () => {
  it('is true when any row has no finished_at, and false when each has one', () => {
    expect(listLacksEnd(rows)).toBe(true);
    expect(
      listLacksEnd([
        { ...rows[0]!, finished_at: '2026-10-24T04:12:49Z' },
        { ...rows[1]!, finished_at: null },
      ]),
    ).toBe(false);
    expect(listLacksEnd([])).toBe(false);
  });
});

describe('runDurationLabel', () => {
  it.each([
    [0, 'Took 0:00'],
    [44_000, 'Took 0:44'],
    [3_723_000, 'Took 1:02:03'],
  ])('says a run that passed in %i ms %s', (elapsedMs, text) => {
    expect(
      runDurationLabel({
        stages: { passed: 1, total: 1 },
        outcome: 'passed',
        elapsedMs,
      }),
    ).toBe(text);
  });

  it('says how long a run that ended with no last event took', () => {
    expect(
      runDurationLabel({
        stages: { passed: 1, total: 1 },
        ended: true,
        elapsedMs: 5_000,
      }),
    ).toBe('Took 0:05');
  });

  it('says how long a run that still goes on has been running', () => {
    expect(
      runDurationLabel({ stages: { passed: 0, total: 2 }, elapsedMs: 9_000 }),
    ).toBe('Running for 0:09');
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

describe('liveRow', () => {
  const listed: RunSummaryRow = {
    run_id: '20261024-0412-a7b3c',
    started_at: '2026-10-24T04:12:05Z',
    status: 'running',
    goal: 'g',
    goal_truncated: false,
  };
  const at = (over: Partial<RunProgress>): RunProgress => ({
    elapsedMs: 1000,
    ...over,
  });

  it('takes the wait from the stage the followed run is at, in both ways', () => {
    const live = (progress: RunProgress) => ({
      runId: listed.run_id,
      progress,
    });

    expect(
      liveRow(listed, live(at({ running: 'review', waiting: true }))),
    ).toEqual({
      ...listed,
      waiting: true,
    });
    expect(
      liveRow({ ...listed, waiting: true }, live(at({ running: 'ship' }))),
    ).toEqual(listed);
  });

  it('leaves the row of another run, a run that is over and a run with no stage at work as they are', () => {
    const waitingNow = at({ running: 'review', waiting: true });

    expect(liveRow(listed, { runId: 'other', progress: waitingNow })).toBe(
      listed,
    );
    const over = { ...listed, status: 'halted' as const };
    expect(liveRow(over, { runId: listed.run_id, progress: waitingNow })).toBe(
      over,
    );
    expect(liveRow(listed, { runId: listed.run_id, progress: at({}) })).toBe(
      listed,
    );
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
    stages: { passed: 1, total: 2 },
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

  it('says a run waits for a person when its stage at work does, whatever the list says', () => {
    expect(
      openedState(
        progress({ running: 'review', waiting: true }),
        row('running'),
      ),
    ).toEqual({ word: 'Waiting for a person', token: 'running' });
    expect(
      openedState(progress({ running: 'review' }), {
        ...row('running'),
        waiting: true,
      }),
    ).toEqual({ word: 'Running', token: 'running' });
  });

  it('has no word for a running stage when the list has no row, and says a run waits when it does', () => {
    expect(
      openedState(progress({ running: 'review' }), undefined),
    ).toBeUndefined();
    expect(
      openedState(progress({ running: 'review', waiting: true }), undefined),
    ).toEqual({ word: 'Waiting for a person', token: 'running' });
  });

  it('keeps the word of the list for a run that is over, whatever stage its events still show at work', () => {
    expect(
      openedState(
        progress({ running: 'review', waiting: true }),
        row('halted'),
      ),
    ).toEqual({ word: 'Halted', token: 'halted' });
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

describe('waitingForRunEvents', () => {
  const pending = startFollowing(['draft', 'review']);
  const read = applyRunEvents(pending, [
    { seq: 1, type: 'stage_state', stage: 'draft', status: 'passed' },
  ]);
  const row = (status: RunSummaryRow['status']): RunSummaryRow => ({
    run_id: '20261024-0412-a7b3c',
    started_at: '2026-10-24T04:12:05Z',
    status,
    goal: 'Add a greeting',
    goal_truncated: false,
  });

  it('knows the follower is holding a run no event has been read for', () => {
    expect(runReadYet(undefined)).toBe(false);
    expect(runReadYet(pending)).toBe(false);
    expect(runReadYet(read)).toBe(true);
  });

  it('waits for the events of a run the list already has as over', () => {
    expect(waitingForRunEvents(row('passed'), pending)).toBe(true);
    expect(waitingForRunEvents(row('halted'), undefined)).toBe(true);
  });

  it('waits for nothing once those events have been read', () => {
    expect(waitingForRunEvents(row('passed'), read)).toBe(false);
  });

  it('waits for nothing for a run the list has as running', () => {
    expect(waitingForRunEvents(row('running'), pending)).toBe(false);
  });

  it('waits for nothing for a run the list does not have', () => {
    expect(waitingForRunEvents(undefined, pending)).toBe(false);
  });
});
