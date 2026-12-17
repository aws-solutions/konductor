// SPDX-License-Identifier: Apache-2.0

/**
 * The `type` values of an `<input>` that a person types into. A checkbox, a
 * radio and the other controls that are pressed rather than typed in hold no
 * keystrokes for a browser to take back, so the page's own Undo belongs
 * there. An `<input>` with no type, or an unknown one, reads as `text`.
 */
const TYPED_INPUT_TYPES = new Set([
  'date',
  'datetime-local',
  'email',
  'month',
  'number',
  'password',
  'search',
  'tel',
  'text',
  'time',
  'url',
  'week',
]);

/**
 * Whether a key landed in something a person types into. A shortcut of the
 * page stays out of those: inside a text box the box's own keys win, and its
 * undo takes back the keystrokes rather than the last change of the recipe.
 */
export function inTextField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  // The attribute is read as well as the property, because a DOM that does
  // not work out what is editable leaves the property false.
  if (target.isContentEditable) return true;
  if (target.getAttribute('contenteditable') === 'true') return true;
  if (target instanceof HTMLInputElement) {
    return TYPED_INPUT_TYPES.has(target.type);
  }
  return target.tagName === 'TEXTAREA';
}
