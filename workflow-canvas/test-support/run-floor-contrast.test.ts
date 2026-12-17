// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { AA_GRAPHIC, AA_TEXT, contrastRatio } from '../src/theme/contrast.ts';
import { CANVAS_MIN_HEIGHT } from '../src/canvas/view.ts';
import { colorsOf, RADIUS, type ThemeMode } from '../src/theme/tokens.ts';
import { COLOUR_LITERAL, HEX_COLOUR, readStyleSheet } from './css-variables.ts';

const sheet = readStyleSheet(
  new URL('../src/execution/run-floor.css', import.meta.url),
);
const LIGHT_BLOCK = '.wf-floor';
const DARK_BLOCK = ":root[data-theme='dark'] .wf-floor";

const light = sheet.declarations(LIGHT_BLOCK);
const MODES: [ThemeMode, Record<string, string>][] = [
  ['light', light],
  ['dark', { ...light, ...sheet.declarations(DARK_BLOCK) }],
];

describe.each(MODES)('run-floor.css colours in %s', (mode, v) => {
  const ratio = (a: string, b: string) => contrastRatio(v[a]!, v[b]!);

  it('keeps the text of the stage detail readable', () => {
    for (const text of ['--wf-floor-text', '--wf-floor-text-muted']) {
      expect(ratio(text, '--wf-floor-bg')).toBeGreaterThanOrEqual(AA_TEXT);
    }
  });

  it('keeps the edge of the stage detail visible on the page', () => {
    expect(ratio('--wf-floor-edge', '--wf-floor-bg')).toBeGreaterThanOrEqual(
      AA_GRAPHIC,
    );
    expect(
      contrastRatio(v['--wf-floor-edge']!, colorsOf(mode).bg),
    ).toBeGreaterThanOrEqual(AA_GRAPHIC);
  });

  it('uses the colours of the theme module, and names every one it uses', () => {
    const c = colorsOf(mode);

    expect(v).toEqual({
      '--wf-floor-bg': c.surface,
      '--wf-floor-text': c.text,
      '--wf-floor-text-muted': c.textMuted,
      '--wf-floor-edge': c.control,
    });
  });
});

describe('run-floor.css', () => {
  it('declares its colours as 6-digit hex in the two variable blocks only', () => {
    for (const selector of [LIGHT_BLOCK, DARK_BLOCK]) {
      for (const [name, value] of Object.entries(
        sheet.declarations(selector),
      )) {
        expect(value, name).toMatch(HEX_COLOUR);
      }
    }
    expect(sheet.outside(LIGHT_BLOCK)).not.toMatch(COLOUR_LITERAL);
  });

  it('uses the small radius of the theme module, and no smooth scrolling', () => {
    expect(sheet.text).toContain(`border-radius: ${RADIUS.small}`);
    expect(sheet.text).not.toMatch(/scroll-behavior:\s*smooth/);
  });

  // The smallest zoom of the canvas is derived from CANVAS_MIN_HEIGHT, so a
  // drawing pane shorter than that cannot fit the tallest recipe the
  // contract allows: its lowest stages would fall outside the pane.
  it('never gives the drawing less height than the canvas is zoomed for', () => {
    const smallest = /height: clamp\((\d+)px/.exec(sheet.block(LIGHT_BLOCK));
    expect(smallest, 'the floor declares its smallest height').not.toBeNull();
    expect(Number(smallest?.[1])).toBeGreaterThanOrEqual(CANVAS_MIN_HEIGHT);
  });
});
