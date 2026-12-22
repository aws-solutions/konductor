// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { parseRunEventsAnswer } from '../../run-client/run-events-answer';
import { applyRunEvents, startFollowing } from './run-follow';

const at = '2026-10-24T04:12:05Z';

describe('a run whose loop repeats', () => {
  const answer = parseRunEventsAnswer({
    next: 9,
    finished: false,
    events: [
      {
        seq: 1,
        type: 'stage_state',
        stage: 'write',
        status: 'running',
        iteration: 1,
        at,
      },
      {
        seq: 2,
        type: 'stage_state',
        stage: 'write',
        status: 'passed',
        iteration: 1,
        outputs: [],
        at,
      },
      {
        seq: 3,
        type: 'stage_state',
        stage: 'review',
        status: 'running',
        iteration: 1,
        at,
      },
      { seq: 4, type: 'console', stage: 'review', n: 1, text: 'Reading it.' },
      {
        seq: 5,
        type: 'stage_state',
        stage: 'review',
        status: 'blocked',
        reason: 'CHECK_FAILED',
        iteration: 1,
        at,
      },
      {
        seq: 6,
        type: 'loop_repeat',
        entry: 'write',
        tail: 'review',
        iteration: 2,
        reason: 'CHECK_FAILED',
        at,
      },
      {
        seq: 7,
        type: 'stage_state',
        stage: 'write',
        status: 'running',
        iteration: 2,
        at,
      },
    ],
  });

  it('reads loop_repeat and the pass of each stage event', () => {
    expect(answer?.events.map((event) => event.type)).toContain('loop_repeat');
  });

  it('keeps each pass of the body and sets the body back to pending', () => {
    const run = applyRunEvents(
      startFollowing(['write', 'review', 'report']),
      answer!.events,
    );
    const [write, review, report] = run.stages;
    expect(write).toMatchObject({
      status: 'running',
      iteration: 2,
      passes: [{ iteration: 1, status: 'passed' }],
    });
    expect(review).toMatchObject({
      status: 'pending',
      iteration: 2,
      passes: [{ iteration: 1, status: 'blocked', reason: 'CHECK_FAILED' }],
    });
    // The console lines of a stage go on across its passes.
    expect(review?.console).toEqual([{ n: 1, text: 'Reading it.' }]);
    expect(report).toMatchObject({ status: 'pending' });
    expect(report).not.toHaveProperty('passes');
  });

  it('keeps the detail of an exhausted tail', () => {
    const exhausted = parseRunEventsAnswer({
      next: 1,
      finished: false,
      events: [
        {
          seq: 1,
          type: 'stage_state',
          stage: 'review',
          status: 'blocked',
          reason: 'LOOP_EXHAUSTED',
          detail: 'Last pass ended with CHECK_FAILED.',
          iteration: 3,
          at,
        },
      ],
    });
    const run = applyRunEvents(startFollowing(['review']), exhausted!.events);
    expect(run.stages[0]).toMatchObject({
      reason: 'LOOP_EXHAUSTED',
      detail: 'Last pass ended with CHECK_FAILED.',
      iteration: 3,
    });
  });
});
