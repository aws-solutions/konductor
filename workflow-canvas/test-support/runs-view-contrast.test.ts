// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { AA_TEXT, contrastRatio } from '../src/theme/contrast.ts';
import { colorsOf, RADIUS, type ThemeMode } from '../src/theme/tokens.ts';
import { COLOUR_LITERAL, HEX_COLOUR, readStyleSheet } from './css-variables.ts';

const sheet = readStyleSheet(
  new URL('../src/runs-view/runs-view.css', import.meta.url),
);
const LIGHT_BLOCK = '.wf-runs';
const DARK_BLOCK = ":root[data-theme='dark'] .wf-runs";

const light = sheet.declarations(LIGHT_BLOCK);
const MODES: [ThemeMode, Record<string, string>][] = [
  ['light', light],
  ['dark', { ...light, ...sheet.declarations(DARK_BLOCK) }],
];

describe.each(MODES)('runs-view.css colours in %s', (mode, v) => {
  it('keeps every text colour readable on the list', () => {
    for (const text of [
      '--wf-runs-text',
      '--wf-runs-text-muted',
      '--wf-runs-running',
      '--wf-runs-passed',
      '--wf-runs-halted',
    ]) {
      expect(
        contrastRatio(v[text]!, v['--wf-runs-bg']!),
        text,
      ).toBeGreaterThanOrEqual(AA_TEXT);
    }
  });

  it('uses the colours of the theme module, and names every one it uses', () => {
    const c = colorsOf(mode);

    expect(v).toEqual({
      '--wf-runs-bg': c.surface,
      '--wf-runs-border': c.border,
      '--wf-runs-text': c.text,
      '--wf-runs-text-muted': c.textMuted,
      '--wf-runs-running': c.link,
      '--wf-runs-passed': c.success,
      '--wf-runs-halted': c.error,
    });
  });
});

describe('runs-view.css', () => {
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

  it('uses the small radius of the theme module for the list', () => {
    expect(sheet.block('.wf-runs-list')).toContain(
      `border-radius: ${RADIUS.small}`,
    );
  });
});
