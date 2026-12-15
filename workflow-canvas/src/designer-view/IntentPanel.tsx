// SPDX-License-Identifier: Apache-2.0
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import FormField from '@cloudscape-design/components/form-field';
import Input from '@cloudscape-design/components/input';
import SpaceBetween from '@cloudscape-design/components/space-between';
import { useState } from 'react';
import {
  BLANK_OUTCOME,
  OUTCOME_LONGEST,
  outcomeError,
  shownOutcome,
} from '../designer/core/outcome-text';

/** The intent that the Properties tab edits. */
export interface LayoutIntent {
  readonly outcome: string;
  /** Why the outcome cannot be changed now; the field is read-only then. */
  readonly disabledReason?: string;
  readonly checkCount: number;
  readonly paramCount: number;
}

/**
 * The keys of the recipe's intent: its `outcome`, and the ways to its
 * acceptance checks and its parameters, which have panels of their own.
 */
export function IntentPanel({
  intent,
  onOutcomeChange,
  onOpenChecks,
  onOpenParams,
}: {
  intent: LayoutIntent;
  onOutcomeChange: (outcome: string) => void;
  onOpenChecks?: () => void;
  onOpenParams?: () => void;
}) {
  // A fresh blank recipe opens calm: its empty outcome is marked wrong only
  // once the person has been in the field, as the name dialogs do.
  const [touched, setTouched] = useState(false);
  const blocked = intent.disabledReason !== undefined;
  const error = blocked || !touched ? undefined : outcomeError(intent.outcome);
  return (
    <form aria-label="Keys of the intent" onSubmit={(e) => e.preventDefault()}>
      <SpaceBetween size="m">
        <Box className="wf-panel-section-label" variant="awsui-key-label">
          Intent
        </Box>
        <FormField
          label="outcome"
          errorText={error}
          constraintText={
            intent.disabledReason ??
            `Required. What the run must achieve, in at most ${OUTCOME_LONGEST} characters.`
          }
        >
          <Input
            value={shownOutcome(intent.outcome)}
            placeholder={BLANK_OUTCOME}
            invalid={error !== undefined}
            readOnly={blocked}
            spellcheck
            onChange={({ detail }) => {
              setTouched(true);
              onOutcomeChange(detail.value);
            }}
            onBlur={() => setTouched(true)}
          />
        </FormField>
        <SpaceBetween direction="horizontal" size="xs">
          {onOpenChecks && (
            <Button onClick={onOpenChecks}>Checks ({intent.checkCount})</Button>
          )}
          {onOpenParams && (
            <Button onClick={onOpenParams}>Params ({intent.paramCount})</Button>
          )}
        </SpaceBetween>
      </SpaceBetween>
    </form>
  );
}
