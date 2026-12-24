// SPDX-License-Identifier: Apache-2.0
import createWrapper from '@cloudscape-design/components/test-utils/dom';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { LoopPanel } from './LoopPanel';

const ENTRIES = [
  { id: 's1', name: 'write' },
  { id: 's2', name: 'review' },
];

describe('the loop controls of a stage', () => {
  it('keeps max_iterations and on_exhausted off while on_fail is None', () => {
    render(<LoopPanel loop={{ entries: ENTRIES }} onChange={vi.fn()} />);
    expect(
      (
        screen.getByRole('spinbutton', {
          name: 'max_iterations',
        }) as HTMLInputElement
      ).disabled,
    ).toBe(true);
    expect(screen.getAllByText('Pick a stage for on_fail first.')).toHaveLength(
      2,
    );
  });

  it('shows the default as a placeholder and writes every whole number typed', () => {
    const onChange = vi.fn();
    render(
      <LoopPanel
        loop={{ entries: ENTRIES, loop: { entry: 's1' } }}
        onChange={onChange}
      />,
    );
    const field = screen.getByRole('spinbutton', { name: 'max_iterations' });
    expect(field.getAttribute('placeholder')).toBe('3');
    fireEvent.change(field, { target: { value: '25' } });
    // The check of the text reports it, which holds Save back.
    expect(onChange).toHaveBeenLastCalledWith({
      entry: 's1',
      maxIterations: 25,
    });
    expect(screen.getAllByText('A whole number from 2 to 20.')).not.toEqual([]);
    fireEvent.change(field, { target: { value: '' } });
    expect(onChange).toHaveBeenLastCalledWith({ entry: 's1' });
  });

  it('keeps a text that is no whole number as typed once the draft holds it', () => {
    const loop = { entries: ENTRIES, loop: { entry: 's1' } };
    const { rerender } = render(<LoopPanel loop={loop} onChange={vi.fn()} />);
    const field = screen.getByRole('spinbutton', {
      name: 'max_iterations',
    }) as HTMLInputElement;
    fireEvent.change(field, { target: { value: '2.5' } });
    rerender(
      <LoopPanel
        loop={{ ...loop, loop: { entry: 's1', maxIterations: Number.NaN } }}
        onChange={vi.fn()}
      />,
    );
    expect(field.value).toBe('2.5');
    expect(screen.getAllByText('A whole number from 2 to 20.')).not.toEqual([]);
  });

  it('shows an on_fail that names no stage before this one as written, and None takes it out', () => {
    const onChange = vi.fn();
    render(
      <LoopPanel
        loop={{
          entries: ENTRIES,
          loop: { entry: '', entryName: 'later', maxIterations: 4 },
        }}
        onChange={onChange}
      />,
    );
    const label = 'later (not a stage before this one)';
    expect(screen.getByText(label)).toBeTruthy();
    const select = createWrapper().findSelect()!;
    select.openDropdown();
    select.selectOption(1);
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });

  it('drops the written name when a real stage is picked', () => {
    const onChange = vi.fn();
    render(
      <LoopPanel
        loop={{
          entries: ENTRIES,
          loop: { entry: '', entryName: 'later', maxIterations: 4 },
        }}
        onChange={onChange}
      />,
    );
    const select = createWrapper().findSelect()!;
    select.openDropdown();
    select.selectOption(3);
    expect(onChange).toHaveBeenLastCalledWith({
      entry: 's1',
      maxIterations: 4,
    });
  });

  it('shows the range error on a fresh mount while the draft holds no number', () => {
    render(
      <LoopPanel
        loop={{
          entries: ENTRIES,
          loop: { entry: 's1', maxIterations: Number.NaN },
        }}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getAllByText('A whole number from 2 to 20.')).not.toEqual([]);
  });
});

describe('the loop controls of a review', () => {
  it('offers halt alone for on_exhausted when the stage can only halt', () => {
    const { container } = render(
      <LoopPanel
        loop={{ entries: ENTRIES, loop: { entry: 's1' }, haltOnly: true }}
        onChange={vi.fn()}
      />,
    );

    const buttons = [...container.querySelectorAll('button')];
    const choice = buttons.find((button) => button.textContent === 'continue');
    expect(choice?.hasAttribute('disabled')).toBe(true);
    expect(
      screen.getByText(
        'A person decides a review, so a run cannot go on past a rejection.',
      ),
    ).toBeTruthy();
  });

  it('offers continue as well for any other stage with a loop', () => {
    const { container } = render(
      <LoopPanel
        loop={{ entries: ENTRIES, loop: { entry: 's1' } }}
        onChange={vi.fn()}
      />,
    );

    const buttons = [...container.querySelectorAll('button')];
    const choice = buttons.find((button) => button.textContent === 'continue');
    expect(choice?.hasAttribute('disabled')).toBe(false);
    expect(screen.queryByText(/A person decides a review/)).toBeNull();
  });
});
