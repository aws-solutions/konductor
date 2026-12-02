// SPDX-License-Identifier: Apache-2.0

/**
 * Whether a key landed in something a person types into. A shortcut of the
 * page stays out of those: inside a text box the box's own keys win, and its
 * undo takes back the keystrokes rather than the last change of the recipe.
 */
export function inTextField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  return target.tagName === 'INPUT' || target.tagName === 'TEXTAREA';
}
