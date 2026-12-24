// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  draftOf,
  loopKeysOf,
  loopOrderBlocker,
  moveStage,
  removeStage,
  renameStage,
  setLoop,
} from './draft';

const looping = () =>
  draftOf([
    { name: 'write', agent: 'k-developer' },
    {
      name: 'review',
      agent: 'k-developer',
      on_fail: 'write',
      max_iterations: 4,
    },
  ]);

describe('the loop of a draft stage', () => {
  it('reads the keys the file writes, with the entry by stage id', () => {
    const draft = looping();
    expect(draft.stages[1]?.loop).toEqual({ entry: 's1', maxIterations: 4 });
    expect(loopKeysOf(draft, draft.stages[1]!)).toEqual({
      on_fail: 'write',
      max_iterations: 4,
    });
  });

  it('follows a rename of the entry into on_fail', () => {
    const draft = renameStage(looping(), 's1', 'draft');
    expect(loopKeysOf(draft, draft.stages[1]!).on_fail).toBe('draft');
  });

  it('drops all three keys when on_fail is cleared', () => {
    const cleared = setLoop(looping(), 's2', undefined);
    expect(loopKeysOf(cleared, cleared.stages[1]!)).toEqual({});
  });

  it('keeps the loop keys of a tail whose entry is deleted, naming the stage that went', () => {
    const gone = removeStage(looping(), 's1');
    expect(loopKeysOf(gone, gone.stages[0]!)).toEqual({
      on_fail: 'write',
      max_iterations: 4,
    });
  });

  it('says a move that puts the entry after its tail would break the loop', () => {
    const draft = looping();
    expect(loopOrderBlocker(draft.stages)).toBeUndefined();
    const moved = moveStage(draft, 's1', 1);
    expect(loopOrderBlocker(moved.stages)).toMatch(
      /break the loop of `review`/,
    );
  });

  it('keeps an on_fail that names no stage as written, so a save does not take it out', () => {
    const draft = draftOf([
      { name: 'write', agent: 'k-developer', on_fail: 'nosuch' },
    ]);
    expect(loopKeysOf(draft, draft.stages[0]!)).toEqual({ on_fail: 'nosuch' });
  });
});
