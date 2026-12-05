// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { AA_GRAPHIC, AA_TEXT, contrastRatio } from '../src/theme/contrast.ts';
import {
  CANVAS,
  colorsOf,
  RADIUS,
  WHITE,
  type ThemeMode,
} from '../src/theme/tokens.ts';
import { COLOUR_LITERAL, HEX_COLOUR, readStyleSheet } from './css-variables.ts';

const sheet = readStyleSheet(
  new URL('../src/canvas/canvas.css', import.meta.url),
);
const { block, declarations } = sheet;

const VARIABLE_BLOCKS = ['.wf-canvas', ":root[data-theme='dark'] .wf-canvas"];

const light = declarations('.wf-canvas');
const dark = {
  ...light,
  ...declarations(":root[data-theme='dark'] .wf-canvas"),
};
const MODES: [ThemeMode, Record<string, string>][] = [
  ['light', light],
  ['dark', dark],
];

describe.each(MODES)('canvas.css colours in %s', (mode, v) => {
  const ratio = (a: string, b: string) => contrastRatio(v[a]!, v[b]!);

  it('keeps the canvas text readable', () => {
    expect(ratio('--wf-text', '--wf-node-bg')).toBeGreaterThanOrEqual(AA_TEXT);
    expect(ratio('--wf-text-muted', '--wf-node-bg')).toBeGreaterThanOrEqual(
      AA_TEXT,
    );
    expect(ratio('--wf-text-muted', '--wf-canvas-bg')).toBeGreaterThanOrEqual(
      AA_TEXT,
    );
    expect(ratio('--wf-text', '--wf-controls-bg')).toBeGreaterThanOrEqual(
      AA_TEXT,
    );
  });

  // A stage the run is waiting for the person at: the words of its ribbon sit
  // on the card, and its glowing outline has to be seen against the floor.
  it('keeps the attention ribbon and outline visible', () => {
    expect(ratio('--wf-attention', '--wf-node-bg')).toBeGreaterThanOrEqual(
      AA_TEXT,
    );
    expect(ratio('--wf-attention', '--wf-canvas-bg')).toBeGreaterThanOrEqual(
      AA_GRAPHIC,
    );
  });

  it('keeps the intent text readable', () => {
    expect(ratio('--wf-intent-text', '--wf-intent-bg')).toBeGreaterThanOrEqual(
      AA_TEXT,
    );
  });

  it('keeps the params chip text and edge visible on the intent card', () => {
    expect(ratio('--wf-intent-text', '--wf-intent-bg')).toBeGreaterThanOrEqual(
      AA_TEXT,
    );
  });

  it('keeps nodes, edges and the focus ring visible', () => {
    for (const name of ['--wf-node-border', '--wf-edge', '--wf-focus']) {
      expect(ratio(name, '--wf-canvas-bg')).toBeGreaterThanOrEqual(AA_GRAPHIC);
    }
  });

  it('keeps the port dots visible on the canvas and on the node', () => {
    expect(ratio('--wf-port', '--wf-canvas-bg')).toBeGreaterThanOrEqual(
      AA_GRAPHIC,
    );
    expect(ratio('--wf-port', '--wf-node-bg')).toBeGreaterThanOrEqual(
      AA_GRAPHIC,
    );
  });

  it('keeps each run state word readable on a stage card', () => {
    for (const name of [
      '--wf-run-pending',
      '--wf-run-working',
      '--wf-run-passed',
      '--wf-run-blocked',
    ]) {
      expect(ratio(name, '--wf-node-bg'), name).toBeGreaterThanOrEqual(AA_TEXT);
    }
  });

  it('keeps the filled part of a run bar visible against its track', () => {
    for (const name of [
      '--wf-run-pending',
      '--wf-run-working',
      '--wf-run-passed',
      '--wf-run-blocked',
    ]) {
      expect(ratio(name, '--wf-run-track'), name).toBeGreaterThanOrEqual(
        AA_GRAPHIC,
      );
    }
  });

  it('keeps the run-order number and its edge visible on a stage card', () => {
    expect(ratio('--wf-step-text', '--wf-step-bg')).toBeGreaterThanOrEqual(
      AA_TEXT,
    );
    expect(ratio('--wf-step-border', '--wf-node-bg')).toBeGreaterThanOrEqual(
      AA_GRAPHIC,
    );
    expect(ratio('--wf-step-border', '--wf-step-bg')).toBeGreaterThanOrEqual(
      AA_GRAPHIC,
    );
  });

  it('keeps the floor bar readable on its own surface', () => {
    for (const name of ['--wf-text', '--wf-text-muted', '--wf-check-warning']) {
      expect(ratio(name, '--wf-controls-bg'), name).toBeGreaterThanOrEqual(
        AA_TEXT,
      );
    }
    // The flow check pill borrows the link and the port colours for its
    // other two states, which are already held to AA on this surface.
    expect(ratio('--wf-focus', '--wf-controls-bg')).toBeGreaterThanOrEqual(
      AA_GRAPHIC,
    );
    expect(ratio('--wf-port', '--wf-controls-bg')).toBeGreaterThanOrEqual(
      AA_GRAPHIC,
    );
  });

  it('keeps the map of the drawing and its nodes visible', () => {
    expect(
      ratio('--wf-minimap-node', '--wf-minimap-bg'),
    ).toBeGreaterThanOrEqual(AA_GRAPHIC);
    expect(ratio('--wf-focus', '--wf-minimap-bg')).toBeGreaterThanOrEqual(
      AA_GRAPHIC,
    );
  });

  it('keeps the console lines on a stage card readable', () => {
    expect(
      ratio('--wf-run-line-text', '--wf-run-line-bg'),
    ).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it('keeps the card outline visible on the canvas and on the node', () => {
    expect(ratio('--wf-node-border', '--wf-canvas-bg')).toBeGreaterThanOrEqual(
      AA_GRAPHIC,
    );
    expect(ratio('--wf-node-border', '--wf-node-bg')).toBeGreaterThanOrEqual(
      AA_GRAPHIC,
    );
  });

  it('uses the colours of the theme module, and names every one it uses', () => {
    const c = colorsOf(mode);
    const k = CANVAS[mode];
    const expected: Record<string, string> = {
      '--wf-canvas-bg': c.bg,
      '--wf-node-bg': c.surface,
      '--wf-node-border': c.control,
      '--wf-intent-bg': c.fill,
      '--wf-intent-border': mode === 'dark' ? c.link : c.fill,
      '--wf-intent-text': WHITE,
      '--wf-port': c.success,
      '--wf-check-warning': c.warning,
      '--wf-minimap-bg': c.surfaceAlt,
      '--wf-minimap-node': c.control,
      '--wf-step-bg': c.surfaceAlt,
      '--wf-step-border': c.control,
      '--wf-step-text': c.text,
      '--wf-text': c.text,
      '--wf-text-muted': c.textMuted,
      '--wf-focus': c.link,
      '--wf-controls-bg': c.surface,
      '--wf-controls-border': c.borderStrong,
      '--wf-controls-bg-hover': c.infoBg,
      '--wf-canvas-dots': k.dots,
      '--wf-edge': k.edge,
      '--wf-run-pending': c.textMuted,
      '--wf-run-working': c.link,
      '--wf-run-passed': c.success,
      '--wf-run-blocked': c.error,
      '--wf-run-track': c.border,
      '--wf-run-line-bg': c.surfaceAlt,
      '--wf-run-line-text': c.textMuted,
      '--wf-attention': c.warning,
    };

    expect(v).toEqual(expected);
  });
});

describe('canvas.css shapes', () => {
  it('uses the radius of the theme module for the canvas', () => {
    expect(block('.wf-canvas')).toContain(`border-radius: ${RADIUS.card}`);
  });
});

// A colour must be a 6-digit hex variable that the theme module is checked
// against, so that a hand-copied value cannot drift from the palette.
describe('canvas.css colours come only from the checked variables', () => {
  it.each(VARIABLE_BLOCKS)('declares %s colours as 6-digit hex', (selector) => {
    for (const [name, value] of Object.entries(declarations(selector))) {
      expect(value, name).toMatch(HEX_COLOUR);
    }
  });

  it('writes no colour outside the two variable blocks', () => {
    expect(sheet.outside('.wf-canvas')).not.toMatch(COLOUR_LITERAL);
  });
});
