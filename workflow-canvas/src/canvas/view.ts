// SPDX-License-Identifier: Apache-2.0
import { tallestGraphHeight } from '../graph';

/** The height of the canvas, in pixels. */
export const CANVAS_HEIGHT = 560;
/** The share of the canvas left empty on each side when the graph is fitted. */
export const FIT_PADDING = 0.12;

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
 * The smallest zoom. It is derived from the tallest graph the contract
 * allows, the intent and 40 stage cards with a run drawn on them, rather than
 * chosen: a card that grows then lowers the floor with it instead of clipping
 * the bottom stages.
 */
export const MIN_ZOOM = zoomToFit(tallestGraphHeight()) * ZOOM_FLOOR_MARGIN;
