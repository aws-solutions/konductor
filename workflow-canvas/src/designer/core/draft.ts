// SPDX-License-Identifier: Apache-2.0
import {
  gateKindOf,
  instructionOf,
  withInstruction,
  isGate,
  type EditableCheck,
  type GateKind,
  type OnExhausted,
  type ParamView,
  type StageKeys,
} from '../../api/types';
import { holdsName, referenceNameError } from './link-validation';
import { REFERENCE_SOURCE } from './reference-pattern';
import { movedStages, placeOf } from './stage-order';

/** A parameter declaration being edited. */
export interface DraftParam {
  readonly id: string;
  readonly isGoal: boolean;
  readonly sourceIndex?: number;
  readonly name: string;
  readonly description: string;
  readonly default: string;
  readonly required: boolean;
}

/** One editable acceptance check. */
export interface DraftCheck {
  readonly key: string;
  readonly sourceIndex?: number;
  readonly id: string;
  readonly kind: 'file' | 'run';
  readonly file: string;
  readonly run: readonly string[];
}

/** One editable output declaration. */
export interface DraftOutput {
  readonly id: string;
  readonly sourceIndex?: number;
  readonly name: string;
  readonly path: string;
}

export type DraftCheckReference =
  { readonly key: string } | { readonly id: string };

/** A stage being edited. The `id` stays when the stage is renamed. */
export interface DraftStage {
  id: string;
  name: string;
  /** The agent of an agent stage. A gate has none, and it is the empty text. */
  agent: string;
  /** The kind of a stage that waits for a person; left out for an agent stage. */
  kind?: GateKind;
  /** The instruction of a gate, as typed. */
  instruction?: string;
  /**
   * The text of the stage's `prompt` as typed, or the empty string for none.
   * A stage that reads its prompt from a file has the empty string and no
   * way to change it here.
   */
  prompt: string;
  outputs?: readonly DraftOutput[];
  nextOutputId?: number;
  /** Stable check keys, or unresolved source ids. */
  doneWhen?: readonly DraftCheckReference[];
  /** The loop this stage ends, when it has `on_fail`. */
  loop?: DraftLoop;
  /**
   * The name the prompts still use for this stage's outputs, kept while
   * they cannot follow its own name, so a later rename can still find them.
   */
  refName?: string;
  /**
   * The name of the note output of a review that was taken out by emptying its path, kept so that a path typed again
   * is written under the name the file had.
   */
  noteName?: string;
}

/**
 * The loop a stage ends. The entry is a stage id, so a rename of the entry
 * follows into `on_fail`. The other two keys are as written: left out, the
 * file takes the default.
 */
export interface DraftLoop {
  readonly entry: string;
  /** The `on_fail` as written, kept when it names no stage of the draft. */
  readonly entryName?: string;
  readonly maxIterations?: number;
  readonly onExhausted?: OnExhausted;
}

/** The editable workflow declaration. */
export interface Draft {
  stages: readonly DraftStage[];
  params: readonly DraftParam[];
  checks?: readonly DraftCheck[];
  /** The `intent.outcome` as typed; `undefined` leaves the file's alone. */
  outcome?: string;
  /** The number that the next new stage takes for its `id`. */
  nextId: number;
  nextParamId: number;
  nextCheckId?: number;
}

/** The most stages a workflow may have, as the API allows. */
export const MAX_STAGES = 40;

/** The most characters a prompt may have, as the API and the spec allow. */
export const MAX_PROMPT_CHARS = 32768;

/** The agent of a stage that was just added. */
export const DEFAULT_AGENT = 'k-developer';

function idOf(number: number): string {
  return `s${number}`;
}

function checkReferences(
  ids: readonly string[],
  checks: readonly DraftCheck[],
): DraftCheckReference[] {
  return ids.map((id) => {
    const matches = checks.filter((check) => check.id === id);
    return matches.length === 1 ? { key: matches[0]!.key } : { id };
  });
}

/**
 * A draft that starts as the stages of a saved workflow, each with the prompt
 * of the same place in `prompts` (none when the list is short).
 */
export function draftOf(
  stages: readonly StageKeys[],
  prompts: readonly string[] = [],
  params: Readonly<Record<string, ParamView>> = {},
  checks: readonly EditableCheck[] = [],
  outcome?: string,
): Draft {
  const declarations = Object.entries(params);
  let nextParamId = 1;
  const draftParams: DraftParam[] = declarations.map(
    ([name, param], sourceIndex) => {
      const isGoal = name === 'goal';
      return {
        id: isGoal ? 'p-goal' : `p${nextParamId++}`,
        isGoal,
        sourceIndex,
        name,
        description: param.description ?? '',
        default: param.default ?? '',
        required: param.required ?? false,
      };
    },
  );
  if (!draftParams.some((param) => param.isGoal)) {
    draftParams.unshift({
      id: 'p-goal',
      isGoal: true,
      name: 'goal',
      description: '',
      default: '',
      required: false,
    });
  }
  const draftChecks: DraftCheck[] = checks.map((check, index) => ({
    key: `c${index + 1}`,
    sourceIndex: index,
    id: check.id,
    kind: check.run === undefined ? 'file' : 'run',
    file: check.file ?? '',
    run: check.run ?? [],
  }));
  // The view of a valid file names an entry that is this stage or an earlier one.
  const loopOf = (stage: StageKeys, index: number): DraftLoop | undefined => {
    if (stage.on_fail === undefined) return undefined;
    const entry = stages.findIndex(({ name }) => name === stage.on_fail);
    return {
      // A name that is no stage, or a later one, stays as written, so a save
      // keeps it and a move does not count it as a loop.
      ...(entry < 0 || entry > index
        ? { entry: '', entryName: stage.on_fail }
        : { entry: idOf(entry + 1) }),
      ...(stage.max_iterations === undefined
        ? {}
        : { maxIterations: stage.max_iterations }),
      ...(stage.on_exhausted === undefined
        ? {}
        : { onExhausted: stage.on_exhausted }),
    };
  };
  return {
    stages: stages.map(
      (
        {
          on_fail,
          max_iterations,
          on_exhausted,
          kind,
          human_review,
          human_input,
          ...stage
        },
        index,
      ) => ({
        ...stage,
        ...(kind !== undefined && isGate(kind)
          ? {
              kind,
              ...optionalInstruction(
                instructionOf({ kind, human_review, human_input }),
              ),
            }
          : {}),
        ...(on_fail === undefined
          ? {}
          : {
              loop: loopOf(
                { ...stage, on_fail, max_iterations, on_exhausted },
                index,
              ),
            }),
        id: idOf(index + 1),
        prompt: prompts[index] ?? '',
        outputs: Object.entries(stage.outputs ?? {}).map(
          ([name, path], outputIndex) => ({
            id: `${idOf(index + 1)}-o${outputIndex + 1}`,
            sourceIndex: outputIndex,
            name,
            path,
          }),
        ),
        nextOutputId: Object.keys(stage.outputs ?? {}).length + 1,
        doneWhen: checkReferences(stage.done_when ?? [], draftChecks),
      }),
    ),
    params: draftParams,
    checks: draftChecks,
    ...(outcome === undefined ? {} : { outcome }),
    nextId: stages.length + 1,
    nextParamId,
    nextCheckId: checks.length + 1,
  };
}

export interface SubmittedOutputRows {
  readonly stageId: string;
  readonly outputIds: readonly string[];
}

/** Rebinds submitted rows to their positions in the saved response. */
export function rebaseOutputSources(
  draft: Draft,
  stages: readonly StageKeys[],
  submitted: readonly SubmittedOutputRows[],
): Draft {
  return {
    ...draft,
    stages: draft.stages.map((stage) => {
      const stageIndex = submitted.findIndex(
        ({ stageId }) => stageId === stage.id,
      );
      if (stageIndex < 0) return stage;
      const sourceIds = submitted[stageIndex]!.outputIds;
      const savedCount = Object.keys(stages[stageIndex]?.outputs ?? {}).length;
      return {
        ...stage,
        outputs: (stage.outputs ?? []).map((output) => {
          const sourceIndex = sourceIds.indexOf(output.id);
          if (sourceIndex >= 0 && sourceIndex < savedCount) {
            return { ...output, sourceIndex };
          }
          return {
            id: output.id,
            name: output.name,
            path: output.path,
          };
        }),
      };
    }),
  };
}

/** Rebinds submitted check keys to their positions in the saved response. */
export function rebaseCheckSources(
  draft: Draft,
  checks: readonly EditableCheck[],
  submittedKeys: readonly string[],
): Draft {
  return {
    ...draft,
    checks: (draft.checks ?? []).map((check) => {
      const sourceIndex = submittedKeys.indexOf(check.key);
      if (sourceIndex >= 0 && sourceIndex < checks.length) {
        return { ...check, sourceIndex };
      }
      return {
        key: check.key,
        id: check.id,
        kind: check.kind,
        file: check.file,
        run: check.run,
      };
    }),
  };
}

/** The instruction of a draft stage, left out when the file has none. */
function optionalInstruction(instruction: string | undefined) {
  return instruction === undefined ? {} : { instruction };
}

/** The stages of a draft as the API names them. */
export function stagesOf(draft: Draft): StageKeys[] {
  return draft.stages.map(({ name, agent, kind, instruction }) => ({
    name,
    agent,
    ...(kind === undefined
      ? {}
      : { kind, ...withInstruction(kind, instruction) }),
  }));
}

/** The ids of the stages of a draft, in order. */
export function idsOf(draft: Draft): string[] {
  return draft.stages.map((stage) => stage.id);
}

/** The ids of source-backed params in their original order. */
export function sourceParamIds(draft: Draft): string[] {
  return draft.params
    .filter((param) => param.sourceIndex !== undefined)
    .sort((left, right) => left.sourceIndex! - right.sourceIndex!)
    .map((param) => param.id);
}

/** Whether two lists have the same stages, in the same order. */
export function sameStages(
  a: readonly StageKeys[],
  b: readonly StageKeys[],
): boolean {
  return (
    a.length === b.length &&
    a.every(
      (stage, index) =>
        stage.name === b[index]?.name &&
        stage.agent === b[index]?.agent &&
        gateKindOf(stage) === gateKindOf(b[index]!) &&
        instructionOf(stage) === instructionOf(b[index]!),
    )
  );
}

/** Whether another stage may be added. */
export function canAddStage(draft: Draft): boolean {
  return draft.stages.length < MAX_STAGES;
}

/** Whether a stage may be deleted: a workflow keeps at least one. */
export function canRemoveStage(draft: Draft): boolean {
  return draft.stages.length > 1;
}

/** The first `agent-N` that no stage holds, counting from 1: the next new stage's name. */
export function nextStageName(draft: Draft): string {
  const held = (name: string) =>
    draft.stages.some((stage) => holdsName(stage, name));
  let number = 1;
  while (held(`agent-${number}`)) number += 1;
  return `agent-${number}`;
}

/** The instruction a gate has when it is added, which a person then writes over. */
export const DEFAULT_INSTRUCTION: Readonly<Record<GateKind, string>> = {
  human_review: 'Read the work so far and decide.',
  human_input: 'Answer the questions.',
};

/** The first `<prefix>-N` that no stage holds, counting from 1: the name of the next new gate. */
export function nextGateName(draft: Draft, kind: GateKind): string {
  const prefix = kind === 'human_review' ? 'review' : 'input';
  const held = (name: string) =>
    draft.stages.some((stage) => holdsName(stage, name));
  let number = 1;
  while (held(`${prefix}-${number}`)) number += 1;
  return `${prefix}-${number}`;
}

/**
 * The outputs of a gate that was just made: an input starts with one question, `answer`, whose path is the suggested
 * `<stage name>.md`, and a review starts with no note.
 */
function startingOutputs(
  id: string,
  name: string,
  kind: GateKind,
): Pick<DraftStage, 'outputs' | 'nextOutputId'> {
  return kind === 'human_input'
    ? {
        outputs: [{ id: `${id}-o1`, name: 'answer', path: `${name}.md` }],
        nextOutputId: 2,
      }
    : { outputs: [], nextOutputId: 1 };
}

/** The index of the entry of the loop that a stage ends, or -1 for a stage with no loop that names a stage. */
function entryIndexOf(draft: Draft, stage: DraftStage): number {
  if (stage.loop === undefined || stage.loop.entry === '') return -1;
  return draft.stages.findIndex((other) => other.id === stage.loop!.entry);
}

/**
 * Whether the stage `id` is in the body of a loop: the stages from the entry of a loop to its tail, both included.
 */
export function inLoopBody(draft: Draft, id: string): boolean {
  const at = draft.stages.findIndex((stage) => stage.id === id);
  if (at < 0) return false;
  return draft.stages.some((tail, t) => {
    const entry = entryIndexOf(draft, tail);
    return entry >= 0 && entry <= at && at <= t;
  });
}

/**
 * Whether a stage put at `index` would be in the body of a loop: some loop ends at or after the place, and starts before it.
 */
export function insertsIntoLoopBody(draft: Draft, index: number): boolean {
  return draft.stages.some((tail, t) => {
    const entry = entryIndexOf(draft, tail);
    return entry >= 0 && entry < index && index <= t;
  });
}

/** What stops a Human input from being in a loop body: a person's answer is asked once, and a loop asks again. */
export const INPUT_IN_LOOP_REASON =
  'A Human input cannot be in a loop: it would ask the same questions again on each pass.';

/**
 * The stages that the loop of the stage `id` may go back to: this stage and the ones before it, less each whose body,
 * from there to this stage, holds a Human input. The entry the stage has already stays on offer, so a file that goes back
 * to one is shown as it is.
 */
export function loopEntriesOf(
  draft: Draft,
  id: string,
  current?: string,
): readonly { readonly id: string; readonly name: string }[] {
  const at = draft.stages.findIndex((stage) => stage.id === id);
  return draft.stages
    .slice(0, at + 1)
    .filter(
      (one, entry) =>
        one.id === current ||
        !draft.stages
          .slice(entry, at + 1)
          .some((stage) => stage.kind === 'human_input'),
    )
    .map(({ id: entryId, name }) => ({ id: entryId, name }));
}

/** Whether a change put a Human input into the body of a loop that it was not in before. */
export function inputEntersLoopBody(before: Draft, after: Draft): boolean {
  const inBody = (draft: Draft) =>
    draft.stages
      .filter((stage) => stage.kind === 'human_input')
      .filter((stage) => inLoopBody(draft, stage.id))
      .map((stage) => stage.id);
  const was = new Set(inBody(before));
  return inBody(after).some((id) => !was.has(id));
}

/** Why a gate of this kind cannot be put at `index`, or `undefined` when it can. */
export function gateInsertBlocker(
  draft: Draft,
  index: number,
  choice: string,
): string | undefined {
  return choice === 'human_input' && insertsIntoLoopBody(draft, index)
    ? INPUT_IN_LOOP_REASON
    : undefined;
}

/** Why the stage `id` cannot be given this kind, or `undefined` when it can. */
export function kindBlocker(
  draft: Draft,
  id: string,
  kind: GateKind | 'agent',
): string | undefined {
  if (kind !== 'human_input') return undefined;
  if (draft.stages.find((stage) => stage.id === id)?.loop !== undefined) {
    return 'A Human input has no loop: take out the on_fail of the stage first.';
  }
  return inLoopBody(draft, id) ? INPUT_IN_LOOP_REASON : undefined;
}

/**
 * Gives the stage another kind: Agent, Human review or Human input. The keys that the new kind does not take go with
 * the change: the outputs (an input starts with the suggested `answer`), an `on_exhausted: continue`, and, for each
 * kind, what only the other kinds have. A gate has no agent, and an agent stage that was a gate has none until one is
 * picked. A stage that a loop makes a body of is not made an input, and an input has no loop.
 */
export function setKind(
  draft: Draft,
  id: string,
  kind: GateKind | 'agent',
): Draft {
  const stage = draft.stages.find((candidate) => candidate.id === id);
  if (!stage || (stage.kind ?? 'agent') === kind) return draft;
  if (kindBlocker(draft, id, kind) !== undefined) return draft;
  // The keys of a gate that the other kinds do not have go with the change.
  const rest: DraftStage = { ...stage };
  delete rest.kind;
  delete rest.instruction;
  delete rest.noteName;
  // A review and an input swap their starting instructions, when the stage still has the one it was given.
  const given =
    stage.kind !== undefined &&
    stage.instruction === DEFAULT_INSTRUCTION[stage.kind];
  const dropContinue = (loop: DraftLoop | undefined) => {
    if (loop === undefined || loop.onExhausted !== 'continue') return loop;
    const kept: { -readonly [K in keyof DraftLoop]: DraftLoop[K] } = {
      ...loop,
    };
    delete kept.onExhausted;
    return kept;
  };
  const changed: DraftStage =
    kind === 'agent'
      ? {
          ...rest,
          agent: '',
          prompt: '',
          outputs: [],
          nextOutputId: 1,
          doneWhen: [],
        }
      : {
          ...rest,
          kind,
          instruction:
            stage.instruction === undefined || given
              ? DEFAULT_INSTRUCTION[kind]
              : stage.instruction,
          agent: '',
          prompt: '',
          doneWhen: [],
          ...startingOutputs(stage.id, stage.name, kind),
        };
  if (kind === 'human_input') delete changed.loop;
  else if (kind === 'human_review' && changed.loop !== undefined) {
    const loop = dropContinue(changed.loop);
    if (loop === undefined) delete changed.loop;
    else changed.loop = loop;
  }
  return {
    ...draft,
    stages: draft.stages.map((candidate) =>
      candidate.id === id ? changed : candidate,
    ),
  };
}

/** Inserts a stage with a free name and the requested agent, or a gate when `agent` names a kind of gate. */
export function insertStage(draft: Draft, index: number, agent: string): Draft {
  if (!canAddStage(draft)) return draft;
  const id = idOf(draft.nextId);
  const gate = isGate(agent) ? agent : undefined;
  const name =
    gate === undefined ? nextStageName(draft) : nextGateName(draft, gate);
  const stage: DraftStage =
    gate === undefined
      ? {
          id,
          name,
          agent,
          prompt: '',
          outputs: [],
          nextOutputId: 1,
          doneWhen: [],
        }
      : {
          id,
          name,
          agent: '',
          kind: gate,
          instruction: DEFAULT_INSTRUCTION[gate],
          prompt: '',
          doneWhen: [],
          ...startingOutputs(id, name, gate),
        };
  const at = Math.max(0, Math.min(index, draft.stages.length));
  return {
    ...draft,
    stages: [...draft.stages.slice(0, at), stage, ...draft.stages.slice(at)],
    nextId: draft.nextId + 1,
  };
}

/** Adds a stage with a free name and the default agent at the end. */
export function addStage(draft: Draft): Draft {
  return insertStage(draft, draft.stages.length, DEFAULT_AGENT);
}

function change(
  draft: Draft,
  id: string,
  edit: Partial<
    Pick<
      DraftStage,
      | 'name'
      | 'agent'
      | 'noteName'
      | 'instruction'
      | 'prompt'
      | 'outputs'
      | 'nextOutputId'
      | 'doneWhen'
    >
  >,
): Draft {
  return {
    ...draft,
    stages: draft.stages.map((stage) =>
      stage.id === id ? { ...stage, ...edit } : stage,
    ),
  };
}

// The run of backslashes before a reference: an odd run escapes it, as the
// engine reads it.
const ESCAPABLE_REFERENCE = new RegExp(
  String.raw`(\\*)` + REFERENCE_SOURCE,
  'g',
);

/**
 * Gives the stage a new name, as typed: the check judges it, not this. Each
 * `{old.output}` of an output the stage declares follows it into every inline
 * prompt. A name that a reference cannot name, that another stage has, or
 * that another stage's references wait under, moves no reference yet: they
 * wait under the old name and follow once a rename or a delete frees the name.
 */
export function renameStage(draft: Draft, id: string, name: string): Draft {
  if (!draft.stages.some((one) => one.id === id)) return draft;
  return followNames({
    ...draft,
    stages: draft.stages.map((one) =>
      one.id === id ? { ...one, name, refName: one.refName ?? one.name } : one,
    ),
  });
}

// Moves the references of each waiting stage whose own name is free, all in
// one pass, so two stages can swap names. The loop drops a stage while a
// stage that stays waiting still holds its name.
function followNames(draft: Draft): Draft {
  const others = (one: DraftStage) =>
    draft.stages.filter((other) => other !== one);
  let moving = draft.stages.filter(
    (one) =>
      one.refName !== undefined &&
      referenceNameError(one.name) === undefined &&
      !others(one).some((other) => other.name === one.name),
  );
  for (;;) {
    const free = moving.filter(
      (one) =>
        !others(one).some(
          (other) => !moving.includes(other) && holdsName(other, one.name),
        ),
    );
    if (free.length === moving.length) break;
    moving = free;
  }
  const moves = new Map(
    moving.map((one) => [
      one.refName!,
      {
        to: one.name,
        outputs: new Set((one.outputs ?? []).map((output) => output.name)),
      },
    ]),
  );
  const follow = (prompt: string) =>
    prompt.replace(
      ESCAPABLE_REFERENCE,
      (match, escape: string, scope: string, output: string) => {
        const move = moves.get(scope);
        return escape.length % 2 === 0 && move?.outputs.has(output)
          ? `${escape}{${move.to}.${output}}`
          : match;
      },
    );
  return {
    ...draft,
    stages: draft.stages.map((one) => {
      const prompt = follow(one.prompt);
      if (!moving.includes(one)) {
        return prompt === one.prompt ? one : { ...one, prompt };
      }
      const settled = { ...one, prompt };
      delete settled.refName;
      return settled;
    }),
  };
}

/** Gives the recipe a new `intent.outcome`, as typed. */
export function setOutcome(draft: Draft, outcome: string): Draft {
  return draft.outcome === outcome ? draft : { ...draft, outcome };
}

/** Gives the stage another agent. */
export function setAgent(draft: Draft, id: string, agent: string): Draft {
  return change(draft, id, { agent });
}

/** Gives a gate the instruction as typed; the writer and the check judge it. */
export function setInstruction(
  draft: Draft,
  id: string,
  instruction: string,
): Draft {
  return change(draft, id, { instruction });
}

/** Gives the stage the prompt as typed; the writer and the check judge it. */
export function setPrompt(draft: Draft, id: string, prompt: string): Draft {
  return change(draft, id, { prompt });
}

/** Changes one output row of a stage. */
export function setOutput(
  draft: Draft,
  stageId: string,
  outputId: string,
  output: Pick<DraftOutput, 'name' | 'path'>,
): Draft {
  const stage = draft.stages.find((candidate) => candidate.id === stageId);
  const outputs = stage?.outputs ?? [];
  if (!stage || !outputs.some((candidate) => candidate.id === outputId)) {
    return draft;
  }
  return change(draft, stageId, {
    outputs: outputs.map((candidate) =>
      candidate.id === outputId ? { ...candidate, ...output } : candidate,
    ),
  });
}

/**
 * Gives a review the path of its note file, which is its one output. It is written as `note` unless the file already
 * names the output otherwise, and the empty text takes the output out.
 */
export function setNotePath(
  draft: Draft,
  stageId: string,
  path: string,
): Draft {
  const stage = draft.stages.find((candidate) => candidate.id === stageId);
  if (!stage) return draft;
  const outputs = stage.outputs ?? [];
  // A review with more outputs than its one note path is refused by the check, and the panel cannot show the others.
  if (outputs.length > 1) return draft;
  if (path === '') {
    return outputs.length === 0
      ? draft
      : change(draft, stageId, { outputs: [], noteName: outputs[0]!.name });
  }
  if (outputs.length > 0) {
    return change(draft, stageId, {
      outputs: outputs.map((output, index) =>
        index === 0 ? { ...output, path } : output,
      ),
    });
  }
  const nextOutputId = stage.nextOutputId ?? 1;
  return change(draft, stageId, {
    outputs: [
      {
        id: `${stage.id}-o${nextOutputId}`,
        name: stage.noteName ?? 'note',
        path,
      },
    ],
    nextOutputId: nextOutputId + 1,
  });
}

/** Adds a blank output row to a stage. */
export function addOutput(draft: Draft, stageId: string): Draft {
  const stage = draft.stages.find((candidate) => candidate.id === stageId);
  if (!stage) return draft;
  const outputs = stage.outputs ?? [];
  const nextOutputId = stage.nextOutputId ?? 1;
  const id = `${stage.id}-o${nextOutputId}`;
  return change(draft, stageId, {
    outputs: [...outputs, { id, name: '', path: '' }],
    nextOutputId: nextOutputId + 1,
  });
}

/** Removes one output row from a stage. */
export function removeOutput(
  draft: Draft,
  stageId: string,
  outputId: string,
): Draft {
  const stage = draft.stages.find((candidate) => candidate.id === stageId);
  if (!stage) return draft;
  const before = stage.outputs ?? [];
  const outputs = before.filter((output) => output.id !== outputId);
  return outputs.length === before.length
    ? draft
    : change(draft, stageId, { outputs });
}

function bindUniqueCheckReferences(
  stages: readonly DraftStage[],
  checks: readonly DraftCheck[],
): readonly DraftStage[] {
  return stages.map((stage) => ({
    ...stage,
    doneWhen: (stage.doneWhen ?? []).map((reference) => {
      if ('key' in reference) return reference;
      const matches = checks.filter(({ id }) => id === reference.id);
      return matches.length === 1 ? { key: matches[0]!.key } : reference;
    }),
  }));
}

/** Changes one acceptance check. */
export function setCheck(
  draft: Draft,
  key: string,
  check: Omit<DraftCheck, 'key' | 'sourceIndex'>,
): Draft {
  if (!(draft.checks ?? []).some((candidate) => candidate.key === key)) {
    return draft;
  }
  const checks = (draft.checks ?? []).map((candidate) =>
    candidate.key === key ? { ...candidate, ...check } : candidate,
  );
  return {
    ...draft,
    checks,
    stages: bindUniqueCheckReferences(draft.stages, checks),
  };
}

/** Adds a file check with a free id. */
export function addCheck(draft: Draft): Draft {
  const checks = draft.checks ?? [];
  let number = 1;
  const ids = new Set(checks.map((check) => check.id));
  while (ids.has(`check-${number}`)) number += 1;
  const next = draft.nextCheckId ?? 1;
  const added: DraftCheck = {
    key: `c${next}`,
    id: `check-${number}`,
    kind: 'file',
    file: '',
    run: [],
  };
  const nextChecks = [...checks, added];
  return {
    ...draft,
    checks: nextChecks,
    stages: bindUniqueCheckReferences(draft.stages, nextChecks),
    nextCheckId: next + 1,
  };
}

/** Removes one acceptance check and every reference to its stable key. */
export function removeCheck(draft: Draft, key: string): Draft {
  const checks = draft.checks ?? [];
  if (!checks.some((check) => check.key === key)) return draft;
  const nextChecks = checks.filter((check) => check.key !== key);
  const stages = draft.stages.map((stage) => ({
    ...stage,
    doneWhen: (stage.doneWhen ?? []).filter(
      (reference) => !('key' in reference) || reference.key !== key,
    ),
  }));
  return {
    ...draft,
    checks: nextChecks,
    stages: bindUniqueCheckReferences(stages, nextChecks),
  };
}

/** Changes the stable check keys that one stage waits for. */
export function setDoneWhen(
  draft: Draft,
  stageId: string,
  keys: readonly string[],
): Draft {
  return change(draft, stageId, {
    doneWhen: keys.map((key) => ({ key })),
  });
}

/**
 * Gives the stage the loop as set in the form, or none. Clearing the loop
 * drops all three keys, since the other two need `on_fail`.
 */
export function setLoop(
  draft: Draft,
  stageId: string,
  loop: DraftLoop | undefined,
): Draft {
  if (!draft.stages.some((stage) => stage.id === stageId)) return draft;
  return {
    ...draft,
    stages: draft.stages.map((stage) => {
      if (stage.id !== stageId) return stage;
      if (loop) return { ...stage, loop };
      const left = { ...stage };
      delete left.loop;
      return left;
    }),
  };
}

/** Why a stage list cannot stand: a loop whose entry comes after its tail. */
export const LOOP_ORDER_ERROR =
  'A loop must go back to its own stage or an earlier one, so this move would break the loop of';

/** Why the stages cannot stand in this order, or `undefined` when they can. */
export function loopOrderBlocker(
  stages: readonly DraftStage[],
): string | undefined {
  const tail = stages.find((stage, index) => {
    const entry = stage.loop?.entry;
    return (
      entry !== undefined && stages.findIndex(({ id }) => id === entry) > index
    );
  });
  return tail === undefined
    ? undefined
    : `${LOOP_ORDER_ERROR} \`${tail.name}\`.`;
}

/** The loop keys of a stage as the file would write them, with the entry by name. */
export function loopKeysOf(
  draft: Draft,
  stage: DraftStage,
): Pick<StageKeys, 'on_fail' | 'max_iterations' | 'on_exhausted'> {
  const { loop } = stage;
  if (!loop) return {};
  const entry = draft.stages.find(({ id }) => id === loop.entry);
  return {
    on_fail: entry?.name ?? loop.entryName ?? '',
    ...(loop.maxIterations === undefined
      ? {}
      : { max_iterations: loop.maxIterations }),
    ...(loop.onExhausted === undefined
      ? {}
      : { on_exhausted: loop.onExhausted }),
  };
}

/** Resolves stable check references to the ids written in YAML. */
export function doneWhenIds(
  draft: Draft,
  references: readonly DraftCheckReference[],
): string[] {
  const ids = new Map((draft.checks ?? []).map(({ key, id }) => [key, id]));
  return references.map((reference) =>
    'id' in reference ? reference.id : (ids.get(reference.key) ?? ''),
  );
}

export const LINK_PROMPT_ERROR = `The linked prompt would exceed ${MAX_PROMPT_CHARS} characters.`;

/** Why adding an output reference would exceed the prompt contract. */
export function outputLinkPromptError(
  draft: Draft,
  sourceId: string,
  targetId: string,
  outputName: string,
): string | undefined {
  const source = draft.stages.find((stage) => stage.id === sourceId);
  const target = draft.stages.find((stage) => stage.id === targetId);
  if (!source || !target) return undefined;
  const line = `Read {${source.name}.${outputName}}.`;
  const prompt = target.prompt === '' ? line : `${target.prompt}\n${line}`;
  return [...prompt].length > MAX_PROMPT_CHARS ? LINK_PROMPT_ERROR : undefined;
}

/** Adds one chosen output reference to a later stage's prompt. */
export function linkOutput(
  draft: Draft,
  sourceId: string,
  targetId: string,
  outputName: string,
  newOutput?: { readonly name: string; readonly path: string },
): Draft {
  const sourceIndex = draft.stages.findIndex((stage) => stage.id === sourceId);
  const targetIndex = draft.stages.findIndex((stage) => stage.id === targetId);
  if (sourceIndex < 0 || targetIndex <= sourceIndex) return draft;
  const source = draft.stages[sourceIndex]!;
  const target = draft.stages[targetIndex]!;
  const outputs = source.outputs ?? [];
  const created =
    outputs.length === 0 &&
    newOutput?.name === outputName &&
    newOutput.path !== ''
      ? {
          id: `${source.id}-o${source.nextOutputId ?? 1}`,
          name: newOutput.name,
          path: newOutput.path,
        }
      : undefined;
  const output =
    outputs.find((candidate) => candidate.name === outputName) ?? created;
  if (!output) return draft;
  const line = `Read {${source.name}.${output.name}}.`;
  const prompt = target.prompt === '' ? line : `${target.prompt}\n${line}`;
  if ([...prompt].length > MAX_PROMPT_CHARS) return draft;
  return {
    ...draft,
    stages: draft.stages.map((stage) => {
      if (stage.id === sourceId && created) {
        return {
          ...stage,
          outputs: [created],
          nextOutputId: (stage.nextOutputId ?? 1) + 1,
        };
      }
      return stage.id === targetId ? { ...stage, prompt } : stage;
    }),
  };
}

/** Removes only a line created by the data-link action. */
export function unlinkOutput(
  draft: Draft,
  sourceId: string,
  targetId: string,
  output: string,
): Draft {
  const source = draft.stages.find((stage) => stage.id === sourceId);
  const target = draft.stages.find((stage) => stage.id === targetId);
  if (!source || !target) return draft;
  const line = `Read {${source.name}.${output}}.`;
  if (target.prompt === line) return change(draft, targetId, { prompt: '' });
  const suffix = `\n${line}`;
  if (target.prompt.endsWith(suffix)) {
    return change(draft, targetId, {
      prompt: target.prompt.slice(0, -suffix.length),
    });
  }
  const lines = target.prompt.split('\n');
  const at = lines.lastIndexOf(line);
  if (at < 0) return draft;
  lines.splice(at, 1);
  return change(draft, targetId, { prompt: lines.join('\n') });
}

/** Gives a parameter field the value as typed. */
export function setParam(
  draft: Draft,
  id: string,
  change: Partial<
    Pick<DraftParam, 'name' | 'description' | 'default' | 'required'>
  >,
): Draft {
  return {
    ...draft,
    params: draft.params.map((param) => {
      if (param.id !== id) return param;
      if (!param.isGoal) return { ...param, ...change };
      const goalChange = { ...change };
      delete goalChange.name;
      return { ...param, ...goalChange };
    }),
  };
}

/** Adds a string parameter with the first free `param_N` name. */
export function addParam(draft: Draft): Draft {
  const names = new Set(draft.params.map((param) => param.name));
  let number = 1;
  while (names.has(`param_${number}`)) number += 1;
  return {
    ...draft,
    params: [
      ...draft.params,
      {
        id: `p${draft.nextParamId}`,
        isGoal: false,
        name: `param_${number}`,
        description: '',
        default: '',
        required: false,
      },
    ],
    nextParamId: draft.nextParamId + 1,
  };
}

/** Removes a parameter other than the protected goal row. */
export function removeParam(draft: Draft, id: string): Draft {
  const param = draft.params.find((candidate) => candidate.id === id);
  if (!param || param.isGoal) return draft;
  return {
    ...draft,
    params: draft.params.filter((candidate) => candidate.id !== id),
  };
}

/**
 * Deletes the stage; the last one stays, and an unknown id changes nothing.
 * References that waited for a name the stage held follow now.
 */
export function removeStage(draft: Draft, id: string): Draft {
  if (!canRemoveStage(draft)) return draft;
  // A loop whose entry goes keeps the name it had, so the check reports
  // that `on_fail` names no stage instead of the loop going without a word.
  const gone = draft.stages.find((stage) => stage.id === id)?.name ?? '';
  const stages = draft.stages
    .filter((stage) => stage.id !== id)
    .map((stage) =>
      stage.loop?.entry === id
        ? { ...stage, loop: { ...stage.loop, entry: '', entryName: gone } }
        : stage,
    );
  return stages.length === draft.stages.length
    ? draft
    : followNames({ ...draft, stages });
}

/**
 * The draft with the stage `id` at the place `to`, counting places in the
 * list as it stands. The draft is returned as it is when there is no such
 * stage, or when it is there already.
 */
export function moveStage(draft: Draft, id: string, to: number): Draft {
  const from = placeOf(draft.stages, id);
  const stages = movedStages(draft.stages, from, to);
  return stages === draft.stages ? draft : { ...draft, stages };
}

/**
 * The stage to select once `id` is gone: the one before it, or the one after
 * it when it was the first. `undefined` when the draft has no such stage.
 */
export function neighbourOf(draft: Draft, id: string): string | undefined {
  const index = draft.stages.findIndex((stage) => stage.id === id);
  if (index < 0) return undefined;
  return (draft.stages[index - 1] ?? draft.stages[index + 1])?.id;
}
