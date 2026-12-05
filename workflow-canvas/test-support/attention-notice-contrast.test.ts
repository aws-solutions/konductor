// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { AA_GRAPHIC, AA_TEXT, contrastRatio } from '../src/theme/contrast.ts';
import { colorsOf, RADIUS, type ThemeMode } from '../src/theme/tokens.ts';
import { COLOUR_LITERAL, HEX_COLOUR, readStyleSheet } from './css-variables.ts';

const sheet = readStyleSheet(
  new URL('../src/execution/attention-notice.css', import.meta.url),
);
const LIGHT_BLOCK = '.wf-attention-notice';
const DARK_BLOCK = ":root[data-theme='dark'] .wf-attention-notice";

const light = sheet.declarations(LIGHT_BLOCK);
const MODES: [ThemeMode, Record<string, string>][] = [
  ['light', light],
  ['dark', { ...light, ...sheet.declarations(DARK_BLOCK) }],
];

describe.each(MODES)('attention-notice.css colours in %s', (mode, v) => {
  const ratio = (a: string, b: string) => contrastRatio(v[a]!, v[b]!);

  it('keeps the sentence of the notice readable', () => {
    expect(
      ratio('--wf-attention-text', '--wf-attention-bg'),
    ).toBeGreaterThanOrEqual(AA_TEXT);
  });

  it('keeps the attention edge visible on the notice and on the bar it sits in', () => {
    expect(ratio('--wf-attention', '--wf-attention-bg')).toBeGreaterThanOrEqual(
      AA_GRAPHIC,
    );
    // The notice sits in the floor bar, which draws on the page's surface.
    expect(
      contrastRatio(v['--wf-attention']!, colorsOf(mode).surface),
    ).toBeGreaterThanOrEqual(AA_GRAPHIC);
  });

  it('uses the colours of the theme module, and names every one it uses', () => {
    const c = colorsOf(mode);

    expect(v).toEqual({
      '--wf-attention-bg': mode === 'dark' ? c.surfaceAlt : c.surface,
      '--wf-attention-text': c.text,
      '--wf-attention': c.warning,
    });
  });
});

describe('attention-notice.css', () => {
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

  it('uses the card radius of the theme module for the notice', () => {
    expect(sheet.block(LIGHT_BLOCK)).toContain(`border-radius: ${RADIUS.card}`);
  });
});
