// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { HELLO_TEXT, HELLO_VIEW } from '../test-support/fixtures';
import type { RunStart } from './run-start';
import {
  runSourceOf,
  runStartedHere,
  runStartRequested,
  type RunSource,
} from './run-source';

const SAVED: RunSource = { view: HELLO_VIEW, text: HELLO_TEXT };
const KEPT: RunSource = {
  view: { ...HELLO_VIEW, name: 'as the run started' },
  text: 'as the run started',
};

const going = (joined: boolean): RunStart => ({
  kind: 'going',
  runId: '20261024-0412-a7b3c',
  joined,
});

describe('runStartedHere', () => {
  it('says this page started the run it asked for', () => {
    expect(runStartedHere(going(false))).toBe(true);
  });

  it.each([
    ['a run the server already had', going(true)],
    ['no run at all', { kind: 'idle' } as RunStart],
    ['a start still in flight', { kind: 'starting' } as RunStart],
  ])('says it did not start %s', (_what, start) => {
    expect(runStartedHere(start)).toBe(false);
  });
});

describe('runStartRequested', () => {
  it('says a start of this page is in flight', () => {
    expect(runStartRequested({ kind: 'starting' })).toBe(true);
  });

  it.each([
    ['a run that is going', going(false)],
    ['no run at all', { kind: 'idle' } as RunStart],
    ['a start that failed', { kind: 'failed', message: 'No.' } as RunStart],
  ])('says none is in flight for %s', (_what, start) => {
    expect(runStartRequested(start)).toBe(false);
  });
});

describe('runSourceOf', () => {
  const COPY = { source: KEPT, changed: true };

  it('draws a run from the file kept when it started', () => {
    expect(runSourceOf({ kept: KEPT, saved: SAVED })).toEqual({
      source: KEPT,
      ofThisRun: true,
      startedHere: true,
      changed: false,
    });
  });

  it('draws a run it did not start from the copy the server kept', () => {
    expect(runSourceOf({ kept: undefined, copy: COPY, saved: SAVED })).toEqual({
      source: KEPT,
      ofThisRun: true,
      startedHere: false,
      changed: true,
    });
  });

  it('says changed only when the server said so', () => {
    const copy = { ...COPY, changed: false };

    expect(runSourceOf({ kept: undefined, copy, saved: SAVED }).changed).toBe(
      false,
    );
  });

  it('falls back to the file as it is now, and says it is not the run’s', () => {
    expect(runSourceOf({ kept: undefined, saved: SAVED })).toEqual({
      source: SAVED,
      ofThisRun: false,
      startedHere: false,
      changed: false,
    });
  });
});
