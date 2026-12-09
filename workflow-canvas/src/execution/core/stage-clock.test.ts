// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { FollowedRun, FollowedStage } from './run-follow';
import {
  NO_STAGE_SPANS,
  stageElapsedMs,
  watchStages,
  type StageSpans,
} from './stage-clock';

function stage(
  name: string,
  status: FollowedStage['status'] = 'pending',
): FollowedStage {
  return { name, status, console: [], dropped: false };
}

function runOf(...stages: FollowedStage[]): FollowedRun {
  return { stages, reported: [], next: 0, consoleOrder: [] };
}

describe('watchStages', () => {
  it('opens a span the first time it sees a stage running', () => {
    const spans = watchStages(NO_STAGE_SPANS, runOf(stage('a', 'running')), 50);

    expect(spans).toEqual({ a: { startedAt: 50, watched: true } });
  });

  it('keeps the start of a stage it sees running again later', () => {
    const first = watchStages(NO_STAGE_SPANS, runOf(stage('a', 'running')), 50);
    const later = watchStages(first, runOf(stage('a', 'running')), 900);

    expect(later).toBe(first);
  });

  it('closes the span when it sees the stage pass', () => {
    const first = watchStages(NO_STAGE_SPANS, runOf(stage('a', 'running')), 50);
    const ended = watchStages(first, runOf(stage('a', 'passed')), 1_250);

    expect(ended).toEqual({
      a: { startedAt: 50, endedAt: 1_250, watched: true },
    });
  });

  it('closes the span when the stage stops the run', () => {
    const first = watchStages(NO_STAGE_SPANS, runOf(stage('a', 'running')), 10);
    const ended = watchStages(first, runOf(stage('a', 'blocked')), 70);

    expect(ended).toEqual({ a: { startedAt: 10, endedAt: 70, watched: true } });
  });

  it('leaves a closed span closed at the moment it first saw the end', () => {
    const open = watchStages(NO_STAGE_SPANS, runOf(stage('a', 'running')), 10);
    const ended = watchStages(open, runOf(stage('a', 'passed')), 70);
    const again = watchStages(ended, runOf(stage('a', 'passed')), 4_000);

    expect(again).toBe(ended);
  });

  it('gives no span to a stage it never saw running', () => {
    const spans = watchStages(
      NO_STAGE_SPANS,
      runOf(stage('a', 'passed'), stage('b')),
      50,
    );

    expect(spans).toBe(NO_STAGE_SPANS);
  });

  it('times each stage of a run from when it saw that stage start', () => {
    const first = watchStages(
      NO_STAGE_SPANS,
      runOf(stage('a', 'running'), stage('b')),
      100,
    );
    const second = watchStages(
      first,
      runOf(stage('a', 'passed'), stage('b', 'running')),
      400,
    );

    expect(second).toEqual({
      a: { startedAt: 100, endedAt: 400, watched: true },
      b: { startedAt: 400, watched: true },
    });
  });
});

describe('watchStages, with the times of the events', () => {
  function timed(
    status: FollowedStage['status'],
    startedAt: number,
    endedAt?: number,
  ): FollowedStage {
    return {
      ...stage('a', status),
      startedAt,
      ...(endedAt === undefined ? {} : { endedAt }),
    };
  }

  it('times a stage that finished before the page saw it', () => {
    const spans = watchStages(
      NO_STAGE_SPANS,
      runOf(timed('passed', 1_000, 3_000)),
      9_000,
    );

    expect(spans).toEqual({ a: { startedAt: 1_000, endedAt: 3_000 } });
  });

  it('starts a running stage when its event says, not when the page saw it', () => {
    const spans = watchStages(
      NO_STAGE_SPANS,
      runOf(timed('running', 200)),
      900,
    );

    expect(spans).toEqual({ a: { startedAt: 200 } });
  });

  it('puts the time of the events in place of a watched one', () => {
    const held = { a: { startedAt: 500, watched: true as const } };

    expect(watchStages(held, runOf(timed('running', 200)), 900)).toEqual({
      a: { startedAt: 200 },
    });
  });

  it('puts the end of the events in place of one the page saw', () => {
    const seen = watchStages(NO_STAGE_SPANS, runOf(timed('passed', 100)), 700);

    expect(watchStages(seen, runOf(timed('passed', 100, 650)), 900)).toEqual({
      a: { startedAt: 100, endedAt: 650 },
    });
  });

  it('drops the watched mark when the events give the same start', () => {
    const held = { a: { startedAt: 200, watched: true as const } };

    expect(watchStages(held, runOf(timed('running', 200)), 900)).toEqual({
      a: { startedAt: 200 },
    });
  });

  it('ends a stage where it was first seen ended when its end had no time', () => {
    const ended = watchStages(NO_STAGE_SPANS, runOf(timed('passed', 100)), 700);
    const again = watchStages(ended, runOf(timed('passed', 100)), 4_000);

    expect(ended).toEqual({ a: { startedAt: 100, endedAt: 700 } });
    expect(again).toBe(ended);
  });
});

describe('stageElapsedMs', () => {
  const spans: StageSpans = {
    open: { startedAt: 1_000 },
    closed: { startedAt: 1_000, endedAt: 3_500 },
  };

  it('times a stage still at work up to now', () => {
    expect(stageElapsedMs(spans, 'open', 4_000)).toBe(3_000);
  });

  it('times a finished stage to the end of its span, whatever the clock', () => {
    expect(stageElapsedMs(spans, 'closed', 90_000)).toBe(2_500);
  });

  it('has no time for a stage it never saw start', () => {
    expect(stageElapsedMs(spans, 'never', 4_000)).toBeUndefined();
  });

  it('never reads below zero when the clock has gone backwards', () => {
    expect(stageElapsedMs(spans, 'open', 0)).toBe(0);
  });
});
