// SPDX-License-Identifier: Apache-2.0
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { RunAlreadyActive, RunStartUnsure } from '../execution/core';
import {
  EventWaits,
  HeldEvents,
  HeldRunStates,
  blocked,
  eventsAnswer,
  passed,
  running,
  finished,
  runStateOf,
} from '../test-support/held-events';
import type { CheckStates, ReadChecks } from '../execution/core/run-checks';
import { UNFOLLOWED_RUN_REASON, UNREAD_RUN_REASON } from './run-start';
import { checkAnswerOf, savedSourceOf } from '../test-support/fixtures';
import type { RunSource } from './run-source';
import { useRunController, type RunViewPorts } from './use-run-controller';

const RUN_ID = '20261024-0412-a7b3c';
const STAGES = ['draft', 'review'];
const NOW = Date.parse('2026-10-24T04:12:00Z');

/**
 * The controller as the page holds it, with the reads of a run held so the
 * test answers them.
 */
function following(
  over: Partial<RunViewPorts> = {},
  saved: RunSource = savedSourceOf(STAGES),
) {
  const events = new HeldEvents();
  const ports: RunViewPorts = {
    start: vi.fn(() => Promise.resolve(RUN_ID)),
    readEvents: events.readEvents,
    listRuns: vi.fn(() => Promise.resolve([])),
    readChecks: vi.fn(() => Promise.resolve({})),
    scheduler: new EventWaits(),
    now: () => NOW,
    ...over,
  };
  const { result } = renderHook(() =>
    useRunController({
      saved,
      params: { kind: 'ready', declared: [] },
      ports,
    }),
  );
  const started = async () => {
    await act(async () => result.current.startRun());
  };
  return { events, ports, result, started };
}

describe('useRunController, what it tells the page', () => {
  it('says a run is going once one has started', async () => {
    const { result, started } = following();

    await started();

    expect(result.current.lifecycle.active).toBe(true);
    expect(result.current.lifecycle.error).toBeUndefined();
  });

  it('follows nothing on a server with no event stream, and holds no run', async () => {
    const { result, started } = following({ readEvents: undefined });

    await started();

    expect(result.current.follow.status.kind).toBe('idle');
    expect(result.current.runGoing).toBe(false);
    expect(result.current.canFollowAgain).toBe(false);
    expect(result.current.lifecycle.active).toBe(false);
    expect(result.current.lifecycle.error).toBeUndefined();
    // The run was accepted and nothing here will see it end, so the reason
    // says where the outcome is and how to get Run back.
    expect(result.current.disabledReason).toBe(UNREAD_RUN_REASON);
  });

  // The page has one live region for the run, so the sentence it is given
  // must say what happened, not only what the server said about it.
  it('says the run is no longer followed when the reads fail', async () => {
    const { events, result, started } = following();
    await started();

    while (events.waiting) {
      await act(async () => {
        events.drop();
      });
    }

    expect(result.current.follow.status.kind).toBe('failed');
    expect(result.current.lifecycle.error).toBe(
      'The run is no longer followed. The server did not answer. Check that it is still running.',
    );
  });

  it('says the server no longer knows the session when a read is refused', async () => {
    const { events, result, started } = following();
    await started();

    await act(async () => {
      events.answer({ error: 'The session is gone.' }, 401);
    });

    expect(result.current.follow.status.kind).toBe('session_lost');
    expect(result.current.lifecycle.error).toBe(
      'The server no longer knows this session. The session is gone.',
    );
  });

  it('says nothing went wrong while the run is read', async () => {
    const { events, result, started } = following();
    await started();

    await act(async () => {
      events.answer({
        events: [
          { seq: 1, type: 'stage_state', stage: 'draft', status: 'running' },
        ],
        next: 1,
        finished: false,
      });
    });

    expect(result.current.lifecycle.error).toBeUndefined();
    expect(result.current.lifecycle.status).toContain('draft');
  });
});

// The page announces this sentence. A run this page started is drawn from the
// file it kept, so counting its stages is the run's own count; a run it joined
// is drawn against the file as it is saved now, whose stages are not that
// run's to count.
describe('useRunController, the sentence the page announces', () => {
  it('counts the stages of a run it started itself', async () => {
    const { events, result, started } = following();
    await started();

    await act(async () => {
      events.answer(eventsAnswer([passed(1, 'draft'), finished(2, 'passed')]));
    });

    expect(result.current.lifecycle.status).toBe(
      'Run passed. 1 of 2 stages passed.',
    );
  });

  it('counts no stages of a run the server already had', async () => {
    const { events, result, started } = following({
      start: vi.fn(() =>
        Promise.reject(new RunAlreadyActive('A run is going.', RUN_ID)),
      ),
    });
    await started();

    await act(async () => {
      events.answer(eventsAnswer([passed(1, 'draft'), finished(2, 'passed')]));
    });

    expect(result.current.lifecycle.status).toBe('Run passed.');
    expect(result.current.lifecycle.status).not.toContain('of 2');
  });
});

describe('useRunController, why a halted run stopped', () => {
  const source = savedSourceOf(STAGES);
  const declaring: RunSource = {
    ...source,
    view: {
      ...source.view,
      stages: source.view.stages.map((stage) =>
        stage.name === 'draft'
          ? { ...stage, outputs: { greeting: 'GREETING.md' } }
          : stage,
      ),
    },
  };
  const halted = eventsAnswer([
    blocked(1, 'draft', 'OUTPUT_MISSING'),
    finished(2, 'halted'),
  ]);

  it('gives the announcement what the run file declares for the stage', async () => {
    const { events, result, started } = following({}, declaring);
    await started();

    await act(async () => events.answer(halted));

    expect(result.current.lifecycle).toMatchObject({
      reason: 'OUTPUT_MISSING',
      declared: { outputs: ['GREETING.md'], checks: [] },
    });
  });

  it('gives none for a run drawn against the file saved now', async () => {
    const { events, result, started } = following(
      {
        start: vi.fn(() =>
          Promise.reject(new RunAlreadyActive('A run is going.', RUN_ID)),
        ),
      },
      declaring,
    );
    await started();

    await act(async () => events.answer(halted));

    expect(result.current.lifecycle.reason).toBe('OUTPUT_MISSING');
    expect(result.current.lifecycle.declared).toBeUndefined();
  });
});

// A run the page joined is drawn from the copy the server kept of its file,
// on a server that serves it. The follower waits for that copy, so the events
// are read once, in the order of the file the run used.
describe('useRunController, a joined run and the file it used', () => {
  const COPY_STAGES = ['plan', 'review'];
  const joined = () =>
    vi.fn(() =>
      Promise.reject(new RunAlreadyActive('A run is going.', RUN_ID)),
    );
  const validate = vi.fn(() =>
    Promise.resolve(checkAnswerOf(savedSourceOf(COPY_STAGES).view)),
  );

  it('waits for the copy, then follows the run in the order of the copy', async () => {
    let land: (answer: { text: string; changed: boolean }) => void = () => {};
    const readRunWorkflow = vi.fn(
      () =>
        new Promise<{ text: string; changed: boolean }>((resolve) => {
          land = resolve;
        }),
    );
    const { events, result, started } = following({
      start: joined(),
      readRunWorkflow,
      validate,
    });
    await started();

    expect(readRunWorkflow).toHaveBeenCalledWith(RUN_ID, expect.anything());
    expect(events.calls).toEqual([]);

    await act(async () => land({ text: 'the text of the run', changed: true }));
    await act(async () =>
      events.answer(eventsAnswer([passed(1, 'plan'), finished(2, 'passed')])),
    );

    expect(events.calls).toHaveLength(1);
    expect(result.current.runSource).toMatchObject({
      ofThisRun: true,
      startedHere: false,
      changed: true,
      source: { text: 'the text of the run' },
    });
    expect(result.current.run?.stages.map((stage) => stage.name)).toEqual(
      COPY_STAGES,
    );
    expect(result.current.lifecycle.status).toBe(
      'Run passed. 1 of 2 stages passed.',
    );
  });

  it('names what the copy declares for the stage that halted the run', async () => {
    const view = savedSourceOf(COPY_STAGES).view;
    const declaring = {
      ...view,
      stages: view.stages.map((stage) =>
        stage.name === 'plan'
          ? { ...stage, outputs: { plan: 'PLAN.md' } }
          : stage,
      ),
    };
    const { events, result, started } = following({
      start: joined(),
      readRunWorkflow: vi.fn(() =>
        Promise.resolve({ text: 'the text of the run', changed: true }),
      ),
      validate: vi.fn(() => Promise.resolve(checkAnswerOf(declaring))),
    });
    await started();
    await act(async () =>
      events.answer(
        eventsAnswer([
          blocked(1, 'plan', 'OUTPUT_MISSING'),
          finished(2, 'halted'),
        ]),
      ),
    );

    expect(result.current.lifecycle.declared).toEqual({
      outputs: ['PLAN.md'],
      checks: [],
    });
  });

  it('follows against the saved file when the copy cannot be read', async () => {
    const { events, result, started } = following({
      start: joined(),
      readRunWorkflow: vi.fn(() =>
        Promise.reject(new Error('This run did not keep a copy.')),
      ),
      validate,
    });
    await started();
    await act(async () =>
      events.answer(eventsAnswer([passed(1, 'draft'), finished(2, 'passed')])),
    );

    expect(result.current.runSource.ofThisRun).toBe(false);
    expect(result.current.runSource.changed).toBe(false);
    expect(result.current.lifecycle.status).toBe('Run passed.');
  });

  it('reads no copy of a run it started itself', async () => {
    const readRunWorkflow = vi.fn(() =>
      Promise.resolve({ text: 'x', changed: true }),
    );
    const { result, started } = following({ readRunWorkflow, validate });
    await started();

    expect(readRunWorkflow).not.toHaveBeenCalled();
    expect(result.current.runSource.startedHere).toBe(true);
    expect(result.current.runSource.changed).toBe(false);
  });
});

// `lifecycle.active` is what the swap guard reads: it warns that another
// workflow would lose the run of this page. A run nothing follows any more
// is not lost by that swap, and the warning would argue against the fresh
// start the error itself asks for.
describe('useRunController, the run a swap would cost', () => {
  it('counts the run as going while its events are read', async () => {
    const { events, result, started } = following();
    await started();

    await act(async () => {
      events.answer({
        events: [
          { seq: 1, type: 'stage_state', stage: 'draft', status: 'running' },
        ],
        next: 1,
        finished: false,
      });
    });

    expect(result.current.follow.status.kind).toBe('following');
    expect(result.current.lifecycle.active).toBe(true);
  });

  it('counts no run once the reads have failed', async () => {
    const { events, result, started } = following();
    await started();

    while (events.waiting) {
      await act(async () => {
        events.drop();
      });
    }

    expect(result.current.follow.status.kind).toBe('failed');
    expect(result.current.lifecycle.active).toBe(false);
  });

  it('counts no run once the server has forgotten the session', async () => {
    const { events, result, started } = following();
    await started();

    await act(async () => {
      events.answer({ error: 'The session is gone.' }, 401);
    });

    expect(result.current.follow.status.kind).toBe('session_lost');
    expect(result.current.lifecycle.active).toBe(false);
  });

  // The server may have taken a start whose answer was lost, and no read of
  // it has failed, because there is no run id to read: this page is still
  // the one that would pick it up.
  it('counts a start whose outcome is unknown as a run', async () => {
    const { result, started } = following({
      start: vi.fn(() =>
        Promise.reject(new RunStartUnsure('The answer was lost.')),
      ),
    });

    await started();

    expect(result.current.notice?.header).toBe(
      'It is not known whether the run started.',
    );
    expect(result.current.lifecycle.active).toBe(true);
  });
});

describe('useRunController, a follow that gave up', () => {
  async function gaveUp() {
    const held = following();
    await held.started();
    while (held.events.waiting) {
      await act(async () => {
        held.events.drop();
      });
    }
    expect(held.result.current.follow.status.kind).toBe('failed');
    return held;
  }

  it('keeps Run shut and says to follow again or reload', async () => {
    const { result } = await gaveUp();

    expect(result.current.canStart).toBe(false);
    expect(result.current.disabledReason).toBe(UNFOLLOWED_RUN_REASON);
    expect(result.current.canFollowAgain).toBe(true);
  });

  it('reads the run on from where it stopped when told to follow again', async () => {
    const { events, result } = await gaveUp();

    await act(async () => result.current.followAgain());

    expect(result.current.follow.status.kind).toBe('following');
    expect(result.current.canFollowAgain).toBe(false);
    expect(result.current.disabledReason).toBe('A run is in progress.');
    await act(async () => {
      events.answer({
        events: [
          { seq: 1, type: 'stage_state', stage: 'draft', status: 'running' },
        ],
        next: 1,
        finished: false,
      });
    });

    expect(result.current.lifecycle.status).toContain('draft');
  });

  it('offers no follow again while the run is read', async () => {
    const { result, started } = following();
    await started();

    expect(result.current.canFollowAgain).toBe(false);
    expect(result.current.disabledReason).toBe('A run is in progress.');
  });
});

describe('useRunController, the newest run of the list', () => {
  const LISTED = {
    run_id: 'listed-run',
    started_at: '2026-10-24T04:00:00Z',
    status: 'passed' as const,
    goal: 'Earlier',
    goal_truncated: false,
  };

  it('follows it while the page has no run of its own, as a joined run', async () => {
    const { result } = following({
      listRuns: vi.fn(() => Promise.resolve([LISTED])),
    });
    await act(async () => {});

    expect(result.current.runId).toBe('listed-run');
    expect(result.current.runFromList).toBe(true);
    expect(result.current.runJoined).toBe(true);
  });

  it('leaves a run still going to the 409 of a start', async () => {
    const { result } = following({
      listRuns: vi.fn(() =>
        Promise.resolve([
          { ...LISTED, run_id: 'going', status: 'running' as const },
        ]),
      ),
    });
    await act(async () => {});

    expect(result.current.runId).toBeUndefined();
    expect(result.current.runGoing).toBe(false);
  });

  it('shows no run when the newest of the list is still going', async () => {
    const { result } = following({
      listRuns: vi.fn(() =>
        Promise.resolve([
          LISTED,
          {
            ...LISTED,
            run_id: 'going',
            started_at: '2026-10-24T04:10:00Z',
            status: 'running' as const,
          },
        ]),
      ),
    });
    await act(async () => {});

    expect(result.current.runId).toBeUndefined();
  });

  it('reads the list once more, not on each step of the follow', async () => {
    const listRuns = vi.fn(() => Promise.resolve([LISTED]));
    const { events } = following({ listRuns });
    await act(async () => {});

    await act(async () =>
      events.answer(eventsAnswer([finished(1, 'passed')], { done: true })),
    );

    expect(listRuns).toHaveBeenCalledTimes(2);
  });

  it('says nothing when it cannot be read', async () => {
    const { result, events } = following({
      listRuns: vi.fn(() => Promise.resolve([LISTED])),
    });
    await act(async () => {});

    await act(async () => events.answer({ error: 'No such run.' }, 404));

    expect(result.current.follow.status.kind).toBe('failed');
    expect(result.current.lifecycle.error).toBeUndefined();
  });

  it('treats it as ended, not a run going, before its events are read', async () => {
    const { result } = following({
      listRuns: vi.fn(() => Promise.resolve([LISTED])),
    });
    await act(async () => {});

    expect(result.current.runId).toBe('listed-run');
    expect(result.current.runGoing).toBe(false);
    expect(result.current.canStart).toBe(true);
  });

  it('keeps it on show when the server refuses a start, and says why', async () => {
    const { result, started } = following({
      listRuns: vi.fn(() => Promise.resolve([LISTED])),
      start: vi.fn(() => Promise.reject(new Error('The server said no.'))),
    });
    await act(async () => {});

    await started();

    expect(result.current.runId).toBe('listed-run');
    expect(result.current.runFromList).toBe(true);
    expect(result.current.lifecycle.error).toContain('The server said no.');
  });

  it('gives way to a run the page starts', async () => {
    const { result, started } = following({
      listRuns: vi.fn(() => Promise.resolve([LISTED])),
    });
    await act(async () => {});

    await started();

    expect(result.current.runId).toBe(RUN_ID);
    expect(result.current.runFromList).toBe(false);
  });
});

describe('useRunController, the Goal box error', () => {
  it('holds the goal error back until the person types or asks for a run', async () => {
    const { result, started } = following();

    // No default goal, so the box starts with the outcome of the file.
    expect(result.current.goal).toBe('Add a greeting to the README');
    expect(result.current.goalTouched).toBe(false);

    await act(async () => result.current.goalTyped('Plan it'));
    expect(result.current.goalTouched).toBe(true);

    await act(async () => result.current.goalTyped(''));
    expect(result.current.goalTouched).toBe(true);
    await started();
    expect(result.current.goalTouched).toBe(true);
  });

  it('counts a start as having touched the box', async () => {
    const { result, started } = following({ now: () => NOW });

    await started();

    expect(result.current.goalTouched).toBe(true);
  });
});

describe('useRunController, how often it reads the checks of a run', () => {
  /**
   * Reads that never answer, so a test can count them and see that a read it
   * supersedes was aborted rather than left running.
   */
  class HeldChecks {
    readonly calls: { runId: string; signal: AbortSignal }[] = [];

    readonly read: ReadChecks = (runId, signal) => {
      this.calls.push({ runId, signal });
      return new Promise<CheckStates>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')), {
          once: true,
        });
      });
    };

    /** The reads whose signal has not been aborted. */
    get live(): number {
      return this.calls.filter((call) => !call.signal.aborted).length;
    }
  }

  it('reads once at the start, once per stage that passes and once at the end', async () => {
    const held = new HeldChecks();
    const { events, started } = following({ readChecks: held.read });
    expect(held.calls).toHaveLength(0);

    await started();
    expect(held.calls, 'at the start').toHaveLength(1);

    // A stage taking up the work changes no check, so nothing is read again.
    await act(async () => events.answer(eventsAnswer([running(1, 'draft')])));
    expect(held.calls, 'draft running').toHaveLength(1);

    // The server runs a stage's checks as it passes, so each pass is read.
    await act(async () => events.answer(eventsAnswer([passed(2, 'draft')])));
    expect(held.calls, 'draft passed').toHaveLength(2);

    await act(async () => events.answer(eventsAnswer([running(3, 'review')])));
    expect(held.calls, 'review running').toHaveLength(2);

    await act(async () => events.answer(eventsAnswer([passed(4, 'review')])));
    expect(held.calls, 'review passed').toHaveLength(3);

    await act(async () =>
      events.answer(eventsAnswer([finished(5, 'passed')], { done: true })),
    );
    expect(held.calls, 'the run ended').toHaveLength(4);

    // Four reads of one run, and no more however long the page is left open.
    expect(held.calls.map((call) => call.runId)).toEqual([
      RUN_ID,
      RUN_ID,
      RUN_ID,
      RUN_ID,
    ]);
  });

  it('holds one read at a time, aborting the one it supersedes', async () => {
    const held = new HeldChecks();
    const { events, started } = following({ readChecks: held.read });

    await started();
    expect(held.live, 'at the start').toBe(1);

    for (const page of [
      eventsAnswer([passed(1, 'draft')]),
      eventsAnswer([passed(2, 'review')]),
      eventsAnswer([finished(3, 'passed')], { done: true }),
    ]) {
      await act(async () => events.answer(page));
      expect(held.live, 'after a read was superseded').toBe(1);
    }

    expect(held.calls).toHaveLength(4);
    expect(
      held.calls.slice(0, -1).every((call) => call.signal.aborted),
      'every superseded read is aborted',
    ).toBe(true);
  });

  it('reads no run before one has started', async () => {
    const held = new HeldChecks();
    following({ readChecks: held.read });

    expect(held.calls).toHaveLength(0);
  });
});

describe('useRunController, a save while the run goes on', () => {
  // The controller as the page holds it, with the saved file it is given
  // changeable, as a save changes it under a run.
  function followingSaved(stages: readonly string[]) {
    const events = new HeldEvents();
    const ports: RunViewPorts = {
      start: vi.fn(() => Promise.resolve(RUN_ID)),
      readEvents: events.readEvents,
      listRuns: vi.fn(() => Promise.resolve([])),
      readChecks: vi.fn(() => Promise.resolve({})),
      scheduler: new EventWaits(),
      now: () => NOW,
    };
    const { result, rerender } = renderHook(
      ({ saved }: { saved: RunSource }) =>
        useRunController({
          saved,
          params: { kind: 'ready', declared: [] },
          ports,
        }),
      { initialProps: { saved: savedSourceOf(stages) } },
    );
    return {
      events,
      result,
      started: async () => {
        await act(async () => result.current.startRun());
      },
      saveAs: async (renamed: readonly string[]) => {
        await act(async () => rerender({ saved: savedSourceOf(renamed) }));
      },
    };
  }

  const names = (run: { stages: readonly { name: string }[] } | undefined) =>
    run?.stages.map((stage) => stage.name);

  it('follows the run against the file it was started from', async () => {
    const { events, result, started, saveAs } = followingSaved([
      'draft',
      'review',
    ]);
    await started();
    await act(async () =>
      events.answer(eventsAnswer([passed(1, 'draft'), running(2, 'review')])),
    );

    // The save renames draft to plan, which the run never had.
    await saveAs(['plan', 'review']);

    expect(names(result.current.run)).toEqual(['draft', 'review']);
    expect(result.current.run?.stages[0]?.status).toBe('passed');
    expect(result.current.progress?.stages).toEqual({ passed: 1, total: 2 });
    expect(result.current.progress?.running).toBe('review');
    expect(names(result.current.runSource.source.view)).toEqual([
      'draft',
      'review',
    ]);
  });

  it('draws the file as it is saved now until a run is asked for', async () => {
    const { result, saveAs } = followingSaved(['draft', 'review']);

    await saveAs(['plan', 'review']);

    expect(names(result.current.runSource.source.view)).toEqual([
      'plan',
      'review',
    ]);
    expect(result.current.runSource.ofThisRun).toBe(false);
  });
});

describe('useRunController on a server with no event stream', () => {
  function polling() {
    const states = new HeldRunStates();
    const ports: RunViewPorts = {
      start: vi.fn(() => Promise.resolve(RUN_ID)),
      readEvents: undefined,
      readRunState: states.readRunState,
      listRuns: vi.fn(() => Promise.resolve([])),
      readChecks: vi.fn(() => Promise.resolve({})),
      scheduler: new EventWaits(),
      now: () => NOW,
    };
    const { result } = renderHook(() =>
      useRunController({
        saved: savedSourceOf(STAGES),
        params: { kind: 'ready', declared: [] },
        ports,
      }),
    );
    return {
      states,
      result,
      started: async () => {
        await act(async () => result.current.startRun());
      },
      answer: async (state: Parameters<HeldRunStates['answer']>[0]) => {
        await act(async () => {
          states.answer(state);
        });
      },
    };
  }

  const DRAFTING = runStateOf({
    draft: { status: 'running' },
    review: { status: 'pending' },
  });

  const PASSED = runStateOf(
    { draft: { status: 'passed' }, review: { status: 'passed' } },
    { status: 'passed', exitCode: 0 },
  );

  it('follows the run it started by reading it', async () => {
    const { result, started, states } = polling();

    await started();

    expect(result.current.runGoing).toBe(true);
    expect(result.current.lifecycle.active).toBe(true);
    expect(states.calls).toEqual([RUN_ID]);
    // The run is read, so Run is held by the run in progress rather than by
    // the page having no way to see it end.
    expect(result.current.disabledReason).toBe('A run is in progress.');
  });

  it('shows each stage as the run reports it', async () => {
    const { result, started, answer } = polling();
    await started();

    await answer(DRAFTING);

    expect(result.current.run?.stages.map((stage) => stage.status)).toEqual([
      'running',
      'pending',
    ]);
    expect(result.current.progress?.outcome).toBeUndefined();
  });

  it('says the run ended and turns Run back on', async () => {
    const { result, started, answer } = polling();
    await started();

    await answer(PASSED);

    expect(result.current.ended).toBe(true);
    expect(result.current.progress?.outcome).toBe('passed');
    // The header swaps Stop run back for Run on this, and the run that ended
    // is no longer the reason a start is off.
    expect(result.current.runGoing).toBe(false);
    expect(result.current.lifecycle.active).toBe(false);
    expect(result.current.disabledReason).not.toBe('A run is in progress.');
  });

  it('says the run halted at the stage that blocked it', async () => {
    const { result, started, answer } = polling();
    await started();

    await answer(
      runStateOf(
        {
          draft: { status: 'passed' },
          review: { status: 'blocked', reason: 'RESULT_MISSING' },
        },
        { status: 'halted', exitCode: 1 },
      ),
    );

    expect(result.current.progress?.outcome).toBe('halted');
    expect(result.current.run?.stages[1]).toMatchObject({
      status: 'blocked',
      reason: 'RESULT_MISSING',
    });
  });

  it('offers Follow again once the reads give up', async () => {
    const { result, started, states } = polling();
    await started();

    while (states.waiting) {
      await act(async () => {
        states.drop();
      });
    }

    expect(result.current.follow.status.kind).toBe('failed');
    expect(result.current.canFollowAgain).toBe(true);
  });
});
