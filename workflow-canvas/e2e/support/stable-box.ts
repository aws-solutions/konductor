// SPDX-License-Identifier: Apache-2.0
import type { Locator } from '@playwright/test';

export type Box = { x: number; y: number; width: number; height: number };

const HELD_MS = 300;
const GIVE_UP_MS = 10_000;

/**
 * Reads the box of a locator only once it has held still for a while. A canvas
 * that refits after a save keeps moving its nodes for a moment, and a pointer
 * aimed at an early read would land on empty ground. Throws when the element
 * has no box or keeps moving for `timeoutMs`.
 */
export async function stableBox(
  locator: Locator,
  timeoutMs = GIVE_UP_MS,
): Promise<Box> {
  const started = Date.now();
  let last: Box | null = null;
  let since = started;
  for (;;) {
    const box = await locator.boundingBox();
    const now = Date.now();
    if (!(box && last && sameBox(box, last))) since = now;
    last = box;
    if (box && now - since >= HELD_MS) return box;
    if (now - started >= timeoutMs) {
      throw new Error(
        `${locator} did not hold still for ${HELD_MS} ms within ${timeoutMs} ms` +
          (box ? '' : ' (it has no box)'),
      );
    }
    await locator.page().evaluate(
      () =>
        new Promise<void>((done) => {
          requestAnimationFrame(() => requestAnimationFrame(() => done()));
        }),
    );
  }
}

function sameBox(a: Box, b: Box): boolean {
  return (
    Math.abs(a.x - b.x) < 0.5 &&
    Math.abs(a.y - b.y) < 0.5 &&
    Math.abs(a.width - b.width) < 0.5 &&
    Math.abs(a.height - b.height) < 0.5
  );
}
