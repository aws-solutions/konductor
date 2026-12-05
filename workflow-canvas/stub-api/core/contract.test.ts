// SPDX-License-Identifier: Apache-2.0
/** Checks the stub's patterns against test data that the engine is held to as well. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PATH_PATTERN } from './contract.ts';

interface PathVector {
  path: string;
  valid: boolean;
}

const VECTORS = fileURLToPath(
  new URL('../../api/corpus/path-vectors.json', import.meta.url),
);

describe('the path pattern', () => {
  const { vectors } = JSON.parse(readFileSync(VECTORS, 'utf8')) as {
    vectors: PathVector[];
  };

  it('has vectors to agree with', () => {
    expect(vectors.length).toBeGreaterThan(40);
  });

  it('agrees with the shared vectors', () => {
    for (const { path, valid } of vectors) {
      expect(PATH_PATTERN.test(path), JSON.stringify(path)).toBe(valid);
    }
  });
});
