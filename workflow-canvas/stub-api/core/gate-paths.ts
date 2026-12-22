// SPDX-License-Identifier: Apache-2.0
/**
 * The rules for the text and the paths of a gate, as the engine states them:
 * a person's text holds no control or format character, and a gate may not
 * write to a file that the engine or a tool loads by itself.
 */

// The Cf code points of Unicode 16 other than U+200C and U+200D, as the engine
// lists them, so the two loaders do not depend on the Unicode data of their
// runtimes.
const FORMAT_RANGES: readonly (readonly [number, number])[] = [
  [0x00ad, 0x00ad],
  [0x0600, 0x0605],
  [0x061c, 0x061c],
  [0x06dd, 0x06dd],
  [0x070f, 0x070f],
  [0x0890, 0x0891],
  [0x08e2, 0x08e2],
  [0x180e, 0x180e],
  [0x200b, 0x200b],
  [0x200e, 0x200f],
  [0x202a, 0x202e],
  [0x2060, 0x2064],
  [0x2066, 0x206f],
  [0xfeff, 0xfeff],
  [0xfff9, 0xfffb],
  [0x110bd, 0x110bd],
  [0x110cd, 0x110cd],
  [0x13430, 0x1343f],
  [0x1bca0, 0x1bca3],
  [0x1d173, 0x1d17a],
  [0xe0001, 0xe0001],
  [0xe0020, 0xe007f],
];

/** Whether a person's text may not hold the code point: Cc but tab and line feed, and Cf but U+200C and U+200D. */
export function isRefusedCodePoint(cp: number): boolean {
  if (cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f))
    return cp !== 0x09 && cp !== 0x0a;
  return FORMAT_RANGES.some(([from, to]) => cp >= from && cp <= to);
}

export function hasRefusedChar(text: string): boolean {
  for (const char of text) {
    if (isRefusedCodePoint(char.codePointAt(0) ?? 0)) return true;
  }
  return false;
}

/** The files that a tool loads by itself from a project, and the folders of such files. */
export const TOOL_CONFIG_FILES: readonly string[] = [
  '.claude/settings.json',
  '.claude/settings.local.json',
  '.mcp.json',
  '.kiro/settings/mcp.json',
];
export const TOOL_CONFIG_FOLDERS: readonly string[] = [
  '.kiro/agents',
  '.claude/agents',
  '.claude/commands',
  '.claude/hooks',
  '.claude/skills',
];

/**
 * Why a path may not be a gate output, or `undefined`. The path already
 * follows the path rules. Paths are compared without regard to case.
 */
export function gatePathProblem(path: string): string | undefined {
  if (hasRefusedChar(path))
    return 'holds a character that typed text cannot hold';
  const lower = path.toLowerCase();
  const segments = lower.split('/');
  if (segments.includes('.git')) return 'is inside a `.git` folder';
  if (segments[0] === '.konductor') return 'is inside the `.konductor` folder';
  if (
    TOOL_CONFIG_FILES.includes(lower) ||
    TOOL_CONFIG_FOLDERS.some((dir) => lower.startsWith(`${dir}/`))
  ) {
    return 'is a tool configuration file';
  }
  return undefined;
}
