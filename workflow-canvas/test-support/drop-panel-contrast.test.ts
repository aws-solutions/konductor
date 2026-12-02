// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { AA_GRAPHIC, AA_TEXT, contrastRatio } from '../src/theme/contrast.ts';
import { BAND, colorsOf, RADIUS, type ThemeMode } from '../src/theme/tokens.ts';
import { COLOUR_LITERAL, HEX_COLOUR, readStyleSheet } from './css-variables.ts';

const sheet = readStyleSheet(
  new URL('../src/chrome/drop-panel.css', import.meta.url),
);
const LIGHT_BLOCK = '.wf-drop-panel';
const DARK_BLOCK = ":root[data-theme='dark'] .wf-drop-panel";

const light = sheet.declarations(LIGHT_BLOCK);
const MODES: [ThemeMode, Record<string, string>][] = [
  ['light', light],
  ['dark', { ...light, ...sheet.declarations(DARK_BLOCK) }],
];

describe.each(MODES)('drop-panel.css colours in %s', (mode, v) => {
  it('keeps the labels and the values of the panel readable', () => {
    expect(
      contrastRatio(v['--wf-drop-text']!, v['--wf-drop-bg']!),
    ).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it('keeps the edge of the panel visible against the header band it opens over', () => {
    expect(
      contrastRatio(v['--wf-drop-edge']!, BAND.background),
    ).toBeGreaterThanOrEqual(AA_GRAPHIC);
  });

  it('uses the colours of the theme module, and names every one it uses', () => {
    const c = colorsOf(mode);

    expect(v).toEqual({
      '--wf-drop-bg': mode === 'dark' ? c.surfaceAlt : c.surface,
      '--wf-drop-text': c.text,
      '--wf-drop-edge': c.control,
    });
  });
});

describe('drop-panel.css', () => {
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

  it('uses the card radius of the theme module for the panel', () => {
    expect(sheet.block(LIGHT_BLOCK)).toContain(`border-radius: ${RADIUS.card}`);
  });
});
