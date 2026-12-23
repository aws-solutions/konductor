// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  hasQuestions,
  gateTakesAnswer,
  gateTimeLeft,
  inputAnswer,
  reviewAnswer,
  shownGateText,
} from './gate-form';

describe('gateTimeLeft', () => {
  it('counts the time left, says when it is up, and says nothing without an end', () => {
    expect(gateTimeLeft(61_000, 1_000)).toBe('Time left 1:00');
    expect(gateTimeLeft(1_000, 1_000)).toContain('The time is up');
    expect(gateTimeLeft(undefined, 1_000)).toBeUndefined();
  });
});

describe('shownGateText', () => {
  it('removes the control and format characters typed text refuses, and keeps tab, line feed and the joiners', () => {
    expect(shownGateText('a\u0000b\u202ec\td\ne\u200cf\u200dg\u00ADh')).toBe(
      'abc\td\ne\u200cf\u200dgh',
    );
  });
});

describe('the answer of a gate', () => {
  const review = { kind: 'human_review', answerOpen: true, notePath: 'N.md' };
  const input = {
    kind: 'human_input',
    answerOpen: true,
    questions: [
      { name: 'a', path: 'A.md' },
      { name: 'b', path: 'B.md' },
    ],
  };

  it('takes a note only for a stage with a note path, and only when one was typed', () => {
    expect(reviewAnswer(review, 'approve', 'ok')).toEqual({
      decision: 'approve',
      note: 'ok',
    });
    expect(reviewAnswer(review, 'reject', '  ')).toEqual({
      decision: 'reject',
    });
    expect(reviewAnswer({ kind: 'human_review' }, 'reject', 'ok')).toEqual({
      decision: 'reject',
    });
  });

  it('takes one text for each question, an empty one too, and no other key', () => {
    expect(hasQuestions(input)).toBe(true);
    expect(hasQuestions({ kind: 'human_input' })).toBe(false);
    expect(inputAnswer(input, { a: 'x' })).toEqual({
      answers: { a: 'x', b: '' },
    });
    expect(inputAnswer(input, { a: 'x', b: 'y', c: 'z' })).toEqual({
      answers: { a: 'x', b: 'y' },
    });
  });

  it('draws the controls only when the server can take the answer and the kind is a gate', () => {
    expect(gateTakesAnswer(review)).toBe(true);
    expect(gateTakesAnswer({ ...review, answerOpen: false })).toBe(false);
    expect(gateTakesAnswer({ ...review, kind: 'agent' })).toBe(false);
    expect(gateTakesAnswer({ answerOpen: true })).toBe(false);
  });
});
