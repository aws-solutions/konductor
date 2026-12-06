// SPDX-License-Identifier: Apache-2.0
/**
 * One half of the Library drift check, whose other half is
 * `the_builtin_table_lists_what_the_stub_lists` in
 * `workflow-engine/adapters/src/shipped.rs`; the scheme is in
 * [the README](../../README.md#the-library).
 */
// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { type LibraryEntry, listLibrary } from './library.ts';

const LIST_FILE = fileURLToPath(
  new URL('../../api/library.json', import.meta.url),
);

/**
 * `api/library.json` is in name order, so the comparison does not depend on the
 * order either side serves.
 */
function byName(rows: readonly LibraryEntry[]): LibraryEntry[] {
  return [...rows].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
}

describe('the shared Library list', () => {
  it('holds every row the stub serves, with its status and its reason', () => {
    const held = JSON.parse(readFileSync(LIST_FILE, 'utf8')) as LibraryEntry[];
    expect(held).toEqual(byName(listLibrary()));
  });
});
