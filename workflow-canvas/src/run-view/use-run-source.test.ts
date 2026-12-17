// SPDX-License-Identifier: Apache-2.0
import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { HELLO_TEXT, HELLO_VIEW } from '../test-support/fixtures';
import type { RunSource } from './run-source';
import { useRunSource } from './use-run-source';

const RUN_ID = '20261024-0412-a7b3c';

const AT_START: RunSource = { view: HELLO_VIEW, text: 'as the start went out' };
const SAVED_SINCE: RunSource = { view: HELLO_VIEW, text: HELLO_TEXT };

type Props = Parameters<typeof useRunSource>[0];

const idle: Props = {
  runId: undefined,
  startRequested: false,
  startedHere: false,
  saved: AT_START,
};

describe('useRunSource', () => {
  it('has no run and no file of one before a start', () => {
    const { result } = renderHook(useRunSource, { initialProps: idle });

    expect(result.current).toEqual({
      source: AT_START,
      ofThisRun: false,
      startedHere: false,
      changed: false,
    });
  });

  it('keeps the file of the start, not one saved while it was in flight', () => {
    const { result, rerender } = renderHook(useRunSource, {
      initialProps: { ...idle, startRequested: true },
    });

    // The save lands while the server is still answering the start.
    rerender({ ...idle, startRequested: true, saved: SAVED_SINCE });
    rerender({
      runId: RUN_ID,
      startRequested: false,
      startedHere: true,
      saved: SAVED_SINCE,
    });

    expect(result.current).toEqual({
      source: AT_START,
      ofThisRun: true,
      startedHere: true,
      changed: false,
    });
  });

  it('keeps the file of the next start after one that failed', () => {
    const { result, rerender } = renderHook(useRunSource, {
      initialProps: { ...idle, startRequested: true },
    });

    // The start failed, so no run carries that file; the next one is asked
    // for after a save and keeps the file of its own moment.
    rerender({ ...idle, saved: SAVED_SINCE });
    rerender({ ...idle, startRequested: true, saved: SAVED_SINCE });
    rerender({
      runId: RUN_ID,
      startRequested: false,
      startedHere: true,
      saved: SAVED_SINCE,
    });

    expect(result.current).toEqual({
      source: SAVED_SINCE,
      ofThisRun: true,
      startedHere: true,
      changed: false,
    });
  });

  it('keeps no file for a run the server already had', () => {
    const { result, rerender } = renderHook(useRunSource, {
      initialProps: { ...idle, startRequested: true },
    });

    rerender({
      runId: RUN_ID,
      startRequested: false,
      startedHere: false,
      saved: SAVED_SINCE,
    });

    expect(result.current).toEqual({
      source: SAVED_SINCE,
      ofThisRun: false,
      startedHere: false,
      changed: false,
    });
  });

  it('draws a run the server already had from the copy it kept', () => {
    const copy = { source: AT_START, changed: false };
    const { result } = renderHook(useRunSource, {
      initialProps: {
        runId: RUN_ID,
        startRequested: false,
        startedHere: false,
        copy,
        saved: SAVED_SINCE,
      },
    });

    expect(result.current).toEqual({
      source: AT_START,
      ofThisRun: true,
      startedHere: false,
      changed: false,
    });
  });
});
