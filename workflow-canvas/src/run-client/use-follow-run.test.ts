// SPDX-License-Identifier: Apache-2.0
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Scheduler } from '../execution/core/ports';
import {
  MAX_FAILURES_IN_A_ROW,
  REQUEST_LIMIT_MS,
  runEventsPath,
  type EventsReply,
  type ReadEvents,
} from './follow-run-events';
import { POLL_REQUEST_LIMIT_MS } from './poll-run';
import { HeldRunStates, runStateOf } from '../test-support/held-events';
import { useFollowRun, type FollowRunInput } from './use-follow-run';

const settle = () => act(async () => {});

/**
 * The reads of one session, whose every call waits until the test answers
 * it. A call rejects when its signal aborts, as `fetch` does. `log` may be
 * shared by two sessions, to tell the order of their calls.
 */
class HeldSession {
  readonly paths: string[] = [];
  inFlight = 0;
  mostInFlight = 0;
  /**
   * Keeps a call answerable after its abort, so a test can deliver a reply
   * that was already on its way. Off by default, where an abort rejects the
   * call as `fetch` does.
   */
  answersPastAbort = false;
  private held: {
    resolve: (reply: EventsReply) => void;
    reject: (error: Error) => void;
  }[] = [];

  constructor(
    private readonly name = 'session',
    readonly log: string[] = [],
  ) {}

  readonly readEvents: ReadEvents = (runId, after, wait, signal) => {
    const path = runEventsPath(runId, after, wait);
    this.paths.push(path);
    this.log.push(`${this.name} reads ${runId} after ${after}`);
    this.inFlight += 1;
    this.mostInFlight = Math.max(this.mostInFlight, this.inFlight);
    let settled = false;
    return new Promise<EventsReply>((resolve, reject) => {
      const call = { resolve, reject };
      this.held.push(call);
      signal.addEventListener(
        'abort',
        () => {
          if (settled) return;
          this.log.push(`${this.name} aborted`);
          if (this.answersPastAbort) return;
          // An aborted call cannot be answered any more, as `fetch` cannot.
          this.held = this.held.filter((held) => held !== call);
          reject(new Error('aborted'));
        },
        { once: true },
      );
    }).finally(() => {
      settled = true;
      this.inFlight -= 1;
    });
  };

  async answer(body: unknown, status = 200): Promise<void> {
    const call = this.held.shift();
    if (!call) throw new Error('No call is waiting.');
    call.resolve({
      ok: status === 200,
      status,
      json: () => Promise.resolve(body),
    });
    await settle();
  }

  /** Answers the newest call, which is not the long poll held before it. */
  async answerNewest(body: unknown): Promise<void> {
    const call = this.held.pop();
    if (!call) throw new Error('No call is waiting.');
    call.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) });
    await settle();
  }

  async drop(): Promise<void> {
    this.held.shift()?.reject(new TypeError('network error'));
    await settle();
  }
}

// The limit of a call never passes; every other wait, such as a back-off,
// ends at once, so a test moves on by answering calls.
const scheduler: Scheduler = {
  wait: (ms, signal) =>
    new Promise((resolve) => {
      if (
        (ms !== REQUEST_LIMIT_MS && ms !== POLL_REQUEST_LIMIT_MS) ||
        signal.aborted
      ) {
        resolve();
        return;
      }
      signal.addEventListener('abort', () => resolve(), { once: true });
    }),
};

const at = '2026-10-24T04:12:05Z';
const stageState = (seq: number, stage: string, status: string) => ({
  seq,
  run_id: 'r1',
  at,
  type: 'stage_state',
  stage,
  status,
});
const finishedEvent = (seq: number) => ({
  seq,
  run_id: 'r1',
  at,
  type: 'run_finished',
  status: 'passed',
  exit_code: 0,
});
const lastLine = {
  seq: 2,
  run_id: 'r1',
  type: 'console',
  stage: 'draft',
  n: 1,
  text: 'last line',
};
const page = (events: { seq: number }[], finished = false) => ({
  events,
  next: events.at(-1)?.seq ?? 0,
  finished,
});

function renderFollow(
  session: HeldSession,
  input: Partial<FollowRunInput> = {},
) {
  let renders = 0;
  const rendered = renderHook((props: Partial<FollowRunInput>) => {
    renders += 1;
    return useFollowRun({
      readEvents: session.readEvents,
      scheduler,
      now: () => 0,
      runId: 'r1',
      order: ['draft', 'review'],
      ...input,
      ...props,
    });
  });
  return { ...rendered, renders: () => renders };
}

const pathRun = (path: string | undefined) => path?.split('/')[3];

// Drops as many calls in a row as the follower allows, so it gives up.
const giveUp = async (session: HeldSession) => {
  for (let i = 0; i < MAX_FAILURES_IN_A_ROW; i += 1) await session.drop();
};

const UNREACHABLE =
  'The server did not answer. Check that it is still running.';

describe('useFollowRun', () => {
  it('is idle with no run id or no session, and reads nothing, retry included', async () => {
    const session = new HeldSession();
    const noRun = renderFollow(session, { runId: undefined });
    const noSession = renderFollow(session, { readEvents: undefined });
    await settle();

    expect(noRun.result.current.status).toEqual({ kind: 'idle' });
    expect(noRun.result.current.run).toBeUndefined();
    expect(noSession.result.current.status).toEqual({ kind: 'idle' });

    act(() => noRun.result.current.retry());
    await settle();
    expect(session.paths).toEqual([]);
  });

  it('follows a run to its end', async () => {
    const session = new HeldSession();
    const { result } = renderFollow(session);
    await settle();

    expect(result.current.status).toEqual({ kind: 'following' });
    expect(result.current.run?.stages.map((s) => s.status)).toEqual([
      'pending',
      'pending',
    ]);

    await session.answer(page([stageState(1, 'draft', 'running')]));
    expect(result.current.status).toEqual({ kind: 'following' });
    expect(result.current.run?.stages[0]?.status).toBe('running');

    await session.answer(
      page(
        [
          stageState(2, 'draft', 'passed'),
          stageState(3, 'review', 'passed'),
          finishedEvent(4),
        ],
        true,
      ),
    );
    expect(result.current.status).toEqual({ kind: 'finished' });
    expect(result.current.run?.outcome).toEqual({
      status: 'passed',
      exitCode: 0,
    });
  });

  it('starts again from the first event when the run id changes, after the old follower ends', async () => {
    const session = new HeldSession();
    const { result, rerender } = renderFollow(session);
    await settle();
    await session.answer(page([stageState(1, 'draft', 'running')]));

    rerender({ runId: 'r2' });
    await settle();

    expect(result.current.status).toEqual({ kind: 'following' });
    expect(result.current.run?.stages[0]?.status).toBe('pending');
    expect(session.paths.map(pathRun)).toEqual(['r1', 'r1', 'r2']);
    expect(session.paths.at(-1)).toContain('after=0');
    expect(session.mostInFlight).toBe(1);
  });

  it('keeps no update of the old run once the id has changed', async () => {
    const session = new HeldSession();
    // The reply of the first run is already on its way when the id changes,
    // so the abort does not take it away: it arrives and must be dropped.
    session.answersPastAbort = true;
    const { result, rerender, renders } = renderFollow(session);
    await settle();
    rerender({ runId: 'r2' });
    await settle();
    const rendersBefore = renders();

    await session.answer(page([stageState(1, 'draft', 'blocked')]));

    expect(result.current.run?.stages[0]?.status).toBe('pending');
    expect(renders()).toBe(rendersBefore);
    expect(session.paths.map(pathRun)).toEqual(['r1', 'r2']);
  });

  it('aborts the old follower first for a new session, and reads the next events through the new one', async () => {
    const log: string[] = [];
    const first = new HeldSession('first', log);
    const second = new HeldSession('second', log);
    const { result, rerender } = renderFollow(first);
    await settle();
    await first.answer(page([stageState(1, 'draft', 'running')]));

    rerender({ readEvents: second.readEvents });
    await settle();

    expect(log).toEqual([
      'first reads r1 after 0',
      'first reads r1 after 1',
      'first aborted',
      'second reads r1 after 0',
    ]);
    expect(first.inFlight).toBe(0);
    expect(result.current.run?.stages[0]?.status).toBe('pending');

    await second.answer(page([finishedEvent(1)], true));
    expect(result.current.status).toEqual({ kind: 'finished' });
  });

  it('does not restart for a new clock with the same session', async () => {
    const session = new HeldSession();
    const { rerender } = renderFollow(session);
    await settle();
    rerender({ scheduler: { ...scheduler }, now: () => 1 });
    await settle();

    expect(session.paths).toHaveLength(1);
  });

  it('starts again when the stage order changes', async () => {
    const session = new HeldSession();
    const { result, rerender } = renderFollow(session);
    await settle();
    rerender({ order: ['draft'] });
    await settle();

    expect(result.current.run?.stages.map((s) => s.name)).toEqual(['draft']);
    expect(session.paths).toHaveLength(2);
  });

  it('aborts on unmount, and gives no update after it', async () => {
    const session = new HeldSession();
    const { result, unmount } = renderFollow(session);
    await settle();
    const before = result.current;
    unmount();
    await settle();

    expect(session.inFlight).toBe(0);
    expect(result.current).toBe(before);
    expect(session.paths).toHaveLength(1);
  });

  it('keeps following after a failed call, then reaches the end', async () => {
    const session = new HeldSession();
    const { result } = renderFollow(session);
    await settle();
    await session.drop();

    expect(result.current.status).toEqual({ kind: 'following' });
    await session.answer(page([finishedEvent(1)], true));
    expect(result.current.status).toEqual({ kind: 'finished' });
    expect(session.paths).toHaveLength(2);
  });

  it('says why following failed, and recovers with the next run id', async () => {
    const session = new HeldSession();
    const { result, rerender } = renderFollow(session);
    await settle();
    await session.answer(page([stageState(1, 'draft', 'running')]));
    await session.answer({ error: 'There is no run with this id.' }, 404);

    expect(result.current.status).toEqual({
      kind: 'failed',
      message: 'There is no run with this id.',
    });

    rerender({ runId: 'r2' });
    await settle();
    expect(result.current.status).toEqual({ kind: 'following' });
    expect(result.current.run?.stages[0]?.status).toBe('pending');
    expect(session.paths.at(-1)).toContain('after=0');
    await session.answer(page([finishedEvent(1)], true));
    expect(result.current.status).toEqual({ kind: 'finished' });
  });

  it('follows again on retry after giving up, from the next event', async () => {
    const session = new HeldSession();
    const { result } = renderFollow(session);
    await settle();
    await session.answer(page([stageState(1, 'draft', 'running')]));
    await giveUp(session);

    expect(result.current.status).toEqual({
      kind: 'failed',
      message: UNREACHABLE,
    });
    const reads = session.paths.length;

    act(() => result.current.retry());
    await settle();

    expect(result.current.status).toEqual({ kind: 'following' });
    expect(result.current.run?.stages[0]?.status).toBe('running');
    expect(session.paths).toHaveLength(reads + 1);
    expect(session.paths.at(-1)).toContain('after=1');

    await session.answer(
      page([stageState(2, 'draft', 'passed'), finishedEvent(3)], true),
    );
    expect(result.current.status).toEqual({ kind: 'finished' });
    expect(session.mostInFlight).toBe(1);
  });

  it('reads nothing on retry while following, when finished, or with the session lost', async () => {
    const following = new HeldSession();
    const followingRun = renderFollow(following);
    await settle();
    act(() => followingRun.result.current.retry());
    await settle();
    expect(followingRun.result.current.status).toEqual({ kind: 'following' });
    expect(following.paths).toHaveLength(1);

    const ended = new HeldSession();
    const endedRun = renderFollow(ended);
    await settle();
    await ended.answer(page([finishedEvent(1)], true));
    act(() => endedRun.result.current.retry());
    await settle();
    expect(endedRun.result.current.status).toEqual({ kind: 'finished' });
    expect(ended.paths).toHaveLength(1);

    const lost = new HeldSession();
    const lostRun = renderFollow(lost);
    await settle();
    await lost.answer({ error: 'The session is not known.' }, 401);
    act(() => lostRun.result.current.retry());
    await settle();
    expect(lostRun.result.current.status.kind).toBe('session_lost');
    expect(lost.paths).toHaveLength(1);
  });

  it('reads nothing on retry after unmount', async () => {
    const session = new HeldSession();
    const { result, unmount } = renderFollow(session);
    await settle();
    await giveUp(session);
    expect(result.current.status.kind).toBe('failed');
    const { retry } = result.current;
    const reads = session.paths.length;

    unmount();
    act(() => retry());
    await settle();

    expect(session.paths).toHaveLength(reads);
    expect(session.inFlight).toBe(0);
  });

  it('shows the live follower, not how the one before it ended for the same run id', async () => {
    const session = new HeldSession();
    const { result, rerender } = renderFollow(session);
    await settle();
    await giveUp(session);
    expect(result.current.status.kind).toBe('failed');

    // Back to the first run before the second has read anything, so the
    // state of the follower that gave up still holds the same values.
    rerender({ runId: 'r2' });
    await settle();
    rerender({ runId: 'r1' });
    await settle();

    expect(result.current.status).toEqual({ kind: 'following' });
    expect(result.current.run?.stages[0]?.status).toBe('pending');
    expect(session.paths.at(-1)).toContain('after=0');
  });

  it('takes nothing up on retry once the run id has come back, and reads on to the end once', async () => {
    const session = new HeldSession();
    const { result, rerender } = renderFollow(session);
    await settle();
    await session.answer(page([stageState(1, 'draft', 'running')]));
    await giveUp(session);
    rerender({ runId: 'r2' });
    await settle();
    rerender({ runId: 'r1' });
    await settle();
    const reads = session.paths.length;

    act(() => result.current.retry());
    await settle();
    expect(session.paths).toHaveLength(reads);

    await session.answer(page([finishedEvent(1)], true));
    expect(result.current.status).toEqual({ kind: 'finished' });
    expect(session.paths).toHaveLength(reads);
    expect(session.mostInFlight).toBe(1);
  });

  it('says the session is lost on a 401, and reads no more', async () => {
    const session = new HeldSession();
    const { result } = renderFollow(session);
    await settle();
    await session.answer({ error: 'The session is not known.' }, 401);

    expect(result.current.status).toEqual({
      kind: 'session_lost',
      message: 'The session is not known.',
    });
    expect(session.paths).toHaveLength(1);
  });
});

describe('useFollowRun without the event stream', () => {
  function renderPoll(
    states: HeldRunStates,
    input: Partial<FollowRunInput> = {},
  ) {
    return renderHook(() =>
      useFollowRun({
        readEvents: undefined,
        readRunState: states.readRunState,
        scheduler,
        now: () => 0,
        runId: 'r1',
        order: ['draft', 'review'],
        ...input,
      }),
    );
  }

  const STOPPED_STATE = runStateOf(
    {
      draft: { status: 'blocked', reason: 'STOPPED' },
      review: { status: 'pending' },
    },
    { status: 'halted', exitCode: 1 },
  );

  const QUEUED = runStateOf({
    draft: { status: 'pending' },
    review: { status: 'pending' },
  });

  it('follows the run by reading it', async () => {
    const states = new HeldRunStates();
    const { result } = renderPoll(states);
    await settle();

    expect(result.current.status).toEqual({ kind: 'following' });
    expect(states.calls).toEqual(['r1']);

    act(() =>
      states.answer(
        runStateOf({
          draft: { status: 'running' },
          review: { status: 'pending' },
        }),
      ),
    );
    await settle();

    expect(result.current.run?.stages.map((s) => s.status)).toEqual([
      'running',
      'pending',
    ]);
  });

  it('finishes when a read says the run ended', async () => {
    const states = new HeldRunStates();
    const { result } = renderPoll(states);
    await settle();

    act(() =>
      states.answer(
        runStateOf(
          { draft: { status: 'passed' }, review: { status: 'passed' } },
          { status: 'passed', exitCode: 0 },
        ),
      ),
    );
    await settle();

    expect(result.current.status).toEqual({ kind: 'finished' });
    expect(result.current.run?.outcome).toEqual({
      status: 'passed',
      exitCode: 0,
    });
    expect(states.calls).toHaveLength(1);
  });

  it('gives up after enough failed reads and follows again on retry', async () => {
    const states = new HeldRunStates();
    const { result } = renderPoll(states);
    await settle();
    for (let i = 0; i < MAX_FAILURES_IN_A_ROW; i += 1) {
      act(() => states.refuse(503, 'The server is away.'));
      await settle();
    }

    expect(result.current.status).toEqual({
      kind: 'failed',
      message: 'The server is away.',
    });

    const reads = states.calls.length;
    act(() => result.current.retry());
    await settle();

    expect(result.current.status).toEqual({ kind: 'following' });
    expect(states.calls).toHaveLength(reads + 1);
  });

  it('reads the events and not the run when the server serves both', async () => {
    const session = new HeldSession();
    const states = new HeldRunStates();
    renderPoll(states, { readEvents: session.readEvents });
    await settle();

    expect(session.paths).toHaveLength(1);
    expect(states.calls).toEqual([]);
  });

  it('reads the run once the events stay quiet, and finishes when it has ended', async () => {
    const session = new HeldSession();
    const states = new HeldRunStates();
    const { result } = renderPoll(states, { readEvents: session.readEvents });
    await settle();
    for (let i = 0; i < 3; i += 1) await session.answer(page([]));

    expect(states.calls).toEqual(['r1']);
    act(() =>
      states.answer(
        runStateOf(
          { draft: { status: 'passed' }, review: { status: 'passed' } },
          { status: 'passed', exitCode: 0 },
        ),
      ),
    );
    await settle();
    // The one more read of the events, at once, that ends it.
    await session.answer(page([]));

    expect(result.current.status).toEqual({ kind: 'finished' });
    expect(result.current.run?.outcome?.status).toBe('passed');
  });

  it('is idle with no read of a run at all', async () => {
    const states = new HeldRunStates();
    const { result } = renderPoll(states, { readRunState: undefined });
    await settle();

    expect(result.current.status).toEqual({ kind: 'idle' });
    expect(states.calls).toEqual([]);
  });

  it('starts again for another run id and aborts the read before it', async () => {
    const states = new HeldRunStates();
    const rendered = renderHook(
      ({ runId }: { runId: string }) =>
        useFollowRun({
          readEvents: undefined,
          readRunState: states.readRunState,
          scheduler,
          now: () => 0,
          runId,
          order: ['draft', 'review'],
        }),
      { initialProps: { runId: 'r1' } },
    );
    await settle();
    act(() => states.answer(QUEUED));
    await settle();

    rendered.rerender({ runId: 'r2' });
    await settle();

    expect(states.calls.at(-1)).toBe('r2');
    expect(rendered.result.current.run?.stages.map((s) => s.status)).toEqual([
      'pending',
      'pending',
    ]);
  });

  it('reads the run once on readEnd, and finishes with its end', async () => {
    const session = new HeldSession();
    const states = new HeldRunStates();
    const { result } = renderPoll(states, { readEvents: session.readEvents });
    await settle();
    expect(states.calls).toEqual([]);

    act(() => result.current.readEnd());
    expect(states.calls).toEqual(['r1']);
    act(() => states.answer(STOPPED_STATE));
    await settle();
    // The last events are read at once, beside the long poll held open.
    expect(session.paths.at(-1)).toBe(runEventsPath('r1', 0, 0));
    await session.answerNewest(page([]));

    expect(result.current.status).toEqual({ kind: 'finished' });
    expect(result.current.run?.outcome?.status).toBe('halted');
    expect(session.inFlight).toBe(0);
  });

  it('keeps the last events that arrive after the read of the run on readEnd', async () => {
    const session = new HeldSession();
    const states = new HeldRunStates();
    const { result } = renderPoll(states, { readEvents: session.readEvents });
    await settle();

    act(() => result.current.readEnd());
    act(() => states.answer(STOPPED_STATE));
    await settle();
    await session.answerNewest(
      page([stageState(1, 'draft', 'running'), lastLine]),
    );

    const draft = result.current.run?.stages.find((s) => s.name === 'draft');
    expect(draft?.console.map((line) => line.text)).toEqual(['last line']);
    expect(draft?.status).toBe('blocked');
    expect(result.current.status).toEqual({ kind: 'finished' });
  });

  it('leaves a follow that failed as it is on readEnd', async () => {
    const session = new HeldSession();
    const states = new HeldRunStates();
    const { result } = renderPoll(states, { readEvents: session.readEvents });
    await settle();
    await session.answer({ error: 'There is no run with this id.' }, 404);
    expect(result.current.status.kind).toBe('failed');

    act(() => result.current.readEnd());
    act(() =>
      states.answer(
        runStateOf(
          { draft: { status: 'passed' }, review: { status: 'passed' } },
          { status: 'passed', exitCode: 0 },
        ),
      ),
    );
    await settle();

    expect(result.current.status.kind).toBe('failed');
  });

  it('follows on when readEnd reads a run that is still running', async () => {
    const session = new HeldSession();
    const states = new HeldRunStates();
    const { result } = renderPoll(states, { readEvents: session.readEvents });
    await settle();

    act(() => result.current.readEnd());
    act(() => states.answer(QUEUED));
    await settle();

    expect(result.current.status).toEqual({ kind: 'following' });
    expect(session.inFlight).toBe(1);
  });
});
