// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { applyRunState } from './run-state';
import {
  applyRunEvents,
  CONSOLE_LINES_PER_RUN,
  isResultLine,
  stageReported,
  startFollowing,
  strayStages,
  type FollowedRun,
  type RunEvent,
  type StageStateEvent,
} from './run-follow';

const ORDER = ['draft', 'review'];

// The events of a run of `ORDER` that passes, with a console line each.
const PASSING: readonly RunEvent[] = [
  { seq: 1, type: 'stage_state', stage: 'draft', status: 'running' },
  { seq: 2, type: 'console', stage: 'draft', n: 1, text: 'Writing PLAN.md' },
  { seq: 3, type: 'stage_state', stage: 'draft', status: 'passed' },
  { seq: 4, type: 'stage_state', stage: 'review', status: 'running' },
  { seq: 5, type: 'console', stage: 'review', n: 1, text: 'Reading PLAN.md' },
  { seq: 6, type: 'stage_state', stage: 'review', status: 'passed' },
  {
    seq: 7,
    type: 'run_finished',
    at: '2026-10-24T04:12:23Z',
    status: 'passed',
    exit_code: 0,
  },
];

function stageEvent(
  seq: number,
  name: string,
  status: 'running' | 'passed',
): StageStateEvent {
  return { seq, type: 'stage_state', stage: name, status };
}

function follow(events: readonly RunEvent[]): FollowedRun {
  return applyRunEvents(startFollowing(ORDER), events);
}

function stage(run: FollowedRun, name: string) {
  return run.stages.find((each) => each.name === name);
}

// `count` console lines of `stage`, numbered from 1, from `seq` on.
function lines(stage: string, seq: number, count: number): RunEvent[] {
  return Array.from({ length: count }, (_, index) => ({
    seq: seq + index,
    type: 'console',
    stage,
    n: index + 1,
    text: `line ${index + 1}`,
  }));
}

describe('startFollowing', () => {
  it('has every stage pending, no outcome, and asks from the start', () => {
    expect(startFollowing(ORDER)).toEqual({
      stages: [
        { name: 'draft', status: 'pending', console: [], dropped: false },
        { name: 'review', status: 'pending', console: [], dropped: false },
      ],
      reported: [],
      next: 0,
      consoleOrder: [],
    });
  });
});

describe('applyRunEvents', () => {
  it('gives each stage its status and lines, the outcome and the next after', () => {
    const run = follow(PASSING);

    expect(run).toEqual({
      stages: [
        {
          name: 'draft',
          status: 'passed',
          console: [{ n: 1, text: 'Writing PLAN.md' }],
          dropped: false,
        },
        {
          name: 'review',
          status: 'passed',
          console: [{ n: 1, text: 'Reading PLAN.md' }],
          dropped: false,
        },
      ],
      reported: ['draft', 'review'],
      outcome: { status: 'passed', exitCode: 0 },
      finishedAt: Date.parse('2026-10-24T04:12:23Z'),
      next: 7,
      consoleOrder: ['draft', 'review'],
    });
  });

  it('keeps the reason of a blocked stage and the exit code of a halt', () => {
    const run = follow([
      { seq: 1, type: 'stage_state', stage: 'draft', status: 'running' },
      {
        seq: 2,
        type: 'stage_state',
        stage: 'draft',
        status: 'blocked',
        reason: 'OUTPUT_MISSING',
      },
      {
        seq: 3,
        type: 'run_finished',
        at: '2026-10-24T04:12:49Z',
        status: 'halted',
        exit_code: 1,
      },
    ]);

    expect(run.finishedAt).toBe(Date.parse('2026-10-24T04:12:49Z'));
    expect(stage(run, 'draft')).toMatchObject({
      status: 'blocked',
      reason: 'OUTPUT_MISSING',
    });
    expect(stage(run, 'review')?.status).toBe('pending');
    expect(run.outcome).toEqual({ status: 'halted', exitCode: 1 });
  });

  it('keeps the paths a stage reported when it passed', () => {
    const run = follow([
      stageEvent(1, 'draft', 'running'),
      { ...stageEvent(2, 'draft', 'passed'), outputs: ['PLAN.md'] },
      stageEvent(3, 'review', 'passed'),
    ]);

    expect(stage(run, 'draft')?.outputs).toEqual(['PLAN.md']);
    expect(stage(run, 'review')).not.toHaveProperty('outputs');
  });

  it('times each stage from the at of its events', () => {
    const run = follow([
      { ...stageEvent(1, 'draft', 'running'), at: '2026-10-24T04:12:05Z' },
      { ...stageEvent(2, 'draft', 'passed'), at: '2026-10-24T04:12:09Z' },
    ]);

    expect(stage(run, 'draft')).toMatchObject({
      startedAt: Date.parse('2026-10-24T04:12:05Z'),
      endedAt: Date.parse('2026-10-24T04:12:09Z'),
    });
  });

  it('keeps the start of a stage whose next event has no time', () => {
    const run = follow([
      { ...stageEvent(1, 'draft', 'running'), at: '2026-10-24T04:12:05Z' },
      stageEvent(2, 'draft', 'passed'),
    ]);

    expect(stage(run, 'draft')?.startedAt).toBe(
      Date.parse('2026-10-24T04:12:05Z'),
    );
    expect(stage(run, 'draft')?.endedAt).toBeUndefined();
  });

  it('has no outcome while the run goes on', () => {
    const run = follow(PASSING.slice(0, 4));

    expect(run.outcome).toBeUndefined();
    expect(stage(run, 'review')?.status).toBe('running');
    expect(run.next).toBe(4);
  });

  it('changes nothing twice when a resume replays events it has read', () => {
    const first = follow(PASSING.slice(0, 5));
    // A resume from an earlier `after`, such as after a reload of the page.
    const resumed = applyRunEvents(first, PASSING.slice(2));

    expect(resumed).toEqual(follow(PASSING));
  });

  it('takes a gap in seq for skipped events, not for lost ones', () => {
    // A run read a minute after it finished has no console lines, so seq 2
    // and 5 are not sent.
    const run = follow(PASSING.filter((event) => event.type !== 'console'));

    expect(run.outcome).toEqual({ status: 'passed', exitCode: 0 });
    expect(run.next).toBe(7);
    expect(stage(run, 'draft')).toEqual({
      name: 'draft',
      status: 'passed',
      console: [],
      dropped: false,
    });
  });

  it('drops a second event with a seq it already has', () => {
    const run = follow([
      { seq: 1, type: 'stage_state', stage: 'draft', status: 'running' },
      { seq: 1, type: 'stage_state', stage: 'draft', status: 'passed' },
      { seq: 2, type: 'console', stage: 'draft', n: 1, text: 'once' },
      { seq: 2, type: 'console', stage: 'draft', n: 1, text: 'once' },
    ]);

    expect(stage(run, 'draft')).toEqual({
      name: 'draft',
      status: 'running',
      console: [{ n: 1, text: 'once' }],
      dropped: false,
    });
    expect(run.next).toBe(2);
  });

  it('skips an event of an unknown type but moves past it', () => {
    const run = follow([
      PASSING[0]!,
      { seq: 2, type: 'stage_retry', stage: 'draft', round: 2 } as RunEvent,
      { seq: 3, type: 'stage_state', stage: 'draft', status: 'passed' },
    ]);

    expect(stage(run, 'draft')?.status).toBe('passed');
    expect(run.next).toBe(3);
  });

  it('draws nothing for a stage the run does not have, but names it', () => {
    const run = follow([
      { seq: 1, type: 'stage_state', stage: 'other', status: 'running' },
      { seq: 2, type: 'console', stage: 'other', n: 1, text: 'stray' },
    ]);

    expect(run.stages).toEqual(startFollowing(ORDER).stages);
    expect(strayStages(run)).toEqual(['other']);
    expect(run.next).toBe(2);
  });

  it('names each stage its events report once, in the order they came', () => {
    const run = follow([
      { seq: 1, type: 'stage_state', stage: 'review', status: 'running' },
      { seq: 2, type: 'console', stage: 'review', n: 1, text: 'first' },
      { seq: 3, type: 'stage_state', stage: 'draft', status: 'running' },
    ]);

    expect(run.reported).toEqual(['review', 'draft']);
    expect(stageReported(run, 'draft')).toBe(true);
  });

  it('names no stage of a run no event has been read for', () => {
    const run = startFollowing(ORDER);

    expect(stageReported(run, 'draft')).toBe(false);
    expect(strayStages(run)).toEqual([]);
  });

  it('changes nothing after the run has finished', () => {
    const run = follow([
      ...PASSING,
      { seq: 8, type: 'stage_state', stage: 'draft', status: 'blocked' },
    ]);

    expect(stage(run, 'draft')?.status).toBe('passed');
    expect(run.next).toBe(8);
  });

  it(`keeps the last ${CONSOLE_LINES_PER_RUN} lines of the run and drops the oldest`, () => {
    const over = CONSOLE_LINES_PER_RUN + 5;
    const run = follow(lines('draft', 1, over));
    const kept = stage(run, 'draft')?.console ?? [];

    expect(kept).toHaveLength(CONSOLE_LINES_PER_RUN);
    expect(kept[0]).toEqual({ n: 6, text: 'line 6' });
    expect(kept.at(-1)).toEqual({ n: over, text: `line ${over}` });
    expect(stage(run, 'draft')?.dropped).toBe(true);
  });

  it('caps the lines of all stages together, dropping the oldest whatever its stage', () => {
    const run = applyRunEvents(startFollowing(['plan', 'build', 'check']), [
      ...lines('plan', 1, 400),
      ...lines('build', 401, 500),
      ...lines('check', 901, 300),
    ]);
    const held = run.stages.flatMap((each) => each.console);
    const [plan, build, check] = run.stages;

    expect(held.length).toBeLessThanOrEqual(CONSOLE_LINES_PER_RUN);
    expect(held).toHaveLength(CONSOLE_LINES_PER_RUN);
    expect(plan?.console[0]).toEqual({ n: 201, text: 'line 201' });
    expect(plan?.console).toHaveLength(200);
    expect(build?.console).toHaveLength(500);
    expect(check?.console).toHaveLength(300);
    expect(run.stages.map((each) => each.dropped)).toEqual([
      true,
      false,
      false,
    ]);
    expect(run.consoleOrder).toHaveLength(CONSOLE_LINES_PER_RUN);
  });

  it('empties a stage whose lines are all the oldest, and says they were dropped', () => {
    const run = follow([
      ...lines('draft', 1, 3),
      ...lines('review', 4, CONSOLE_LINES_PER_RUN),
    ]);

    expect(stage(run, 'draft')).toMatchObject({ console: [], dropped: true });
    expect(stage(run, 'review')?.console).toHaveLength(CONSOLE_LINES_PER_RUN);
    expect(stage(run, 'review')?.dropped).toBe(false);
  });

  it('says lines were dropped when the first line held is not line 1', () => {
    // A tab that joins late gets only the lines the server still holds.
    const run = follow([
      { seq: 9, type: 'console', stage: 'draft', n: 4, text: 'later' },
    ]);

    expect(stage(run, 'draft')?.dropped).toBe(true);
  });

  it('keeps the dropped mark when the stage moves on', () => {
    const run = follow([
      ...lines('draft', 1, CONSOLE_LINES_PER_RUN + 1),
      {
        seq: CONSOLE_LINES_PER_RUN + 2,
        type: 'stage_state',
        stage: 'draft',
        status: 'passed',
      },
    ]);

    expect(stage(run, 'draft')).toMatchObject({
      status: 'passed',
      dropped: true,
    });
  });

  it('keeps the text of a line as sent', () => {
    const text = '<b>bold</b> &amp; "quoted"';
    const run = follow([
      { seq: 1, type: 'console', stage: 'draft', n: 1, text },
    ]);

    expect(stage(run, 'draft')?.console).toEqual([{ n: 1, text }]);
  });

  it('leaves the state it is given unchanged', () => {
    const before = startFollowing(ORDER);
    const copy = structuredClone(before);

    applyRunEvents(before, PASSING);

    expect(before).toEqual(copy);
  });
});

describe('the result line of a stage', () => {
  const RESULT = 'KONDUCTOR_RESULT {"status": "success", "outputs": []}';
  const consoleAt = (seq: number, n: number, text: string): RunEvent => ({
    seq,
    type: 'console',
    stage: 'draft',
    n,
    text,
  });

  it.each([
    [RESULT, true],
    ['KONDUCTOR_RESULT {not json', true],
    ['  KONDUCTOR_RESULT {}', false],
    ['KONDUCTOR_RESULTS are in', false],
    ['The stage ends with KONDUCTOR_RESULT {}', false],
  ])('reads %j as the result line: %s', (text, result) => {
    expect(isResultLine(text)).toBe(result);
  });

  it('is kept like any line, with a gap before it marked', () => {
    const run = follow([
      stageEvent(1, 'draft', 'running'),
      consoleAt(2, 1, 'Writing PLAN.md'),
      consoleAt(3, 3, RESULT),
    ]);

    expect(stage(run, 'draft')?.console.at(-1)?.text).toBe(RESULT);
    expect(stage(run, 'draft')?.dropped).toBe(true);
  });
});

describe('applyRunEvents, a stage that waits for a person', () => {
  const ORDER = ['draft', 'approve'];
  const at = '2026-10-24T04:12:05Z';
  const ends = '2026-10-24T05:12:05Z';

  it('keeps the wait, and drops it when the stage passes', () => {
    const waiting = applyRunEvents(startFollowing(ORDER), [
      {
        seq: 1,
        type: 'stage_state',
        stage: 'approve',
        status: 'running',
        waiting: true,
        wait_ends_at: ends,
        at,
      },
    ]);

    expect(waiting.stages[1]).toMatchObject({
      status: 'running',
      waiting: true,
      waitEndsAt: Date.parse(ends),
      startedAt: Date.parse(at),
    });

    const passed = applyRunEvents(waiting, [
      { seq: 2, type: 'stage_state', stage: 'approve', status: 'passed', at },
    ]);

    expect(passed.stages[1]).toMatchObject({ status: 'passed' });
    expect(passed.stages[1]).not.toHaveProperty('waiting');
    expect(passed.stages[1]).not.toHaveProperty('waitEndsAt');
  });

  it('keeps the kind and drops the wait when a loop sends the gate back', () => {
    const start = startFollowing(ORDER);
    const run = applyRunEvents(
      {
        ...start,
        stages: start.stages.map((stage) =>
          stage.name === 'approve' ? { ...stage, kind: 'human_review' } : stage,
        ),
      },
      [
        { seq: 1, type: 'stage_state', stage: 'draft', status: 'passed' },
        {
          seq: 2,
          type: 'stage_state',
          stage: 'approve',
          status: 'running',
          waiting: true,
          wait_ends_at: ends,
        },
        {
          seq: 3,
          type: 'stage_state',
          stage: 'approve',
          status: 'blocked',
          reason: 'REJECTED',
        },
        {
          seq: 4,
          type: 'loop_repeat',
          entry: 'draft',
          tail: 'approve',
          iteration: 2,
          reason: 'REJECTED',
        },
      ],
    );
    const again = applyRunEvents(run, [
      {
        seq: 5,
        type: 'stage_state',
        stage: 'approve',
        status: 'running',
        iteration: 2,
      },
    ]);

    expect(run.stages[1]).toMatchObject({
      status: 'pending',
      iteration: 2,
      kind: 'human_review',
    });
    expect(again.stages[1]).toMatchObject({ kind: 'human_review' });
    expect(run.stages[1]).not.toHaveProperty('waiting');
    expect(run.stages[1]).not.toHaveProperty('waitEndsAt');
    expect(run.stages[1]?.passes).toEqual([
      { iteration: 1, status: 'blocked', reason: 'REJECTED' },
    ]);
  });

  it('keeps what a read gave the gate when a waiting event comes again', () => {
    const waiting = applyRunEvents(startFollowing(ORDER), [
      {
        seq: 1,
        type: 'stage_state',
        stage: 'approve',
        status: 'running',
        waiting: true,
        wait_ends_at: ends,
      },
    ]);
    const read = applyRunState(waiting, {
      status: 'running',
      waiting: true,
      order: ORDER,
      stages: {
        draft: { status: 'passed' },
        approve: {
          status: 'running',
          waiting: true,
          answerOpen: true,
          instruction: 'Look.',
          notePath: 'NOTE.md',
        },
      },
      exitCode: null,
    });

    const again = applyRunEvents(read, [
      {
        seq: 2,
        type: 'stage_state',
        stage: 'approve',
        status: 'running',
        waiting: true,
        wait_ends_at: ends,
      },
    ]);

    expect(again.stages[1]).toMatchObject({
      answerOpen: true,
      instruction: 'Look.',
      notePath: 'NOTE.md',
    });
  });
});

describe('applyRunEvents, a stage that the server could not check', () => {
  const ENDS = '2026-10-24T05:12:05Z';
  const waitingUnknown = () => {
    const run = applyRunEvents(startFollowing(['draft', 'review']), [
      { seq: 1, type: 'stage_state', stage: 'draft', status: 'passed' },
      {
        seq: 2,
        type: 'stage_state',
        stage: 'review',
        status: 'running',
        waiting: true,
        wait_ends_at: ENDS,
      },
    ]);
    return {
      ...run,
      stages: run.stages.map((stage) =>
        stage.name === 'review' ? { ...stage, kind: 'unknown' } : stage,
      ),
    };
  };
  const kindOf = (run: FollowedRun) =>
    run.stages.find((stage) => stage.name === 'review')!.kind;

  it('keeps the kind while the stage goes on waiting', () => {
    const run = applyRunEvents(waitingUnknown(), [
      {
        seq: 3,
        type: 'stage_state',
        stage: 'review',
        status: 'running',
        waiting: true,
        wait_ends_at: ENDS,
      },
    ]);

    expect(kindOf(run)).toBe('unknown');
  });

  it.each(['passed', 'blocked'] as const)(
    'drops the kind once the stage is %s, as it said of the wait only',
    (status) => {
      const run = applyRunEvents(waitingUnknown(), [
        {
          seq: 3,
          type: 'stage_state',
          stage: 'review',
          status,
          ...(status === 'blocked' ? { reason: 'REJECTED' } : {}),
        },
      ]);

      expect(kindOf(run)).toBeUndefined();
    },
  );

  it('drops the kind when a loop sends the run back for another pass', () => {
    const run = applyRunEvents(waitingUnknown(), [
      {
        seq: 3,
        type: 'stage_state',
        stage: 'review',
        status: 'blocked',
        reason: 'REJECTED',
      },
      {
        seq: 4,
        type: 'loop_repeat',
        entry: 'draft',
        tail: 'review',
        iteration: 2,
        reason: 'REJECTED',
      },
    ]);

    expect(kindOf(run)).toBeUndefined();
  });

  it('keeps the kind of a gate across a pass, as the file says it', () => {
    const base = waitingUnknown();
    const run = applyRunEvents(
      {
        ...base,
        stages: base.stages.map((stage) =>
          stage.name === 'review' ? { ...stage, kind: 'human_review' } : stage,
        ),
      },
      [
        {
          seq: 3,
          type: 'loop_repeat',
          entry: 'draft',
          tail: 'review',
          iteration: 2,
          reason: 'REJECTED',
        },
      ],
    );

    expect(kindOf(run)).toBe('human_review');
  });
});
