// SPDX-License-Identifier: Apache-2.0
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';

const SCREENSHOT_DIR = fileURLToPath(
  new URL('../screenshots', import.meta.url),
);

// The faces that the page bundles. The browser loads a face only when text
// uses it, so the capture asks for each one, then waits until all can paint.
const BUNDLED_FACES = [
  '400 1em Outfit',
  '500 1em Outfit',
  '600 1em Outfit',
  '700 1em Outfit',
  "400 1em 'JetBrains Mono'",
  "700 1em 'JetBrains Mono'",
];

// Waits until every bundled font can paint.
async function waitForFonts(page: Page): Promise<void> {
  await page.evaluate(
    (faces) => Promise.all(faces.map((face) => document.fonts.load(face))),
    BUNDLED_FACES,
  );
  await page.evaluate(() => document.fonts.ready);
}

// How much of its pane a fitted drawing fills in at least one direction. A fit
// leaves 12% of the pane free on each side and the map's room on the right, so
// a drawing that was fitted fills about three quarters of the height or half
// of the width. One that still has the size of an earlier layout fills far
// less.
const FITTED_SHARE = 0.5;

/**
 * Waits until every drawing on the page is fitted in its pane and has stopped
 * moving. The canvas fits a drawing again once all its cards are measured, which
 * on a slow host can come after the text of the page is up, and a capture taken
 * before that shows a drawing a fraction of its size. A drawing at full size
 * (zoom 1), as a tall Design drawing opens, needs no fit, so it counts as
 * fitted.
 */
async function waitForGraphFit(page: Page): Promise<void> {
  // The still-count lives on the page, so a second capture on the same page
  // would otherwise compare against the first one. Start it over.
  await page.evaluate(() => {
    const w = window as unknown as {
      graphFitKey?: string;
      graphFitRun?: number;
    };
    delete w.graphFitKey;
    delete w.graphFitRun;
  });
  await page.waitForFunction(
    (share) => {
      const nodes = [...document.querySelectorAll('.react-flow__node')];
      const panes = new Set(
        nodes.map((node) => node.closest('.react-flow')).filter((p) => p),
      );
      const state = [...panes].map((pane) => {
        const area = pane!.getBoundingClientRect();
        const rects = [...pane!.querySelectorAll('.react-flow__node')].map(
          (node) => node.getBoundingClientRect(),
        );
        const left = Math.min(...rects.map((r) => r.left));
        const right = Math.max(...rects.map((r) => r.right));
        const top = Math.min(...rects.map((r) => r.top));
        const bottom = Math.max(...rects.map((r) => r.bottom));
        const viewport = pane!.querySelector('.react-flow__viewport');
        const scale = viewport
          ? new DOMMatrixReadOnly(getComputedStyle(viewport).transform).a
          : 1;
        const fitted =
          scale >= 0.999 ||
          bottom - top >= share * area.height ||
          right - left >= share * area.width;
        return {
          box: [left, top, right, bottom, scale, area.width, area.height],
          fitted,
        };
      });
      // The drawings and their panes have to hold still for three reads (one
      // per frame) in a row.
      const key = JSON.stringify(state.map((s) => s.box));
      const w = window as unknown as {
        graphFitKey?: string;
        graphFitRun?: number;
      };
      w.graphFitRun = w.graphFitKey === key ? (w.graphFitRun ?? 0) + 1 : 0;
      w.graphFitKey = key;
      return w.graphFitRun >= 3 && state.every((s) => s.fitted);
    },
    FITTED_SHARE,
    { polling: 'raf', timeout: 15_000 },
  );
}

/**
 * Saves a full-page PNG as `e2e/screenshots/<name>.png`, rendered with the
 * bundled fonts, with animations and the caret frozen and the pointer moved off
 * the page, so repeated runs match. A drawing on the page is fitted first.
 */
export async function saveFullPageScreenshot(
  page: Page,
  name: string,
): Promise<void> {
  await waitForFonts(page);
  await waitForGraphFit(page);
  // A button that was just clicked and is now off shows its reason in a tooltip
  // while the pointer is over it, which comes up a moment later or not.
  await page.mouse.move(0, 0);
  await page.screenshot({
    path: path.join(SCREENSHOT_DIR, `${name}.png`),
    fullPage: true,
    animations: 'disabled',
    caret: 'hide',
  });
}
