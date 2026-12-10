// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  CANNOT_STOP_RUN,
  isStopping,
  STOP_ASKING,
  STOP_NOT_RUNNING,
  STOP_REQUESTED,
  stopNote,
  type RunStopState,
} from './run-stop';

const FAILED: RunStopState = { kind: 'failed', message: 'No answer.' };

describe('stopNote', () => {
  it('says why Stop run is off on a server that cannot stop a run', () => {
    expect(stopNote(false, { kind: 'idle' })).toBe(CANNOT_STOP_RUN);
    expect(stopNote(false, { kind: 'requested' })).toBe(CANNOT_STOP_RUN);
  });

  it.each([
    ['asking', STOP_ASKING],
    ['requested', STOP_REQUESTED],
    ['not_running', STOP_NOT_RUNNING],
  ] as const)('says where an ask that is %s is', (kind, note) => {
    expect(stopNote(true, { kind })).toBe(note);
  });

  it('has no line before an ask, nor for one that failed', () => {
    expect(stopNote(true, { kind: 'idle' })).toBeUndefined();
    expect(stopNote(true, FAILED)).toBeUndefined();
  });
});

describe('isStopping', () => {
  it('holds Stop run while the ask is in flight or saved', () => {
    expect(isStopping({ kind: 'asking' })).toBe(true);
    expect(isStopping({ kind: 'requested' })).toBe(true);
  });

  it('lets Stop run be pressed again otherwise', () => {
    expect(isStopping({ kind: 'idle' })).toBe(false);
    expect(isStopping({ kind: 'not_running' })).toBe(false);
    expect(isStopping(FAILED)).toBe(false);
  });
});
