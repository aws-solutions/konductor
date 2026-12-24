// SPDX-License-Identifier: Apache-2.0
import type { Scheduler } from '../execution/core/ports';
import {
  REQUEST_LIMIT_MS,
  type EventsReply,
  type ReadEvents,
} from '../run-client/follow-run-events';
import {
  POLL_REQUEST_LIMIT_MS,
  type ReadRunState,
  type RunStateReply,
} from '../run-client/poll-run';
import type { RunState } from '../execution/core/run-state';
import { RUN_TICK_MS } from '../run-view/use-run-clock';

/**
 * A scheduler for a test that follows a run. The limit of a call and the tick
 * of the run clock are held until the test ends them, and every other wait,
 * such as a back-off or the gap between two reads of a run, ends at once, so
 * the test moves on by answering calls. `passSecond` ends the waits of the
 * run clock, as real time does.
 */
export class EventWaits implements Scheduler {
  private readonly ticks = new Set<() => void>();

  wait(ms: number, signal: AbortSignal): Promise<void> {
    const limit = ms === REQUEST_LIMIT_MS || ms === POLL_REQUEST_LIMIT_MS;
    if (!limit && ms !== RUN_TICK_MS) return Promise.resolve();
    return new Promise((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const held = ms === RUN_TICK_MS ? this.ticks : undefined;
      held?.add(resolve);
      signal.addEventListener(
        'abort',
        () => {
          held?.delete(resolve);
          resolve();
        },
        { once: true },
      );
    });
  }

  /** How many ticks of the run clock are waiting. */
  get pendingTicks(): number {
    return this.ticks.size;
  }

  /** Ends the waits of the run clock, as half a second of real time does. */
  passSecond(): void {
    const ending = [...this.ticks];
    this.ticks.clear();
    for (const end of ending) end();
  }
}

/**
 * The reads of `GET /api/runs/{id}/events` for one session, each held until
 * the test answers it. A call rejects when its signal aborts, as `fetch`
 * does, and `calls` counts the ones made.
 */
export class HeldEvents {
  /** The run id and `after` of each call made, in order. */
  readonly calls: { runId: string; after: number }[] = [];
  private readonly held: ((reply: EventsReply) => void)[] = [];
  private readonly dropped: ((error: Error) => void)[] = [];

  readonly readEvents: ReadEvents = (runId, after, _wait, signal) => {
    this.calls.push({ runId, after });
    return new Promise<EventsReply>((resolve, reject) => {
      this.held.push(resolve);
      this.dropped.push(reject);
      signal.addEventListener('abort', () => reject(new Error('aborted')), {
        once: true,
      });
    });
  };

  /** Whether a call is waiting for an answer. */
  get waiting(): boolean {
    return this.held.length > 0;
  }

  /** Answers the oldest call with the body and status. */
  answer(body: unknown, status = 200): void {
    const resolve = this.held.shift();
    this.dropped.shift();
    if (!resolve) throw new Error('No call is waiting.');
    resolve({ ok: status === 200, status, json: () => Promise.resolve(body) });
  }

  /** Answers the newest call, which is not the long poll held before it. */
  answerNewest(body: unknown): void {
    const resolve = this.held.pop();
    this.dropped.pop();
    if (!resolve) throw new Error('No call is waiting.');
    resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
  }

  /** Fails the oldest call, as a server that is gone does. */
  drop(): void {
    const reject = this.dropped.shift();
    this.held.shift();
    if (!reject) throw new Error('No call is waiting.');
    reject(new TypeError('network error'));
  }
}

/**
 * The reads of `GET /api/runs/{id}` for one session, each held until the test
 * answers it, for a page that follows a run without the event stream. A call
 * rejects when its signal aborts, as `fetch` does.
 */
export class HeldRunStates {
  /** The run id of each call made, in order. */
  readonly calls: string[] = [];
  private readonly held: ((reply: RunStateReply) => void)[] = [];
  private readonly dropped: ((error: Error) => void)[] = [];

  readonly readRunState: ReadRunState = (runId, signal) => {
    this.calls.push(runId);
    return new Promise<RunStateReply>((resolve, reject) => {
      this.held.push(resolve);
      this.dropped.push(reject);
      signal.addEventListener('abort', () => reject(new Error('aborted')), {
        once: true,
      });
    });
  };

  /** Whether a call is waiting for an answer. */
  get waiting(): boolean {
    return this.held.length > 0;
  }

  /** Answers the oldest call with the state of the run. */
  answer(state: RunState): void {
    const resolve = this.held.shift();
    this.dropped.shift();
    if (!resolve) throw new Error('No call is waiting.');
    resolve({ ok: true, state });
  }

  /** Answers the oldest call with the status and sentence of a refusal. */
  refuse(status: number, message: string): void {
    const resolve = this.held.shift();
    this.dropped.shift();
    if (!resolve) throw new Error('No call is waiting.');
    resolve({ ok: false, status, message });
  }

  /** Fails the oldest call, as a server that is gone does. */
  drop(): void {
    const reject = this.dropped.shift();
    this.held.shift();
    if (!reject) throw new Error('No call is waiting.');
    reject(new TypeError('network error'));
  }
}

/** The state of a run whose stages are at those states, as `GET /api/runs/{id}` gives it. */
export function runStateOf(
  stages: Readonly<Record<string, RunState['stages'][string]>>,
  over: Partial<RunState> = {},
): RunState {
  return {
    status: 'running',
    order: Object.keys(stages),
    stages,
    exitCode: null,
    ...over,
  };
}

/** One `stage_state` event of a stage that is at work, at `at` when given. */
export const running = (seq: number, stage: string, at?: string) => ({
  seq,
  type: 'stage_state',
  stage,
  status: 'running',
  ...(at === undefined ? {} : { at }),
});

/** One `stage_state` event of a stage that passed, at `at` when given. */
export const passed = (seq: number, stage: string, at?: string) => ({
  seq,
  type: 'stage_state',
  stage,
  status: 'passed',
  ...(at === undefined ? {} : { at }),
});

/** One `stage_state` event of a stage that stopped the run. */
export const blocked = (
  seq: number,
  stage: string,
  reason: string,
  detail?: string,
) => ({
  seq,
  type: 'stage_state',
  stage,
  status: 'blocked',
  reason,
  ...(detail === undefined ? {} : { detail }),
});

/** The `run_finished` event of a run. */
export const finished = (
  seq: number,
  status: 'passed' | 'halted',
  exitCode = status === 'passed' ? 0 : 1,
) => ({
  seq,
  type: 'run_finished',
  at: '2026-10-24T04:12:05Z',
  status,
  exit_code: exitCode,
});

/** An answer of `GET /api/runs/{id}/events` that carries the events. */
export function eventsAnswer(
  events: readonly { seq: number }[],
  { done = false } = {},
) {
  return {
    events,
    next: events.at(-1)?.seq ?? 0,
    finished: done,
  };
}
