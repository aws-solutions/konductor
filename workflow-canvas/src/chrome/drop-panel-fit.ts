// SPDX-License-Identifier: Apache-2.0

/** The room kept free between a drop panel and each edge of the window. */
const PANEL_EDGE = 8;

/**
 * The least height a panel is given, so a button near the foot of the window
 * opens a panel the page scrolls to rather than one too short to hold a box.
 */
export const PANEL_MIN_HEIGHT = 160;

/** The widest a drop panel may be in a window of this width. */
export function panelMaxWidth(windowWidth: number): number {
  return windowWidth - 2 * PANEL_EDGE;
}

/**
 * How far right of the button's right edge a panel of this width has to sit
 * so its left edge stays inside the window: 0 when it fits where it opens.
 */
export function panelShift(buttonRight: number, panelWidth: number): number {
  return Math.max(0, PANEL_EDGE - (buttonRight - panelWidth));
}

/** The tallest a panel may be when its top edge is this far down the window. */
export function panelMaxHeight(panelTop: number, windowHeight: number): number {
  return Math.max(windowHeight - panelTop - PANEL_EDGE, PANEL_MIN_HEIGHT);
}
