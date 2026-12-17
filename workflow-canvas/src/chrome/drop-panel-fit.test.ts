// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  PANEL_MIN_HEIGHT,
  panelMaxHeight,
  panelMaxWidth,
  panelShift,
} from './drop-panel-fit';

describe('panelMaxWidth', () => {
  it('keeps the room of the edge free on both sides', () => {
    expect(panelMaxWidth(375)).toBe(359);
  });
});

describe('panelShift', () => {
  it('leaves a panel that fits under its button where it opens', () => {
    expect(panelShift(1256, 370)).toBe(0);
  });

  it('slides a panel right so its left edge stays inside the window', () => {
    expect(panelShift(320, 370)).toBe(58);
  });
});

describe('panelMaxHeight', () => {
  it('gives the panel the room under its top edge', () => {
    expect(panelMaxHeight(167, 420)).toBe(245);
  });

  it('gives a panel near the foot of the window a usable height', () => {
    expect(panelMaxHeight(406, 420)).toBe(PANEL_MIN_HEIGHT);
  });
});
