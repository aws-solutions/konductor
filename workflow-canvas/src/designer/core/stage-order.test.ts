// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { movedStages, orderBlocker, placeAfter, placeOf } from './stage-order';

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
    expect(reason).toContain('its own outputs and those of a stage before it');
  });

  // Where the stage a reference names sits, relative to the stage that reads
  // it, and whether that order may stand. The format allows a reference to
  // the same stage or to an earlier one, so only a later one is refused, and
  // a name no stage has is nobody's business here.
  it.each([
    ['its own output', 0, true],
    ['the output of an earlier stage', -1, true],
    ['the output of a later stage', 1, false],
    ['the output of a stage that was removed', undefined, true],
  ])('allows a stage that reads %s: %s', (_what, offset, allowed) => {
    const reader = stage('s2', 'review', 'Read {source.notes}.', [
      { name: 'notes' },
    ]);
    const self = { ...reader, prompt: 'Read {review.notes}.' };
    const source = stage('s1', 'source', '', [{ name: 'notes' }]);
    const stages =
      offset === 0
        ? [self]
        : offset === -1
          ? [source, reader]
          : offset === 1
            ? [reader, source]
            : [reader];

    expect(orderBlocker(stages) === undefined).toBe(allowed);
  });

  it('keeps a self-reference out of the way of moving another stage', () => {
    const reads = stage('s1', 'draft', 'Read {draft.notes}.', [
      { name: 'notes' },
    ]);
    const other = stage('s2', 'review');

    expect(orderBlocker([reads, other])).toBeUndefined();
    expect(orderBlocker([other, reads])).toBeUndefined();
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

describe('placeAfter', () => {
  // from, after, and the place the stage lands on. The list is read as it
  // stands; the place is counted in the list after the move.
  const cases: [number, number, number][] = [
    // Already right after it: the same place, so nothing moves.
    [1, 0, 1],
    // Moving up the list, to just below the stage it follows.
    [0, 1, 1],
    [0, 2, 2],
    // Moving down the list: one place fewer above it.
    [2, 0, 1],
    [3, 1, 2],
  ];

  it.each(cases)('puts %i after %i at %i', (from, after, place) => {
    expect(placeAfter(from, after)).toBe(place);
  });
});
