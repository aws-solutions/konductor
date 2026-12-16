// SPDX-License-Identifier: Apache-2.0
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/api';
import type { TrustHint } from '../api/types';
import {
  RunAlreadyActive,
  RunNeedsTrust,
  RunStartUnsure,
  type RunMemory,
} from '../execution/core/ports';
import type { RunParams } from './run-params';
import { useRunStart } from './use-run-start';
const RUN_ID = '20261024-0412-a7b3c';

/** The params of a run of a workflow that declares nothing but the goal. */
const GOAL_ONLY: RunParams = { goal: 'Add a greeting' };

function fakeMemory(kept?: string) {
  const state = { kept };
  const memory: RunMemory = {
    recall: () => state.kept,
    remember: (id) => {
      state.kept = id;
    },
    forget: () => {
      state.kept = undefined;
    },
  };
  return { memory, state };
}

const held = () => {
  let settle: (runId: string) => void = () => undefined;
  const promise = new Promise<string>((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
};

describe('useRunStart, a run a resume started', () => {
  const NEW_ID = '20261024-0501-k3m9q';

  it('follows it as a run it joined, and keeps it for a reload', () => {
    const { memory, state } = fakeMemory();
    const port = { start: vi.fn() };
    const { result } = renderHook(() => useRunStart({ port, memory }));

    let took: boolean | undefined;
    act(() => {
      took = result.current.adopt(NEW_ID);
    });

    expect(took).toBe(true);
    expect(result.current.start).toEqual({
      kind: 'going',
      runId: NEW_ID,
      joined: true,
    });
    expect(state.kept).toBe(NEW_ID);
  });

  it('takes none while a start is in flight', async () => {
    const { promise, settle } = held();
    const port = { start: vi.fn(() => promise) };
    const { result } = renderHook(() => useRunStart({ port }));

    act(() => result.current.begin(GOAL_ONLY));
    let took: boolean | undefined;
    act(() => {
      took = result.current.adopt(NEW_ID);
    });
    expect(took).toBe(false);
    expect(result.current.start).toEqual({ kind: 'starting' });
    await act(async () => settle(RUN_ID));
    expect(result.current.start).toMatchObject({ runId: RUN_ID });
  });
});

describe('useRunStart', () => {
  it('begins idle without a kept run', () => {
    const { result } = renderHook(() =>
      useRunStart({ port: { start: vi.fn() } }),
    );

    expect(result.current.start).toEqual({ kind: 'idle' });
  });

  it('follows the run that memory kept, as after a reload', () => {
    const { memory } = fakeMemory(RUN_ID);

    const { result } = renderHook(() =>
      useRunStart({ port: { start: vi.fn() }, memory }),
    );

    expect(result.current.start).toEqual({
      kind: 'going',
      runId: RUN_ID,
      joined: true,
    });
  });

  it('keeps the run it started, so a reload finds it', async () => {
    const { memory, state } = fakeMemory();
    const start = vi.fn(() => Promise.resolve(RUN_ID));
    const { result } = renderHook(() =>
      useRunStart({ port: { start }, memory }),
    );

    await act(async () => result.current.begin(GOAL_ONLY));

    expect(state.kept).toBe(RUN_ID);
    expect(result.current.start).toEqual({
      kind: 'going',
      runId: RUN_ID,
      joined: false,
    });
  });

  it('keeps the run that was already going, so a reload finds it too', async () => {
    const { memory, state } = fakeMemory();
    const start = vi.fn(() =>
      Promise.reject(new RunAlreadyActive('Busy.', RUN_ID)),
    );
    const { result } = renderHook(() =>
      useRunStart({ port: { start }, memory }),
    );

    await act(async () => result.current.begin(GOAL_ONLY));

    expect(state.kept).toBe(RUN_ID);
  });

  it('starts one run while a start is in flight', async () => {
    const call = held();
    const start = vi.fn(() => call.promise);
    const { result } = renderHook(() => useRunStart({ port: { start } }));

    await act(async () => result.current.begin({ goal: 'one' }));
    await act(async () => result.current.begin({ goal: 'two' }));

    expect(start).toHaveBeenCalledTimes(1);
    expect(result.current.start).toEqual({ kind: 'starting' });
  });

  it('forgets the run without changing what the view shows', async () => {
    const { memory, state } = fakeMemory(RUN_ID);
    const { result } = renderHook(() =>
      useRunStart({ port: { start: vi.fn() }, memory }),
    );

    await act(async () => result.current.forget());

    expect(state.kept).toBeUndefined();
    expect(result.current.start).toEqual({
      kind: 'going',
      runId: RUN_ID,
      joined: true,
    });
  });

  it('keeps the run it took up through every later render', async () => {
    const { memory, state } = fakeMemory(RUN_ID);
    const port = { start: vi.fn() };
    const { result, rerender } = renderHook(() =>
      useRunStart({ port, memory }),
    );
    await act(async () => result.current.forget());

    rerender();
    await act(async () => {});

    expect(state.kept).toBeUndefined();
    expect(result.current.start).toEqual({
      kind: 'going',
      runId: RUN_ID,
      joined: true,
    });
  });

  it('takes up no run when the memory of the source kept none', async () => {
    const { memory } = fakeMemory();
    const port = { start: vi.fn() };
    const { result, rerender } = renderHook(() =>
      useRunStart({ port, memory }),
    );

    rerender();
    await act(async () => {});

    expect(result.current.start).toEqual({ kind: 'idle' });
  });

  it('starts again from the new memory when the session is replaced', async () => {
    const first = fakeMemory(RUN_ID);
    const second = fakeMemory('20261024-0500-zzzzz');
    const start = vi.fn(() => Promise.resolve(RUN_ID));
    const { result, rerender } = renderHook(
      ({ memory }: { memory: RunMemory }) =>
        useRunStart({ port: { start }, memory }),
      { initialProps: { memory: first.memory } },
    );

    rerender({ memory: second.memory });
    await act(async () => {});

    expect(result.current.start).toEqual({
      kind: 'going',
      runId: '20261024-0500-zzzzz',
      joined: true,
    });
    expect(first.state.kept).toBeUndefined();
  });

  it('drops the run of the workflow that was left when the start call changes', async () => {
    const { memory, state } = fakeMemory(RUN_ID);
    const { result, rerender } = renderHook(
      ({ start }: { start: () => Promise<string> }) =>
        useRunStart({ port: { start }, memory }),
      { initialProps: { start: vi.fn(() => Promise.resolve(RUN_ID)) } },
    );

    rerender({ start: vi.fn(() => Promise.resolve('20261024-0500-zzzzz')) });
    await act(async () => {});

    expect(state.kept).toBeUndefined();
    expect(result.current.start).toEqual({ kind: 'idle' });
  });

  it('shows no run of the workflow that was left while a start is in flight', async () => {
    const { memory } = fakeMemory();
    const first = vi.fn(() => new Promise<string>(() => undefined));
    const { result, rerender } = renderHook(
      ({ start }: { start: typeof first }) =>
        useRunStart({ port: { start }, memory }),
      { initialProps: { start: first } },
    );
    await act(async () => result.current.begin(GOAL_ONLY));
    expect(result.current.start).toEqual({ kind: 'starting' });

    rerender({ start: vi.fn(() => new Promise<string>(() => undefined)) });
    await act(async () => {});

    expect(result.current.start).toEqual({ kind: 'idle' });
  });

  it('aborts the start in flight when the session is replaced', async () => {
    const seen: AbortSignal[] = [];
    const first = vi.fn((_params: RunParams, signal: AbortSignal) => {
      seen.push(signal);
      return new Promise<string>(() => undefined);
    });
    const { result, rerender } = renderHook(
      ({ start }: { start: typeof first }) => useRunStart({ port: { start } }),
      { initialProps: { start: first } },
    );
    await act(async () => result.current.begin(GOAL_ONLY));

    rerender({ start: vi.fn(() => new Promise<string>(() => undefined)) });
    await act(async () => {});

    expect(seen[0]?.aborted).toBe(true);
    expect(result.current.start).toEqual({ kind: 'idle' });
  });

  it('keeps a run that has ended out of the next workflow', async () => {
    const { memory, state } = fakeMemory();
    const start = vi.fn(() => Promise.resolve(RUN_ID));
    const { result, rerender } = renderHook(
      ({ port }: { port: { start: typeof start } }) =>
        useRunStart({ port, memory }),
      { initialProps: { port: { start } } },
    );
    await act(async () => result.current.begin(GOAL_ONLY));
    result.current.forget();

    rerender({ port: { start: vi.fn(() => Promise.resolve('x')) } });
    await act(async () => {});

    expect(state.kept).toBeUndefined();
    expect(result.current.start).toEqual({ kind: 'idle' });
  });

  it('sets no state after it is unmounted', async () => {
    const call = held();
    const start = vi.fn(() => call.promise);
    const warn = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { result, unmount } = renderHook(() =>
      useRunStart({ port: { start } }),
    );
    await act(async () => result.current.begin(GOAL_ONLY));

    unmount();
    await act(async () => {
      call.settle(RUN_ID);
    });

    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('says what to do about a server that may have stopped', async () => {
    const start = vi.fn(() =>
      Promise.reject(new ApiError('The server did not answer.', 503)),
    );
    const { result } = renderHook(() => useRunStart({ port: { start } }));

    await act(async () => result.current.begin(GOAL_ONLY));

    expect(result.current.start).toEqual({
      kind: 'failed',
      message:
        'The server did not answer. If it stopped, start `flow view` again and open the address it prints.',
    });
  });

  describe('a start refused because the recipe is not trusted', () => {
    const FIX =
      'Run `konductor flow trust hello` in a terminal, then try again.';
    const refuse = () =>
      vi.fn(() =>
        Promise.reject(
          new RunNeedsTrust(
            'This recipe is not trusted yet, and flow view cannot ask in its terminal.',
            FIX,
          ),
        ),
      );

    it('keeps the fix and the goal that was sent, as the first refusal', async () => {
      const start = refuse();
      const { result } = renderHook(() => useRunStart({ port: { start } }));

      await act(async () => result.current.begin(GOAL_ONLY));

      expect(result.current.start).toEqual({
        kind: 'trust',
        message:
          'This recipe is not trusted yet, and flow view cannot ask in its terminal.',
        fix: FIX,
        goal: 'Add a greeting',
        params: GOAL_ONLY,
        refusal: 1,
      });
    });

    it('keeps the reason of the server, and none from a server that sends none', async () => {
      // Each call builds its own rejection, so none waits unhandled.
      const answers = [
        () => new RunNeedsTrust('Paused.', FIX, false, 'cooldown'),
        () => new RunNeedsTrust('Not trusted.', FIX),
      ];
      const start = vi.fn(() => {
        const answer = answers.shift();
        return Promise.reject(answer ? answer() : new Error('no answer'));
      });
      const { result } = renderHook(() => useRunStart({ port: { start } }));

      await act(async () => result.current.begin(GOAL_ONLY));
      expect(result.current.start).toMatchObject({
        kind: 'trust',
        reason: 'cooldown',
      });

      await act(async () => result.current.begin(GOAL_ONLY));
      expect(result.current.start).not.toHaveProperty('reason');
    });

    it('gives the next refusal its own number, so its dialog opens afresh', async () => {
      const start = refuse();
      const { result } = renderHook(() => useRunStart({ port: { start } }));
      await act(async () => result.current.begin(GOAL_ONLY));
      await act(async () => result.current.closeTrust(1));

      await act(async () => result.current.begin(GOAL_ONLY));

      expect(result.current.start).toMatchObject({
        kind: 'trust',
        refusal: 2,
      });
      expect(result.current.start).not.toHaveProperty('closed');
    });

    it('counts from one again after a start that failed for another reason', async () => {
      const call = { fail: refuse() };
      const start = vi.fn(() => call.fail());
      const { result } = renderHook(() => useRunStart({ port: { start } }));
      await act(async () => result.current.begin(GOAL_ONLY));
      call.fail = vi.fn(() => Promise.reject(new Error('The server said no.')));
      await act(async () => result.current.begin(GOAL_ONLY));
      call.fail = refuse();

      await act(async () => result.current.begin(GOAL_ONLY));

      expect(result.current.start).toMatchObject({ kind: 'trust', refusal: 1 });
    });

    it('marks the refusal closed when its dialog is closed', async () => {
      const start = refuse();
      const { result } = renderHook(() => useRunStart({ port: { start } }));
      await act(async () => result.current.begin(GOAL_ONLY));

      await act(async () => result.current.closeTrust(1));

      expect(result.current.start).toMatchObject({ refusal: 1, closed: true });
    });

    it('ignores a close that names another refusal', async () => {
      const start = refuse();
      const { result } = renderHook(() => useRunStart({ port: { start } }));
      await act(async () => result.current.begin(GOAL_ONLY));

      await act(async () => result.current.closeTrust(7));

      expect(result.current.start).not.toMatchObject({ closed: true });
    });
  });

  // The hint says the recipe is not trusted and `flow view` can ask: the call
  // is held while it asks, and the state says so from the first moment.
  describe('a start the terminal is expected to ask about', () => {
    const HASH = 'a'.repeat(64);
    const ASKS: TrustHint = { trusted: false, canAsk: true, hash: HASH };
    const FIX =
      'Run `konductor flow trust hello` in a terminal, then try again.';
    const deferred = () => {
      let fail: (error: unknown) => void = () => undefined;
      let settle: (runId: string) => void = () => undefined;
      const promise = new Promise<string>((resolve, reject) => {
        settle = resolve;
        fail = reject;
      });
      return { promise, settle, fail };
    };

    it('shows the question at once and still sends the start', async () => {
      const call = deferred();
      const start = vi.fn(() => call.promise);
      const { result } = renderHook(() => useRunStart({ port: { start } }));

      await act(async () => result.current.begin(GOAL_ONLY, ASKS));

      expect(start).toHaveBeenCalledTimes(1);
      expect(result.current.start).toEqual({
        kind: 'starting',
        asking: { refusal: 1 },
      });
    });

    it('ends with the run when the start answers 202', async () => {
      const call = deferred();
      const start = vi.fn(() => call.promise);
      const { result } = renderHook(() => useRunStart({ port: { start } }));
      await act(async () => result.current.begin(GOAL_ONLY, ASKS));

      await act(async () => call.settle(RUN_ID));

      expect(result.current.start).toEqual({
        kind: 'going',
        runId: RUN_ID,
        joined: false,
      });
    });

    it.each([
      ['a trusted recipe', { ...ASKS, trusted: true }],
      ['a recipe that cannot be asked about', { ...ASKS, canAsk: false }],
      ['no hint', undefined],
    ])('shows no question for %s', async (_, hint) => {
      const call = deferred();
      const start = vi.fn(() => call.promise);
      const { result } = renderHook(() => useRunStart({ port: { start } }));

      await act(async () => result.current.begin(GOAL_ONLY, hint));

      expect(start).toHaveBeenCalledTimes(1);
      expect(result.current.start).toEqual({ kind: 'starting' });
    });

    it('turns into the refusal, with its own text, when the terminal question ended unanswered', async () => {
      const call = deferred();
      const start = vi.fn(() => call.promise);
      const { result } = renderHook(() => useRunStart({ port: { start } }));
      await act(async () => result.current.begin(GOAL_ONLY, ASKS));

      await act(async () => call.fail(new RunNeedsTrust('Not trusted.', FIX)));

      expect(result.current.start).toEqual({
        kind: 'trust',
        message: 'Not trusted.',
        fix: FIX,
        goal: 'Add a greeting',
        params: GOAL_ONLY,
        refusal: 1,
        afterQuestion: true,
      });
    });

    it('turns a no into the refusal, marked declined, with the command of the server', async () => {
      const call = deferred();
      const start = vi.fn(() => call.promise);
      const { result } = renderHook(() => useRunStart({ port: { start } }));
      await act(async () => result.current.begin(GOAL_ONLY, ASKS));

      await act(async () =>
        call.fail(new RunNeedsTrust('You did not answer yes.', FIX, true)),
      );

      expect(result.current.start).toEqual({
        kind: 'trust',
        message: 'You did not answer yes.',
        fix: FIX,
        goal: 'Add a greeting',
        params: GOAL_ONLY,
        refusal: 1,
        afterQuestion: true,
        declined: true,
      });
    });

    it('opens the refusal afresh when the person closed the question meanwhile', async () => {
      const call = deferred();
      const start = vi.fn(() => call.promise);
      const { result } = renderHook(() => useRunStart({ port: { start } }));
      await act(async () => result.current.begin(GOAL_ONLY, ASKS));

      await act(async () => result.current.closeTrust(1));
      expect(result.current.start).toEqual({
        kind: 'starting',
        asking: { refusal: 1, closed: true },
      });
      await act(async () => call.fail(new RunNeedsTrust('Not trusted.', FIX)));

      expect(result.current.start).toMatchObject({
        kind: 'trust',
        refusal: 1,
      });
      expect(result.current.start).not.toHaveProperty('closed');
    });

    it('ignores a close that names another number', async () => {
      const call = deferred();
      const start = vi.fn(() => call.promise);
      const { result } = renderHook(() => useRunStart({ port: { start } }));
      await act(async () => result.current.begin(GOAL_ONLY, ASKS));

      await act(async () => result.current.closeTrust(5));

      expect(result.current.start).toEqual({
        kind: 'starting',
        asking: { refusal: 1 },
      });
    });

    it('counts on from a refusal that is on show', async () => {
      const refused = vi.fn(() =>
        Promise.reject(new RunNeedsTrust('Not trusted.', FIX)),
      );
      const { result } = renderHook(() =>
        useRunStart({ port: { start: refused } }),
      );
      await act(async () => result.current.begin(GOAL_ONLY));
      expect(result.current.start).toMatchObject({ refusal: 1 });

      // A hint that has not been spent, as a document read again carries.
      await act(async () => result.current.begin(GOAL_ONLY, { ...ASKS }));

      expect(result.current.start).toMatchObject({ kind: 'trust', refusal: 2 });
    });

    it.each([
      [
        'an invalid workflow',
        new ApiError('Invalid.', 422, 'invalid_workflow'),
      ],
      [
        'a harness that is missing',
        new ApiError('No.', 503, 'harness_unavailable'),
      ],
      ['bad params', new ApiError('Bad.', 422, 'bad_params')],
      ['a stale root', new ApiError('Stale.', 409, 'stale_root')],
      ['no answer at all', new ApiError('Silent.', 0)],
    ])('closes the question and shows the answer for %s', async (_, error) => {
      const call = deferred();
      const start = vi.fn(() => call.promise);
      const { result } = renderHook(() => useRunStart({ port: { start } }));
      await act(async () => result.current.begin(GOAL_ONLY, ASKS));

      await act(async () => call.fail(error));

      expect(result.current.start).not.toHaveProperty('asking');
      expect(result.current.start).toMatchObject({
        kind: 'failed',
        message: expect.stringContaining(error.message) as string,
      });
    });

    it('follows the run the server already had, with no question left', async () => {
      const call = deferred();
      const start = vi.fn(() => call.promise);
      const { result } = renderHook(() => useRunStart({ port: { start } }));
      await act(async () => result.current.begin(GOAL_ONLY, ASKS));

      await act(async () =>
        call.fail(new RunAlreadyActive('A run is going.', RUN_ID)),
      );

      expect(result.current.start).toEqual({
        kind: 'going',
        runId: RUN_ID,
        joined: true,
      });
    });

    it('says the outcome is not known when no answer came', async () => {
      const call = deferred();
      const start = vi.fn(() => call.promise);
      const { result } = renderHook(() => useRunStart({ port: { start } }));
      await act(async () => result.current.begin(GOAL_ONLY, ASKS));

      await act(async () =>
        call.fail(new RunStartUnsure('The answer could not be read.')),
      );

      expect(result.current.start).toEqual({
        kind: 'unsure',
        message: 'The answer could not be read.',
      });
    });

    describe('after the server answered a start with the hint', () => {
      it.each([
        ['trust_required', new RunNeedsTrust('Not trusted.', FIX)],
        [
          'trust_declined',
          new ApiError('Not trusted in the terminal.', 409, 'trust_declined'),
        ],
        [
          'trust_pending',
          new ApiError('A question is open.', 409, 'trust_pending'),
        ],
      ])(
        'expects no question again for the same file after %s',
        async (_, error) => {
          const second = deferred();
          const start = vi
            .fn<() => Promise<string>>()
            .mockImplementationOnce(() => Promise.reject(error))
            .mockReturnValueOnce(second.promise);
          const { result } = renderHook(() => useRunStart({ port: { start } }));
          await act(async () => result.current.begin(GOAL_ONLY, ASKS));

          // The second start is held, so this is the state it shows meanwhile.
          await act(async () => result.current.begin(GOAL_ONLY, ASKS));

          expect(result.current.start).toEqual({ kind: 'starting' });
          expect(start).toHaveBeenCalledTimes(2);
          await act(async () => second.settle(RUN_ID));
        },
      );

      it("shows today's sentence for trust_declined, with no dialog", async () => {
        const start = vi.fn(() =>
          Promise.reject(
            new ApiError('Not trusted in the terminal.', 409, 'trust_declined'),
          ),
        );
        const { result } = renderHook(() => useRunStart({ port: { start } }));

        await act(async () => result.current.begin(GOAL_ONLY, ASKS));

        expect(result.current.start).toEqual({
          kind: 'failed',
          message: 'Not trusted in the terminal.',
        });
      });

      it('expects no question again once a run started for it', async () => {
        const second = deferred();
        const start = vi
          .fn<() => Promise<string>>()
          .mockResolvedValueOnce(RUN_ID)
          .mockReturnValueOnce(second.promise);
        const { result } = renderHook(() => useRunStart({ port: { start } }));
        await act(async () => result.current.begin(GOAL_ONLY, ASKS));

        await act(async () => result.current.begin(GOAL_ONLY, ASKS));

        expect(result.current.start).toEqual({ kind: 'starting' });
        await act(async () => second.settle(RUN_ID));
        expect(result.current.start).toEqual({
          kind: 'going',
          runId: RUN_ID,
          joined: false,
        });
      });

      it('expects a question again for a document that was read again', async () => {
        const call = deferred();
        const start = vi
          .fn<() => Promise<string>>()
          .mockRejectedValueOnce(new RunNeedsTrust('Not trusted.', FIX))
          .mockReturnValueOnce(call.promise);
        const { result } = renderHook(() => useRunStart({ port: { start } }));
        await act(async () => result.current.begin(GOAL_ONLY, ASKS));

        await act(async () =>
          result.current.begin(GOAL_ONLY, { ...ASKS, hash: 'c'.repeat(64) }),
        );

        expect(result.current.start).toMatchObject({
          kind: 'starting',
          asking: { refusal: 2 },
        });
      });

      it('expects no question for a hint that an older press spent, after a fresh one went by', async () => {
        const refused = () => Promise.reject(new RunNeedsTrust('No.', FIX));
        const call = deferred();
        const start = vi
          .fn<() => Promise<string>>()
          .mockImplementationOnce(refused)
          .mockImplementationOnce(refused)
          .mockReturnValueOnce(call.promise);
        const { result } = renderHook(() => useRunStart({ port: { start } }));
        const h0 = ASKS;
        const f1 = { ...ASKS };
        await act(async () => result.current.begin(GOAL_ONLY, h0));
        await act(async () =>
          result.current.rerun(GOAL_ONLY, () => Promise.resolve(f1)),
        );
        expect(result.current.start).toMatchObject({ kind: 'trust' });

        // The first hint was spent by the first press. The fresh one in
        // between must not make it look new.
        await act(async () => result.current.begin(GOAL_ONLY, h0));

        expect(result.current.start).toEqual({ kind: 'starting' });
        await act(async () => call.settle(RUN_ID));
      });
    });

    describe('a run again that reads the trust of the recipe afresh', () => {
      const refused = () => Promise.reject(new RunNeedsTrust('No.', FIX));

      it('asks about the question when the fresh hint says it can be asked', async () => {
        const call = deferred();
        const start = vi
          .fn<() => Promise<string>>()
          .mockImplementationOnce(refused)
          .mockReturnValueOnce(call.promise);
        const { result } = renderHook(() => useRunStart({ port: { start } }));
        await act(async () => result.current.begin(GOAL_ONLY));

        await act(async () =>
          result.current.rerun(GOAL_ONLY, () => Promise.resolve({ ...ASKS })),
        );

        expect(start).toHaveBeenCalledTimes(2);
        expect(result.current.start).toEqual({
          kind: 'starting',
          asking: { refusal: 2 },
        });
        await act(async () => call.settle(RUN_ID));
      });

      it('shows no question when the fresh hint says none can be asked', async () => {
        const call = deferred();
        const start = vi
          .fn<() => Promise<string>>()
          .mockImplementationOnce(refused)
          .mockReturnValueOnce(call.promise);
        const { result } = renderHook(() => useRunStart({ port: { start } }));
        await act(async () => result.current.begin(GOAL_ONLY));

        await act(async () =>
          result.current.rerun(GOAL_ONLY, () =>
            Promise.resolve({ ...ASKS, canAsk: false }),
          ),
        );

        expect(start).toHaveBeenCalledTimes(2);
        expect(result.current.start).toEqual({ kind: 'starting' });
        await act(async () => call.settle(RUN_ID));
      });

      it('shows no question and still sends the start when the read fails', async () => {
        const call = deferred();
        const start = vi
          .fn<() => Promise<string>>()
          .mockImplementationOnce(refused)
          .mockReturnValueOnce(call.promise);
        const { result } = renderHook(() => useRunStart({ port: { start } }));
        await act(async () => result.current.begin(GOAL_ONLY));

        await act(async () =>
          result.current.rerun(GOAL_ONLY, () => Promise.reject(new Error('x'))),
        );

        expect(start).toHaveBeenCalledTimes(2);
        expect(result.current.start).toEqual({ kind: 'starting' });
        await act(async () => call.settle(RUN_ID));
      });

      it('sends the start at once when there is nothing to read', async () => {
        const call = deferred();
        const start = vi
          .fn<() => Promise<string>>()
          .mockImplementationOnce(refused)
          .mockReturnValueOnce(call.promise);
        const { result } = renderHook(() => useRunStart({ port: { start } }));
        await act(async () => result.current.begin(GOAL_ONLY));

        act(() => result.current.rerun(GOAL_ONLY, undefined));

        expect(start).toHaveBeenCalledTimes(2);
        await act(async () => call.settle(RUN_ID));
      });

      it('sends one start for two presses while the read is held', async () => {
        const read = vi.fn(
          () => new Promise<TrustHint | undefined>(() => undefined),
        );
        const start = vi
          .fn<() => Promise<string>>()
          .mockImplementationOnce(refused);
        const { result } = renderHook(() => useRunStart({ port: { start } }));
        await act(async () => result.current.begin(GOAL_ONLY));

        act(() => result.current.rerun(GOAL_ONLY, read));
        act(() => result.current.rerun(GOAL_ONLY, read));

        expect(read).toHaveBeenCalledTimes(1);
        expect(start).toHaveBeenCalledTimes(1);
        expect(result.current.start).toEqual({ kind: 'starting' });
      });

      it('sends nothing when the source changed during the read', async () => {
        let answer: (hint: TrustHint) => void = () => undefined;
        const read = () =>
          new Promise<TrustHint | undefined>((resolve) => {
            answer = resolve;
          });
        const first = vi
          .fn<() => Promise<string>>()
          .mockImplementationOnce(refused);
        const second = vi.fn<() => Promise<string>>();
        const { result, rerender } = renderHook(
          ({ start }) => useRunStart({ port: { start } }),
          { initialProps: { start: first as () => Promise<string> } },
        );
        await act(async () => result.current.begin(GOAL_ONLY));
        act(() => result.current.rerun(GOAL_ONLY, read));

        rerender({ start: second });
        await act(async () => answer({ ...ASKS }));

        expect(first).toHaveBeenCalledTimes(1);
        expect(second).not.toHaveBeenCalled();
        expect(result.current.start).toEqual({ kind: 'idle' });
      });
    });
  });
});
