// SPDX-License-Identifier: Apache-2.0
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import FormField from '@cloudscape-design/components/form-field';
import Input, { type InputProps } from '@cloudscape-design/components/input';
import Modal from '@cloudscape-design/components/modal';
import Select, { type SelectProps } from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import { useEffect, useState } from 'react';
import { useOpenFocus } from '../chrome/use-open-focus';
import type { DraftOutput } from '../designer/core/draft';
import { pathValueError } from '../designer/core/link-validation';
import { outputNameError } from '../designer/core/outputs-text';

/** The values collected before a data link changes the draft. */
export interface LinkDialogValues {
  readonly outputName: string;
  readonly outputPath: string;
}

const optionOf = ({ name, path }: DraftOutput) => ({
  value: name,
  label: name,
  description: path,
});

/**
 * Chooses an existing output or declares the first output of a stage. The
 * first field takes the keyboard on open, and each field's error shows once
 * it is typed in.
 */
export function LinkOutputDialog({
  sourceName,
  targetName,
  outputs,
  values,
  onChange,
  onCancel,
  onConfirm,
  onError,
}: {
  sourceName: string;
  targetName: string;
  outputs: readonly DraftOutput[];
  values: LinkDialogValues;
  onChange: (values: LinkDialogValues) => void;
  onCancel: () => void;
  onConfirm: () => void;
  onError: (message: string | undefined) => void;
}) {
  const creates = outputs.length === 0;
  const nameError = creates ? outputNameError(values.outputName) : undefined;
  const pathError = creates ? pathValueError(values.outputPath) : undefined;
  const [nameTouched, setNameTouched] = useState(false);
  const [pathTouched, setPathTouched] = useState(false);
  const shownNameError = nameTouched ? nameError : undefined;
  const shownPathError = pathTouched ? pathError : undefined;
  const shownError = shownNameError ?? shownPathError;
  useEffect(() => onError(shownError), [shownError, onError]);
  const nameField = useOpenFocus<InputProps.Ref>(creates);
  const outputSelect = useOpenFocus<SelectProps.Ref>(!creates);
  const chosen = outputs.find(({ name }) => name === values.outputName);
  const set = (change: Partial<LinkDialogValues>) =>
    onChange({ ...values, ...change });
  return (
    <Modal
      visible
      onDismiss={onCancel}
      closeAriaLabel="Close the link output dialog"
      header={`Link ${sourceName} to ${targetName}`}
      data-testid="link-output-dialog"
      footer={
        <Box float="right">
          <SpaceBetween direction="horizontal" size="xs">
            <Button variant="link" onClick={onCancel}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={creates ? !!nameError || !!pathError : !chosen}
              onClick={onConfirm}
            >
              Link output
            </Button>
          </SpaceBetween>
        </Box>
      }
    >
      {creates ? (
        <SpaceBetween size="m">
          <FormField label="Output name" errorText={shownNameError}>
            <Input
              ref={nameField}
              value={values.outputName}
              placeholder="greeting"
              invalid={!!shownNameError}
              autoComplete={false}
              onChange={({ detail }) => {
                setNameTouched(true);
                set({ outputName: detail.value });
              }}
            />
          </FormField>
          <FormField label="Output path" errorText={shownPathError}>
            <Input
              value={values.outputPath}
              placeholder="GREETING.md"
              invalid={!!shownPathError}
              autoComplete={false}
              onChange={({ detail }) => {
                setPathTouched(true);
                set({ outputPath: detail.value });
              }}
            />
          </FormField>
        </SpaceBetween>
      ) : (
        <FormField label="Output">
          <Select
            ref={outputSelect}
            selectedOption={chosen ? optionOf(chosen) : null}
            placeholder="Choose an output"
            options={outputs.map(optionOf)}
            onChange={({ detail }) =>
              set({ outputName: detail.selectedOption.value ?? '' })
            }
          />
        </FormField>
      )}
    </Modal>
  );
}
