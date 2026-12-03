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
    for (const type of [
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
    ]) {
      expect(inTextField(element(`<input type="${type}" />`))).toBe(true);
    }
  });

  it('says no for an input that is pressed rather than typed into', () => {
    for (const type of [
      'button',
      'checkbox',
      'color',
      'file',
      'radio',
      'range',
      'reset',
      'submit',
    ]) {
      expect(inTextField(element(`<input type="${type}" />`))).toBe(false);
    }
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
