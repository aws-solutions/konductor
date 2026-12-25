// SPDX-License-Identifier: Apache-2.0
import Box from '@cloudscape-design/components/box';
import FormField from '@cloudscape-design/components/form-field';
import Input from '@cloudscape-design/components/input';
import SpaceBetween from '@cloudscape-design/components/space-between';
import type { DraftOutput } from '../designer/core/draft';
import { pathValueError } from '../designer/core/link-validation';

/** Why the note path of a review that lists more than one output cannot be edited here. */
export const REVIEW_OUTPUTS_REASON =
  'A review has one output, its note path. Take the others out in the YAML.';

/**
 * The note path of a review: the one file where the note of the person is written, on approve and on reject. A review
 * has no other output. The note is offered to the person only when the path is there, so the empty text takes it out.
 */
export function NotePathPanel({
  outputs,
  disabled = false,
  disabledReason,
  onChange,
}: {
  /** The one output of the review, or none. */
  outputs: readonly DraftOutput[];
  disabled?: boolean;
  disabledReason?: string;
  onChange: (path: string) => void;
}) {
  const path = outputs[0]?.path ?? '';
  const error = path === '' ? undefined : pathValueError(path);
  return (
    <SpaceBetween size="m">
      <Box className="wf-panel-section-label" variant="awsui-key-label">
        Note
      </Box>
      <FormField
        label="note path"
        description="The file that takes the note of the person. Leave it empty to ask for no note."
        constraintText={disabledReason}
        errorText={error}
      >
        <Input
          value={path}
          invalid={error !== undefined}
          disabled={disabled}
          ariaLabel="Note path"
          onChange={({ detail }) => onChange(detail.value)}
        />
      </FormField>
    </SpaceBetween>
  );
}
