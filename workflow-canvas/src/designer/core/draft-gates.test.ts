// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  draftOf,
  gateInsertBlocker,
  inLoopBody,
  INPUT_IN_LOOP_REASON,
  insertsIntoLoopBody,
  insertStage,
  kindBlocker,
  loopEntriesOf,
  setKind,
} from './draft';

// write, review (loops back to write), ship: write and review are the body.
const looping = () =>
  draftOf([
    { name: 'write', agent: 'k-developer' },
    {
      name: 'review',
      agent: 'k-developer',
      on_fail: 'write',
      max_iterations: 4,
    },
    { name: 'ship', agent: 'k-developer' },
  ]);

describe('the loop body of a stage', () => {
  it('holds the entry, the tail and what is between them, and nothing else', () => {
    const draft = looping();
    expect(draft.stages.map((stage) => inLoopBody(draft, stage.id))).toEqual([
      true,
      true,
      false,
    ]);
  });

  it('says where a stage put at an index would be in a body', () => {
    const draft = looping();
    expect([0, 1, 2, 3].map((at) => insertsIntoLoopBody(draft, at))).toEqual([
      false,
      true,
      false,
      false,
    ]);
  });

  it('refuses a Human input in a body and a Human review anywhere', () => {
    const draft = looping();
    expect(gateInsertBlocker(draft, 1, 'human_input')).toBe(
      INPUT_IN_LOOP_REASON,
    );
    expect(gateInsertBlocker(draft, 1, 'human_review')).toBeUndefined();
    expect(gateInsertBlocker(draft, 3, 'human_input')).toBeUndefined();
    expect(kindBlocker(draft, 's1', 'human_input')).toBe(INPUT_IN_LOOP_REASON);
    expect(kindBlocker(draft, 's2', 'human_input')).toContain('on_fail');
    expect(kindBlocker(draft, 's3', 'human_input')).toBeUndefined();
  });
});

describe('the entries a loop may go back to', () => {
  it('leaves out an entry whose body holds a Human input', () => {
    const draft = draftOf([
      { name: 'write', agent: 'k-developer' },
      {
        name: 'ask',
        agent: '',
        kind: 'human_input',
        human_input: 'Which part?',
        outputs: { a: 'A.md' },
      },
      { name: 'review', agent: 'k-developer' },
    ]);
    expect(loopEntriesOf(draft, 's3').map((entry) => entry.name)).toEqual([
      'review',
    ]);
    expect(loopEntriesOf(draft, 's3', 's1').map((entry) => entry.name)).toEqual(
      ['write', 'review'],
    );
    expect(loopEntriesOf(draft, 's1').map((entry) => entry.name)).toEqual([
      'write',
    ]);
  });
});

describe('a gate put in the draft', () => {
  it('is named review-1 and input-1, and the next one takes the next number', () => {
    let draft = insertStage(looping(), 3, 'human_review');
    draft = insertStage(draft, 4, 'human_review');
    draft = insertStage(draft, 5, 'human_input');
    expect(draft.stages.slice(3).map((stage) => stage.name)).toEqual([
      'review-1',
      'review-2',
      'input-1',
    ]);
    expect(draft.stages[3]).toMatchObject({
      kind: 'human_review',
      agent: '',
      instruction: 'Read the work so far and decide.',
    });
    expect(draft.stages[5]).toMatchObject({
      kind: 'human_input',
      instruction: 'Answer the questions.',
    });
    expect(
      draft.stages[5]!.outputs?.map((row) => `${row.name}: ${row.path}`),
    ).toEqual(['answer: input-1.md']);
  });
});

describe('a stage given another kind', () => {
  it('does nothing for the kind it has, or for a Human input in a body', () => {
    const draft = looping();
    expect(setKind(draft, 's3', 'agent')).toBe(draft);
    expect(setKind(draft, 's1', 'human_input')).toBe(draft);
  });

  it('drops the prompt and the outputs of an agent made a review', () => {
    const draft = setKind(looping(), 's3', 'human_review');
    expect(draft.stages[2]).toMatchObject({
      kind: 'human_review',
      agent: '',
      outputs: [],
    });
  });

  it('gives no input to a stage that has a loop with no entry the draft has', () => {
    const draft = draftOf([
      {
        name: 'write',
        agent: 'k-developer',
        on_fail: 'gone',
        max_iterations: 2,
      },
    ]);
    expect(kindBlocker(draft, 's1', 'human_input')).toContain('no loop');
    expect(setKind(draft, 's1', 'human_input')).toBe(draft);
  });
});
