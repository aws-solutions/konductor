// SPDX-License-Identifier: Apache-2.0
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DRAG_HINT } from '../canvas/port-hints';
import { ComponentsTray } from './ComponentsTray';

const AGENTS = [
  { id: 'k-developer', summary: 'Backend and frontend code' },
  { id: 'k-architect', summary: 'System designs' },
];

function tray(over: Partial<Parameters<typeof ComponentsTray>[0]> = {}) {
  render(
    <ComponentsTray
      agents={AGENTS}
      disabled={false}
      disabledReason="A stage can be added to this recipe."
      onAdd={vi.fn()}
      {...over}
    />,
  );
}

describe('the components tray', () => {
  it('says how to use a card, once, and points every card at it', () => {
    tray();

    expect(screen.getByTestId('tray-hint').textContent).toBe(DRAG_HINT);
    for (const { id } of AGENTS) {
      const card = screen.getByRole('button', {
        name: new RegExp(`\\b${id}\\b`),
      });
      expect(card.getAttribute('title')).toBe(DRAG_HINT);
      expect(card.getAttribute('aria-describedby')).toBe(
        screen.getByTestId('tray-hint').id,
      );
    }
  });

  it('gives every card a grip and makes it draggable', () => {
    tray();

    for (const { id } of AGENTS) {
      expect(screen.getByTestId(`component-grip-${id}`)).toBeTruthy();
      expect(
        screen
          .getByRole('button', { name: new RegExp(`\\b${id}\\b`) })
          .getAttribute('draggable'),
      ).toBe('true');
    }
  });

  it('stays on the page, greyed, and says why when it cannot add', () => {
    tray({ disabled: true, disabledReason: 'A recipe has at most 40 stages.' });

    expect(screen.getByTestId('components-tray').dataset.dead).toBe('true');
    expect(screen.getByTestId('tray-hint').textContent).toBe(
      'A recipe has at most 40 stages.',
    );
    expect(
      screen
        .getByRole('button', { name: /k-developer/ })
        .getAttribute('draggable'),
    ).toBe('false');
  });

  it('leaves the reason to the banner when quiet, but keeps it on the cards', () => {
    tray({ disabled: true, disabledReason: 'Save first.', quiet: true });

    expect(screen.queryByTestId('tray-hint')).toBeNull();
    const card = screen.getByRole('button', { name: /k-developer/ });
    expect(card.getAttribute('title')).toBe('Save first.');
    const described = card.getAttribute('aria-describedby') ?? '';
    for (const id of described.split(' ').filter(Boolean)) {
      expect(document.getElementById(id)).not.toBeNull();
    }
  });

  it('keeps the drag hint when quiet while it can add', () => {
    tray({ quiet: true });

    expect(screen.getByTestId('tray-hint').textContent).toBe(DRAG_HINT);
  });
});

describe('the stages for a person in the tray', () => {
  const GATES = ['human_review', 'human_input'] as const;

  it('offers none unless the server describes them', () => {
    tray();

    expect(screen.queryByText('Stages for a person')).toBeNull();
    expect(screen.queryByRole('button', { name: /Human review/ })).toBeNull();
  });

  it('hands the id of the gate to onAdd on a press', () => {
    const onAdd = vi.fn();
    tray({ gates: GATES, onAdd });

    fireEvent.click(screen.getByRole('button', { name: /Human review/ }));
    fireEvent.click(screen.getByRole('button', { name: /Human input/ }));

    expect(onAdd.mock.calls).toEqual([['human_review'], ['human_input']]);
  });

  it('gives a gate a grip, makes it draggable, and carries its id in the drag', () => {
    tray({ gates: GATES });
    const card = screen.getByRole('button', { name: /Human input/ });
    const data = new Map<string, string>();

    expect(screen.getByTestId('component-grip-human_input')).toBeTruthy();
    expect(card.getAttribute('draggable')).toBe('true');
    fireEvent.dragStart(card, {
      dataTransfer: { setData: (k: string, v: string) => data.set(k, v) },
    });
    expect([...data.values()]).toEqual(['human_input']);
  });

  it('is greyed with the agents when no stage can be added', () => {
    tray({ gates: GATES, disabled: true });

    expect(
      screen
        .getByRole('button', { name: /Human review/ })
        .getAttribute('draggable'),
    ).toBe('false');
  });
});
