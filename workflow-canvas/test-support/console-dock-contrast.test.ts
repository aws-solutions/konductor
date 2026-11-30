// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { AA_TEXT, contrastRatio } from '../src/theme/contrast.ts';
import { colorsOf, RADIUS, type ThemeMode } from '../src/theme/tokens.ts';
import { COLOUR_LITERAL, HEX_COLOUR, readStyleSheet } from './css-variables.ts';

const sheet = readStyleSheet(
  new URL('../src/execution/console-dock.css', import.meta.url),
);
const LIGHT_BLOCK = '.wf-dock';
const DARK_BLOCK = ":root[data-theme='dark'] .wf-dock";

const light = sheet.declarations(LIGHT_BLOCK);
const MODES: [ThemeMode, Record<string, string>][] = [
  ['light', light],
  ['dark', { ...light, ...sheet.declarations(DARK_BLOCK) }],
];

describe.each(MODES)('console-dock.css colours in %s', (mode, v) => {
  const ratio = (a: string, b: string) => contrastRatio(v[a]!, v[b]!);

  it('keeps the title of the dock and the notes beside it readable', () => {
    for (const text of ['--wf-dock-text', '--wf-dock-text-muted']) {
      expect(ratio(text, '--wf-dock-bg')).toBeGreaterThanOrEqual(AA_TEXT);
    }
  });

  it('uses the colours of the theme module, and names every one it uses', () => {
    const c = colorsOf(mode);

    expect(v).toEqual({
      '--wf-dock-bg': c.surface,
      '--wf-dock-text': c.text,
      '--wf-dock-text-muted': c.textMuted,
      '--wf-dock-edge': c.border,
    });
  });
});

describe('console-dock.css', () => {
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
});
