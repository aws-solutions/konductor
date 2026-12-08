// SPDX-License-Identifier: Apache-2.0
import Box from '@cloudscape-design/components/box';
import FormField from '@cloudscape-design/components/form-field';
import Input from '@cloudscape-design/components/input';
import Select from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Textarea from '@cloudscape-design/components/textarea';
import { useState } from 'react';
import {
  agentOptions,
  fieldErrors,
  fieldHint,
  textOf,
  withValue,
  type AgentOption,
  type FieldValues,
  type StageFieldRule,
} from './field-rules';

/** The edited keys of a stage, and what is wrong with them. */
export interface FieldFormChange {
  readonly values: FieldValues;
  /** The error of each key that has one; empty when every key is fine. */
  readonly errors: Readonly<Record<string, string>>;
}

const AGENT_KEY = 'agent';
const NAME_KEY = 'name';

const READ_ONLY_HINT = 'Shown as it is in the file; edited in a later step.';

function Control({
  rule,
  value,
  invalid,
  readOnly,
  agents,
  originalAgent,
  onText,
  onCommit,
}: {
  rule: StageFieldRule;
  value: string | undefined;
  invalid: boolean;
  readOnly: boolean;
  agents: readonly AgentOption[];
  originalAgent: string | undefined;
  onText: (text: string) => void;
  /** Given for a key that takes effect on blur or Enter, not on each key. */
  onCommit?: () => void;
}) {
  if (rule.key === AGENT_KEY) {
    const choices = agentOptions(agents, value, originalAgent);
    const chosen = choices.find((agent) => agent.id === value);
    return (
      <Select
        selectedOption={
          chosen
            ? {
                value: chosen.id,
                label: chosen.id,
                description: chosen.summary,
              }
            : null
        }
        placeholder="Choose an agent"
        options={choices.map(({ id, summary }) => ({
          value: id,
          label: id,
          description: summary,
        }))}
        invalid={invalid}
        disabled={readOnly}
        onChange={({ detail }) => onText(detail.selectedOption.value ?? '')}
      />
    );
  }
  if (rule.type === 'text') {
    return (
      <Textarea
        value={value ?? ''}
        invalid={invalid}
        readOnly={readOnly}
        spellcheck
        onChange={({ detail }) => onText(detail.value)}
      />
    );
  }
  return (
    <Input
      value={value ?? ''}
      invalid={invalid}
      readOnly={readOnly}
      spellcheck={false}
      autoComplete={false}
      onChange={({ detail }) => onText(detail.value)}
      {...(onCommit
        ? {
            onBlur: onCommit,
            onKeyDown: ({ detail }) => {
              if (detail.key === 'Enter') onCommit();
            },
          }
        : {})}
    />
  );
}

/**
 * The form of one stage, built from its `stage_fields`. It is controlled:
 * it shows `values` and keeps no copy, so a parent that switches stages
 * shows the new stage at once. Each change is checked against the rules of
 * the keys, each error is shown under its key, and `onChange` gets the
 * edited values, made from the current `values`. It never writes YAML: a key
 * the rules do not name is passed on as it came. A key in `readOnlyKeys` is
 * shown with its value and cannot be changed, and says so under itself.
 * `originalAgent` stays on offer for as long as the form shows that stage,
 * even when `GET /api/agents` does not list it.
 *
 * The `name` is the one key the form holds while it is typed: a rename moves
 * the references to the stage's outputs, so it is passed on once, on blur or
 * Enter, rather than through every half-typed name.
 */
export function FieldForm({
  stageName,
  rules,
  agents,
  originalAgent,
  values,
  readOnlyKeys = [],
  notes = {},
  onChange,
}: {
  /** Names the form for a screen reader. */
  stageName: string;
  rules: readonly StageFieldRule[];
  /** The agents of `GET /api/agents`, offered for the `agent` key. */
  agents: readonly AgentOption[];
  /** The `agent` of the stage when it was loaded, before any edit. */
  originalAgent?: string;
  /** The keys of the stage now, which the parent owns. */
  values: FieldValues;
  /** The keys that cannot be changed yet; they are shown as they are. */
  readOnlyKeys?: readonly string[];
  /** A line to show under a key, after its rule. */
  notes?: Readonly<Record<string, string>>;
  onChange: (change: FieldFormChange) => void;
}) {
  const [typed, setTyped] = useState<{ stage: string; name: string }>();
  const pending = typed?.stage === stageName ? typed.name : undefined;
  const shown =
    pending === undefined ? values : withValue(values, NAME_KEY, pending);
  const errors = fieldErrors(rules, shown);
  const edit = (key: string, text: string) => {
    const next = withValue(values, key, text);
    onChange({ values: next, errors: fieldErrors(rules, next) });
  };
  const commitName = () => {
    if (pending === undefined) return;
    setTyped(undefined);
    if (pending !== textOf(values, NAME_KEY)) edit(NAME_KEY, pending);
  };
  const renderField = (rule: StageFieldRule) => {
    const error = textOf(errors, rule.key);
    const readOnly = readOnlyKeys.includes(rule.key);
    const held = rule.key === NAME_KEY && !readOnly;
    const hint = readOnly ? READ_ONLY_HINT : fieldHint(rule);
    const note = notes[rule.key];
    return (
      <FormField
        key={rule.key}
        label={rule.key}
        constraintText={note === undefined ? hint : `${hint} ${note}`}
        errorText={readOnly ? undefined : error}
      >
        <Control
          rule={rule}
          value={textOf(shown, rule.key)}
          invalid={!readOnly && error !== undefined}
          readOnly={readOnly}
          agents={agents}
          originalAgent={originalAgent}
          onText={(text) =>
            held
              ? setTyped({ stage: stageName, name: text })
              : edit(rule.key, text)
          }
          {...(held ? { onCommit: commitName } : {})}
        />
      </FormField>
    );
  };
  const editableRules = rules.filter(
    (rule) => !readOnlyKeys.includes(rule.key),
  );
  const readOnlyRules = rules.filter((rule) => readOnlyKeys.includes(rule.key));
  return (
    <form
      aria-label={`Keys of ${stageName}`}
      onSubmit={(event) => event.preventDefault()}
    >
      <SpaceBetween size="m">
        <Box className="wf-panel-section-label" variant="awsui-key-label">
          Stage fields
        </Box>
        {editableRules.map(renderField)}
        {readOnlyRules.length > 0 && (
          <Box className="wf-panel-section-label" variant="awsui-key-label">
            Other fields
          </Box>
        )}
        {readOnlyRules.map(renderField)}
      </SpaceBetween>
    </form>
  );
}
