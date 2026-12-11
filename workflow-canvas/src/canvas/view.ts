// SPDX-License-Identifier: Apache-2.0
import { getViewportForBounds, type Rect, type Viewport } from '@xyflow/react';
import { tallestGraphHeight } from '../graph';
import { DATA_LABEL_REACH } from './DataLoopEdge';

/**
 * The smallest height of the drawing pane, in pixels. The pane is as tall as
 * its view gives it room for, and never shorter than this.
 */
export const CANVAS_MIN_HEIGHT = 560;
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
 * The zoom at which a graph `graphHeight` pixels tall fits a pane of the
 * smallest height, with the padding the fit leaves above and below it.
 */
export function zoomToFit(graphHeight: number): number {
  return CANVAS_MIN_HEIGHT / (graphHeight * (1 + 2 * FIT_PADDING));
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
 * allows, the intent and 40 stage cards with a run drawn on them, in a pane of
 * the smallest height, rather than chosen: a card that grows then lowers the
 * floor with it instead of clipping the bottom stages, so Fit always shows
 * the whole graph.
 */
export const MIN_ZOOM = zoomToFit(tallestGraphHeight()) * ZOOM_FLOOR_MARGIN;

/**
 * The smallest zoom at which a Design drawing opens fitted whole. Below it
 * the 11.5px prompt line of a stage card draws smaller than 9px.
 */
export const READABLE_ZOOM = 0.8;

/**
 * Where a Design drawing of `graph` opens in a pane of `width` by `height`.
 * A graph that fits whole at `READABLE_ZOOM` or more, or that the width holds
 * no larger than its height does, gets no answer and is fitted whole. A
 * taller one is fitted to the width and shown from its top, moved
 * down only as far as the `picked` card needs to be in sight. The rest is
 * reached by panning.
 */
export function readableViewport(
  graph: Rect,
  width: number,
  height: number,
  picked?: Rect,
): Viewport | undefined {
  const fit = (bounds: Rect) =>
    getViewportForBounds(
      bounds,
      width,
      height,
      MIN_ZOOM,
      FIT_OPTIONS.maxZoom,
      FIT_OPTIONS.padding,
    );
  const whole = fit(graph);
  const across = fit({
    ...graph,
    width: graph.width + DATA_LABEL_REACH,
    height: 0,
  });
  if (whole.zoom >= READABLE_ZOOM || across.zoom <= whole.zoom) {
    return undefined;
  }
  const { zoom } = across;
  // The gap a fit leaves above and below the graph.
  const gap = (height - height / (1 + FIT_PADDING)) / 2;
  const y = gap - graph.y * zoom;
  const pickedBottom = picked ? (picked.y + picked.height) * zoom + y : 0;
  const below = Math.max(0, pickedBottom - (height - gap));
  return { x: across.x, y: y - below, zoom };
}
