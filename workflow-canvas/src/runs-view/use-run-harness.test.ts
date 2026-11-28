// SPDX-License-Identifier: Apache-2.0
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ReadRunHarness } from '../execution/core/runs-place';
import { useRunHarness } from './use-run-harness';

const RUN = '20261024-0412-a7b3c';
const OTHER = '20261024-0430-k2m9q';

const settle = () => act(async () => {});

describe('useRunHarness', () => {
  it('reads the harness of the run once', async () => {
    const read: ReadRunHarness = vi.fn(() => Promise.resolve('claude-code'));
    const { result, rerender } = renderHook(useRunHarness, {
      initialProps: { read, runId: RUN },
    });
    await settle();

    rerender({ read, runId: RUN });

    expect(result.current.harness).toBe('claude-code');
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('reads nothing without a run or without a session', async () => {
    const read: ReadRunHarness = vi.fn(() => Promise.resolve('claude-code'));
    const { result } = renderHook(useRunHarness, {
      initialProps: { read, runId: undefined },
    });
    await settle();

    expect(result.current.harness).toBeUndefined();
    expect(read).not.toHaveBeenCalled();

    const none = renderHook(useRunHarness, {
      initialProps: { read: undefined, runId: RUN },
    });
    await settle();
    expect(none.result.current.harness).toBeUndefined();
  });

  it('leaves the harness unknown when the read fails', async () => {
    const read: ReadRunHarness = vi.fn(() =>
      Promise.reject(new Error('No run.')),
    );
    const { result } = renderHook(useRunHarness, {
      initialProps: { read, runId: RUN },
    });
    await settle();

    expect(result.current.harness).toBeUndefined();
  });

  it('shows no harness of the run before it for the next one', async () => {
    const read: ReadRunHarness = vi.fn((runId) =>
      runId === RUN
        ? Promise.resolve('claude-code')
        : new Promise<string>(() => undefined),
    );
    const { result, rerender } = renderHook(useRunHarness, {
      initialProps: { read, runId: RUN },
    });
    await settle();
    expect(result.current.harness).toBe('claude-code');

    rerender({ read, runId: OTHER });
    await settle();

    expect(result.current.harness).toBeUndefined();
  });
});
