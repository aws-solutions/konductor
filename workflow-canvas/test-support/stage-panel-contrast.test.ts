// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { AA_TEXT, contrastRatio } from '../src/theme/contrast.ts';
import { colorsOf, type ThemeMode } from '../src/theme/tokens.ts';
import { COLOUR_LITERAL, HEX_COLOUR, readStyleSheet } from './css-variables.ts';

const sheet = readStyleSheet(
  new URL('../src/execution/stage-panel.css', import.meta.url),
);
const LIGHT_BLOCK = '.wf-stage-panel';
const DARK_BLOCK = ":root[data-theme='dark'] .wf-stage-panel";

const light = sheet.declarations(LIGHT_BLOCK);
const MODES: [ThemeMode, Record<string, string>][] = [
  ['light', light],
  ['dark', { ...light, ...sheet.declarations(DARK_BLOCK) }],
];

describe.each(MODES)('stage-panel.css colours in %s', (mode, v) => {
  const ratio = (a: string, b: string) => contrastRatio(v[a]!, v[b]!);

  it('keeps the keys of the stage and the notes beside them readable', () => {
    for (const text of [
      '--wf-stage-panel-text',
      '--wf-stage-panel-text-muted',
    ]) {
      expect(ratio(text, '--wf-stage-panel-bg')).toBeGreaterThanOrEqual(
        AA_TEXT,
      );
    }
  });

  it('uses the colours of the theme module, and names every one it uses', () => {
    const c = colorsOf(mode);

    expect(v).toEqual({
      '--wf-stage-panel-bg': c.surface,
      '--wf-stage-panel-text': c.text,
      '--wf-stage-panel-text-muted': c.textMuted,
    });
  });
});

describe('stage-panel.css', () => {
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
});
