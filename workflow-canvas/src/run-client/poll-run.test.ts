// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { Scheduler } from '../execution/core/ports';
import { startFollowing, type FollowedRun } from '../execution/core/run-follow';
import type { RunState } from '../execution/core/run-state';
import {
  MAX_FAILURES_IN_A_ROW,
  RETRY_FIRST_MS,
  RETRY_MAX_MS,
} from './read-retry';
import type { FollowEnd } from './follow-run-events';
import {
  POLL_GAP_MS,
  POLL_REQUEST_LIMIT_MS,
  pollRunState,
  type ReadRunState,
  type RunStateReply,
} from './poll-run';

const RUN_ID = '20261024-0412-a7b3c';
const ORDER = ['draft', 'review'];

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** A clock that moves only when the test moves it. */
class FakeClock {
  time = 0;
  readonly waits: number[] = [];
  private timers: { at: number; resolve: () => void }[] = [];

  readonly now = () => this.time;

  readonly scheduler: Scheduler = {
    wait: (ms, signal) => {
      if (ms !== POLL_REQUEST_LIMIT_MS) this.waits.push(ms);
      return new Promise((resolve) => {
        if (signal.aborted) {
          resolve();
          return;
        }
        const timer = { at: this.time + ms, resolve };
        this.timers.push(timer);
        signal.addEventListener(
          'abort',
          () => {
            this.timers = this.timers.filter((other) => other !== timer);
            resolve();
          },
          { once: true },
        );
      });
    },
  };

  async advance(ms: number): Promise<void> {
    const target = this.time + ms;
    for (;;) {
      await settle();
      const due = this.timers
        .filter((timer) => timer.at <= target)
        .sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      this.timers = this.timers.filter((timer) => timer !== due);
      this.time = due.at;
      due.resolve();
    }
    this.time = target;
    await settle();
  }
}

type Step = RunState | RunStateReply | Error | 'hang';

/** An answer that carried no state, as a server that refused the read gives. */
const refused = (status: number, message: string): RunStateReply => ({
  ok: false,
  status,
  message,
});

function state(
  stages: Record<string, RunState['stages'][string]>,
  over: Partial<RunState> = {},
): RunState {
  return { status: 'running', order: ORDER, stages, exitCode: null, ...over };
}

const QUEUED = state({
  draft: { status: 'pending' },
  review: { status: 'pending' },
});

const DRAFTING = state({
  draft: { status: 'running' },
  review: { status: 'pending' },
});

const PASSED = state(
  { draft: { status: 'passed' }, review: { status: 'passed' } },
  { status: 'passed', exitCode: 0, finishedAt: 1_700_000_000_000 },
);

const HALTED = state(
  {
    draft: { status: 'passed' },
    review: { status: 'blocked', reason: 'RESULT_MISSING' },
  },
  { status: 'halted', exitCode: 1 },
);

/** A server that answers each read with the next step of its script. */
class FakeServer {
  readonly runIds: string[] = [];
  inFlight = 0;
  private steps: Step[];

  constructor(steps: Step[]) {
    this.steps = steps;
  }

  readonly read: ReadRunState = async (runId, signal) => {
    this.runIds.push(runId);
    this.inFlight += 1;
    try {
      const step = this.steps.shift() ?? 'hang';
      if (step === 'hang') {
        await new Promise<void>((resolve) =>
          signal.addEventListener('abort', () => resolve(), { once: true }),
        );
        throw new DOMException('Aborted', 'AbortError');
      }
      if (step instanceof Error) throw step;
      return 'ok' in step ? step : { ok: true, state: step };
    } finally {
      this.inFlight -= 1;
    }
  };
}

function poll(
  server: FakeServer,
  clock: FakeClock,
  {
    from = startFollowing(ORDER),
    signal = new AbortController().signal,
  }: { from?: FollowedRun; signal?: AbortSignal } = {},
) {
  const runs: FollowedRun[] = [];
  let end: FollowEnd | undefined;
  void pollRunState({
    ports: {
      readRunState: server.read,
      scheduler: clock.scheduler,
      now: clock.now,
    },
    runId: RUN_ID,
    from,
    onRun: (run) => runs.push(run),
    signal,
  }).then((reached) => {
    end = reached;
  });
  return { runs, ended: () => end };
}

describe('pollRunState', () => {
  it('reads the run and reports the state of each stage', async () => {
    const clock = new FakeClock();
    const server = new FakeServer([DRAFTING]);
    const { runs } = poll(server, clock);

    await clock.advance(0);

    expect(server.runIds).toEqual([RUN_ID]);
    expect(runs.at(-1)?.stages.map((stage) => stage.status)).toEqual([
      'running',
      'pending',
    ]);
  });

  it('stops as soon as a read says the run passed', async () => {
    const clock = new FakeClock();
    const server = new FakeServer([DRAFTING, PASSED]);
    const { runs, ended } = poll(server, clock);

    await clock.advance(POLL_GAP_MS);

    expect(ended()).toMatchObject({ kind: 'finished' });
    expect(runs.at(-1)?.outcome).toEqual({ status: 'passed', exitCode: 0 });
  });

  it('stops on a halt with the reason of the blocked stage', async () => {
    const clock = new FakeClock();
    const server = new FakeServer([HALTED]);
    const { runs, ended } = poll(server, clock);

    await clock.advance(0);

    expect(ended()).toMatchObject({ kind: 'finished' });
    expect(runs.at(-1)?.stages[1]).toMatchObject({
      status: 'blocked',
      reason: 'RESULT_MISSING',
    });
  });

  it('reads a run that has already ended once', async () => {
    const clock = new FakeClock();
    const server = new FakeServer([PASSED]);
    poll(server, clock);

    await clock.advance(POLL_GAP_MS * 4);

    expect(server.runIds).toHaveLength(1);
  });

  it('leaves at least the poll gap between two reads', async () => {
    const clock = new FakeClock();
    const server = new FakeServer([QUEUED, QUEUED, DRAFTING]);
    poll(server, clock);

    await clock.advance(0);
    expect(server.runIds).toHaveLength(1);
    expect(clock.waits).toEqual([POLL_GAP_MS]);

    await clock.advance(POLL_GAP_MS);
    expect(server.runIds).toHaveLength(2);
  });

  it('reads one run at a time', async () => {
    const clock = new FakeClock();
    const server = new FakeServer(['hang']);
    poll(server, clock);

    await clock.advance(POLL_GAP_MS * 3);

    expect(server.inFlight).toBe(1);
    expect(server.runIds).toHaveLength(1);
  });

  it('tells no one of a read that brought nothing new', async () => {
    const clock = new FakeClock();
    const server = new FakeServer([QUEUED, QUEUED]);
    const { runs } = poll(server, clock);

    await clock.advance(POLL_GAP_MS);

    expect(server.runIds).toHaveLength(2);
    expect(runs).toHaveLength(1);
  });

  it('waits longer after each failure, up to the longest wait', async () => {
    const clock = new FakeClock();
    const server = new FakeServer(
      Array.from({ length: 6 }, () => refused(0, 'No answer.')),
    );
    poll(server, clock);

    await clock.advance(RETRY_MAX_MS * 8);

    expect(clock.waits.slice(0, 5)).toEqual([
      RETRY_FIRST_MS,
      RETRY_FIRST_MS * 2,
      RETRY_FIRST_MS * 4,
      RETRY_FIRST_MS * 8,
      RETRY_FIRST_MS * 16,
    ]);
  });

  it('gives up after enough failures in a row', async () => {
    const clock = new FakeClock();
    const server = new FakeServer(
      Array.from({ length: MAX_FAILURES_IN_A_ROW }, () =>
        refused(503, 'The server is away.'),
      ),
    );
    const { ended } = poll(server, clock);

    await clock.advance(RETRY_MAX_MS * MAX_FAILURES_IN_A_ROW);

    expect(ended()).toMatchObject({
      kind: 'failed',
      message: 'The server is away.',
    });
  });

  it('starts counting failures again after a read that worked', async () => {
    const clock = new FakeClock();
    const server = new FakeServer([
      refused(0, 'No answer.'),
      DRAFTING,
      refused(0, 'No answer.'),
      refused(0, 'No answer.'),
    ]);
    poll(server, clock);

    await clock.advance(RETRY_FIRST_MS * 8);

    // The wait after the failure that follows a read that worked is the first
    // wait again, not the one the count before it had reached.
    expect(clock.waits).toEqual([
      RETRY_FIRST_MS,
      POLL_GAP_MS,
      RETRY_FIRST_MS,
      RETRY_FIRST_MS * 2,
    ]);
  });

  it('gives up at once on an answer that cannot pass', async () => {
    const clock = new FakeClock();
    const server = new FakeServer([
      refused(404, 'There is no such run.'),
      DRAFTING,
    ]);
    const { ended } = poll(server, clock);

    await clock.advance(0);

    expect(ended()).toMatchObject({
      kind: 'failed',
      message: 'There is no such run.',
    });
    expect(server.runIds).toHaveLength(1);
  });

  it('ends with session_lost when the server no longer knows the session', async () => {
    const clock = new FakeClock();
    const server = new FakeServer([refused(401, 'Open the page again.')]);
    const { ended } = poll(server, clock);

    await clock.advance(0);

    expect(ended()).toMatchObject({
      kind: 'session_lost',
      message: 'Open the page again.',
    });
  });

  it('tries again when the read did not reject with an answer', async () => {
    const clock = new FakeClock();
    const server = new FakeServer([new Error('Network down.'), DRAFTING]);
    const { runs } = poll(server, clock);

    await clock.advance(RETRY_FIRST_MS);

    expect(runs).toHaveLength(1);
  });

  it('gives up on a read that never answers and tries again', async () => {
    const clock = new FakeClock();
    const server = new FakeServer(['hang', DRAFTING]);
    const { runs } = poll(server, clock);

    await clock.advance(POLL_REQUEST_LIMIT_MS + RETRY_FIRST_MS);

    expect(server.runIds).toHaveLength(2);
    expect(runs).toHaveLength(1);
  });

  it('stops where it is when the caller aborts, and tells no one after', async () => {
    const clock = new FakeClock();
    const server = new FakeServer([DRAFTING, PASSED]);
    const controller = new AbortController();
    const { runs, ended } = poll(server, clock, {
      signal: controller.signal,
    });

    await clock.advance(0);
    const seen = runs.length;
    controller.abort();
    await clock.advance(POLL_GAP_MS * 3);

    expect(ended()).toMatchObject({ kind: 'aborted' });
    expect(runs).toHaveLength(seen);
  });

  it('carries on from the run it is given', async () => {
    const clock = new FakeClock();
    const server = new FakeServer([PASSED]);
    const { runs } = poll(server, clock, {
      from: { ...startFollowing(ORDER), reported: ['draft'] },
    });

    await clock.advance(0);

    expect(runs.at(-1)?.reported).toEqual(ORDER);
  });
});
