// SPDX-License-Identifier: Apache-2.0
import FormField from '@cloudscape-design/components/form-field';
import Input from '@cloudscape-design/components/input';
import SegmentedControl from '@cloudscape-design/components/segmented-control';
import Select from '@cloudscape-design/components/select';
import SpaceBetween from '@cloudscape-design/components/space-between';
import { useEffect, useState } from 'react';
import type { DraftLoop } from '../designer/core';
import { DEFAULT_PASSES } from '../graph/model';

/** The loop of the picked stage, as the Properties tab shows it. */
export interface LayoutLoop {
  /** The stages `on_fail` may name: this one and those before it, as `{id, name}`. */
  readonly entries: readonly { readonly id: string; readonly name: string }[];
  /** The loop the stage has now, or none. */
  readonly loop?: DraftLoop;
  readonly disabled?: boolean;
  readonly disabledReason?: string;
  /** A review takes `halt` alone for `on_exhausted`: a person decides, so a run cannot go on past a rejection. */
  readonly haltOnly?: boolean;
}

/** The fewest and the most passes a loop may have. */
const MIN_PASSES = 2;
const MAX_PASSES = 20;

const NONE = '';
/** The option of an `on_fail` that names no stage before this one. */
const WRITTEN = '\u0000written';
const OFF_REASON = 'Pick a stage for on_fail first.';
const HALT_ONLY =
  'A person decides a review, so a run cannot go on past a rejection.';
const RANGE_ERROR = `A whole number from ${MIN_PASSES} to ${MAX_PASSES}.`;

/**
 * The three loop keys of a stage: an `on_fail` picker, a number field for
 * `max_iterations` and a `halt` or `continue` choice for `on_exhausted`. The
 * last two are off while `on_fail` is none, and picking none takes all three
 * keys out. A control left alone writes no key: the field shows the default
 * as a placeholder, and the choice shows `halt` until one is made.
 */
export function LoopPanel({
  loop: view,
  onChange,
}: {
  loop: LayoutLoop;
  onChange: (loop: DraftLoop | undefined) => void;
}) {
  const { entries, loop, disabled, disabledReason, haltOnly } = view;
  const off = disabled === true || loop === undefined;
  // The value of the draft as text, or `undefined` for a text that is no
  // number, which the field keeps as typed.
  const kept = loop?.maxIterations;
  const typedNow =
    kept === undefined ? '' : Number.isFinite(kept) ? String(kept) : undefined;
  // What the field holds as typed, so a number on its way to a valid one is
  // kept until it is one.
  const [typed, setTyped] = useState(typedNow ?? '');
  useEffect(() => {
    if (typedNow !== undefined) setTyped(typedNow);
  }, [typedNow]);
  const number = /^\d+$/.test(typed) ? Number(typed) : NaN;
  const fits = number >= MIN_PASSES && number <= MAX_PASSES;
  // A draft that holds no number, as after a text typed on an earlier visit,
  // is an error too: Save refuses it.
  const typedError =
    (typed !== '' && !fits) || typedNow === undefined ? RANGE_ERROR : undefined;
  const entryOption = (id: string) => {
    const found = entries.find((entry) => entry.id === id);
    return found ? { value: found.id, label: found.name } : undefined;
  };
  const none = { value: NONE, label: 'None' };
  // An `on_fail` that names no stage, or a later one, shows as written, so
  // None is a change that takes the three keys out.
  const written =
    loop?.entry === '' && loop.entryName !== undefined
      ? {
          value: WRITTEN,
          label: `${loop.entryName} (not a stage before this one)`,
        }
      : undefined;
  return (
    <SpaceBetween size="m">
      <FormField
        label="on_fail"
        description="The stage the run goes back to when this one fails."
        constraintText={disabledReason}
      >
        <Select
          selectedOption={written ?? (loop && entryOption(loop.entry)) ?? none}
          options={[
            none,
            ...(written ? [written] : []),
            ...entries.map(({ id, name }) => ({ value: id, label: name })),
          ]}
          disabled={disabled}
          onChange={({ detail }) => {
            const entry = detail.selectedOption.value ?? NONE;
            if (entry === WRITTEN) return;
            if (entry === NONE) {
              onChange(undefined);
              return;
            }
            // A real pick drops the written name of an `on_fail` that named
            // no stage before this one.
            onChange({
              entry,
              ...(loop?.maxIterations === undefined
                ? {}
                : { maxIterations: loop.maxIterations }),
              ...(loop?.onExhausted === undefined
                ? {}
                : { onExhausted: loop.onExhausted }),
            });
          }}
        />
      </FormField>
      <FormField
        label="max_iterations"
        description="The most passes, the first one included."
        constraintText={
          disabled === true ? undefined : loop ? undefined : OFF_REASON
        }
        errorText={off ? undefined : typedError}
      >
        <Input
          type="number"
          inputMode="numeric"
          value={loop ? typed : ''}
          placeholder={loop ? String(DEFAULT_PASSES) : ''}
          disabled={off}
          invalid={!off && typedError !== undefined}
          onChange={({ detail }) => {
            if (!loop) return;
            setTyped(detail.value);
            const next = /^\d+$/.test(detail.value)
              ? Number(detail.value)
              : NaN;
            // A whole number out of range is written too, so the check of
            // the text reports it and holds Save back.
            if (detail.value === '') {
              const left = { ...loop };
              delete left.maxIterations;
              onChange(left);
            } else {
              // A text that is no whole number reaches the draft as one the
              // writer refuses, so Save says why and never writes another.
              onChange({ ...loop, maxIterations: next });
            }
          }}
        />
      </FormField>
      <FormField
        label="on_exhausted"
        description="What the run does when the last pass fails."
        constraintText={
          disabled === true
            ? undefined
            : !loop
              ? OFF_REASON
              : haltOnly === true
                ? HALT_ONLY
                : undefined
        }
      >
        <SegmentedControl
          label="on_exhausted"
          selectedId={loop?.onExhausted ?? 'halt'}
          options={[
            { id: 'halt', text: 'halt', disabled: off },
            {
              id: 'continue',
              text: 'continue',
              disabled: off || haltOnly === true,
            },
          ]}
          onChange={({ detail }) => {
            if (!loop) return;
            const onExhausted =
              detail.selectedId === 'continue' ? 'continue' : 'halt';
            onChange({ ...loop, onExhausted });
          }}
        />
      </FormField>
    </SpaceBetween>
  );
}
