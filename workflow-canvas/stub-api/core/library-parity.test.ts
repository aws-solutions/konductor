// SPDX-License-Identifier: Apache-2.0
/**
 * The Library is served from two tables: the rows this stub holds, and the rows
 * the engine builds into its binary. `api/library.json` is the stub's table
 * written out in name order, and the engine holds its built-in table to the
 * same file (`workflow-engine/adapters/src/shipped.rs`, test
 * `the_builtin_table_lists_what_the_stub_lists`). A row added, renamed or
 * reworded in one table alone fails one of the two suites.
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
 * The rows in the order of their names. The stub serves its ready rows before
 * its planned ones, so the shared file sorts instead, and neither side's
 * serving order can move it.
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
