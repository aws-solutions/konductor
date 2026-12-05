// SPDX-License-Identifier: Apache-2.0
import { tallestGraphHeight } from '../graph';

/** The height of the canvas, in pixels. */
export const CANVAS_HEIGHT = 560;
/** The share of the canvas left empty on each side when the graph is fitted. */
export const FIT_PADDING = 0.12;

/** The size of the map of the whole drawing, in pixels. */
export const MINIMAP_SIZE = { width: 148, height: 104 } as const;

/** The gap the map keeps from the edges of the drawing pane, in pixels. */
const MINIMAP_MARGIN = 15;

/**
 * The room the map of the drawing takes in the bottom right corner, with the
 * gap that keeps a card clear of it. A fit leaves this much on the right, so
 * no card, and no data port of one, ends up under the map.
 */
export const MINIMAP_GUTTER =
  MINIMAP_SIZE.width + MINIMAP_MARGIN + MINIMAP_MARGIN;

/** How a fit places the drawing: the share on three sides, the map's room on the right. */
export const FIT_OPTIONS = {
  padding: {
    top: FIT_PADDING,
    bottom: FIT_PADDING,
    left: FIT_PADDING,
    right: `${MINIMAP_GUTTER}px`,
  },
  maxZoom: 1,
} as const;

/**
 * The zoom at which a graph `graphHeight` pixels tall fits the canvas, with
 * the padding the fit leaves above and below it.
 */
export function zoomToFit(graphHeight: number): number {
  return CANVAS_HEIGHT / (graphHeight * (1 + 2 * FIT_PADDING));
}

// How far under the zoom the tallest graph needs the floor sits, so rounding
// in the fit cannot leave a node outside the canvas.
const ZOOM_FLOOR_MARGIN = 0.95;

/**
 * How far from the end of an arrow a drag can start and still take that end,
 * rather than drawing a new arrow. The run-order dot's hit box reaches 4
 * pixels past the card above the in dot and 12 below the out dot, so React
 * Flow's own 10 pixels would leave no band beyond the out dot.
 */
export const RECONNECT_RADIUS = 20;

/**
 * The smallest zoom. It is derived from the tallest graph the contract
 * allows, the intent and 40 stage cards with a run drawn on them, rather than
 * chosen: a card that grows then lowers the floor with it instead of clipping
 * the bottom stages.
 */
export const MIN_ZOOM = zoomToFit(tallestGraphHeight()) * ZOOM_FLOOR_MARGIN;
