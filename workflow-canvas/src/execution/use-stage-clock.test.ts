// SPDX-License-Identifier: Apache-2.0
import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { FollowedRun, FollowedStage } from './core/run-follow';
import { useStageClock } from './use-stage-clock';

function stage(
  name: string,
  status: FollowedStage['status'] = 'pending',
): FollowedStage {
  return { name, status, console: [], dropped: false };
}

function runOf(...stages: FollowedStage[]): FollowedRun {
  return { stages, reported: [], next: 0, consoleOrder: [] };
}

// A clock the test moves by hand, so a reading is tied to the moment the
// test set, not to how many times the hook rendered.
function clockOf(start: number) {
  let at = start;
  return { now: () => at, set: (to: number) => void (at = to) };
}

describe('useStageClock', () => {
  it('has nothing before there is a run', () => {
    const { result } = renderHook(() =>
      useStageClock({ runId: undefined, run: undefined, now: () => 10 }),
    );

    expect(result.current).toEqual({});
  });

  it('opens a span when the run first shows a stage at work', () => {
    const { result } = renderHook(() =>
      useStageClock({
        runId: 'r1',
        run: runOf(stage('a', 'running')),
        now: () => 500,
      }),
    );

    expect(result.current).toEqual({ a: { startedAt: 500, watched: true } });
  });

  it('takes the start of a stage from its events, not from the clock', () => {
    const { result } = renderHook(() =>
      useStageClock({
        runId: 'r1',
        run: runOf({ ...stage('a', 'running'), startedAt: 42 }),
        now: () => 500,
      }),
    );

    expect(result.current).toEqual({ a: { startedAt: 42 } });
  });

  it('keeps the start it read, however far the clock has moved since', () => {
    const clock = clockOf(100);
    const run = runOf(stage('a', 'running'));
    const { result, rerender } = renderHook(() =>
      useStageClock({ runId: 'r1', run, now: clock.now }),
    );
    clock.set(700);
    rerender();

    expect(result.current).toEqual({ a: { startedAt: 100, watched: true } });
  });

  it('grows the spans as the run moves on', () => {
    const clock = clockOf(100);
    const first = runOf(stage('a', 'running'), stage('b'));
    const { result, rerender } = renderHook(
      ({ run }: { run: FollowedRun }) =>
        useStageClock({ runId: 'r1', run, now: clock.now }),
      { initialProps: { run: first } },
    );
    clock.set(400);
    rerender({ run: runOf(stage('a', 'passed'), stage('b', 'running')) });

    expect(result.current).toEqual({
      a: { startedAt: 100, endedAt: 400, watched: true },
      b: { startedAt: 400, watched: true },
    });
  });

  it('starts afresh for another run, whose stages share the names', () => {
    const clock = clockOf(100);
    const run = runOf(stage('a', 'running'));
    const { result, rerender } = renderHook(
      ({ runId }: { runId: string }) =>
        useStageClock({ runId, run, now: clock.now }),
      { initialProps: { runId: 'r1' } },
    );
    clock.set(900);
    rerender({ runId: 'r2' });

    expect(result.current).toEqual({ a: { startedAt: 900, watched: true } });
  });
});
