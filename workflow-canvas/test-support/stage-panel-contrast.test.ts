// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { AA_GRAPHIC, AA_TEXT, contrastRatio } from '../src/theme/contrast.ts';
import { colorsOf, RADIUS, type ThemeMode } from '../src/theme/tokens.ts';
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

  it('keeps the tiles of the Agent tab readable on their own surface', () => {
    for (const text of [
      '--wf-stage-panel-text',
      '--wf-stage-panel-text-muted',
    ]) {
      expect(ratio(text, '--wf-stage-panel-tile')).toBeGreaterThanOrEqual(
        AA_TEXT,
      );
    }
    expect(
      ratio('--wf-stage-panel-edge', '--wf-stage-panel-tile'),
    ).toBeGreaterThanOrEqual(AA_GRAPHIC);
  });

  it('keeps the words of the state pill readable in each of its colours', () => {
    for (const state of [
      '--wf-stage-panel-work',
      '--wf-stage-panel-pass',
      '--wf-stage-panel-stop',
    ]) {
      expect(ratio(state, '--wf-stage-panel-bg')).toBeGreaterThanOrEqual(
        AA_TEXT,
      );
    }
  });

  it('draws its own surface and an edge visible on the page', () => {
    expect(sheet.block(LIGHT_BLOCK)).toContain(
      'background: var(--wf-stage-panel-bg)',
    );
    expect(sheet.block(LIGHT_BLOCK)).toContain(
      'border: 1px solid var(--wf-stage-panel-edge)',
    );
    expect(
      contrastRatio(v['--wf-stage-panel-edge']!, colorsOf(mode).bg),
    ).toBeGreaterThanOrEqual(AA_GRAPHIC);
  });

  it('uses the colours of the theme module, and names every one it uses', () => {
    const c = colorsOf(mode);

    expect(v).toEqual({
      '--wf-stage-panel-bg': c.surface,
      '--wf-stage-panel-tile': c.surfaceAlt,
      '--wf-stage-panel-text': c.text,
      '--wf-stage-panel-text-muted': c.textMuted,
      '--wf-stage-panel-edge': c.control,
      '--wf-stage-panel-work': c.link,
      '--wf-stage-panel-pass': c.success,
      '--wf-stage-panel-stop': c.error,
    });
  });
});

describe('stage-panel.css', () => {
  it('uses the small radius of the theme module for its shell', () => {
    expect(sheet.block('.wf-stage-panel')).toContain(
      `border-radius: ${RADIUS.small}`,
    );
  });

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
