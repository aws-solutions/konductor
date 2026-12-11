// SPDX-License-Identifier: Apache-2.0
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/api';
import type { StopAnswer, StopRun } from './run-stop';
import { useRunStop } from './use-run-stop';

const RUN = '20261024-0412-a7b3c';
const OTHER = '20261024-0430-k2m9q';

const settle = () => act(async () => {});

const stopWith = (answer: StopAnswer): StopRun =>
  vi.fn(() => Promise.resolve(answer));

// A stop whose answer the test gives, with the signal it was asked with.
function heldStop() {
  let answer: (value: StopAnswer) => void = () => undefined;
  let signal: AbortSignal | undefined;
  const stop: StopRun = vi.fn((_runId: string, given: AbortSignal) => {
    signal = given;
    return new Promise<StopAnswer>((resolve) => {
      answer = resolve;
    });
  });
  return {
    stop,
    answer: (value: StopAnswer) => answer(value),
    aborted: () => signal?.aborted === true,
  };
}

describe('useRunStop', () => {
  it('is asking until the server saves the ask, then requested', async () => {
    const held = heldStop();
    const { result } = renderHook(useRunStop, {
      initialProps: { stop: held.stop, runId: RUN },
    });

    act(() => result.current.ask());
    expect(result.current.state.kind).toBe('asking');
    expect(held.stop).toHaveBeenCalledWith(RUN, expect.any(AbortSignal));

    held.answer('requested');
    await settle();
    expect(result.current.state.kind).toBe('requested');
  });

  it('says the run was not running when the server answers so', async () => {
    const { result } = renderHook(useRunStop, {
      initialProps: { stop: stopWith('not_running'), runId: RUN },
    });

    act(() => result.current.ask());
    await settle();

    expect(result.current.state.kind).toBe('not_running');
  });

  it('keeps the sentence of a refusal, and asks again when pressed', async () => {
    const stop: StopRun = vi
      .fn<StopRun>()
      .mockRejectedValueOnce(
        new ApiError('There is no run with this id.', 404, 'not_found'),
      )
      .mockResolvedValueOnce('requested');
    const { result } = renderHook(useRunStop, {
      initialProps: { stop, runId: RUN },
    });

    act(() => result.current.ask());
    await settle();
    expect(result.current.state).toEqual({
      kind: 'failed',
      message: 'There is no run with this id.',
    });

    act(() => result.current.ask());
    await settle();
    expect(result.current.state.kind).toBe('requested');
  });

  it('asks once while an ask is in flight, and again once it is saved', async () => {
    const held = heldStop();
    const { result } = renderHook(useRunStop, {
      initialProps: { stop: held.stop, runId: RUN },
    });

    act(() => {
      result.current.ask();
      result.current.ask();
    });
    expect(held.stop).toHaveBeenCalledTimes(1);
    held.answer('requested');
    await settle();
    act(() => result.current.ask());

    expect(held.stop).toHaveBeenCalledTimes(2);
  });

  it('asks for a read of the run when the server says it is not running', async () => {
    const onNotRunning = vi.fn();
    const { result } = renderHook(useRunStop, {
      initialProps: { stop: stopWith('not_running'), runId: RUN, onNotRunning },
    });

    act(() => result.current.ask());
    await settle();

    expect(onNotRunning).toHaveBeenCalledTimes(1);
  });

  it('asks for no read when the not running answer is of a run left behind', async () => {
    const onNotRunning = vi.fn();
    const held = heldStop();
    const { result, rerender } = renderHook(useRunStop, {
      initialProps: { stop: held.stop, runId: RUN, onNotRunning },
    });
    act(() => result.current.ask());

    rerender({ stop: held.stop, runId: OTHER, onNotRunning });
    held.answer('not_running');
    await settle();

    expect(onNotRunning).not.toHaveBeenCalled();
  });

  it('asks for no read when the server saved the ask', async () => {
    const onNotRunning = vi.fn();
    const { result } = renderHook(useRunStop, {
      initialProps: { stop: stopWith('requested'), runId: RUN, onNotRunning },
    });

    act(() => result.current.ask());
    await settle();

    expect(onNotRunning).not.toHaveBeenCalled();
  });

  it('asks nothing without a stop or a run', () => {
    const stop = stopWith('requested');
    for (const props of [
      { stop: undefined, runId: RUN },
      { stop, runId: undefined },
    ]) {
      const { result } = renderHook(useRunStop, { initialProps: props });
      act(() => result.current.ask());
      expect(result.current.state.kind).toBe('idle');
    }
    expect(stop).not.toHaveBeenCalled();
  });

  it('keeps the ask of the next run when the answer for the last one lands late', async () => {
    const answers: ((value: StopAnswer) => void)[] = [];
    const stop: StopRun = vi.fn(
      () => new Promise<StopAnswer>((resolve) => answers.push(resolve)),
    );
    const { result, rerender } = renderHook(useRunStop, {
      initialProps: { stop, runId: RUN },
    });
    act(() => result.current.ask());
    rerender({ stop, runId: OTHER });
    act(() => result.current.ask());

    answers[0]?.('requested');
    await settle();

    expect(result.current.state.kind).toBe('asking');
  });

  it('drops the ask of a run the page no longer follows', async () => {
    const held = heldStop();
    const { result, rerender } = renderHook(useRunStop, {
      initialProps: { stop: held.stop, runId: RUN as string | undefined },
    });
    act(() => result.current.ask());

    rerender({ stop: held.stop, runId: OTHER });
    expect(held.aborted()).toBe(true);
    held.answer('requested');
    await settle();

    expect(result.current.state.kind).toBe('idle');
    rerender({ stop: held.stop, runId: RUN });
    expect(result.current.state.kind).toBe('idle');
  });
});
