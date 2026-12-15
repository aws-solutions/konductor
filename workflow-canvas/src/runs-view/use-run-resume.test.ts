// SPDX-License-Identifier: Apache-2.0
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/api';
import type { Resumed, ResumeRun } from './run-resume';
import { useRunResume } from './use-run-resume';

const OLD_ID = '20261024-0412-a7b3c';
const OTHER_ID = '20261024-0300-p4ss3';
const NEW_ID = '20261024-0501-k3m9q';

function held() {
  let settle: (resumed: Resumed) => void = () => undefined;
  let refuse: (error: unknown) => void = () => undefined;
  const resume = vi.fn<ResumeRun>(
    (_runId, signal) =>
      new Promise((resolve, reject) => {
        settle = resolve;
        refuse = reject;
        signal.addEventListener('abort', () => reject(new Error('aborted')));
      }),
  );
  return {
    resume,
    settle: (r: Resumed) => settle(r),
    refuse: (e: unknown) => refuse(e),
  };
}

describe('useRunResume', () => {
  it('asks once while an ask is in flight, then hands on the new run', async () => {
    const { resume, settle } = held();
    const onResumed = vi.fn();
    const { result } = renderHook(() =>
      useRunResume({ resume, runId: OLD_ID, onResumed }),
    );

    act(() => result.current.ask());
    act(() => result.current.ask());
    expect(resume).toHaveBeenCalledTimes(1);
    expect(result.current.state).toEqual({ kind: 'asking' });

    await act(async () => settle({ runId: NEW_ID, resumedFrom: OLD_ID }));
    expect(onResumed).toHaveBeenCalledWith(
      { runId: NEW_ID, resumedFrom: OLD_ID },
      true,
    );
    expect(result.current.state).toEqual({ kind: 'idle' });
  });

  it('holds a refusal for its own run only', async () => {
    const { resume, refuse } = held();
    const { result, rerender } = renderHook(
      ({ runId }) => useRunResume({ resume, runId, onResumed: vi.fn() }),
      { initialProps: { runId: OLD_ID } },
    );

    act(() => result.current.ask());
    await act(async () =>
      refuse(
        new ApiError(
          'x',
          409,
          'cannot_resume',
          undefined,
          [],
          undefined,
          undefined,
          'workflow_changed',
        ),
      ),
    );
    expect(result.current.state.kind).toBe('refused');

    rerender({ runId: OTHER_ID });
    expect(result.current.state).toEqual({ kind: 'idle' });
  });

  it('still hands on a run the server started after the run changed', async () => {
    // This answer comes after the run changed, as a reply already on its
    // way would.
    let settle: (resumed: Resumed) => void = () => undefined;
    const resume = vi.fn<ResumeRun>(
      () =>
        new Promise((resolve) => {
          settle = resolve;
        }),
    );
    const onResumed = vi.fn();
    const { result, rerender } = renderHook(
      ({ runId }) => useRunResume({ resume, runId, onResumed }),
      { initialProps: { runId: OLD_ID } },
    );

    act(() => result.current.ask());
    rerender({ runId: OTHER_ID });
    await act(async () => settle({ runId: NEW_ID, resumedFrom: OLD_ID }));
    expect(onResumed).toHaveBeenCalledWith(
      { runId: NEW_ID, resumedFrom: OLD_ID },
      false,
    );
    expect(resume.mock.calls[0]?.[1].aborted).toBe(false);
    expect(result.current.state).toEqual({ kind: 'idle' });
  });

  it('asks nothing on a server that does not serve the call', () => {
    const { result } = renderHook(() =>
      useRunResume({ resume: undefined, runId: OLD_ID, onResumed: vi.fn() }),
    );
    act(() => result.current.ask());
    expect(result.current.state).toEqual({ kind: 'idle' });
  });

  it('hands a refusal that comes after the run changed to onRefusedLate', async () => {
    const { resume, refuse } = held();
    const onRefusedLate = vi.fn();
    const { result, rerender } = renderHook(
      ({ runId }) =>
        useRunResume({ resume, runId, onResumed: vi.fn(), onRefusedLate }),
      { initialProps: { runId: OLD_ID } },
    );

    act(() => result.current.ask());
    rerender({ runId: OTHER_ID });
    await act(async () => refuse(new ApiError('No answer.', 0)));
    expect(onRefusedLate).toHaveBeenCalledWith(
      expect.objectContaining({
        sentence: expect.stringContaining('may have started'),
      }),
      OLD_ID,
    );
    expect(result.current.state).toEqual({ kind: 'idle' });
  });

  it('keeps a refusal of the open run off onRefusedLate', async () => {
    const { resume, refuse } = held();
    const onRefusedLate = vi.fn();
    const { result } = renderHook(() =>
      useRunResume({
        resume,
        runId: OLD_ID,
        onResumed: vi.fn(),
        onRefusedLate,
      }),
    );

    act(() => result.current.ask());
    await act(async () => refuse(new ApiError('No answer.', 0)));
    expect(onRefusedLate).not.toHaveBeenCalled();
    expect(result.current.state.kind).toBe('refused');
  });
});
