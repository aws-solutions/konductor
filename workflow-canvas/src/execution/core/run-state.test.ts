// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { applyRunEvents, startFollowing } from './run-follow';
import { applyRunState, type RunState } from './run-state';

const ORDER = ['draft', 'review'];

function stateOf(over: Partial<RunState> = {}): RunState {
  return {
    status: 'running',
    order: ORDER,
    stages: { draft: { status: 'running' }, review: { status: 'pending' } },
    exitCode: null,
    ...over,
  };
}

describe('applyRunState', () => {
  it('takes the status of every stage the run reports', () => {
    const run = applyRunState(startFollowing(ORDER), stateOf());

    expect(run.stages.map((stage) => stage.status)).toEqual([
      'running',
      'pending',
    ]);
  });

  it('keeps the start its events gave a stage when the state moves it on', () => {
    const at = '2026-10-24T04:12:05Z';
    const followed = applyRunEvents(startFollowing(ORDER), [
      { seq: 1, type: 'stage_state', stage: 'draft', status: 'running', at },
    ]);
    const run = applyRunState(
      followed,
      stateOf({
        stages: { draft: { status: 'passed' }, review: { status: 'running' } },
      }),
    );

    expect(run.stages[0]).toMatchObject({
      status: 'passed',
      startedAt: Date.parse(at),
    });
  });

  it('counts every stage the run names as reported', () => {
    const run = applyRunState(startFollowing(ORDER), stateOf());

    expect(run.reported).toEqual(ORDER);
  });

  it('keeps the reason of a blocked stage', () => {
    const run = applyRunState(
      startFollowing(ORDER),
      stateOf({
        status: 'halted',
        exitCode: 1,
        stages: {
          draft: { status: 'passed' },
          review: { status: 'blocked', reason: 'RESULT_MISSING' },
        },
      }),
    );

    expect(run.stages[1]).toMatchObject({
      status: 'blocked',
      reason: 'RESULT_MISSING',
    });
  });

  it('ends the run that passed with its exit code', () => {
    const run = applyRunState(
      startFollowing(ORDER),
      stateOf({
        status: 'passed',
        exitCode: 0,
        stages: { draft: { status: 'passed' }, review: { status: 'passed' } },
        finishedAt: 1_700_000_000_000,
      }),
    );

    expect(run.outcome).toEqual({ status: 'passed', exitCode: 0 });
    expect(run.finishedAt).toBe(1_700_000_000_000);
  });

  it('ends a halted run with no exit code as a halt all the same', () => {
    const run = applyRunState(
      startFollowing(ORDER),
      stateOf({
        status: 'halted',
        exitCode: null,
        stages: {
          draft: { status: 'blocked', reason: 'RESULT_MISSING' },
          review: { status: 'pending' },
        },
      }),
    );

    expect(run.outcome).toEqual({ status: 'halted', exitCode: 1 });
  });

  it('leaves no end time when the run reported none', () => {
    const run = applyRunState(
      startFollowing(ORDER),
      stateOf({ status: 'passed', exitCode: 0 }),
    );

    expect(run.finishedAt).toBeUndefined();
  });

  it('keeps the paths of a passed stage', () => {
    const run = applyRunState(
      startFollowing(ORDER),
      stateOf({
        stages: {
          draft: { status: 'passed', outputs: ['PLAN.md'] },
          review: { status: 'running' },
        },
      }),
    );

    expect(run.stages[0]?.outputs).toEqual(['PLAN.md']);
    expect(run.stages[1]).not.toHaveProperty('outputs');
  });

  it('keeps the paths the events gave when the state reports none', () => {
    const followed = applyRunEvents(startFollowing(ORDER), [
      {
        seq: 1,
        type: 'stage_state',
        stage: 'draft',
        status: 'passed',
        outputs: ['PLAN.md'],
      },
    ]);
    const state = stateOf({
      stages: { draft: { status: 'passed' }, review: { status: 'running' } },
    });

    expect(applyRunState(followed, state).stages[0]?.outputs).toEqual([
      'PLAN.md',
    ]);
  });

  it('gives back the same run when the paths are the same', () => {
    const state = stateOf({
      stages: {
        draft: { status: 'passed', outputs: ['PLAN.md'] },
        review: { status: 'running' },
      },
    });
    const first = applyRunState(startFollowing(ORDER), state);

    expect(applyRunState(first, state)).toBe(first);
  });

  it('gives back the same run when a fresh read has the same paths', () => {
    const read = () =>
      stateOf({
        stages: {
          draft: { status: 'passed', outputs: ['PLAN.md'] },
          review: { status: 'running' },
        },
      });
    const first = applyRunState(startFollowing(ORDER), read());

    expect(applyRunState(first, read())).toBe(first);
  });

  it('takes the paths a read gives a stage the events already passed', () => {
    const followed = applyRunEvents(startFollowing(ORDER), [
      { seq: 1, type: 'stage_state', stage: 'draft', status: 'passed' },
    ]);
    const state = stateOf({
      stages: {
        draft: { status: 'passed', outputs: ['PLAN.md'] },
        review: { status: 'running' },
      },
    });

    expect(applyRunState(followed, state).stages[0]?.outputs).toEqual([
      'PLAN.md',
    ]);
  });

  it('gives back the same run when the state says nothing new', () => {
    const first = applyRunState(startFollowing(ORDER), stateOf());

    expect(applyRunState(first, stateOf())).toBe(first);
  });

  it('changes nothing once the run has ended', () => {
    const ended = applyRunState(
      startFollowing(ORDER),
      stateOf({ status: 'passed', exitCode: 0 }),
    );

    expect(
      applyRunState(
        ended,
        stateOf({
          stages: {
            draft: { status: 'blocked', reason: 'RESULT_MISSING' },
            review: { status: 'pending' },
          },
        }),
      ),
    ).toBe(ended);
  });

  it('leaves a stage the run does not name as it was', () => {
    const run = applyRunState(
      startFollowing(['draft', 'gone']),
      stateOf({ order: ['draft'], stages: { draft: { status: 'running' } } }),
    );

    expect(run.stages[1]).toMatchObject({ name: 'gone', status: 'pending' });
    expect(run.reported).toEqual(['draft']);
  });

  it('names a stage the run reports that the drawn file has not got', () => {
    const run = applyRunState(startFollowing(['draft']), stateOf());

    expect(run.reported).toEqual(ORDER);
    expect(run.stages).toHaveLength(1);
  });

  it('keeps the console lines a stage already holds', () => {
    const withLine = applyRunEvents(startFollowing(ORDER), [
      { seq: 1, type: 'console', stage: 'draft', n: 1, text: 'hello' },
    ]);

    const run = applyRunState(withLine, stateOf());

    expect(run.stages[0]?.console).toEqual([{ n: 1, text: 'hello' }]);
    expect(run.next).toBe(withLine.next);
  });

  it('keeps the higher pass and the longer list of passes the events gave', () => {
    const followed = applyRunEvents(startFollowing(ORDER), [
      {
        seq: 1,
        type: 'stage_state',
        stage: 'draft',
        status: 'passed',
        iteration: 1,
      },
      {
        seq: 2,
        type: 'loop_repeat',
        entry: 'draft',
        tail: 'draft',
        iteration: 2,
        reason: 'CHECK_FAILED',
      },
      {
        seq: 3,
        type: 'stage_state',
        stage: 'draft',
        status: 'running',
        iteration: 2,
      },
    ]);
    // A read taken before the repeat says pass 1 and no earlier pass.
    const run = applyRunState(followed, stateOf());

    expect(run.stages[0]).toMatchObject({
      status: 'running',
      iteration: 2,
      passes: [{ iteration: 1, status: 'passed' }],
    });
  });

  it('takes the gate a read of the run reports, and keeps a wait that the events already said', () => {
    const ends = '2026-10-24T05:12:05Z';
    const followed = applyRunEvents(startFollowing(ORDER), [
      {
        seq: 1,
        type: 'stage_state',
        stage: 'review',
        status: 'running',
        waiting: true,
        wait_ends_at: ends,
      },
    ]);
    // A read taken just before the wait began says `pending`, as a gate goes from `pending` to `waiting`.
    for (const status of ['pending', 'running'] as const) {
      const stale = applyRunState(
        followed,
        stateOf({
          stages: { draft: { status: 'passed' }, review: { status } },
        }),
      );
      expect(stale.stages[1]).toMatchObject({
        status: 'running',
        waiting: true,
        waitEndsAt: Date.parse(ends),
      });
    }
    const stale = followed;

    const read = applyRunState(
      stale,
      stateOf({
        waiting: true,
        stages: {
          draft: { status: 'passed' },
          review: {
            status: 'running',
            kind: 'human_review',
            waiting: true,
            answerOpen: true,
            instruction: 'Look.',
            questions: [],
          },
        },
      }),
    );
    expect(read.stages[1]).toMatchObject({
      answerOpen: true,
      instruction: 'Look.',
    });
    // The same read again changes nothing.
    expect(
      applyRunState(
        read,
        stateOf({
          waiting: true,
          stages: {
            draft: { status: 'passed' },
            review: {
              status: 'running',
              kind: 'human_review',
              waiting: true,
              answerOpen: true,
              instruction: 'Look.',
              questions: [],
              waitEndsAt: Date.parse(ends),
            },
          },
        }),
      ),
    ).toBe(read);
  });

  it('drops the wait when a read says the stage passed', () => {
    const ends = '2026-10-24T05:12:05Z';
    const waiting = applyRunEvents(startFollowing(ORDER), [
      {
        seq: 1,
        type: 'stage_state',
        stage: 'review',
        status: 'running',
        waiting: true,
        wait_ends_at: ends,
      },
    ]);

    const read = applyRunState(
      waiting,
      stateOf({
        stages: { draft: { status: 'passed' }, review: { status: 'passed' } },
      }),
    );
    expect(read.stages[1]).toMatchObject({ status: 'passed' });
    expect(read.stages[1]).not.toHaveProperty('waiting');
    expect(read.stages[1]).not.toHaveProperty('waitEndsAt');
  });

  it('does not bring a wait back to a gate the events already passed', () => {
    const passed = applyRunEvents(startFollowing(ORDER), [
      {
        seq: 1,
        type: 'stage_state',
        stage: 'review',
        status: 'running',
        waiting: true,
        wait_ends_at: '2026-10-24T05:12:05Z',
      },
      { seq: 2, type: 'stage_state', stage: 'review', status: 'passed' },
    ]);

    const read = applyRunState(
      passed,
      stateOf({
        stages: {
          draft: { status: 'passed' },
          review: {
            status: 'running',
            waiting: true,
            kind: 'human_review',
            waitEndsAt: 1,
          },
        },
      }),
    );

    expect(read.stages[1]).toMatchObject({ status: 'passed' });
    expect(read.stages[1]).not.toHaveProperty('waiting');
  });

  it('does not carry the wait of a pass over to a later pass that a read reports', () => {
    const ends = '2026-10-24T05:12:05Z';
    const waiting = applyRunEvents(startFollowing(ORDER), [
      {
        seq: 1,
        type: 'stage_state',
        stage: 'review',
        status: 'running',
        waiting: true,
        wait_ends_at: ends,
      },
    ]);

    const read = applyRunState(
      waiting,
      stateOf({
        stages: {
          draft: { status: 'passed' },
          review: { status: 'running', iteration: 2 },
        },
      }),
    );

    expect(read.stages[1]).toMatchObject({ status: 'running', iteration: 2 });
    expect(read.stages[1]).not.toHaveProperty('waiting');
    expect(read.stages[1]).not.toHaveProperty('waitEndsAt');
  });

  it('leaves a gate that went back to pending on a later pass when a read says an earlier pass runs', () => {
    const repeated = applyRunEvents(startFollowing(ORDER), [
      {
        seq: 1,
        type: 'stage_state',
        stage: 'review',
        status: 'blocked',
        reason: 'REJECTED',
      },
      {
        seq: 2,
        type: 'loop_repeat',
        entry: 'review',
        tail: 'review',
        iteration: 2,
        reason: 'REJECTED',
      },
    ]);

    const read = applyRunState(
      repeated,
      stateOf({
        stages: {
          draft: { status: 'passed' },
          review: { status: 'running', waiting: true, iteration: 1 },
        },
      }),
    );

    expect(read.stages[1]).toBe(repeated.stages[1]);
  });

  it('keeps the gate of a later pass when a read is of an earlier one', () => {
    const ends = '2026-10-24T05:12:05Z';
    const waiting = applyRunEvents(startFollowing(ORDER), [
      {
        seq: 1,
        type: 'stage_state',
        stage: 'review',
        status: 'running',
        waiting: true,
        wait_ends_at: ends,
        iteration: 2,
      },
    ]);

    const read = applyRunState(
      waiting,
      stateOf({
        stages: {
          draft: { status: 'passed' },
          review: {
            status: 'blocked',
            reason: 'REJECTED',
            iteration: 1,
            instruction: 'Old.',
          },
        },
      }),
    );

    expect(read.stages[1]).toMatchObject({
      status: 'running',
      waiting: true,
      waitEndsAt: Date.parse(ends),
    });
    expect(read.stages[1]).not.toHaveProperty('instruction');
  });

  it('keeps the status the events gave a stage that a read one pass behind calls blocked', () => {
    const followed = applyRunEvents(startFollowing(ORDER), [
      {
        seq: 1,
        type: 'stage_state',
        stage: 'review',
        status: 'running',
        iteration: 1,
      },
      {
        seq: 2,
        type: 'stage_state',
        stage: 'review',
        status: 'blocked',
        reason: 'CHECK_FAILED',
        iteration: 1,
      },
      {
        seq: 3,
        type: 'loop_repeat',
        entry: 'draft',
        tail: 'review',
        iteration: 2,
        reason: 'CHECK_FAILED',
      },
    ]);
    // A read taken before the repeat still has the tail blocked on pass 1.
    const run = applyRunState(
      followed,
      stateOf({
        stages: {
          draft: { status: 'passed' },
          review: { status: 'blocked', reason: 'CHECK_FAILED' },
        },
      }),
    );

    expect(run.stages[1]).toMatchObject({ status: 'pending', iteration: 2 });
    expect(run.stages[1]?.reason).toBeUndefined();
  });
});
