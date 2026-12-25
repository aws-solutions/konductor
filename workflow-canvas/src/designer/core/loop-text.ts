// SPDX-License-Identifier: Apache-2.0
import type { LoopKeys } from '../../api/types';
import { scalar } from './scalar-text';
import { entryOf } from './source-readback';
import type { Written } from './stage-text';
import {
  afterLine,
  applyPatches,
  hasComment,
  hasMapComments,
  insertMapPair,
  isMap,
  isScalar,
  isSeq,
  lineStart,
  parseDocument,
  uniquePair,
  valueEnd,
  type SourcePatch,
  type YAMLMap,
} from './yaml-source';

const LAYOUT =
  'The loop keys of this stage use a layout the editor cannot keep byte for byte. Change them in the YAML tab.';
const DUPLICATE =
  'A loop key of this stage is written twice, so the editor cannot change it safely. Change it in the YAML tab.';
const COMMENTED =
  'A loop key of this stage has a comment, so the editor cannot change it without moving the comment. Change it in the YAML tab.';
const METADATA =
  'A loop key of this stage uses an anchor, alias or tag, so the editor cannot change it safely. Change it in the YAML tab.';
// A whole number out of range is written, so the check of the text reports it and holds Save back.
const REFUSED_VALUE =
  'The `max_iterations` of this stage is not a whole number from 2 to 20, so the controls cannot show it. Change it in the YAML tab.';
const NOT_WHOLE = '`max_iterations` must be a whole number.';
const FLOW =
  'This stage is written in braces, so the editor cannot take a loop key out of it. Change it in the YAML tab.';

/** The three loop keys, in the order a new stage gets them. */
const KEYS = ['on_fail', 'max_iterations', 'on_exhausted'] as const;
type LoopKey = (typeof KEYS)[number];

/** The loop keys one stage is to have, and those it had when it was read. */
export interface LoopRequest {
  readonly values: LoopKeys;
  readonly before: LoopKeys;
}

// The mapping of the stage at `index`, or why the editor cannot use it.
function stageMap(text: string, index: number): YAMLMap | string {
  const document = parseDocument(text, { uniqueKeys: false });
  if (document.errors.length > 0 || !isMap(document.contents)) return LAYOUT;
  const stages = uniquePair(document.contents, 'stages');
  if (!stages || stages === 'duplicate' || !isSeq(stages.value)) return LAYOUT;
  const map = stages.value.items[index];
  return isMap(map) ? map : LAYOUT;
}

const written = (key: LoopKey, value: string | number) =>
  key === 'max_iterations' ? String(value) : scalar(String(value));

// The one edit that gives the key of the stage this value, or takes it out
// for `undefined`. A key is taken out with its whole line, so only a key that
// starts its line and has no comment is taken out.
function keyPatch(
  text: string,
  map: YAMLMap,
  key: LoopKey,
  value: string | number | undefined,
): SourcePatch | string | undefined {
  const pair = uniquePair(map, key);
  if (pair === 'duplicate') return DUPLICATE;
  if (!pair) {
    if (value === undefined) return undefined;
    if (map.flow && hasMapComments(map)) return COMMENTED;
    return insertMapPair(text, map, key, written(key, value)) ?? LAYOUT;
  }
  const node = pair.value;
  if (
    !isScalar(node) ||
    !node.range ||
    !isScalar(pair.key) ||
    !pair.key.range
  ) {
    return LAYOUT;
  }
  if (node.anchor || node.tag) return METADATA;
  if (hasComment(pair.key) || hasComment(node)) return COMMENTED;
  if (value !== undefined) {
    return {
      start: node.range[0],
      end: node.range[1],
      text: written(key, value),
    };
  }
  if (map.flow) return FLOW;
  const start = lineStart(text, pair.key.range[0]);
  if (text.slice(start, pair.key.range[0]).trim() !== '') return LAYOUT;
  return { start, end: afterLine(text, valueEnd(node)), text: '' };
}

// The loop keys of every stage as the text reads them, in file order.
function readLoops(value: unknown): LoopKeys[] | undefined {
  const stages = entryOf(value, 'stages');
  if (!Array.isArray(stages)) return undefined;
  return stages.map((stage) =>
    Object.fromEntries(
      KEYS.flatMap((key) => {
        const found = entryOf(stage, key);
        return found === undefined ? [] : [[key, found]];
      }),
    ),
  );
}

const same = (left: LoopKeys, right: LoopKeys) =>
  KEYS.every((key) => left[key] === right[key]);

/**
 * Why the loop keys of the stage at `stageIndex` cannot be changed in place,
 * or `undefined` when they can.
 */
export function loopEditBlocker(
  text: string,
  stageIndex: number,
): string | undefined {
  const map = stageMap(text, stageIndex);
  if (typeof map === 'string') return map;
  if (map.flow && KEYS.some((key) => uniquePair(map, key) !== undefined)) {
    return FLOW;
  }
  for (const key of KEYS) {
    const pair = uniquePair(map, key);
    if (pair === 'duplicate') return DUPLICATE;
    if (!pair) continue;
    if (!isScalar(pair.value)) return LAYOUT;
    if (pair.value.anchor || pair.value.tag) return METADATA;
    if (hasComment(pair.key) || hasComment(pair.value)) return COMMENTED;
  }
  // The view leaves out a value the check refuses, so the controls would show the default in its place.
  const max = uniquePair(map, 'max_iterations');
  if (max && max !== 'duplicate' && isScalar(max.value)) {
    const value: unknown = max.value.value;
    if (
      typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value < 2 ||
      value > 20
    ) {
      return REFUSED_VALUE;
    }
  }
  return undefined;
}

/**
 * The text with each stage's loop keys as `requests` asks, one request per
 * stage in file order. A key that is not asked for is taken out, and every
 * other byte stays. The result is read back, and a write that does not read
 * as asked is refused.
 */
export function withLoops(
  text: string,
  requests: readonly LoopRequest[],
): Written {
  if (
    requests.some(
      ({ values }) =>
        values.max_iterations !== undefined &&
        !Number.isSafeInteger(values.max_iterations),
    )
  ) {
    return { ok: false, reason: NOT_WHOLE };
  }
  let current = text;
  for (const [index, request] of requests.entries()) {
    if (same(request.values, request.before)) continue;
    // A loop taken out takes all three keys with it, one the view left out
    // for its diagnostic included.
    const cleared =
      request.values.on_fail === undefined &&
      request.before.on_fail !== undefined;
    for (const key of KEYS) {
      // A key the request leaves as it was keeps its bytes, quotes and all.
      if (!cleared && request.values[key] === request.before[key]) continue;
      const map = stageMap(current, index);
      if (typeof map === 'string') return { ok: false, reason: map };
      const patch = keyPatch(current, map, key, request.values[key]);
      if (typeof patch === 'string') return { ok: false, reason: patch };
      if (patch) current = applyPatches(current, [patch]);
    }
  }
  if (current === text) return { ok: true, text };
  const document = parseDocument(current, { uniqueKeys: false });
  if (document.errors.length > 0) return { ok: false, reason: LAYOUT };
  const read = readLoops(document.toJS());
  const want = requests.map(({ values }) => values);
  // Only the keys the save changed: a key the view leaves out, as one with a
  // diagnostic, is not read the same.
  return read !== undefined &&
    read.length === want.length &&
    read.every((keys, index) => {
      const { values, before } = requests[index]!;
      const cleared =
        values.on_fail === undefined && before.on_fail !== undefined;
      return KEYS.every(
        (key) =>
          (!cleared && values[key] === before[key]) ||
          keys[key] === values[key],
      );
    })
    ? { ok: true, text: current }
    : { ok: false, reason: LAYOUT };
}
