// SPDX-License-Identifier: Apache-2.0
/** Checks the key table: one slice per key, and a build that reads up to its own. */
import { describe, expect, it } from 'vitest';
import {
  BUILD_SLICE,
  builtInKeys,
  CHECK_KEYS,
  isBuiltIn,
  isStageKind,
  KEY_TABLES,
  SKIPPED_SLICES,
  skippedSlices,
  SLICES,
  sliceOf,
  STAGE_KEYS,
  TOP_KEYS,
  WITH_KEYS,
} from './keys.ts';

describe('the key table', () => {
  const rules = KEY_TABLES.flatMap((table) =>
    table.keys.map((rule) => ({ path: `${table.prefix}${rule.key}`, ...rule })),
  );

  it('lists a key path once, so a key has one slice', () => {
    const paths = rules.map((rule) => rule.path);
    expect(new Set(paths).size).toBe(paths.length);
  });

  it('gives every key a slice that exists', () => {
    for (const rule of rules) {
      expect(SLICES, rule.path).toContain(rule.slice);
    }
    for (const table of KEY_TABLES) {
      if (table.otherKeys) expect(SLICES).toContain(table.otherKeys);
    }
  });

  it('lists the slices in order, none twice', () => {
    expect(new Set(SLICES).size).toBe(SLICES.length);
    expect(SLICES[0]).toBe('1');
  });

  it('has a build slice that exists', () => {
    expect(SLICES).toContain(BUILD_SLICE);
  });

  it('gives the stage outcome to the first slice, as the spec and the engine do', () => {
    const outcome = STAGE_KEYS.keys.find((rule) => rule.key === 'outcome');
    expect(outcome?.slice).toBe('1');
  });
});

describe('what a build reads', () => {
  it('reads the keys of slices 1, 2, 3a, 4 and 5 and no others', () => {
    expect(builtInKeys(TOP_KEYS)).toEqual([
      'format',
      'name',
      'version',
      'intent',
      'params',
      'stages',
    ]);
    expect(builtInKeys(STAGE_KEYS)).toEqual([
      'name',
      'agent',
      'prompt',
      'prompt_file',
      'outcome',
      'outputs',
      'done_when',
      'typed_input',
      'on_fail',
      'max_iterations',
      'on_exhausted',
      'human_review',
      'human_input',
    ]);
    expect(builtInKeys(CHECK_KEYS)).toEqual(['id', 'file', 'run']);
  });

  it('puts a slice after another by the order of SLICES', () => {
    expect(isBuiltIn('1')).toBe(true);
    expect(isBuiltIn('2')).toBe(true);
    expect(isBuiltIn('3a')).toBe(true);
    expect(isBuiltIn('4')).toBe(true);
    expect(isBuiltIn('5')).toBe(true);
    for (const slice of SLICES.slice(6)) {
      expect(isBuiltIn(slice), slice).toBe(false);
    }
  });

  it('skips slice 3b in a build past it, so its keys stay unread', () => {
    expect(SKIPPED_SLICES).toEqual(['3b']);
    expect(isBuiltIn('3b', '4')).toBe(false);
    expect(isBuiltIn('4', '4')).toBe(true);
    expect(isBuiltIn('3a', '4')).toBe(true);
    expect(builtInKeys(STAGE_KEYS, '4')).toEqual([
      'name',
      'agent',
      'prompt',
      'prompt_file',
      'outcome',
      'outputs',
      'done_when',
      'typed_input',
      'on_fail',
      'max_iterations',
      'on_exhausted',
    ]);
  });

  it('skips 3b at the released build, and 3b and 6 at STUB_BUILD 7, where slice 6 has not shipped', () => {
    expect(skippedSlices()).toEqual(['3b']);
    expect(skippedSlices(BUILD_SLICE)).toEqual(['3b']);
    expect(skippedSlices('7')).toEqual(['3b', '6']);
    expect(isBuiltIn('6', '7')).toBe(false);
    expect(isBuiltIn('3b', '7')).toBe(false);
    expect(isBuiltIn('5', '7')).toBe(true);
    expect(isBuiltIn('7', '7')).toBe(true);
    expect(builtInKeys(STAGE_KEYS, '7')).toEqual(
      expect.arrayContaining(['uses', 'with']),
    );
    expect(builtInKeys(STAGE_KEYS, '7')).not.toContain('parallel');
  });

  it('tags with and each with entry with slice 7, which this build does not read', () => {
    expect(sliceOf(STAGE_KEYS, 'with')).toBe('7');
    expect(sliceOf(WITH_KEYS, 'target')).toBe('7');
    expect(isBuiltIn('7')).toBe(false);
    expect(builtInKeys(STAGE_KEYS)).not.toContain('with');
  });

  it('knows the keys that name the kind of a stage', () => {
    const kinds = STAGE_KEYS.keys.filter((r) => isStageKind(r.key));
    expect(kinds.map((r) => r.key)).toEqual([
      'agent',
      'run',
      'human_review',
      'human_input',
      'uses',
    ]);
    expect(isStageKind('prompt')).toBe(false);
  });
});
