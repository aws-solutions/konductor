// SPDX-License-Identifier: Apache-2.0
/** Checks the events of a simulated run against its state, on a clock the test moves. */
import { beforeEach, describe, expect, it } from 'vitest';
import { schemaOf } from '../test-support/contract.ts';
import { countingSuffix, FakeClock } from '../test-support/fake-clock.ts';
import type { Run, RunEvent } from './model.ts';
import {
  CONSOLE_GRACE_MS,
  MAX_CONSOLE_LINES,
  RunSimulator,
  type RunPlan,
} from './runs.ts';

const GOAL = 'Say hello';
const STAGE_MS = 3000;
let clock: FakeClock;
let runs: RunSimulator;

beforeEach(() => {
  clock = new FakeClock();
  runs = new RunSimulator({
    clock,
    suffix: countingSuffix(),
    stageMs: STAGE_MS,
  });
});

// The state that the state events give when applied in order.
/** The stages of a run without `output_bytes`, which no event carries. */
function withoutSizes(stages: Run['stages']): Run['stages'] {
  const bare: Run['stages'] = {};
  for (const [name, stage] of Object.entries(stages)) {
    const rest = { ...stage };
    delete rest.output_bytes;
    bare[name] = rest;
  }
  return bare;
}

// A `loop_repeat` keeps the pass of each stage of the body and sets it back to `pending`.
function stateOf(order: readonly string[], events: RunEvent[]) {
  const stages: Run['stages'] = Object.fromEntries(
    order.map((name) => [
      name,
      { kind: 'agent', status: 'pending', outputs: [] },
    ]),
  );
  let status: Run['status'] = 'running';
  let exitCode: number | null = null;
  for (const event of events) {
    if (event.type === 'stage_state') {
      const { status: state, reason, detail, outputs = [] } = event;
      const { iteration, passes, kind, wait_ends_at } =
        stages[event.stage] ?? {};
      const waitEndsAt = event.wait_ends_at ?? wait_ends_at;
      stages[event.stage] = {
        kind: kind ?? 'agent',
        status: state,
        ...(waitEndsAt ? { wait_ends_at: waitEndsAt } : {}),
        ...(reason ? { reason } : {}),
        ...(detail ? { detail } : {}),
        outputs,
        ...(iteration ? { iteration } : {}),
        ...(passes ? { passes } : {}),
      };
    } else if (event.type === 'loop_repeat') {
      const body = order.slice(
        order.indexOf(event.entry),
        order.indexOf(event.tail) + 1,
      );
      for (const name of body) {
        const done = stages[name]!;
        const pass =
          done.status === 'blocked' && done.reason
            ? {
                iteration: done.iteration ?? 1,
                status: 'blocked' as const,
                reason: done.reason,
                detail: done.detail ?? null,
              }
            : {
                iteration: done.iteration ?? 1,
                status: 'passed' as const,
                reason: null,
                detail: null,
              };
        stages[name] = {
          kind: done.kind,
          status: 'pending',
          outputs: [],
          iteration: event.iteration,
          passes: [...(done.passes ?? []), pass],
        };
      }
    } else if (event.type === 'run_finished') {
      status = event.status;
      exitCode = event.exit_code;
    }
  }
  return { status, exit_code: exitCode, stages };
}

const ORDER = ['draft', 'review', 'wrap-up'];
/** A loop from `draft` to `review`, of three passes. */
const LOOP = { entry: 0, tail: 1, max: 3, continues: false };

describe('the events of a simulated run', () => {
  it.each<[string, RunPlan]>([
    ['passes', {}],
    ['halts', { block: { at: 1, reason: 'RESULT_MISSING' } }],
    [
      'passes with outputs',
      { outputs: { draft: ['DRAFT.md'], review: ['a.md', 'docs/b.md'] } },
    ],
    [
      'halts after a stage that has outputs',
      {
        block: { at: 1, reason: 'OUTPUT_MISSING' },
        outputs: { draft: ['DRAFT.md'], review: ['a.md'] },
      },
    ],
    [
      'repeats a loop once and passes',
      {
        loops: [LOOP],
        fails: { at: 1, times: 1 },
        outputs: { draft: ['DRAFT.md'] },
      },
    ],
    [
      'exhausts a loop and halts',
      { loops: [LOOP], fails: { at: 1, times: 3 } },
    ],
    [
      'exhausts a loop and goes on',
      { loops: [{ ...LOOP, continues: true }], fails: { at: 1, times: 3 } },
    ],
  ])(
    'agree with the state of a run that %s, at every step of the clock',
    (_, plan) => {
      const runId = runs.start('hello', ORDER, GOAL, plan);
      for (let step = 0; step <= ORDER.length * 9 + 1; step++) {
        const run = runs.get(runId)!;
        const { events } = runs.events(runId)!;
        expect(stateOf(ORDER, events), `at step ${step}`).toEqual({
          status: run.status,
          exit_code: run.exit_code,
          stages: withoutSizes(run.stages),
        });
        clock.advance(STAGE_MS / 3);
      }
    },
  );

  it('number every event from 1 while the run is active, console lines included', () => {
    const runId = runs.start('hello', ORDER, GOAL);
    clock.advance(STAGE_MS * ORDER.length - 1);
    const { events, lastSeq, finished } = runs.events(runId)!;
    expect(finished).toBe(false);
    expect(events.map((event) => event.seq)).toEqual(
      Array.from({ length: lastSeq }, (_, i) => i + 1),
    );
    expect(events.filter((e) => e.type === 'console')).toHaveLength(6);
  });

  it('print each line of a stage while it runs, numbered from 1', () => {
    const runId = runs.start('hello', ORDER, GOAL);
    clock.advance(STAGE_MS / 3);
    expect(runs.events(runId)!.events.at(-1)).toEqual({
      seq: 2,
      run_id: runId,
      at: '2026-10-24T04:12:06Z',
      type: 'console',
      stage: 'draft',
      n: 1,
      text: 'Working on the draft stage.',
    });
  });

  it('keep the console lines of a finished run for the grace period, in seq order', () => {
    const runId = runs.start('hello', ORDER, GOAL, {
      block: { at: 0, reason: 'TIMEOUT' },
    });
    clock.advance(STAGE_MS + CONSOLE_GRACE_MS - 1);
    const { events, finished } = runs.events(runId)!;
    expect(finished).toBe(true);
    expect(events.map((e) => [e.seq, e.type])).toEqual([
      [1, 'stage_state'],
      [2, 'console'],
      [3, 'console'],
      [4, 'stage_state'],
      [5, 'run_finished'],
    ]);
  });

  it('drop the console lines once the grace period is over, and keep the rest', () => {
    const runId = runs.start('hello', ORDER, GOAL, {
      block: { at: 0, reason: 'TIMEOUT' },
    });
    clock.advance(STAGE_MS + CONSOLE_GRACE_MS);
    const { events, lastSeq, finished } = runs.events(runId)!;
    expect(finished).toBe(true);
    expect(lastSeq).toBe(5);
    expect(events.map((e) => [e.seq, e.type])).toEqual([
      [1, 'stage_state'],
      [4, 'stage_state'],
      [5, 'run_finished'],
    ]);
  });

  it('say when the next event is due, and nothing once the run has finished', () => {
    const runId = runs.start('hello', ['only'], GOAL);
    expect(runs.events(runId)!.nextAt).toBe(clock.now() + STAGE_MS / 3);
    clock.advance(STAGE_MS);
    expect(runs.events(runId)!.nextAt).toBeUndefined();
  });

  it('repeat a loop: the tail is blocked, then the repeat, then the entry runs its next pass', () => {
    const runId = runs.start('hello', ORDER, GOAL, {
      loops: [LOOP],
      fails: { at: 1, times: 1 },
    });
    clock.advance(STAGE_MS * 5);
    const { events } = runs.events(runId)!;
    const shown = events
      .filter((e) => e.type !== 'console')
      .map((e) =>
        e.type === 'stage_state'
          ? `${e.stage} ${e.status} ${e.iteration ?? '-'}`
          : e.type === 'loop_repeat'
            ? `repeat ${e.entry}..${e.tail} ${e.iteration} ${e.reason}`
            : e.type,
      );
    expect(shown).toEqual([
      'draft running 1',
      'draft passed 1',
      'review running 1',
      'review blocked 1',
      'repeat draft..review 2 RESULT_FAILURE',
      'draft running 2',
      'draft passed 2',
      'review running 2',
      'review passed 2',
      'wrap-up running -',
      'wrap-up passed -',
      'run_finished',
    ]);
    // Console lines go on counting across passes.
    const draftLines = events.filter(
      (e) => e.type === 'console' && e.stage === 'draft',
    );
    expect(draftLines.map((e) => (e.type === 'console' ? e.n : 0))).toEqual([
      1, 2, 3, 4,
    ]);
    const run = runs.get(runId)!;
    expect(run.status).toBe('passed');
    expect(run.stages['review']).toMatchObject({
      status: 'passed',
      iteration: 2,
      passes: [
        {
          iteration: 1,
          status: 'blocked',
          reason: 'RESULT_FAILURE',
          detail: null,
        },
      ],
    });
  });

  it('end an exhausted loop with halt as halted, with the reason and its detail', () => {
    const runId = runs.start('hello', ORDER, GOAL, {
      loops: [LOOP],
      fails: { at: 1, times: 3 },
    });
    clock.advance(STAGE_MS * 6);
    const run = runs.get(runId)!;
    expect(run.status).toBe('halted');
    expect(run.exit_code).toBe(1);
    expect(run.stages['review']).toMatchObject({
      status: 'blocked',
      reason: 'LOOP_EXHAUSTED',
      detail: 'Last pass ended with RESULT_FAILURE.',
      iteration: 3,
    });
    expect(run.stages['wrap-up']?.status).toBe('pending');
  });

  it('run the later stages after an exhausted loop with continue, and still halt', () => {
    const runId = runs.start('hello', ORDER, GOAL, {
      loops: [{ ...LOOP, continues: true }],
      fails: { at: 1, times: 3 },
    });
    clock.advance(STAGE_MS * 6 + 1);
    expect(runs.get(runId)!.stages['wrap-up']?.status).toBe('running');
    expect(runs.get(runId)!.status).toBe('running');
    clock.advance(STAGE_MS);
    const run = runs.get(runId)!;
    expect(run.status).toBe('halted');
    expect(run.stages['wrap-up']?.status).toBe('passed');
  });

  it('block the entry with STOPPED when a stop ends its next pass, with no further repeat', () => {
    const runId = runs.start('hello', ORDER, GOAL, {
      loops: [LOOP],
      fails: { at: 1, times: 2 },
    });
    clock.advance(STAGE_MS * 2 + 1);
    runs.stop(runId);
    const run = runs.get(runId)!;
    expect(run.status).toBe('halted');
    expect(run.stages['draft']).toMatchObject({
      status: 'blocked',
      reason: 'STOPPED',
      iteration: 2,
    });
    expect(run.stages['review']).toMatchObject({
      status: 'pending',
      iteration: 2,
    });
  });

  it('give a carried entry pass 2 when a resume from the tail repeats, in the events and the state', () => {
    const runId = runs.start('hello', ORDER, GOAL, {
      loops: [LOOP],
      fails: { at: 1, times: 1 },
      from: 1,
    });
    clock.advance(STAGE_MS * 4);
    const run = runs.get(runId)!;
    expect(run.status).toBe('passed');
    expect(run.stages['draft']).toMatchObject({
      status: 'passed',
      iteration: 2,
      passes: [{ iteration: 1, status: 'passed', reason: null, detail: null }],
    });
    const running = runs
      .events(runId)!
      .events.filter(
        (e) =>
          e.type === 'stage_state' &&
          e.stage === 'draft' &&
          e.status === 'running',
      )
      .map((e) => (e.type === 'stage_state' ? e.iteration : 0));
    expect(running).toEqual([1, 2]);
    expect(stateOf(ORDER, runs.events(runId)!.events).stages).toEqual(
      withoutSizes(run.stages),
    );
  });

  it('stay in the first stage of a run that never ends', () => {
    const runId = runs.start('hello', ORDER, GOAL, { neverEnds: true });
    clock.advance(STAGE_MS * 10);
    const { events, finished, nextAt } = runs.events(runId)!;
    expect(finished).toBe(false);
    expect(nextAt).toBeUndefined();
    expect(stateOf(ORDER, events).stages['draft']).toEqual({
      kind: 'agent',
      status: 'running',
      outputs: [],
    });
  });

  it('are only of the types the contract names for this version', () => {
    const known = new Set(
      (
        schemaOf('RunEvent').oneOf as {
          properties: { type: { const?: string } };
        }[]
      )
        .map((branch) => branch.properties.type.const)
        .filter((type): type is string => type !== undefined),
    );
    expect([...known].sort()).toEqual([
      'console',
      'loop_repeat',
      'run_finished',
      'stage_state',
    ]);
    for (const plan of [{}, { block: { at: 1, reason: 'TIMEOUT' as const } }]) {
      const runId = runs.start('hello', ORDER, GOAL, plan);
      for (let step = 0; step <= ORDER.length * 3; step++) {
        for (const event of runs.events(runId)!.events) {
          expect(known.has(event.type), event.type).toBe(true);
        }
        clock.advance(STAGE_MS / 3);
      }
    }
  });

  it('keep only the latest console lines over the cap, active or finished', () => {
    const capped = new RunSimulator({
      clock,
      suffix: countingSuffix(),
      stageMs: STAGE_MS,
      consoleLimit: 3,
    });
    const runId = capped.start('hello', ORDER, GOAL);
    const consoleSeqs = () =>
      capped
        .events(runId)!
        .events.filter((e) => e.type === 'console')
        .map((e) => e.seq);
    clock.advance(STAGE_MS * ORDER.length - 1);
    expect(consoleSeqs()).toEqual([7, 10, 11]);
    clock.advance(1);
    expect(consoleSeqs()).toEqual([7, 10, 11]);
  });

  it('cap the console lines of a run at 1000 by default', () => {
    expect(MAX_CONSOLE_LINES).toBe(1000);
  });

  it('are not there for a run that does not exist', () => {
    expect(runs.events('20261024-0412-99999')).toBeUndefined();
  });
});
