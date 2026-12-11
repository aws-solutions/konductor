// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  FILE_CHANGED_SINCE_RUN,
  FILE_NOT_OF_RUN,
  runFileNote,
  shownStage,
} from './run-floor';
import {
  applyRunEvents,
  startFollowing,
  type FollowedRun,
  type FollowedStage,
} from './run-follow';

const stage = (
  name: string,
  status: FollowedStage['status'] = 'pending',
): FollowedStage => ({ name, status, console: [], dropped: false });

const runOf = (...stages: FollowedStage[]): FollowedRun => ({
  stages,
  reported: stages
    .filter((one) => one.status !== 'pending')
    .map((one) => one.name),
  next: 0,
  consoleOrder: [],
});

describe('shownStage', () => {
  it('is the picked stage while the run has it', () => {
    const run = runOf(stage('a', 'passed'), stage('b', 'running'));

    expect(shownStage(run, 'a')?.name).toBe('a');
  });

  it('is the stage at work when none was picked, or the pick is gone', () => {
    const run = runOf(stage('a', 'passed'), stage('b', 'running'));

    expect(shownStage(run, undefined)?.name).toBe('b');
    expect(shownStage(run, 'gone')?.name).toBe('b');
  });

  it('is the blocked stage when none is at work', () => {
    const run = runOf(stage('a', 'passed'), stage('b', 'blocked'), stage('c'));

    expect(shownStage(run, undefined)?.name).toBe('b');
  });

  it('is the first stage otherwise, and undefined for a run with none', () => {
    expect(shownStage(runOf(stage('a'), stage('b')), undefined)?.name).toBe(
      'a',
    );
    expect(shownStage(runOf(), undefined)).toBeUndefined();
  });
});

describe('runFileNote', () => {
  const run = applyRunEvents(startFollowing(['review']), [
    { seq: 1, type: 'stage_state', stage: 'review', status: 'passed' },
    { seq: 2, type: 'stage_state', stage: 'draft', status: 'passed' },
  ]);

  it('says nothing of a run drawn from the file it ran', () => {
    expect(runFileNote(run, true)).toBeUndefined();
  });

  it('says nothing before there is a run to draw', () => {
    expect(runFileNote(undefined, false)).toBeUndefined();
    expect(runFileNote(undefined, true, true)).toBeUndefined();
  });

  it('says the saved file is not the one the run used when the server says so', () => {
    expect(runFileNote(run, true, true)).toBe(FILE_CHANGED_SINCE_RUN);
    expect(runFileNote(run, true, false)).toBeUndefined();
  });

  it('keeps the note of the saved file whatever changed says', () => {
    expect(runFileNote(run, false, true)).toContain(FILE_NOT_OF_RUN);
  });

  it('says the file is the one saved now, and names the stages it lost', () => {
    expect(runFileNote(run, false)).toBe(
      `${FILE_NOT_OF_RUN} This run also reported stages the file no longer has: draft.`,
    );
  });

  it('names no stage when the file has every stage the run reported', () => {
    const ofThisFile = applyRunEvents(startFollowing(['review']), [
      { seq: 1, type: 'stage_state', stage: 'review', status: 'passed' },
    ]);

    expect(runFileNote(ofThisFile, false)).toBe(FILE_NOT_OF_RUN);
  });
});
