// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { AA_GRAPHIC, AA_TEXT, contrastRatio } from '../src/theme/contrast.ts';
import { colorsOf, RADIUS, type ThemeMode } from '../src/theme/tokens.ts';
import { COLOUR_LITERAL, HEX_COLOUR, readStyleSheet } from './css-variables.ts';

const sheet = readStyleSheet(
  new URL('../src/execution/stages-list.css', import.meta.url),
);
const LIGHT_BLOCK = '.wf-stages-list';
const DARK_BLOCK = ":root[data-theme='dark'] .wf-stages-list";

const light = sheet.declarations(LIGHT_BLOCK);
const MODES: [ThemeMode, Record<string, string>][] = [
  ['light', light],
  ['dark', { ...light, ...sheet.declarations(DARK_BLOCK) }],
];

describe.each(MODES)('stages-list.css colours in %s', (mode, v) => {
  const ratio = (a: string, b: string) => contrastRatio(v[a]!, v[b]!);

  it('keeps the name, the latest line and the time of a row readable', () => {
    for (const text of ['--wf-stages-text', '--wf-stages-text-muted']) {
      expect(ratio(text, '--wf-stages-row-bg')).toBeGreaterThanOrEqual(AA_TEXT);
      expect(ratio(text, '--wf-stages-bg')).toBeGreaterThanOrEqual(AA_TEXT);
    }
  });

  it('keeps the edge of a row visible on the panel it sits in', () => {
    expect(ratio('--wf-stages-edge', '--wf-stages-bg')).toBeGreaterThanOrEqual(
      AA_GRAPHIC,
    );
  });

  it('keeps every state word readable, the attention one included', () => {
    for (const state of [
      '--wf-stages-work',
      '--wf-stages-pass',
      '--wf-stages-stop',
      '--wf-stages-attention',
    ]) {
      expect(ratio(state, '--wf-stages-row-bg')).toBeGreaterThanOrEqual(
        AA_TEXT,
      );
    }
  });

  it('keeps the outline of the waiting row visible against the panel', () => {
    expect(
      ratio('--wf-stages-attention', '--wf-stages-bg'),
    ).toBeGreaterThanOrEqual(AA_GRAPHIC);
  });

  it('uses the colours of the theme module, and names every one it uses', () => {
    const c = colorsOf(mode);

    expect(v).toEqual({
      '--wf-stages-bg': c.surface,
      '--wf-stages-row-bg': c.surfaceAlt,
      '--wf-stages-text': c.text,
      '--wf-stages-text-muted': c.textMuted,
      '--wf-stages-edge': c.control,
      '--wf-stages-work': c.link,
      '--wf-stages-pass': c.success,
      '--wf-stages-stop': c.error,
      '--wf-stages-attention': c.warning,
    });
  });
});

describe('stages-list.css', () => {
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

  it('uses the small radius of the theme module for a row', () => {
    expect(sheet.block('.wf-stages-row')).toContain(
      `border-radius: ${RADIUS.small}`,
    );
  });
});
