// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { applyRunEvents, startFollowing, type RunEvent } from './run-follow';
import {
  formatElapsed,
  progressCounts,
  progressText,
  runProgress,
  withoutStageCount,
  type RunProgress,
} from './run-progress';

const START = 1_000_000;
const clockAt = (ms: number) => () => START + ms;

function runOf(events: readonly RunEvent[]) {
  return applyRunEvents(startFollowing(['draft', 'review', 'ship']), events);
}

const DRAFT_PASSED: RunEvent[] = [
  { seq: 1, type: 'stage_state', stage: 'draft', status: 'running' },
  { seq: 2, type: 'stage_state', stage: 'draft', status: 'passed' },
];

describe('runProgress', () => {
  it('counts the passed stages and names the one at work', () => {
    const run = runOf([
      ...DRAFT_PASSED,
      { seq: 3, type: 'stage_state', stage: 'review', status: 'running' },
    ]);

    expect(runProgress(run, { startedAt: START }, clockAt(42_000))).toEqual({
      stages: { passed: 1, total: 3 },
      running: 'review',
      elapsedMs: 42_000,
    });
  });

  it('says the stage at work waits for a person', () => {
    const run = runOf([
      ...DRAFT_PASSED,
      {
        seq: 3,
        type: 'stage_state',
        stage: 'review',
        status: 'running',
        waiting: true,
      },
    ]);

    expect(runProgress(run, { startedAt: START }, clockAt(1000))).toMatchObject(
      {
        running: 'review',
        waiting: true,
      },
    );
  });

  it('names the blocked stage and its reason, and the outcome', () => {
    const run = runOf([
      ...DRAFT_PASSED,
      {
        seq: 3,
        type: 'stage_state',
        stage: 'review',
        status: 'blocked',
        reason: 'CHECK_FAILED',
      },
      {
        seq: 4,
        type: 'run_finished',
        at: '1970-01-01T00:16:49Z',
        status: 'halted',
        exit_code: 1,
      },
    ]);

    expect(
      runProgress(
        run,
        { startedAt: START, finishedAt: START + 9_000 },
        clockAt(60_000),
      ),
    ).toEqual({
      stages: { passed: 1, total: 3 },
      blocked: { name: 'review', reason: 'CHECK_FAILED' },
      outcome: 'halted',
      elapsedMs: 9_000,
    });
  });

  it('stops the elapsed time at the end of the run', () => {
    const progress = runProgress(
      runOf(DRAFT_PASSED),
      { startedAt: START, finishedAt: START + 5_000 },
      clockAt(99_000),
    );

    expect(progress.elapsedMs).toBe(5_000);
  });

  it('stops the elapsed time at the at of run_finished when the timing has no end', () => {
    const finished = runOf([
      ...DRAFT_PASSED,
      {
        seq: 3,
        type: 'run_finished',
        at: '1970-01-01T00:16:47Z',
        status: 'passed',
        exit_code: 0,
      },
    ]);

    // START is 00:16:40, so the run took 7 seconds.
    const progress = runProgress(
      finished,
      { startedAt: START },
      clockAt(500_000),
    );
    expect(progress.outcome).toBe('passed');
    expect(progress.elapsedMs).toBe(7_000);
  });

  it('reads the clock while the run goes on', () => {
    let now = START + 1_000;
    const clock = () => now;
    const run = runOf(DRAFT_PASSED);

    expect(runProgress(run, { startedAt: START }, clock).elapsedMs).toBe(1_000);
    now = START + 3_500;
    expect(runProgress(run, { startedAt: START }, clock).elapsedMs).toBe(3_500);
  });

  it('never gives a negative elapsed time for a clock behind the start', () => {
    const progress = runProgress(
      runOf([]),
      { startedAt: START },
      clockAt(-2_000),
    );

    expect(progress.elapsedMs).toBe(0);
  });
});

describe('runProgress with the run over and no last event', () => {
  it('shows no stage at work', () => {
    const run = runOf([
      { seq: 1, type: 'stage_state', stage: 'draft', status: 'running' },
    ]);

    const progress = runProgress(run, { startedAt: START }, clockAt(3_000), {
      ended: true,
    });

    expect(progress.running).toBeUndefined();
    expect(progress.ended).toBe(true);
  });

  it('names the later blocked stage and counts both after a loop exhausted with continue', () => {
    const run = runOf([
      {
        seq: 1,
        type: 'stage_state',
        stage: 'draft',
        status: 'blocked',
        reason: 'LOOP_EXHAUSTED',
      },
      { seq: 2, type: 'stage_state', stage: 'review', status: 'running' },
      {
        seq: 3,
        type: 'stage_state',
        stage: 'review',
        status: 'blocked',
        reason: 'TIMEOUT',
      },
      {
        seq: 4,
        type: 'run_finished',
        at: '1970-01-01T00:16:49Z',
        status: 'halted',
        exit_code: 1,
      },
    ]);
    const progress = runProgress(run, { startedAt: START }, clockAt(1_000));

    expect(progress.blocked).toEqual({
      name: 'review',
      reason: 'TIMEOUT',
      count: 2,
    });
    expect(progressText(progress)).toBe(
      'Run halted at review. 0 of 3 stages passed.',
    );
    expect(progressCounts(progress).map((c) => c.label)).toContain('2 blocked');
  });

  it('keeps the blocked stage it did read', () => {
    const run = runOf([
      {
        seq: 1,
        type: 'stage_state',
        stage: 'draft',
        status: 'blocked',
        reason: 'RESULT_MISSING',
      },
    ]);

    const progress = runProgress(run, { startedAt: START }, clockAt(3_000), {
      ended: true,
    });

    expect(progress.blocked?.name).toBe('draft');
  });

  it('leaves the stage at work alone when the run said how it ended', () => {
    const run = runOf([
      { seq: 1, type: 'stage_state', stage: 'draft', status: 'passed' },
      { seq: 2, type: 'stage_state', stage: 'review', status: 'running' },
    ]);

    const progress = runProgress(run, { startedAt: START }, clockAt(3_000));

    expect(progress.running).toBe('review');
    expect(progress).not.toHaveProperty('ended');
  });
});

describe('runProgress of a run drawn against another file', () => {
  it('counts no stages of a file that is not the run own', () => {
    const run = runOf([
      ...DRAFT_PASSED,
      { seq: 3, type: 'stage_state', stage: 'review', status: 'running' },
    ]);

    const progress = runProgress(run, { startedAt: START }, clockAt(42_000), {
      ofThisRun: false,
    });

    expect(progress).not.toHaveProperty('stages');
    expect(progress).toEqual({ running: 'review', elapsedMs: 42_000 });
  });

  it('keeps the outcome, the elapsed time and the stage it stopped at', () => {
    const run = runOf([
      ...DRAFT_PASSED,
      {
        seq: 3,
        type: 'stage_state',
        stage: 'review',
        status: 'blocked',
        reason: 'CHECK_FAILED',
      },
      {
        seq: 4,
        type: 'run_finished',
        at: '1970-01-01T00:16:49Z',
        status: 'halted',
        exit_code: 1,
      },
    ]);

    expect(
      runProgress(run, { startedAt: START }, clockAt(60_000), {
        ofThisRun: false,
      }),
    ).toEqual({
      blocked: { name: 'review', reason: 'CHECK_FAILED' },
      outcome: 'halted',
      elapsedMs: 9_000,
    });
  });
});

describe('progressText', () => {
  const base: RunProgress = {
    stages: { passed: 1, total: 3 },
    elapsedMs: 0,
  };

  it.each<[string, RunProgress, string]>([
    [
      'a stage at work',
      { ...base, running: 'review' },
      'Running review. 1 of 3 stages passed.',
    ],
    [
      'no stage at work',
      base,
      'Waiting for the next stage. 1 of 3 stages passed.',
    ],
    [
      'a blocked stage before the end event',
      { ...base, blocked: { name: 'review' } },
      'Blocked at review. 1 of 3 stages passed.',
    ],
    [
      'a stage at work after a loop exhausted with continue',
      { ...base, running: 'ship', blocked: { name: 'review' } },
      'Running ship. 1 of 3 stages passed.',
    ],
    [
      'a run that is over with no last event',
      { ...base, ended: true as const },
      'The run ended. 1 of 3 stages passed.',
    ],
    [
      'a halted run',
      { ...base, blocked: { name: 'review' }, outcome: 'halted' },
      'Run halted at review. 1 of 3 stages passed.',
    ],
    [
      'a passed run',
      { ...base, stages: { passed: 3, total: 3 }, outcome: 'passed' },
      'Run passed. 3 of 3 stages passed.',
    ],
  ])('says where the run is with %s', (_, progress, text) => {
    expect(progressText(progress)).toBe(text);
  });
});

describe('progressText of a run with no count of its stages', () => {
  it.each<[string, RunProgress, string]>([
    ['a passed run', { outcome: 'passed', elapsedMs: 0 }, 'Run passed.'],
    [
      'a halted run',
      { outcome: 'halted', blocked: { name: 'review' }, elapsedMs: 0 },
      'Run halted at review.',
    ],
    ['a stage at work', { running: 'review', elapsedMs: 0 }, 'Running review.'],
    [
      'a run that is over with no last event',
      { ended: true, elapsedMs: 0 },
      'The run ended.',
    ],
    ['a run between stages', { elapsedMs: 0 }, 'Waiting for the next stage.'],
  ])('says where the run is and no more for %s', (_what, progress, text) => {
    expect(progressText(progress)).toBe(text);
  });
});

describe('progressCounts', () => {
  const base: RunProgress = {
    stages: { passed: 1, total: 3 },
    elapsedMs: 0,
  };

  it.each([
    [
      'a run with a stage at work',
      { ...base, running: 'review' },
      ['passed: 1 of 3 passed', 'working: 1 working'],
    ],
    ['a run no stage is at work in', base, ['passed: 1 of 3 passed']],
    [
      'a halted run',
      { ...base, blocked: { name: 'review' }, outcome: 'halted' as const },
      ['passed: 1 of 3 passed', 'blocked: 1 blocked'],
    ],
    [
      'a passed run',
      { ...base, stages: { passed: 3, total: 3 }, outcome: 'passed' as const },
      ['passed: 3 of 3 passed'],
    ],
  ])('counts the stages of %s', (_what, progress, expected) => {
    expect(
      progressCounts(progress).map((count) => `${count.id}: ${count.label}`),
    ).toEqual(expected);
  });
});

describe('formatElapsed', () => {
  it.each([
    [0, '0:00'],
    [999, '0:00'],
    [42_000, '0:42'],
    [65_000, '1:05'],
    [3_599_000, '59:59'],
    [3_723_000, '1:02:03'],
    [-5_000, '0:00'],
  ])('writes %i ms as %s', (ms, text) => {
    expect(formatElapsed(ms)).toBe(text);
  });
});

describe('progressCounts of a run with no count of its stages', () => {
  it('counts no passed stages, since there is no total to count them in', () => {
    expect(progressCounts({ outcome: 'passed', elapsedMs: 0 })).toEqual([]);
  });

  it.each<[string, RunProgress, string[]]>([
    [
      'the stage at work',
      { running: 'review', elapsedMs: 0 },
      ['working: 1 working'],
    ],
    [
      'the stage that stopped it',
      { blocked: { name: 'review' }, outcome: 'halted', elapsedMs: 0 },
      ['blocked: 1 blocked'],
    ],
  ])('still counts %s, which its events named', (_what, progress, expected) => {
    expect(
      progressCounts(progress).map((count) => `${count.id}: ${count.label}`),
    ).toEqual(expected);
  });
});

describe('withoutStageCount', () => {
  it('drops the count and keeps every other fact of the run', () => {
    const progress: RunProgress = {
      stages: { passed: 1, total: 2 },
      blocked: { name: 'review', reason: 'TIMEOUT' },
      outcome: 'halted',
      elapsedMs: 44_000,
    };

    expect(withoutStageCount(progress)).toEqual({
      blocked: { name: 'review', reason: 'TIMEOUT' },
      outcome: 'halted',
      elapsedMs: 44_000,
    });
  });

  it('leaves a progress that has no count as it is', () => {
    const progress: RunProgress = { outcome: 'passed', elapsedMs: 0 };

    expect(withoutStageCount(progress)).toBe(progress);
  });
});
