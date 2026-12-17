// SPDX-License-Identifier: Apache-2.0
/** Checks how references are read out of a text and placed in its source. */
import { describe, expect, it } from 'vitest';
import {
  isRunReference,
  placeInSource,
  referencesIn,
  scanReferences,
} from './references.ts';

describe('referencesIn', () => {
  it('reads the scope, the name and where each one starts', () => {
    expect(referencesIn('Write {run.topic} to {plan.design}.')).toEqual([
      { scope: 'run', name: 'topic', text: '{run.topic}', at: 6, ordinal: 0 },
      {
        scope: 'plan',
        name: 'design',
        text: '{plan.design}',
        at: 21,
        ordinal: 1,
      },
    ]);
  });

  it.each([
    ['a number', 'Report {1.5} please'],
    ['a JSON shape', 'Send {severity, file, line}'],
    ['a brace on its own', 'Use { and } alone'],
    ['an upper-case name', 'Read {run.Topic}'],
    ['a name with no dot', 'Read {runtopic}'],
    ['a scope that starts with a hyphen', 'Read {-run.topic}'],
  ])('leaves %s alone', (_, text) => {
    expect(referencesIn(text)).toEqual([]);
  });

  it('reads a name with an underscore and one with a hyphen', () => {
    const found = referencesIn('{run.diff_input} {plan.design-notes}');
    expect(found.map((one) => one.name)).toEqual([
      'diff_input',
      'design-notes',
    ]);
  });

  it('knows a param of the run from an output of a stage', () => {
    const [param, output] = referencesIn('{run.goal} {run-up.goal}');
    expect(isRunReference(param!)).toBe(true);
    expect(isRunReference(output!)).toBe(false);
  });
});

describe('the escape', () => {
  it.each([
    [0, true],
    [1, false],
    [2, true],
    [3, false],
    [4, true],
    [5, false],
  ])('after %i backslashes the reference is read: %s', (count, read) => {
    const text = `${'\\'.repeat(count)}{run.x}`;
    expect(referencesIn(text).length).toBe(read ? 1 : 0);
    expect(scanReferences(text).total).toBe(1);
  });

  it('counts an escaped match in the place of the ones after it', () => {
    const { references, total } = scanReferences(
      '\\{a.b} {c.d} \\\\{e.f} {g.h}',
    );
    expect(references.map((one) => [one.name, one.ordinal])).toEqual([
      ['d', 1],
      ['f', 2],
      ['h', 3],
    ]);
    expect(total).toBe(4);
  });

  it('leaves a backslash that is not before a reference alone', () => {
    expect(scanReferences('\\{1.5} a\\b \\').total).toBe(0);
  });
});

describe('placeInSource', () => {
  it('finds the match with the same place as the reference', () => {
    const source = '"{a.b} and {a.b}"';
    expect(placeInSource(source, 0, 2)).toBe(1);
    expect(placeInSource(source, 1, 2)).toBe(11);
  });

  it('counts an escaped match in the source too', () => {
    expect(placeInSource('\\{a.b} {c.d}', 1, 2)).toBe(7);
  });

  it('has no place for a reference the source does not spell out', () => {
    expect(placeInSource('"\\x7ba.b}"', 0, 1)).toBeUndefined();
    expect(placeInSource('"{a.b}"', 1, 2)).toBeUndefined();
  });
});
