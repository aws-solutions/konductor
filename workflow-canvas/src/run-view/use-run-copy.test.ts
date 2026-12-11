// SPDX-License-Identifier: Apache-2.0
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ValidatePort } from '../designer-view/yaml-draft';
import { checkAnswerOf, HELLO_VIEW } from '../test-support/fixtures';
import type { ReadRunWorkflow, RunWorkflowAnswer } from './run-copy';
import { useRunCopy } from './use-run-copy';

const RUN = '20261024-0412-a7b3c';
const OTHER = '20261024-0430-k2m9q';

const settle = () => act(async () => {});

const CHECKED = checkAnswerOf(HELLO_VIEW);
const validate: ValidatePort = () => Promise.resolve(CHECKED);

const readOf = (changed = false): ReadRunWorkflow =>
  vi.fn((runId: string) => Promise.resolve({ text: `of ${runId}`, changed }));

describe('useRunCopy', () => {
  it('is reading until the copy is read, then holds it, read once', async () => {
    const read = readOf(true);
    const { result, rerender } = renderHook(useRunCopy, {
      initialProps: { read, validate, runId: RUN },
    });

    expect(result.current.kind).toBe('reading');
    await settle();
    rerender({ read, validate, runId: RUN });

    expect(result.current).toMatchObject({
      kind: 'read',
      copy: { source: { text: `of ${RUN}` }, changed: true },
    });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('reads nothing without a run, a read or a check', async () => {
    const read = readOf();
    for (const props of [
      { read, validate, runId: undefined },
      { read: undefined, validate, runId: RUN },
      { read, validate: undefined, runId: RUN },
    ]) {
      const { result } = renderHook(useRunCopy, { initialProps: props });
      await settle();
      expect(result.current.kind).toBe('none');
    }
    expect(read).not.toHaveBeenCalled();
  });

  it('has none when the read fails', async () => {
    const read: ReadRunWorkflow = () =>
      Promise.reject(new Error('This run did not keep a copy.'));
    const { result } = renderHook(useRunCopy, {
      initialProps: { read, validate, runId: RUN },
    });
    await settle();

    expect(result.current.kind).toBe('none');
  });

  it('has none when the check fails or rejects the copy', async () => {
    for (const failing of [
      () => Promise.reject(new Error('No answer.')),
      () => Promise.resolve(checkAnswerOf(null)),
    ] as ValidatePort[]) {
      const { result } = renderHook(useRunCopy, {
        initialProps: { read: readOf(), validate: failing, runId: RUN },
      });
      await settle();
      expect(result.current.kind).toBe('none');
    }
  });

  it('aborts the read in flight for the next run, and shows none of it', async () => {
    const signals: AbortSignal[] = [];
    const read: ReadRunWorkflow = vi.fn((runId, signal) => {
      signals.push(signal);
      return runId === RUN
        ? new Promise<never>(() => undefined)
        : Promise.resolve({ text: `of ${runId}`, changed: false });
    });
    const { result, rerender } = renderHook(useRunCopy, {
      initialProps: { read, validate, runId: RUN },
    });

    rerender({ read, validate, runId: OTHER });
    await settle();

    expect(signals[0]?.aborted).toBe(true);
    expect(result.current).toMatchObject({
      kind: 'read',
      copy: { source: { text: `of ${OTHER}` } },
    });
  });

  it('reads a run opened again no second time', async () => {
    const read = readOf();
    const { result, rerender } = renderHook(useRunCopy, {
      initialProps: { read, validate, runId: RUN as string | undefined },
    });
    await settle();

    rerender({ read, validate, runId: undefined });
    rerender({ read, validate, runId: RUN });
    await settle();

    expect(read).toHaveBeenCalledTimes(1);
    expect(result.current.kind).toBe('read');
  });

  it('keeps the next run read when the aborted read rejects after it', async () => {
    let rejectFirst: (error: Error) => void = () => {};
    const read: ReadRunWorkflow = (runId) =>
      runId === RUN
        ? new Promise((_resolve, reject) => {
            rejectFirst = reject;
          })
        : Promise.resolve({ text: `of ${runId}`, changed: false });
    const { result, rerender } = renderHook(useRunCopy, {
      initialProps: { read, validate, runId: RUN },
    });

    rerender({ read, validate, runId: OTHER });
    await settle();
    await act(async () => rejectFirst(new Error('aborted')));

    expect(result.current.kind).toBe('read');
  });

  it('reads a run again whose first read was cut short, even when it answers late', async () => {
    let answerFirst: () => void = () => {};
    let calls = 0;
    const read: ReadRunWorkflow = vi.fn((runId: string) => {
      calls += 1;
      const answer = { text: `of ${runId}`, changed: false };
      return runId === RUN && calls === 1
        ? new Promise<RunWorkflowAnswer>((resolve) => {
            answerFirst = () => resolve(answer);
          })
        : Promise.resolve(answer);
    });
    const { result, rerender } = renderHook(useRunCopy, {
      initialProps: { read, validate, runId: RUN },
    });

    rerender({ read, validate, runId: OTHER });
    await settle();
    await act(async () => answerFirst());
    rerender({ read, validate, runId: RUN });
    await settle();

    expect(result.current.kind).toBe('read');
  });

  it('reads a run opened again no second time when its read failed', async () => {
    const read: ReadRunWorkflow = vi.fn(() => Promise.reject(new Error('500')));
    const { result, rerender } = renderHook(useRunCopy, {
      initialProps: { read, validate, runId: RUN as string | undefined },
    });
    await settle();

    rerender({ read, validate, runId: undefined });
    rerender({ read, validate, runId: RUN });
    await settle();

    expect(read).toHaveBeenCalledTimes(1);
    expect(result.current.kind).toBe('none');
  });
});
