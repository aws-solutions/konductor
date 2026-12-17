// SPDX-License-Identifier: Apache-2.0
import type { Written } from './prompt-text';
import { applyPatches, parseDocument, type SourcePatch } from './yaml-source';

// The values a writer asks for are strings, lists and records of them, read
// back in the order of the file, so their JSON text says whether they match.
const same = (left: unknown, right: unknown) =>
  JSON.stringify(left) === JSON.stringify(right);

/**
 * The patched text, once it reads back as the write meant it. `read` pulls the
 * written values out of the parsed result and `want` is what was asked for; a
 * patch that lands a byte out of place is refused with `reason` instead of
 * being saved, since such a slip usually still parses and means something
 * else. A `read` that cannot find the values at all returns `undefined`, which
 * is a mismatch too.
 */
export function writtenAs<T>(
  text: string,
  patches: readonly SourcePatch[],
  want: T,
  read: (value: unknown) => T | undefined,
  reason: string,
): Written {
  if (patches.length === 0) return { ok: true, text };
  const written = applyPatches(text, patches);
  const document = parseDocument(written, { uniqueKeys: false });
  if (document.errors.length > 0) return { ok: false, reason };
  const got = read(document.toJS());
  return got !== undefined && same(got, want)
    ? { ok: true, text: written }
    : { ok: false, reason };
}

/** The entry of `holder` under `key`, or `undefined` when it has none. */
export function entryOf(holder: unknown, key: string): unknown {
  return typeof holder === 'object' && holder !== null && !Array.isArray(holder)
    ? (holder as Record<string, unknown>)[key]
    : undefined;
}

/** The strings of `value` when it is a list of them, else `undefined`. */
export function stringsOf(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every((it) => typeof it === 'string')
    ? (value as string[])
    : undefined;
}

/**
 * The entries of `value` when it is a record of strings, in the order they
 * were read, else `undefined`. An absent key counts as an empty record, so a
 * collection the write cleared reads back as no entries.
 */
export function stringEntriesOf(
  value: unknown,
): [string, string][] | undefined {
  if (value === undefined || value === null) return [];
  if (typeof value !== 'object' || Array.isArray(value)) return undefined;
  const entries = Object.entries(value as Record<string, unknown>);
  return entries.every(([, entry]) => typeof entry === 'string')
    ? (entries as [string, string][])
    : undefined;
}
