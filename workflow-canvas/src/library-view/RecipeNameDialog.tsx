// SPDX-License-Identifier: Apache-2.0
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import FormField from '@cloudscape-design/components/form-field';
import Input, { type InputProps } from '@cloudscape-design/components/input';
import Modal from '@cloudscape-design/components/modal';
import SpaceBetween from '@cloudscape-design/components/space-between';
import { useEffect, useState } from 'react';
import { useOpenFocus } from '../chrome/use-open-focus';
import { nameErrorOf } from './name-rule';

/**
 * Asks for the name of a recipe about to be written, as one field. The caller
 * makes the request: `saving` holds the dialog while it is in flight and
 * `failure` is the server's refusal, which leaves the dialog open. The name
 * field takes the keyboard on open, and its error shows once it is typed in.
 */
export function RecipeNameDialog({
  visible,
  header,
  submitLabel,
  name,
  saving,
  failure,
  refusal,
  onName,
  onDismiss,
  onSubmit,
}: {
  visible: boolean;
  header: string;
  submitLabel: string;
  name: string;
  saving: boolean;
  failure?: string;
  /** Why the recipe cannot be written now; it greys the submit button. */
  refusal?: string;
  onName: (name: string) => void;
  onDismiss: () => void;
  onSubmit: () => void;
}) {
  const nameError = nameErrorOf(name, 'Enter a recipe name.');
  const field = useOpenFocus<InputProps.Ref>(visible);
  const [touched, setTouched] = useState(false);
  useEffect(() => {
    if (!visible) setTouched(false);
  }, [visible]);
  return (
    <Modal
      visible={visible}
      onDismiss={() => !saving && onDismiss()}
      closeAriaLabel="Close the dialog"
      header={header}
      footer={
        <Box float="right">
          <SpaceBetween direction="horizontal" size="xs">
            <Button disabled={saving} onClick={onDismiss}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={saving}
              disabled={nameError !== undefined || refusal !== undefined}
              disabledReason={refusal}
              onClick={onSubmit}
            >
              {submitLabel}
            </Button>
          </SpaceBetween>
        </Box>
      }
    >
      <SpaceBetween size="m">
        {failure && <Alert type="error">{failure}</Alert>}
        <FormField
          label="Recipe name"
          errorText={touched ? nameError : undefined}
        >
          <Input
            ref={field}
            value={name}
            disabled={saving}
            onChange={({ detail }) => {
              setTouched(true);
              onName(detail.value);
            }}
          />
        </FormField>
      </SpaceBetween>
    </Modal>
  );
}
