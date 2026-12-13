// SPDX-License-Identifier: Apache-2.0
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { FAKE_EXTRAS } from '../test-support/next-ports';
import { useLibraryExtras } from './use-library-extras';

describe('useLibraryExtras', () => {
  it('reads the inputs of the named recipe and is ready once they come', async () => {
    const read = vi.fn(async () => FAKE_EXTRAS);
    const { result } = renderHook(() => useLibraryExtras(read, 'library/a'));

    expect(result.current.ready).toBe(false);
    await vi.waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.extras).toBe(FAKE_EXTRAS);
    expect(read).toHaveBeenCalledWith('library/a', expect.anything());
  });

  it('is not ready and says why when the read fails', async () => {
    const read = vi.fn(() => Promise.reject(new Error('It broke.')));
    const { result } = renderHook(() => useLibraryExtras(read, 'library/a'));

    await vi.waitFor(() => expect(result.current.failure).toBe('It broke.'));
    expect(result.current.ready).toBe(false);
  });

  it('holds nothing of one recipe once another is named', async () => {
    const read = vi.fn(async () => FAKE_EXTRAS);
    const { result, rerender } = renderHook(
      ({ name }) => useLibraryExtras(read, name),
      { initialProps: { name: 'library/a' } },
    );
    await vi.waitFor(() => expect(result.current.ready).toBe(true));

    rerender({ name: 'library/b' });

    expect(result.current.ready).toBe(false);
  });

  it('reads nothing without a name', () => {
    const read = vi.fn(async () => FAKE_EXTRAS);
    const { result } = renderHook(() => useLibraryExtras(read, undefined));

    expect(result.current.ready).toBe(false);
    expect(read).not.toHaveBeenCalled();
  });

  it('holds nothing of one read once another read is given', async () => {
    const first = vi.fn(async () => FAKE_EXTRAS);
    const second = vi.fn(() => new Promise<never>(() => undefined));
    const { result, rerender } = renderHook(
      ({ read }) => useLibraryExtras(read, 'library/a'),
      { initialProps: { read: first as typeof second } },
    );
    await vi.waitFor(() => expect(result.current.ready).toBe(true));

    rerender({ read: second });

    expect(result.current.ready).toBe(false);
  });
});
