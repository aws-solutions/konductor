// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  CANNOT_STOP_RUN,
  STOP_ASKING,
  STOP_FAILED,
  STOP_NOT_RUNNING,
  STOP_REQUESTED,
  stopAnnouncement,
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

describe('STOP_REQUESTED', () => {
  it('promises no end, and says how to ask again', () => {
    expect(STOP_REQUESTED).not.toMatch(/within/);
    expect(STOP_REQUESTED).toContain('press Stop run again');
  });
});

describe('stopAnnouncement', () => {
  it('announces each answer of the server', () => {
    expect(stopAnnouncement({ kind: 'asking' })).toBe(STOP_ASKING);
    expect(stopAnnouncement({ kind: 'requested' })).toBe(STOP_REQUESTED);
    expect(stopAnnouncement({ kind: 'not_running' })).toBe(STOP_NOT_RUNNING);
    expect(stopAnnouncement(FAILED)).toBe(`${STOP_FAILED}. No answer.`);
  });

  it('announces nothing before Stop run is pressed', () => {
    expect(stopAnnouncement({ kind: 'idle' })).toBeUndefined();
  });
});
