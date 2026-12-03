// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { inTextField } from './in-text-field';

function element(html: string): HTMLElement {
  const host = document.createElement('div');
  host.innerHTML = html;
  return host.firstElementChild as HTMLElement;
}

describe('inTextField', () => {
  it('says yes for the boxes a person types into', () => {
    expect(inTextField(element('<input />'))).toBe(true);
    expect(inTextField(element('<textarea></textarea>'))).toBe(true);
  });

  it('says yes for anything made editable in place', () => {
    const box = element('<div contenteditable="true"></div>');

    expect(inTextField(box)).toBe(true);
  });

  it('says no for a button, a card and nothing at all', () => {
    expect(inTextField(element('<button>Undo</button>'))).toBe(false);
    expect(inTextField(element('<div class="wf-node-stage"></div>'))).toBe(
      false,
    );
    expect(inTextField(null)).toBe(false);
  });
});
