// SPDX-License-Identifier: Apache-2.0

/** The width of each node kind. The intent is wider than a stage card. */
export const NODE_WIDTH = { intent: 360, stage: 300 } as const;
/** The height of each kind of node, as the node components draw them. */
export const NODE_HEIGHT = { intent: 112, stage: 108 } as const;
/** The empty space between one node and the next. */
export const NODE_GAP = 56;
/**
 * The extra height a stage card takes while a run is drawn on it: its state
 * word, its bar and the last of its console lines.
 */
export const RUN_BLOCK_HEIGHT = 92;

/** The height of a stage card, with the run block when a run is drawn on it. */
export function stageCardHeight(withRun: boolean): number {
  return NODE_HEIGHT.stage + (withRun ? RUN_BLOCK_HEIGHT : 0);
}

/**
 * The most stages a workflow may have: `api/openapi.yaml` gives
 * `WorkflowView.stages` `maxItems: 40`. The layout keeps the tallest graph it
 * must fit from this. The editor has the same limit as `MAX_STAGES` in
 * `designer/core/draft.ts`, which the graph core may not import, and a test
 * holds the two to one number.
 */
export const MAX_LAYOUT_STAGES = 40;

/**
 * The height of the tallest graph the contract allows: the intent and
 * `MAX_LAYOUT_STAGES` stage cards with a run drawn on them, which are the
 * tallest cards there are. The canvas takes its zoom floor from this, so a
 * card that grows cannot leave the bottom stages outside the view.
 */
export function tallestGraphHeight(): number {
  return (
    NODE_HEIGHT.intent + MAX_LAYOUT_STAGES * (stageCardHeight(true) + NODE_GAP)
  );
}

/**
 * Places the items in one column, in order, centred on x = 0, with `NODE_GAP`
 * between them. Each item keeps its width and gains its position.
 */
export function stackDown<
  T extends { readonly width: number; readonly height: number },
>(items: readonly T[]) {
  let top = 0;
  return items.map((item) => {
    const placed = {
      ...item,
      position: { x: -item.width / 2, y: top },
      // A card draws at exactly the size it is placed at, so the size is
      // stated here rather than left to the canvas to find. A canvas handed a
      // node whose size it is not told throws away the bounds of that node's
      // ports and draws no edge from them until it has measured the card
      // again, which shows as the run-order edges blinking out whenever the
      // drawing is rebuilt.
      measured: { width: item.width, height: item.height },
    };
    top += item.height + NODE_GAP;
    return placed;
  });
}
