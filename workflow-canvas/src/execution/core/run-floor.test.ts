// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import type { WorkflowView } from '../../api/types';
import {
  FILE_CHANGED_SINCE_RUN,
  FILE_NOT_OF_RUN,
  runEndText,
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

  it('is the last blocked stage, which halted the run, when two are blocked', () => {
    const run = runOf(stage('a', 'blocked'), stage('b', 'blocked'));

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

describe('runEndText', () => {
  const VIEW: WorkflowView = {
    name: 'hello',
    intent: { outcome: 'Add a greeting' },
    stages: [
      {
        name: 'a',
        kind: 'agent',
        agent: 'k-developer',
        outputs: { greeting: 'GREETING.md', notes: 'NOTES.md' },
        done_when: ['readme-exists'],
        range: { line: 1, end_line: 2 },
      },
      {
        name: 'b',
        kind: 'agent',
        agent: 'k-developer',
        range: { line: 3, end_line: 4 },
      },
    ],
  };
  const said = (code: string) => `Said ${code}.`;
  const ended = (
    status: 'passed' | 'halted',
    ...stages: FollowedStage[]
  ): FollowedRun => ({ ...runOf(...stages), outcome: { status, exitCode: 0 } });
  const reported = (name: string, outputs: readonly string[]) => ({
    ...stage(name, 'passed'),
    outputs,
  });

  it.each([
    [true, 'The gate stopped the run before a person answered.'],
    [false, 'Said SESSION_FAILED.'],
  ])(
    "says a stage the file declares a gate (run is the file's: %s) blocked with SESSION_FAILED",
    (ofThisRun, text) => {
      const gateView: WorkflowView = {
        ...VIEW,
        stages: [{ ...VIEW.stages[0]!, kind: 'human_review' }],
      };
      const run = ended('halted', {
        ...stage('a', 'blocked'),
        reason: 'SESSION_FAILED',
      });
      expect(runEndText(run, gateView, ofThisRun, said)).toBe(text);
    },
  );

  it('says nothing until the run has ended', () => {
    expect(runEndText(undefined, VIEW, true, said)).toBeUndefined();
    expect(
      runEndText(runOf(stage('a', 'running')), VIEW, true, said),
    ).toBeUndefined();
  });

  it('names the paths the passed stages reported, once each', () => {
    const run = ended(
      'passed',
      reported('a', ['GREETING.md', 'NOTES.md']),
      reported('b', ['NOTES.md']),
    );

    expect(runEndText(run, VIEW, true, said)).toBe(
      'Paths reported: GREETING.md, NOTES.md.',
    );
  });

  it('adds no line when no paths were reported', () => {
    expect(
      runEndText(ended('passed', stage('a', 'passed')), VIEW, true, said),
    ).toBeUndefined();
  });

  it('names the first paths and counts the rest', () => {
    const paths = ['1.md', '2.md', '3.md', '4.md', '5.md', '6.md', '7.md'];

    expect(
      runEndText(ended('passed', reported('a', paths)), VIEW, true, said),
    ).toBe('Paths reported: 1.md, 2.md, 3.md, 4.md, 5.md and 2 more.');
  });

  it('says why the stage that halted the run stopped, naming files only from its own file', () => {
    const run = ended('halted', {
      ...stage('a', 'blocked'),
      reason: 'OUTPUT_MISSING',
    });

    expect(runEndText(run, VIEW, true, said)).toBe(
      'Said OUTPUT_MISSING. The file is one of these: GREETING.md, NOTES.md.',
    );
    expect(runEndText(run, VIEW, false, said)).toBe('Said OUTPUT_MISSING.');
  });

  it('explains the later blocked stage after a loop exhausted with continue', () => {
    const run = ended(
      'halted',
      { ...stage('a', 'blocked'), reason: 'LOOP_EXHAUSTED' },
      { ...stage('b', 'blocked'), reason: 'TIMEOUT' },
    );

    expect(runEndText(run, VIEW, true, said)).toBe('Said TIMEOUT.');
  });

  it('adds no line when no stage stopped the run', () => {
    expect(
      runEndText(ended('halted', stage('a', 'passed')), VIEW, true, said),
    ).toBeUndefined();
  });
});
