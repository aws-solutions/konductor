// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { AA_GRAPHIC, AA_TEXT, contrastRatio } from '../src/theme/contrast.ts';
import {
  AGENT_BADGES,
  RADIUS,
  WHITE,
  type ThemeMode,
} from '../src/theme/tokens.ts';
import { readStyleSheet } from './css-variables.ts';

const palette = readStyleSheet(
  new URL('../src/theme/agent-badges.css', import.meta.url),
).declarations(':root');
const card = readStyleSheet(
  new URL('../src/canvas/canvas.css', import.meta.url),
).text;
const tray = readStyleSheet(
  new URL('../src/designer-view/components-tray.css', import.meta.url),
).text;
const rows = readStyleSheet(
  new URL('../src/execution/stages-list.css', import.meta.url),
).text;

for (const mode of ['light', 'dark'] as const satisfies readonly ThemeMode[]) {
  describe(`agent badge palette in ${mode}`, () => {
    it('keeps every tray, card and row badge readable', () => {
      expect(palette['--wf-agent-text']).toBe(WHITE);
      for (const [index, color] of AGENT_BADGES.entries()) {
        expect(palette[`--wf-agent-${index}`]).toBe(color);
        expect(contrastRatio(WHITE, color)).toBeGreaterThanOrEqual(AA_TEXT);
        expect(card).toContain(`background: var(--wf-agent-${index})`);
        expect(tray).toContain(
          `--wf-component-color: var(--wf-agent-${index})`,
        );
        expect(rows).toContain(`background: var(--wf-agent-${index})`);
      }
    });

    // The glyph of the agent's kind is a shape rather than text, so it is
    // held to the 3:1 of a meaningful graphic on every badge colour it can
    // sit on. It is stroked in the badge's own text colour.
    it('keeps the kind glyph visible on every badge colour', () => {
      for (const color of AGENT_BADGES) {
        expect(contrastRatio(WHITE, color), color).toBeGreaterThanOrEqual(
          AA_GRAPHIC,
        );
      }
      expect(card).toContain('stroke: currentcolor');
    });
  });
}

describe('the components tray', () => {
  it('keeps the card radius on a row, where a button would be a pill', () => {
    expect(tray).toContain(`border-radius: ${RADIUS.card} !important`);
  });
});
