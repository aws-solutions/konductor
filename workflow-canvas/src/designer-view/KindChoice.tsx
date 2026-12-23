// SPDX-License-Identifier: Apache-2.0
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import FormField from '@cloudscape-design/components/form-field';
import Modal from '@cloudscape-design/components/modal';
import Select from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import { useState } from 'react';
import type { GateKind } from '../api/types';

/** The kinds a stage can have, as the choice and the question name them. */
export type KindName = GateKind | 'agent';

const KINDS: readonly { readonly id: KindName; readonly label: string }[] = [
  { id: 'agent', label: 'Agent' },
  { id: 'human_review', label: 'Human review' },
  { id: 'human_input', label: 'Human input' },
];

/** What a change from one kind to another takes out of the stage, in words, for the question that comes first. */
export function clearedBy(from: KindName, to: KindName): string[] {
  if (to === 'agent') return ['its outputs', 'its instruction'];
  if (from !== 'agent') return ['its outputs'];
  return [
    'its outputs',
    'its agent',
    'its prompt, prompt_file, done_when and typed_input',
    ...(to === 'human_review' ? ['an on_exhausted of continue'] : []),
  ];
}

/**
 * The kind of the picked stage: Agent, Human review or Human input. A choice asks first, and says what the change takes
 * out of the stage, because it clears keys that the new kind does not take. A kind that the stage cannot have is shown
 * and off, with the reason.
 */
export function KindChoice({
  stageName,
  kind,
  disabled,
  disabledReason,
  refusals,
  onChange,
}: {
  stageName: string;
  kind: KindName;
  disabled: boolean;
  disabledReason?: string;
  /** The reason that a kind is off, by kind. */
  refusals: Readonly<Partial<Record<KindName, string>>>;
  onChange: (kind: KindName) => void;
}) {
  const [asked, setAsked] = useState<KindName>();
  const label = (id: KindName) => KINDS.find((one) => one.id === id)!.label;
  return (
    <>
      <FormField
        label="Kind"
        description="What the stage is: an agent at work, or a person who decides or answers."
        constraintText={disabledReason}
      >
        <Select
          ariaLabel="Kind"
          selectedOption={{ value: kind, label: label(kind) }}
          options={KINDS.map(({ id, label: text }) => ({
            value: id,
            label: text,
            ...(refusals[id] === undefined
              ? {}
              : { disabled: true, description: refusals[id] }),
          }))}
          disabled={disabled}
          onChange={({ detail }) => {
            const next = detail.selectedOption.value as KindName | undefined;
            if (next !== undefined && next !== kind) setAsked(next);
          }}
        />
      </FormField>
      {asked !== undefined && (
        <Modal
          visible
          closeAriaLabel="Close"
          header={`Make ${stageName} ${asked === 'agent' ? 'an' : 'a'} ${label(asked)}?`}
          onDismiss={() => setAsked(undefined)}
          footer={
            <Box float="right">
              <SpaceBetween direction="horizontal" size="xs">
                <Button variant="link" onClick={() => setAsked(undefined)}>
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  onClick={() => {
                    const next = asked;
                    setAsked(undefined);
                    onChange(next);
                  }}
                >
                  Change the kind
                </Button>
              </SpaceBetween>
            </Box>
          }
        >
          <SpaceBetween size="s">
            <Box>
              This takes out of the stage {clearedBy(kind, asked).join(', ')}.
            </Box>
            <Box>
              A prompt of another stage that reads its outputs fails the check
              until you change it.
            </Box>
            {asked === 'agent' && <Box>Pick its agent before you save.</Box>}
            {asked === 'human_input' && (
              <Box>It then starts with an answer file named for the stage.</Box>
            )}
          </SpaceBetween>
        </Modal>
      )}
    </>
  );
}
