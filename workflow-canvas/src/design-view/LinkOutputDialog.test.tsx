// SPDX-License-Identifier: Apache-2.0
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { OUTPUT_NAME_ERROR } from '../designer/core/outputs-text';
import { LinkOutputDialog, type LinkDialogValues } from './LinkOutputDialog';

function subject(values: LinkDialogValues) {
  const onError = vi.fn();
  const onChange = vi.fn();
  const view = render(
    <LinkOutputDialog
      sourceName="draft"
      targetName="review"
      outputs={[]}
      values={values}
      onChange={onChange}
      onCancel={vi.fn()}
      onConfirm={vi.fn()}
      onError={onError}
    />,
  );
  return { ...view, onError, onChange };
}

const dialog = () => screen.getByTestId('link-output-dialog');
const field = (name: string) =>
  within(dialog()).getByRole('textbox', { name }) as HTMLInputElement;

describe('LinkOutputDialog', () => {
  it('opens on the output name with no error said or shown', () => {
    const { onError } = subject({ outputName: '', outputPath: '' });

    expect(document.activeElement).toBe(field('Output name'));
    expect(within(dialog()).queryByText(OUTPUT_NAME_ERROR)).toBeNull();
    expect(onError).not.toHaveBeenCalledWith(expect.any(String));
    expect(
      (
        within(dialog()).getByRole('button', {
          name: 'Link output',
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it('shows and says the error of a field once it is typed in', () => {
    const view = subject({ outputName: '', outputPath: '' });
    fireEvent.change(field('Output name'), { target: { value: 'Bad' } });
    view.rerender(
      <LinkOutputDialog
        sourceName="draft"
        targetName="review"
        outputs={[]}
        values={{ outputName: 'Bad', outputPath: '' }}
        onChange={view.onChange}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
        onError={view.onError}
      />,
    );

    expect(within(dialog()).getByText(OUTPUT_NAME_ERROR)).toBeTruthy();
    expect(view.onError).toHaveBeenLastCalledWith(OUTPUT_NAME_ERROR);
  });
});

describe('LinkOutputDialog with outputs', () => {
  it('opens on the output choice', () => {
    render(
      <LinkOutputDialog
        sourceName="draft"
        targetName="review"
        outputs={[{ id: 'notes', name: 'notes', path: 'NOTES.md' }]}
        values={{ outputName: '', outputPath: '' }}
        onChange={vi.fn()}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
        onError={vi.fn()}
      />,
    );

    expect(document.activeElement?.getAttribute('aria-haspopup')).toBe(
      'listbox',
    );
  });
});
