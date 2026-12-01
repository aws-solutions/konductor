// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { movedStages, orderBlocker, placeOf } from './stage-order';

const stage = (
  id: string,
  name: string,
  prompt = '',
  outputs: readonly { name: string }[] = [],
) => ({ id, name, prompt, outputs });

describe('movedStages', () => {
  const list = ['a', 'b', 'c', 'd'];

  it.each([
    [0, 2, ['b', 'c', 'a', 'd']],
    [3, 0, ['d', 'a', 'b', 'c']],
    [1, 2, ['a', 'c', 'b', 'd']],
    [2, 1, ['a', 'c', 'b', 'd']],
  ])('moves the item at %i to %i', (from, to, expected) => {
    expect(movedStages(list, from, to)).toEqual(expected);
  });

  it.each([
    [0, 0],
    [-1, 2],
    [0, 4],
    [4, 0],
  ])('leaves the list as it is for %i to %i', (from, to) => {
    expect(movedStages(list, from, to)).toBe(list);
  });
});

describe('placeOf', () => {
  it('finds a stage by its id, and says -1 for one it has not', () => {
    const stages = [stage('s1', 'draft'), stage('s2', 'review')];

    expect(placeOf(stages, 's2')).toBe(1);
    expect(placeOf(stages, 's9')).toBe(-1);
  });
});

describe('orderBlocker', () => {
  it('passes an order whose references all point back', () => {
    expect(
      orderBlocker([
        stage('s1', 'draft', '', [{ name: 'notes' }]),
        stage('s2', 'review', 'Read {draft.notes}.'),
      ]),
    ).toBeUndefined();
  });

  it('refuses an order where a reference would point forward', () => {
    const reason = orderBlocker([
      stage('s2', 'review', 'Read {draft.notes}.'),
      stage('s1', 'draft', '', [{ name: 'notes' }]),
    ]);

    expect(reason).toContain('`review` reads `{draft.notes}`');
    expect(reason).toContain('come after it');
    expect(reason).toContain('only the outputs of a stage before it');
  });

  it('refuses a stage that would read its own output', () => {
    const reason = orderBlocker([
      stage('s1', 'draft', 'Read {draft.notes}.', [{ name: 'notes' }]),
    ]);

    expect(reason).toContain('be that same stage');
  });

  it('ignores a reference to an output no stage declares', () => {
    expect(
      orderBlocker([
        stage('s2', 'review', 'Read {draft.missing}.'),
        stage('s1', 'draft', '', [{ name: 'notes' }]),
      ]),
    ).toBeUndefined();
  });

  it('ignores a reference to a name no stage has', () => {
    expect(
      orderBlocker([stage('s1', 'draft', 'Read {nobody.notes}.')]),
    ).toBeUndefined();
  });

  it('names the first stage that would read forward, in order', () => {
    const reason = orderBlocker([
      stage('s1', 'one', 'Read {three.out}.'),
      stage('s2', 'two', 'Read {three.out}.'),
      stage('s3', 'three', '', [{ name: 'out' }]),
    ]);

    expect(reason).toContain('`one` reads');
  });
});
