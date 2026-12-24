// SPDX-License-Identifier: Apache-2.0
import Alert from '@cloudscape-design/components/alert';
import Button from '@cloudscape-design/components/button';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  WorkflowCanvas,
  type ArrowKey,
  type CanvasSelection,
} from '../canvas/WorkflowCanvas';

/** A reason a move was refused, with the arrow it was asked at. */
type ArrowNote = ArrowKey & { readonly text: string };
import { floorSummary, type FloorCheck } from '../canvas/FloorBar';
import {
  DesignerLayout,
  type LayoutStage,
} from '../designer-view/DesignerLayout';
import {
  PARAM_NAME_ERROR,
  parameterNameError,
} from '../designer/core/param-text';
import { ComponentsTray } from '../designer-view/ComponentsTray';
import { checkRowErrors } from '../designer-view/ChecksPanel';
import {
  CHECK_DUPLICATE_ERROR,
  CHECK_ID_ERROR,
  CHECK_RUN_BLANK_ERROR,
  CHECK_RUN_ERROR,
} from '../designer/core/checks-spots';
import { CHECK_REFERENCE_ERROR } from '../designer/core/done-when-text';
import {
  OUTPUT_DUPLICATE_ERROR,
  OUTPUT_NAME_ERROR,
} from '../designer/core/outputs-text';
import { outputRowErrors } from '../designer-view/OutputsPanel';
import type { StageFieldRule } from '../designer-view/field-rules';
import {
  useEditHistory,
  undoShortcut,
  type ShortcutKey,
} from '../designer-view/use-edit-history';
import { inTextField } from '../designer-view/in-text-field';
import { useYamlDraft } from '../designer-view/use-yaml-draft';
import type { DraftStatus, ValidatePort } from '../designer-view/yaml-draft';
import { isGate } from '../api/types';
import type { KindName } from '../designer-view/KindChoice';
import {
  canAddStage,
  canEdit,
  canRemoveStage,
  changeBlocker,
  checksBlocker,
  dataLinkBlocker,
  dataLinkStructureBlocker,
  dataUnlinkBlocker,
  doneWhenBlocker,
  loopBlocker,
  DEFAULT_AGENT,
  fileBlocker,
  gateInsertBlocker,
  nextGateName,
  loopEntriesOf,
  insertionBlocker,
  KNOWN_AGENTS,
  kindChangeBlocker,
  moveBlocker,
  MAX_STAGES,
  nextStageName,
  outcomeBlocker,
  outcomeError,
  outputsBlocker,
  paramsBlocker,
  placeAfter,
  problemsOfDraft,
  promptFieldOf,
  rawTextOf,
  READ_ONLY_REASON,
  type RestorePoint,
  textBlocker,
  textOf,
  writeBlocker,
} from '../designer/core';
import { EditAlerts } from '../designer/EditAlerts';
import { SaveControls } from '../designer/SaveControls';
import {
  loopKeysOf,
  type Draft,
  type DraftStage,
} from '../designer/core/draft';
import type { Editor } from '../designer/use-editor';
import type { LoadedWorkflow } from '../workflow/load-workflow';
import type { Scheduler } from '../execution/core/ports';
import { buildGraph, INTENT_ID, stageNodeId } from '../graph';
import { shownOutcome } from '../designer/core/outcome-text';
import '../execution/announcements.css';
import './design-view.css';
import {
  FINDINGS_PER_PAGE,
  findingsPage,
  mergeFindings,
  nextShown,
  type Finding,
} from './findings';
import {
  SAVABLE_KEYS,
  bareInstructionNote,
  fieldValuesOf,
  markedStageOf,
  sourceStageOf,
} from './view-stage';
import { useInitialCheck } from './use-initial-check';
import { useStageSources } from './use-stage-sources';
import { LinkOutputDialog, type LinkDialogValues } from './LinkOutputDialog';

/** The editable keys of a stage, by kind, as `stage_fields` gives them. */
export type StageFieldsByKind = Readonly<
  Record<string, readonly StageFieldRule[]>
>;

interface LinkRequest {
  readonly sourceId: string;
  readonly targetId: string;
  readonly values: LinkDialogValues;
}

// Who a live-region hold is for: a draft and the text its check reads.
interface Hold {
  readonly draft: object;
  readonly text: string;
}

/**
 * Whether two steps of the history are the same step. A step with a text a
 * save could write is told by that text: a step restored from the history
 * writes its own text again, and recording it must leave the redo list
 * alone. Two steps with no such text are the same step only when they hold
 * the same draft, so every change to a draft the writer cannot write yet is
 * a step of its own.
 */
const sameStep = (one: RestorePoint, other: RestorePoint) =>
  one.text !== undefined || other.text !== undefined
    ? one.text === other.text
    : one.draft === other.draft;

const count = (n: number) => n.toLocaleString('en-US');

type OutputField = 'name' | 'path';

interface OutputFieldFailure {
  readonly key: string;
  readonly stageId: string;
  readonly outputId: string;
  readonly field: OutputField;
  readonly message: string;
}

function outputFailuresOf(
  stages: readonly DraftStage[],
): readonly OutputFieldFailure[] {
  const failures: OutputFieldFailure[] = [];
  for (const stage of stages) {
    const errors = outputRowErrors(stage.outputs ?? []);
    for (const output of stage.outputs ?? []) {
      for (const field of ['name', 'path'] as const) {
        const message = errors[output.id]?.[field];
        if (message === undefined) continue;
        failures.push({
          key: JSON.stringify([stage.id, output.id, field, message]),
          stageId: stage.id,
          outputId: output.id,
          field,
          message,
        });
      }
    }
  }
  return failures;
}

/**
 * What the check found wrong with the text, worst first. A text may hold
 * thousands of findings, so `findingsPage` gives a page of them at a time and
 * the list says how many are left.
 */
function Findings({ diagnostics }: { diagnostics: readonly Finding[] }) {
  const [shown, setShown] = useState(FINDINGS_PER_PAGE);
  const { page, left, more } = findingsPage({ diagnostics }, shown);
  if (page.length === 0) return null;
  return (
    <Alert
      type="warning"
      header="The text has problems."
      data-testid="yaml-problems"
    >
      <ul>
        {page.map((finding, index) => (
          <li key={`${finding.line}-${finding.path}-${index}`}>
            {finding.line === undefined
              ? finding.message
              : `Line ${finding.line}: ${finding.message}`}
          </li>
        ))}
      </ul>
      {left > 0 && (
        <p data-testid="yaml-problems-left">
          {count(left)} more {left === 1 ? 'problem' : 'problems'}.{' '}
          {more > 0 ? (
            <Button
              variant="inline-link"
              onClick={() => setShown(nextShown(shown))}
            >
              Show {count(more)} more
            </Button>
          ) : (
            'Fix these and check again to see the rest.'
          )}
        </p>
      )}
    </Alert>
  );
}

/** Why a stage cannot be deleted: a recipe runs nothing without one. */
const LAST_STAGE_REASON = 'A recipe needs at least one stage.';

/**
 * What the read-only note adds by default. A recipe opened from the Library
 * cannot be edited where it stands, so the note says the way on instead of
 * only saying no.
 */
export const COPY_TO_CHANGE = 'Copy and edit this recipe to change it';

/** The flow check as the pill on the floor bar words it. */
const CHECK_WORDS: Readonly<Record<DraftStatus, string>> = {
  unchecked: 'Not checked yet',
  waiting: 'Waiting to check',
  checking: 'Checking',
  valid: 'Flow valid',
  invalid: 'Flow needs fixes',
  failed: 'Check failed',
};

/** The colour the pill takes for a check state. */
function checkTone(status: DraftStatus): FloorCheck['tone'] {
  if (status === 'valid') return 'valid';
  if (status === 'invalid' || status === 'failed') return 'invalid';
  return 'pending';
}

/** The check states that end a check, and so are worth announcing. */
const SETTLED_CHECKS: ReadonlySet<DraftStatus> = new Set([
  'valid',
  'invalid',
  'failed',
]);

function shortcutKeyOf(event: globalThis.KeyboardEvent): ShortcutKey {
  return {
    key: event.key,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    shiftKey: event.shiftKey,
    altKey: event.altKey,
    repeat: event.repeat,
    isComposing: event.isComposing,
    keyCode: event.keyCode,
  };
}

// The loop of a stage as the drawing takes it: the entry by name and the passes.
function drawnLoop(
  draft: Draft,
  stage: DraftStage,
): { on_fail?: string; max_iterations?: number } {
  const { on_fail, max_iterations } = loopKeysOf(draft, stage);
  return {
    ...(on_fail === undefined ? {} : { on_fail }),
    // A typed text that is no whole number draws the default until Save refuses it.
    ...(max_iterations === undefined || !Number.isInteger(max_iterations)
      ? {}
      : { max_iterations }),
  };
}

/**
 * The Design view: the drawing in the middle, the components on the left,
 * and a side column with the text of the workflow and the keys of the stage
 * that is picked. Each leaf stage of the drawing ends in a stop mark. A
 * read-only recipe has no components column, no Undo or Redo and no stage
 * actions: nothing there could act on it.
 *
 * The stages are edited through the editor that the page already holds, and
 * a save writes its text. The text under YAML can also be typed over, which
 * goes to the editor as one raw edit: a save then writes that text as it
 * stands, on the same base hash and with the same conflict rules, and the
 * keys of a stage are read-only until it is saved or the file is loaded
 * again, because the stages on the page describe the file and not the text
 * typed over it. Undo and redo move the whole recipe: each step carries the
 * draft that writes its text, so the drawing, the keys of a stage, the
 * parameters, the checks and the text go back together and Save writes what
 * is shown. Those steps belong to the load in `loaded`: another load is
 * another workflow, and the history starts over for it.
 */
export function DesignView({
  editor,
  loaded,
  harness,
  validate,
  scheduler,
  stageFields = {},
  agents = KNOWN_AGENTS,
  submittedText,
  controlsInPageHeader = false,
  onOutcome,
  readOnlyNote = COPY_TO_CHANGE,
}: {
  editor: Editor;
  /**
   * The load the editor was opened with, read by its identity alone: another
   * one is another workflow, whatever its name, its hash or its text, and the
   * undo history starts over for it.
   */
  loaded: LoadedWorkflow;
  /** The harness that runs the stages, shown on each stage. */
  harness: string;
  /** Checks a text, as `POST /api/validate` does. */
  validate: ValidatePort;
  /** Waits between a change and the check of the text. */
  scheduler: Scheduler;
  /** The keys a stage of each kind may have, from `stage_fields`. */
  stageFields?: StageFieldsByKind;
  /** The agents to offer for the `agent` key. */
  agents?: readonly { readonly id: string; readonly summary: string }[];
  /** The text sent by the Save control in the page header. */
  submittedText?: string;
  /**
   * Moves the save control into the page header. The flow check is not the
   * header's: it is the pill on the floor bar, worded from the draft this
   * view already holds, so no caller is told about it.
   */
  controlsInPageHeader?: boolean;
  /** Told the outcome the intent card shows, so the page title can show it. */
  onOutcome?: (outcome: string) => void;
  /** The way on that the read-only note gives. */
  readOnlyNote?: string;
}) {
  const { state } = editor;
  const headingId = useId();
  const savedText = state.saved.text;
  // The text a save would write. A draft the writer cannot write in place has
  // none: `refusal` then says why, Save is shut, and the pane shows the file
  // as it stands. A gate made an agent stage waits for its agent: the pane shows its text with the empty agent, and Save
  // is shut until one is picked.
  const written = useMemo(() => textOf(state), [state]);
  const rawText = rawTextOf(state);
  // The text the save in flight sent, kept so a later edit does not change
  // what the places of the stages are read for.
  const [sent, setSent] = useState<string>();
  const sentText = submittedText ?? sent;
  // The step the recipe is at. A point carries the draft that writes its
  // text, so a step back puts the whole recipe back and not the text alone.
  const history = useEditHistory<RestorePoint>(
    {
      text: savedText,
      shown: savedText,
      draft: state.draft,
      selectedId: state.selectedId,
    },
    sameStep,
  );
  const draft = useYamlDraft({
    initialText: savedText,
    name: state.saved.name,
    baseHash: state.saved.hash,
    validate,
    scheduler,
  });
  const { record, reset, undo, redo, undoPoint, redoPoint } = history;
  const { edit } = draft;
  // The history holds the texts of one draft, so it is of the load that
  // opened that draft. The load the page hands over says which: a save gives
  // the next version of the same file under the same load, and the file
  // loaded again stays under it too, while another workflow is another load
  // and the texts of the one before it are gone with its draft. The name, the
  // hash and the text cannot stand in for it, because two workflows can hold
  // the same bytes under the same name.
  const held = useRef(loaded);
  useEffect(() => {
    if (held.current === loaded) return;
    held.current = loaded;
    reset({
      text: savedText,
      shown: savedText,
      draft: state.draft,
      selectedId: state.selectedId,
    });
  }, [loaded, reset, savedText, state.draft, state.selectedId]);
  // The draft opens its text unchecked, so the keys of a stage are read from
  // a check of the file as it was loaded, and where each stage of the draft
  // came from in that same file is read beside it.
  const opened = useInitialCheck({
    text: savedText,
    name: state.saved.name,
    validate,
  });
  const sources = useStageSources({
    text: savedText,
    draft: state.draft,
    // The text of the save in flight, which is about to become the file. The
    // editor takes edits while it is in flight, so the places of the stages
    // must come from the draft that sent it, not from the one on the page
    // when its answer arrives.
    ...(state.save.phase === 'saving' && sentText !== undefined
      ? { submitted: sentText }
      : {}),
  });
  // Every change of the recipe is a step, and the draft that made it is kept
  // with it, so a step back restores the recipe. A draft the writer cannot
  // write in place yet, as a half-filled output row leaves it, is a step
  // too: it has no text of its own, and the step goes on showing the newest
  // text a save could write, which is what the pane and the check read.
  const shown = history.point.shown;
  // The text the check reads for the draft on the page, which a hold names.
  const textNow = useRef('');
  textNow.current = written ?? shown;
  useEffect(() => {
    record({
      ...(written === undefined ? {} : { text: written }),
      shown: written ?? shown,
      draft: state.draft,
      selectedId: state.selectedId,
    });
  }, [record, shown, state.draft, state.selectedId, written]);
  useEffect(() => edit(shown), [edit, shown]);

  const answer = draft.answer;
  // The list is about the text on screen. The editor's check, which holds a
  // refused save's findings, is about the draft that was sent, so it joins
  // only while that draft is still the one on the page: a step of the history
  // is a change of the recipe, which makes a revision the check has not
  // answered for.
  const findings = useMemo(
    () =>
      mergeFindings(
        answer?.diagnostics ?? [],
        state.check.revision === state.revision ? state.check.diagnostics : [],
      ),
    [answer, state.check, state.revision],
  );
  // The view of the text as it is now, when a check of it has answered with
  // one. Anything else is a view of an earlier text, which names the stages
  // of this draft only while no stage was added, deleted or moved since.
  const ofNow = answer?.view ? answer : undefined;
  const checked = ofNow ?? draft.lastGood ?? opened.answer;
  // A text typed over the file is drawn once a check finds it valid; until
  // then, and for an edit in the form, the draft's outcome is the one shown.
  const typedOutcome = (ofNow?.view?.intent as { outcome?: unknown } | null)
    ?.outcome;
  const drawnOutcome =
    typeof typedOutcome === 'string'
      ? typedOutcome
      : (state.draft.outcome ?? state.saved.view.intent.outcome);
  useEffect(() => onOutcome?.(drawnOutcome), [drawnOutcome, onOutcome]);
  const stageProblems = useMemo(() => problemsOfDraft(state), [state]);
  const spec = useMemo(
    () => ({
      name: state.saved.view.name,
      intent: {
        ...state.saved.view.intent,
        outcome: shownOutcome(drawnOutcome),
      },
      paramCount: state.draft.params.length,
      checkCount: (state.draft.checks ?? []).length,
      stages: state.draft.stages.map((stage) => {
        const from = state.bases.indexOf(stage.id);
        const source = from < 0 ? undefined : state.saved.view.stages[from];
        const problems = stageProblems
          .filter((candidate) => candidate.stageId === stage.id)
          .map(({ message }) => message);
        return {
          id: stage.id,
          name: stage.name,
          agent: stage.agent,
          // A gate made an agent stage has no agent until one is picked.
          ...(stage.kind === undefined &&
          stage.agent === '' &&
          (source === undefined ||
            isGate(String(source.kind)) ||
            source.agent !== '')
            ? { noAgent: true }
            : {}),
          // A stage of a kind the page does not know keeps the kind the file gave it.
          ...(stage.kind === undefined
            ? source &&
              source.kind !== undefined &&
              source.kind !== 'agent' &&
              !isGate(String(source.kind))
              ? { kind: String(source.kind) }
              : {}
            : { kind: stage.kind }),
          ...(source?.outcome === undefined ? {} : { outcome: source.outcome }),
          outputs: Object.fromEntries(
            (stage.outputs ?? []).map((output) => [output.name, output.path]),
          ),
          ...(source?.prompt_file === undefined
            ? { prompt: stage.prompt }
            : { prompt_file: source.prompt_file }),
          ...drawnLoop(state.draft, stage),
          ...(problems.length === 0 ? {} : { problems }),
        };
      }),
    }),
    [
      drawnOutcome,
      stageProblems,
      state.bases,
      state.draft.params.length,
      state.draft.stages,
      state.saved.view,
      state.draft.checks,
    ],
  );
  const graph = useMemo(() => buildGraph(spec, harness), [spec, harness]);
  const { select } = editor;
  // Counts the times a stage has been chosen in the drawing, so the side
  // column opens its keys each time, as the drawing says it will.
  const [opens, setOpens] = useState(0);
  // Choosing a card with the pointer shows its keys and leaves the focus on
  // the card, so the keys of the drawing still reach it.
  const [picks, setPicks] = useState(0);
  const [paramOpens, setParamOpens] = useState(0);
  const [checkOpens, setCheckOpens] = useState(0);
  const [intentOpens, setIntentOpens] = useState(0);
  // The intent card is picked rather than a stage, so the drawing marks it.
  const [intentPicked, setIntentPicked] = useState(false);
  // A stage chosen any other way, as an added one is, takes the mark back.
  useEffect(() => setIntentPicked(false), [state.selectedId]);
  const [announcement, setAnnouncement] = useState({ text: '', count: 0 });
  // The draft a field error or a refusal was announced against, with the
  // text the check reads for it. The check of that text cannot replace the
  // words. A hold answers one check and goes with the draft or the text:
  // Undo and Redo bring back the very draft an earlier hold was for, and a
  // raw edit changes the text under the same draft, and the check of either
  // is its only answer.
  const heldFor = useRef<Hold | undefined>(undefined);
  const announceHeld = useCallback((text: string, draft: object) => {
    heldFor.current = { draft, text: textNow.current };
    setAnnouncement(({ count }) => ({ text, count: count + 1 }));
  }, []);
  useEffect(() => {
    if (heldFor.current?.draft !== state.draft) heldFor.current = undefined;
  }, [state.draft]);
  // An edit that says what it did, a stage added, moved or deleted or a link
  // drawn or removed, is answered by those words. `Flow valid` from the check
  // of the draft it made adds nothing, so it does not replace them; a check
  // that finds a problem is still said.
  const editSaid = useRef<object | undefined>(undefined);
  const saidFor = useRef<Hold | undefined>(undefined);
  const announceEdit = useCallback(
    (text: string) => {
      editSaid.current = state.draft;
      setAnnouncement(({ count }) => ({ text, count: count + 1 }));
    },
    [state.draft],
  );
  useEffect(() => {
    const edited =
      editSaid.current !== undefined && editSaid.current !== state.draft;
    if (edited) editSaid.current = undefined;
    saidFor.current = edited
      ? { draft: state.draft, text: textNow.current }
      : undefined;
  }, [state.draft]);
  const findingsRef = useRef<HTMLDivElement>(null);
  const [linkMessage, setLinkMessage] = useState<string>();
  const [linkRequest, setLinkRequest] = useState<LinkRequest>();
  const showLinkMessage = useCallback(
    (message: string) => {
      setLinkMessage(message);
      announceHeld(message, state.draft);
    },
    [announceHeld, state.draft],
  );
  const announceLinkDialogError = useCallback(
    (message: string | undefined) => {
      if (message) announceHeld(message, state.draft);
    },
    [announceHeld, state.draft],
  );
  const showLinkDone = useCallback(
    (message: string) => {
      setLinkMessage(message);
      announceEdit(message);
    },
    [announceEdit],
  );
  const announceLinked = useCallback(
    (source: string, output: string, target: string) =>
      showLinkDone(`Linked ${source}.${output} to ${target}.`),
    [showLinkDone],
  );
  const paramNameErrors = useMemo(
    () =>
      Object.fromEntries(
        state.draft.params.flatMap((param) => {
          const error = parameterNameError(param.name);
          return error ? [[param.id, error]] : [];
        }),
      ),
    [state.draft.params],
  );
  const parameterNameFailure = Object.values(paramNameErrors)[0];
  const outputFieldFailures = useMemo(
    () => outputFailuresOf(state.draft.stages),
    [state.draft.stages],
  );
  const outputFieldFailure = outputFieldFailures[0]?.message;
  const checkErrors = useMemo(
    () => checkRowErrors(state.draft.checks ?? []),
    [state.draft.checks],
  );
  const checkFieldFailure = Object.values(checkErrors)
    .flatMap(({ id, file, run }) => [id, file, run])
    .find((error) => error !== undefined);
  const declaredCheckKeys = useMemo(
    () => new Set((state.draft.checks ?? []).map(({ key }) => key)),
    [state.draft.checks],
  );
  const doneWhenFailingStages = useMemo(
    () =>
      state.draft.stages
        .filter((stage) =>
          (stage.doneWhen ?? []).some(
            (reference) =>
              'id' in reference || !declaredCheckKeys.has(reference.key),
          ),
        )
        .map((stage) => stage.id),
    [declaredCheckKeys, state.draft.stages],
  );
  const doneWhenFailure =
    doneWhenFailingStages.length > 0 ? CHECK_REFERENCE_ERROR : undefined;
  // Which field is wrong right now, by the field itself and not by what is
  // wrong with it: the same field can go from one wrong value to another.
  const failingFields = useMemo(
    () =>
      new Set<string>([
        ...Object.keys(paramNameErrors).map((id) => `param:${id}`),
        ...outputFieldFailures.map(
          ({ stageId, outputId, field }) =>
            `output:${stageId}:${outputId}:${field}`,
        ),
        ...Object.entries(checkErrors)
          .filter(([, { id, file, run }]) =>
            [id, file, run].some((error) => error !== undefined),
          )
          .map(([key]) => `check:${key}`),
        ...doneWhenFailingStages.map((stageId) => `done-when:${stageId}`),
      ]),
    [paramNameErrors, outputFieldFailures, checkErrors, doneWhenFailingStages],
  );
  // The field the last edit changed, as a key of the set above.
  const editedField = useRef<string | undefined>(undefined);
  // An edit that leaves the field it touched wrong keeps the hold, whether or
  // not the error itself is news. Changing one wrong value for another wrong
  // one says the same thing about the same field, so nothing is announced
  // again, and without this the check behind that keystroke took the error's
  // place. An edit to a field that is not wrong is not held, which is what
  // keeps a later edit's answer spoken while an old error still stands.
  useEffect(() => {
    const edited = editedField.current;
    editedField.current = undefined;
    if (edited !== undefined && failingFields.has(edited)) {
      heldFor.current = { draft: state.draft, text: textNow.current };
    }
  }, [failingFields, state.draft]);
  const announcedNameFailure = useRef(false);
  useEffect(() => {
    if (parameterNameFailure === undefined) {
      announcedNameFailure.current = false;
      return;
    }
    if (announcedNameFailure.current) return;
    announcedNameFailure.current = true;
    announceHeld(parameterNameFailure, state.draft);
  }, [announceHeld, parameterNameFailure, state.draft]);
  const activeOutputFailures = useRef<ReadonlySet<string>>(new Set());
  const changedOutputField = useRef<
    | {
        readonly stageId: string;
        readonly outputId: string;
        readonly field: OutputField;
      }
    | undefined
  >(undefined);
  useEffect(() => {
    const previous = activeOutputFailures.current;
    activeOutputFailures.current = new Set(
      outputFieldFailures.map(({ key }) => key),
    );
    const added = outputFieldFailures.filter(({ key }) => !previous.has(key));
    const changed = changedOutputField.current;
    changedOutputField.current = undefined;
    const failure =
      added.find(
        ({ stageId, outputId, field }) =>
          stageId === changed?.stageId &&
          outputId === changed.outputId &&
          field === changed.field,
      ) ?? added[0];
    if (!failure) return;
    announceHeld(failure.message, state.draft);
  }, [announceHeld, outputFieldFailures, state.draft]);
  const checkWords = draft.failure ?? CHECK_WORDS[draft.status];
  // Every keystroke puts the check back to waiting and then checking, so only
  // the state that ends a check is said, and only when it is not the state
  // already announced. The pill itself is no live region, which leaves this
  // the one place a check is announced from.
  //
  // A field error or a refusal holds back the check that answers the same
  // draft, and only that one. A refusal makes no new draft, so the check of
  // the edit before it may still be running and would replace the reason.
  // The one live region holds one announcement and a check settles
  // a moment after the keystroke that raised the error: without the hold,
  // someone who typed an invalid name heard the error replaced by `Flow
  // valid`, which is both the wrong answer to what they just did and the loss
  // of the error itself. The status is delayed and not dropped: fixing the
  // field makes a new draft, which runs this effect again, so the status is
  // said then, also when a check settled before the error was typed.
  //
  // The hold follows the edit, not the error. Holding while any error stood
  // silenced every check for as long as it stood, whatever edit it came from,
  // so a name left wrong in one output row, or a done_when naming a check
  // that is gone, left a whole session answerless. A new edit puts the check
  // back to waiting, which is where the hold is dropped, so the next edit's
  // answer is spoken with the error still standing.
  //
  // What was said is forgotten the moment a new check starts, because each
  // check is its own answer to its own edit. Two edits that both leave the
  // flow valid are two answers of `Flow valid`, and holding the words alone
  // would leave the second edit with nothing said about it at all.
  const announcedCheck = useRef<string | undefined>(undefined);
  // An edit reaches the check two renders after the draft changes, so until
  // the check holds the text of this draft its status is the last edit's.
  const checkIsOfDraft = draft.text === (written ?? shown);
  useEffect(() => {
    if (!checkIsOfDraft) return;
    const isHeld = (hold: Hold | undefined) =>
      hold?.draft === state.draft && hold.text === draft.text;
    // The text moved off a hold, so the check that comes back to it later
    // is a new answer, not the held one. A lost session settles every
    // status at once, so this cannot wait for a check to start.
    if (heldFor.current?.text !== draft.text) heldFor.current = undefined;
    if (saidFor.current?.text !== draft.text) saidFor.current = undefined;
    if (!SETTLED_CHECKS.has(draft.status)) {
      announcedCheck.current = undefined;
      return;
    }
    // The held words and this check answer the same draft, so the words
    // stay. A later edit makes another draft or another text, which this no
    // longer matches, and that edit's answer is spoken however long an error
    // has stood.
    // A held check is not spoken, so it is not the last thing said: the
    // next run of this effect, such as the edit that fixes the field, says
    // the status even when no new check started.
    if (isHeld(heldFor.current)) {
      heldFor.current = undefined;
      announcedCheck.current = undefined;
      return;
    }
    if (isHeld(saidFor.current)) {
      saidFor.current = undefined;
      if (draft.status === 'valid') {
        announcedCheck.current = undefined;
        return;
      }
    }
    if (announcedCheck.current === checkWords) return;
    announcedCheck.current = checkWords;
    setAnnouncement(({ count }) => ({ text: checkWords, count: count + 1 }));
  }, [checkIsOfDraft, checkWords, draft.status, draft.text, state.draft]);
  const announcedCheckFailure = useRef<string | undefined>(undefined);
  useEffect(() => {
    const failure = checkFieldFailure ?? doneWhenFailure;
    if (failure === undefined) {
      announcedCheckFailure.current = undefined;
      return;
    }
    if (announcedCheckFailure.current === failure) return;
    announcedCheckFailure.current = failure;
    announceHeld(failure, state.draft);
  }, [announceHeld, checkFieldFailure, doneWhenFailure, state.draft]);
  const selection = useMemo<CanvasSelection>(
    () => ({
      selectedId: intentPicked ? INTENT_ID : stageNodeId(state.selectedId),
      onSelect: (nodeId, by) => {
        if (nodeId === INTENT_ID) {
          setIntentPicked(true);
          setIntentOpens((count) => count + 1);
          return;
        }
        const stage = state.draft.stages.find(
          (candidate) => stageNodeId(candidate.id) === nodeId,
        );
        if (!stage) return;
        setIntentPicked(false);
        select(stage.id);
        if (by === 'key') setOpens((count) => count + 1);
        else setPicks((count) => count + 1);
      },
      onParams: () => setParamOpens((count) => count + 1),
      onProblems: (nodeId) => {
        const stage = state.draft.stages.find(
          (candidate) => stageNodeId(candidate.id) === nodeId,
        );
        if (!stage) return;
        select(stage.id);
        requestAnimationFrame(() => findingsRef.current?.focus());
      },
      onChecks: () => setCheckOpens((count) => count + 1),
    }),
    [intentPicked, state.selectedId, state.draft.stages, select],
  );

  const picked = state.draft.stages.find(
    (stage) => stage.id === state.selectedId,
  );
  const pickedPlace = picked && {
    name: picked.name,
    index: state.draft.stages.indexOf(picked),
    total: state.draft.stages.length,
  };
  const pickedOutputErrors = picked
    ? outputRowErrors(picked.outputs ?? [])
    : {};
  const pickedHasOutputError = Object.values(pickedOutputErrors).some(
    ({ name, path }) => name !== undefined || path !== undefined,
  );
  const pickedDoneWhenError = picked?.doneWhen?.some(
    (reference) => 'id' in reference || !declaredCheckKeys.has(reference.key),
  )
    ? CHECK_REFERENCE_ERROR
    : undefined;
  const pickedIndex = picked ? state.draft.stages.indexOf(picked) : -1;
  const visibleFindings = findings.filter(({ path }) => {
    if (checkFieldFailure && path.startsWith('intent.accept')) return false;
    if (
      pickedDoneWhenError &&
      (path.startsWith(`stages[${pickedIndex}].done_when`) ||
        path.startsWith(`stages.${picked!.name}.done_when`))
    ) {
      return false;
    }
    if (
      pickedHasOutputError &&
      (path.startsWith(`stages[${pickedIndex}].outputs`) ||
        path.startsWith(`stages.${picked!.name}.outputs`))
    ) {
      return false;
    }
    return true;
  });
  // The keys of the picked stage come from the check of the file as it was
  // loaded: that is what the file holds. The stage is taken from the place it
  // was loaded from, which a rename or another stage being added or deleted
  // does not move.
  // The keys of a stage describe the file. While the text has been typed
  // over they cannot be changed, and this says why.
  const editable = canEdit(state);
  const frozen = changeBlocker(state);
  const fileView = opened.answer?.view ?? null;
  const viewStage = picked
    ? sourceStageOf(fileView, sources.of(picked.id))
    : undefined;
  // Whether the prompt is one the editor can read and write. A stage that
  // reads a file, has both keys, or sits in a file whose prompts cannot be
  // found keeps its prompt read-only, with the value the file holds.
  const prompt = picked ? promptFieldOf(state, picked) : undefined;
  const promptRead = prompt?.kind === 'text';
  const values = picked ? fieldValuesOf(viewStage, picked, { promptRead }) : {};
  // The kind is the draft's, which a change of kind moves, and not the file's.
  // A stage of a kind that the page does not know keeps the keys and the kind that the file gave it.
  const fileKind = String(viewStage?.kind ?? 'agent');
  const knownKind = ['agent', 'human_review', 'human_input'].includes(fileKind);
  const kindOf: string = picked?.kind ?? (knownKind ? 'agent' : fileKind);
  const rules = stageFields[kindOf] ?? [];
  // A server that does not describe the keys of a gate has no gates to offer.
  const offered = useMemo(
    () =>
      (['human_review', 'human_input'] as const).filter(
        (kind) => stageFields[kind] !== undefined,
      ),
    [stageFields],
  );
  // The name, the agent and a prompt the editor can read go through the
  // editor; every other key is shown read-only, and a prompt it cannot read
  // is one of them. A save keeps each of their bytes, but nothing on the
  // page can change them yet.
  // A gate whose file has no text under its key has no value to write over, so its instruction is read-only, with why.
  const bareGate =
    picked?.kind !== undefined && picked.instruction === undefined
      ? picked.kind
      : undefined;
  const readOnlyKeys = rules
    .map((rule) => rule.key)
    .filter(
      (key) =>
        !SAVABLE_KEYS.includes(key) ||
        (key === 'prompt' && !promptRead) ||
        key === bareGate,
    );
  const outputSourceBlocker = picked
    ? outputsBlocker(state, picked.id)
    : undefined;
  const outputStructuralBlocker = picked
    ? outputsBlocker(state, picked.id, true)
    : undefined;
  const checkSourceBlocker = checksBlocker(state);
  const checkStructuralBlocker = checksBlocker(state, true);
  const doneWhenSourceBlocker = picked
    ? doneWhenBlocker(state, picked.id)
    : undefined;
  const loopSourceBlocker = picked ? loopBlocker(state, picked.id) : undefined;
  // The page cannot read a prompt file, so a rename leaves its references
  // to the picked stage's outputs as they are, and says so.
  const promptFiles = state.draft.stages.flatMap((one) => {
    const from = state.bases.indexOf(one.id);
    const file =
      from < 0 ? undefined : state.saved.view.stages[from]?.prompt_file;
    return typeof file === 'string' ? [`${one.name} (${file})`] : [];
  });
  const renameNote =
    (picked?.outputs ?? []).length > 0 && promptFiles.length > 0
      ? `A rename does not change the prompt files of ${promptFiles.join(', ')}; edit them by hand.`
      : undefined;
  const notes = {
    ...(renameNote === undefined ? {} : { name: renameNote }),
    ...(prompt?.kind === 'blocked' ? { prompt: prompt.reason } : {}),
    ...(bareGate === undefined
      ? {}
      : { [bareGate]: bareInstructionNote(bareGate) }),
  };
  // The reasons that a kind is off for the picked stage. The writer is asked, so it is asked once for a draft.
  const kindRefusals = useMemo(
    () =>
      Object.fromEntries(
        (['agent', 'human_review', 'human_input'] as const).flatMap((kind) => {
          if (!picked) return [];
          const reason =
            kind === 'agent' || offered.includes(kind)
              ? kindChangeBlocker(state, picked.id, kind)
              : 'This server does not offer it.';
          return reason === undefined ? [] : [[kind, reason] as const];
        }),
      ),
    [state.draft, state.saved, state.bases, picked?.id, offered],
  );
  const stage: LayoutStage | undefined = picked && {
    name: picked.name,
    ...(Object.keys(notes).length === 0 ? {} : { notes }),
    outputs: picked.outputs ?? [],
    outputsDisabled: outputSourceBlocker !== undefined,
    outputsDisabledReason: outputSourceBlocker,
    outputsStructuralDisabled: outputStructuralBlocker !== undefined,
    outputsStructuralDisabledReason: outputStructuralBlocker,
    doneWhen: (picked.doneWhen ?? []).flatMap((reference) =>
      'key' in reference ? [reference.key] : [],
    ),
    doneWhenDisabled: doneWhenSourceBlocker !== undefined,
    doneWhenDisabledReason: doneWhenSourceBlocker,
    doneWhenError: pickedDoneWhenError,
    ...(picked.kind === undefined ? {} : { gate: picked.kind }),
    kindRefusals,
    ...(frozen === undefined ? {} : { kindDisabledReason: frozen }),
    // An input gate has no loop controls, and a review can only halt.
    ...(picked.kind === 'human_input'
      ? {}
      : {
          loop: {
            // `on_fail` names this stage or an earlier one, and no entry whose body holds a Human input.
            entries: loopEntriesOf(state.draft, picked.id, picked.loop?.entry),
            ...(picked.loop === undefined ? {} : { loop: picked.loop }),
            disabled: loopSourceBlocker !== undefined,
            ...(loopSourceBlocker === undefined
              ? {}
              : { disabledReason: loopSourceBlocker }),
            ...(picked.kind === 'human_review'
              ? { haltOnly: true as const }
              : {}),
          },
        }),
    linkTargets: state.draft.stages
      .slice(state.draft.stages.indexOf(picked) + 1)
      .filter((target) => target.kind === undefined)
      .map((target) => ({ id: target.id, name: target.name })),
    linkDisabled: frozen !== undefined,
    linkDisabledReason: frozen,
    rules,
    values,
    // The agent the file names, which stays on offer even when the list of
    // agents does not have it; `values` holds the one chosen since.
    // A stage that was a gate, or is new, had no agent to keep on offer.
    originalAgent:
      (offered.length > 0 && picked.agent === '') ||
      viewStage === undefined ||
      isGate(String(viewStage.kind)) ||
      typeof viewStage.agent !== 'string'
        ? picked.agent || undefined
        : viewStage.agent,
    readOnlyKeys,
    // While the text has been typed over, no key of a stage can be changed:
    // the stage shown is the one the file had, not the one the text holds.
    locked: frozen !== undefined,
  };
  // A file the writer cannot edit in place at all is refused before any
  // change is made; a draft it cannot write is refused as it stands. Both
  // reasons come from the writer itself, through the editor's own state, so
  // the view never carries a second model of what a save would keep.
  // A raw edit writes the whole file, so the writer and its refusals are not
  // used for it.
  const refusal =
    rawText === undefined
      ? (fileBlocker(state) ?? writeBlocker(state))
      : undefined;
  const paramsSourceBlocker = paramsBlocker(state);
  const intentBlocker = outcomeBlocker(state);
  const fieldRefusal =
    (refusal === PARAM_NAME_ERROR && parameterNameFailure !== undefined) ||
    ((refusal === OUTPUT_NAME_ERROR || refusal === OUTPUT_DUPLICATE_ERROR) &&
      outputFieldFailure !== undefined) ||
    ((refusal === CHECK_ID_ERROR ||
      refusal === CHECK_DUPLICATE_ERROR ||
      refusal === CHECK_RUN_ERROR ||
      refusal === CHECK_RUN_BLANK_ERROR ||
      refusal === CHECK_REFERENCE_ERROR) &&
      (checkFieldFailure !== undefined || doneWhenFailure !== undefined)) ||
    (state.draft.outcome !== undefined &&
      refusal === outcomeError(state.draft.outcome));
  const pageRefusal = fieldRefusal ? undefined : refusal;
  const paramsMessage = paramsSourceBlocker ?? pageRefusal;
  // Why a stage cannot be moved right now: a change the draft cannot take at
  // all, or a save in flight. A move adds no stage, so the stage limit below
  // has no say in it, and this is the reason `moveBlocker` starts from.
  const moveDisabledReason = insertionBlocker(state);
  const insertDisabledReason =
    moveDisabledReason ??
    (!canAddStage(state.draft)
      ? `A recipe has at most ${MAX_STAGES} stages.`
      : undefined);

  // What a refused move said. It is shown until the next move is tried, so
  // the reason stays on the page while the person reads it.
  const [moveMessage, setMoveMessage] = useState<string>();
  // What an ask about an arrow said, with the arrow it was asked at, so the
  // reason is shown beside that arrow and beside no other. Another step of
  // the recipe makes it stale, which the effect below drops.
  const [arrowNote, setArrowNote] = useState<ArrowNote>();
  useEffect(() => setArrowNote(undefined), [state.draft]);
  // What a refused delete said, kept on the page the same way.
  const [deleteMessage, setDeleteMessage] = useState<string>();
  // Says a move was refused, where it was asked: beside the arrow for an ask
  // made at one, above the drawing otherwise. Either way it is said once, in
  // the one live region.
  const refuse = useCallback(
    (reason: string, at?: ArrowKey) => {
      if (at) setArrowNote({ ...at, text: reason });
      else setMoveMessage(reason);
      announceHeld(reason, state.draft);
    },
    [announceHeld, state.draft],
  );
  // Adds a stage with an agent, or a gate when `agent` names a kind of gate. A Human input is not added inside a loop.
  const insertAgent = useCallback(
    (index: number, agent: string) => {
      if (insertDisabledReason !== undefined) return;
      if (isGate(agent) && !offered.includes(agent)) return;
      const blocked = gateInsertBlocker(state.draft, index, agent);
      if (blocked !== undefined) {
        refuse(blocked);
        return;
      }
      editor.insert(index, agent);
      setOpens((count) => count + 1);
      announceEdit(
        isGate(agent)
          ? `${agent === 'human_review' ? 'Human review' : 'Human input'} ${nextGateName(state.draft, agent)} added.`
          : `Stage ${nextStageName(state.draft)} added with ${agent}.`,
      );
    },
    [announceEdit, editor, insertDisabledReason, offered, refuse, state.draft],
  );
  const deleteBlocker =
    frozen ?? (canRemoveStage(state.draft) ? undefined : LAST_STAGE_REASON);
  // Deletes a stage, whether the ask came from the button in Properties or
  // from the key on the card: one path, one set of reasons for refusing, one
  // announcement. The ask from the drawing leaves the focus to the drawing,
  // which moves it to the card that took the deleted one's place.
  const deleteStage = useCallback(
    (stageId: string, askedFrom: 'panel' | 'drawing') => {
      const stage = state.draft.stages.find(
        (candidate) => candidate.id === stageId,
      );
      if (!stage) return;
      if (deleteBlocker !== undefined) {
        setDeleteMessage(deleteBlocker);
        announceHeld(deleteBlocker, state.draft);
        return;
      }
      setDeleteMessage(undefined);
      editor.remove(stage.id);
      if (askedFrom === 'panel') setOpens((count) => count + 1);
      announceEdit(
        `Deleted stage ${stage.name || 'with no name'}. Undo brings it back.`,
      );
    },
    [announceEdit, announceHeld, deleteBlocker, editor, state.draft],
  );
  // Moves a stage, wherever the ask came from. A refusal is shown where the
  // ask was made: beside the arrow for an ask about an arrow, above the
  // drawing for the Move buttons and a dragged card.
  const moveTo = useCallback(
    (stageId: string, to: number, at?: ArrowKey) => {
      const place = state.draft.stages.findIndex(
        (candidate) => candidate.id === stageId,
      );
      if (place < 0 || to === place) return;
      const blocker = moveBlocker(state, stageId, to);
      if (blocker !== undefined) {
        refuse(blocker, at);
        return;
      }
      const stage = state.draft.stages[place]!;
      setMoveMessage(undefined);
      setArrowNote(undefined);
      editor.move(stageId, to);
      announceEdit(
        `Stage ${stage.name} moved to step ${to + 1} of ${state.draft.stages.length}.`,
      );
    },
    [announceEdit, editor, refuse, state],
  );
  // Where a card dropped at `index` lands: dropping below where it came from
  // leaves one fewer card above it.
  const moveToDrop = useCallback(
    (nodeId: string, index: number) => {
      const stageId = state.draft.stages.find(
        (candidate) => stageNodeId(candidate.id) === nodeId,
      )?.id;
      if (stageId === undefined) return;
      const from = state.draft.stages.findIndex(
        (candidate) => candidate.id === stageId,
      );
      moveTo(stageId, index > from ? index - 1 : index);
    },
    [moveTo, state.draft.stages],
  );

  // Why the text cannot be typed into now, if it cannot: read-only, a load,
  // or a save on its way to the server.
  const blocked = textBlocker(state);
  // A step moves the whole recipe, so it is refused for the same reasons
  // typing the text over is: a read-only recipe, a load, or a save in flight.
  const stepHistory = useCallback(
    (asked: 'undo' | 'redo') => {
      const undoing = asked === 'undo';
      const point = undoing ? undoPoint : redoPoint;
      if (!editable || point === undefined || blocked !== undefined) return;
      editor.restore(point);
      if (undoing) undo();
      else redo();
    },
    [blocked, editable, editor, redo, redoPoint, undo, undoPoint],
  );

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      const asked = undoShortcut(shortcutKeyOf(event));
      if (asked === undefined) return;
      // Inside a box a person types in, the undo of the box wins: it takes
      // back the keystrokes, which is what the press asked for there.
      if (inTextField(event.target)) return;
      event.preventDefault();
      stepHistory(asked);
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [stepHistory]);
  const onUndo = useCallback(() => stepHistory('undo'), [stepHistory]);
  const onRedo = useCallback(() => stepHistory('redo'), [stepHistory]);

  // The lines of a stage are named only while the drawing and the text agree
  // on them. A raw edit leaves the draft on the loaded stages while the check
  // parses whatever was typed, so the stage at a given place in that parse
  // need not be the one that is picked: a rename, a reorder, a deletion or a
  // replacement that keeps the count would mark another stage's lines.
  const marked =
    pickedPlace && rawText === undefined
      ? markedStageOf(checked?.view, pickedPlace, {
          stale: ofNow === undefined,
          sources: state.draft.stages.map((one) => sources.of(one.id)),
        })
      : undefined;

  const stageIdFromNode = useCallback(
    (nodeId: string) =>
      state.draft.stages.find(
        (candidate) => stageNodeId(candidate.id) === nodeId,
      )?.id,
    [state.draft.stages],
  );
  // Runs the stage of `nodeId` right after the node the arrow comes from. The
  // intent comes before every stage, so an arrow from it says "run first".
  // A place is counted in the list as it would stand after the move, which is
  // one lower when the stage is moving down the list.
  const runAfter = useCallback(
    (afterNodeId: string, nodeId: string, at?: ArrowKey) => {
      const stageId = stageIdFromNode(nodeId);
      if (stageId === undefined) return;
      const stages = state.draft.stages;
      const from = stages.findIndex((stage) => stage.id === stageId);
      if (from < 0) return;
      if (afterNodeId === INTENT_ID) {
        moveTo(stageId, 0, at);
        return;
      }
      const afterId = stageIdFromNode(afterNodeId);
      if (afterId === undefined || afterId === stageId) return;
      const after = stages.findIndex((stage) => stage.id === afterId);
      if (after < 0) return;
      moveTo(stageId, placeAfter(from, after), at);
    },
    [moveTo, stageIdFromNode, state.draft.stages],
  );
  // Cuts the stage of `nodeId` out of its place: the stage before it runs
  // straight on to the one after, and the stage goes last.
  const runLast = useCallback(
    (nodeId: string, at: ArrowKey) => {
      const stageId = stageIdFromNode(nodeId);
      if (stageId === undefined) return;
      const stages = state.draft.stages;
      const last = stages.length - 1;
      const stage = stages.find((candidate) => candidate.id === stageId);
      if (!stage) return;
      // A recipe that takes no change at all says that first: it is the
      // reason, whatever place the stage is in.
      if (moveDisabledReason !== undefined) {
        refuse(moveDisabledReason, at);
        return;
      }
      if (stages.indexOf(stage) === last) {
        refuse(`\`${stage.name}\` already runs last.`, at);
        return;
      }
      moveTo(stageId, last, at);
    },
    [moveDisabledReason, moveTo, refuse, stageIdFromNode, state.draft.stages],
  );

  const deleteLinkBlocker = useCallback(
    (
      sourceNodeId: string,
      targetNodeId: string,
      output: string,
      generated: boolean,
    ) => {
      if (!generated) return frozen;
      const sourceId = stageIdFromNode(sourceNodeId);
      const targetId = stageIdFromNode(targetNodeId);
      return sourceId && targetId
        ? dataUnlinkBlocker(state, sourceId, targetId, output)
        : 'The output link no longer matches these stages.';
    },
    [frozen, stageIdFromNode, state],
  );
  const linkStages = useCallback(
    (sourceNodeId: string, targetNodeId: string) => {
      const sourceId = stageIdFromNode(sourceNodeId) ?? sourceNodeId;
      const targetId = stageIdFromNode(targetNodeId) ?? targetNodeId;
      const sourceIndex = state.draft.stages.findIndex(
        (stage) => stage.id === sourceId,
      );
      const targetIndex = state.draft.stages.findIndex(
        (stage) => stage.id === targetId,
      );
      const source = state.draft.stages[sourceIndex];
      const target = state.draft.stages[targetIndex];
      if (!source || !target) {
        showLinkMessage('The output link no longer matches these stages.');
        return;
      }
      if (sourceIndex === targetIndex) {
        showLinkMessage('A stage cannot link an output to itself.');
        return;
      }
      if (targetIndex < sourceIndex) {
        showLinkMessage('An output can link only to a later stage.');
        return;
      }
      const outputs = source.outputs ?? [];
      const structureBlocker = dataLinkStructureBlocker(
        state,
        sourceId,
        targetId,
        outputs.length === 0,
      );
      if (structureBlocker) {
        showLinkMessage(structureBlocker);
        return;
      }
      setLinkMessage(undefined);
      if (outputs.length === 1) {
        const output = outputs[0]!;
        const blocker = dataLinkBlocker(state, sourceId, targetId, output.name);
        if (blocker) {
          showLinkMessage(blocker);
          return;
        }
        editor.linkOutput(sourceId, targetId, output.name);
        select(targetId);
        setOpens((count) => count + 1);
        announceLinked(source.name, output.name, target.name);
        return;
      }
      setLinkRequest({
        sourceId,
        targetId,
        values: { outputName: '', outputPath: '' },
      });
    },
    [announceLinked, editor, select, showLinkMessage, stageIdFromNode, state],
  );
  const confirmLink = useCallback(() => {
    if (!linkRequest) return;
    const source = state.draft.stages.find(
      (stage) => stage.id === linkRequest.sourceId,
    );
    const target = state.draft.stages.find(
      (stage) => stage.id === linkRequest.targetId,
    );
    if (!source || !target) {
      setLinkRequest(undefined);
      showLinkMessage('The output link no longer matches these stages.');
      return;
    }
    const outputs = source.outputs ?? [];
    const newOutput =
      outputs.length === 0
        ? {
            name: linkRequest.values.outputName,
            path: linkRequest.values.outputPath,
          }
        : undefined;
    const blocker = dataLinkBlocker(
      state,
      source.id,
      target.id,
      linkRequest.values.outputName,
      newOutput,
    );
    if (blocker) {
      showLinkMessage(blocker);
      return;
    }
    editor.linkOutput(
      source.id,
      target.id,
      linkRequest.values.outputName,
      newOutput,
    );
    select(target.id);
    setOpens((count) => count + 1);
    setLinkRequest(undefined);
    announceLinked(source.name, linkRequest.values.outputName, target.name);
  }, [announceLinked, editor, linkRequest, select, showLinkMessage, state]);
  const deleteLink = useCallback(
    (
      sourceNodeId: string,
      targetNodeId: string,
      output: string,
      generated: boolean,
    ) => {
      const sourceId = stageIdFromNode(sourceNodeId);
      const targetId = stageIdFromNode(targetNodeId);
      if (!sourceId || !targetId) return;
      if (generated) {
        editor.unlinkOutput(sourceId, targetId, output);
        select(targetId);
        showLinkDone(`Link ${output} removed.`);
        return;
      }
      select(targetId);
      setOpens((count) => count + 1);
      showLinkMessage(
        'This reference lives in the prompt text. Edit the prompt to remove it.',
      );
    },
    [editor, select, showLinkDone, showLinkMessage, stageIdFromNode],
  );

  return (
    <section className="wf-design-view" aria-labelledby={headingId}>
      <h2 className="wf-visually-hidden" id={headingId}>
        Design
      </h2>
      <div
        className="wf-visually-hidden"
        role="status"
        data-testid="designer-live"
      >
        <span key={announcement.count}>{announcement.text}</span>
      </div>
      <SpaceBetween size="m">
        {!editable && (
          <Alert type="info" data-testid="read-only-note">
            {READ_ONLY_REASON} You can look at the stages and select one, but
            not change them. {readOnlyNote}.
          </Alert>
        )}
        {editable && frozen !== undefined && (
          <Alert type="info" data-testid="stage-keys-frozen">
            {frozen}
          </Alert>
        )}
        {pageRefusal !== undefined && (
          <Alert type="warning" data-testid="save-refused">
            {pageRefusal}
          </Alert>
        )}
        {opened.reading && (
          <div data-testid="reading-keys">
            <StatusIndicator type="loading">
              Reading the keys of each stage
            </StatusIndicator>
          </div>
        )}
        {opened.failure !== undefined && (
          <Alert
            type="warning"
            data-testid="reading-keys-failed"
            action={<Button onClick={opened.checkAgain}>Check again</Button>}
          >
            {opened.failure} The name, the agent and any prompt the editor can
            read are still there to change; the other keys of the file are not
            on the page. A save still keeps them.
          </Alert>
        )}
        <EditAlerts state={state} onReload={editor.reload} />
        <div
          ref={findingsRef}
          tabIndex={-1}
          role="region"
          aria-label="Recipe findings"
        >
          <Findings diagnostics={visibleFindings} />
        </div>
        {linkMessage && (
          <Alert type="info" data-testid="link-message">
            {linkMessage}
          </Alert>
        )}
        {moveMessage && (
          <Alert
            type="warning"
            data-testid="move-refused"
            dismissible
            dismissAriaLabel="Dismiss the reason the move was refused"
            onDismiss={() => setMoveMessage(undefined)}
          >
            {moveMessage}
          </Alert>
        )}
        {deleteMessage && (
          <Alert
            type="warning"
            data-testid="delete-refused"
            dismissible
            dismissAriaLabel="Dismiss the reason the delete was refused"
            onDismiss={() => setDeleteMessage(undefined)}
          >
            {deleteMessage}
          </Alert>
        )}
        <DesignerLayout
          drawing={
            <WorkflowCanvas
              graph={graph}
              selection={selection}
              floor={{
                file: state.saved.name,
                summary: floorSummary(graph),
                check: {
                  text: checkWords,
                  tone: checkTone(draft.status),
                },
                ...(editable
                  ? {
                      undo: {
                        disabled: !history.canUndo || blocked !== undefined,
                        onClick: onUndo,
                      },
                      redo: {
                        disabled: !history.canRedo || blocked !== undefined,
                        onClick: onRedo,
                      },
                    }
                  : {}),
              }}
              reorder={{
                ...(moveDisabledReason === undefined
                  ? {}
                  : { disabledReason: moveDisabledReason }),
                ...(arrowNote === undefined ? {} : { note: arrowNote }),
                onMove: moveToDrop,
                onAfter: runAfter,
                onToEnd: runLast,
              }}
              linking={{
                onLink: linkStages,
                onDelete: deleteLink,
                deleteBlocker: deleteLinkBlocker,
                disabledReason: frozen,
              }}
              insertion={{
                ...(insertDisabledReason === undefined
                  ? {}
                  : { disabledReason: insertDisabledReason }),
                onInsert: insertAgent,
              }}
              deletion={{
                onDelete: (nodeId) => {
                  const stageId = stageIdFromNode(nodeId);
                  if (stageId !== undefined) deleteStage(stageId, 'drawing');
                },
              }}
            />
          }
          yaml={{
            file: state.saved.name,
            text: shown,
            ...(marked ? { stage: marked } : {}),
            // Typing writes the text into the editor and into the history in
            // one event, so a single render carries both and the caret stays
            // where it was. While the box is blocked nothing is taken, so the
            // history cannot hold a text the editor refused. The point keeps
            // the draft as it stands, which cannot write a text typed over
            // the file, so a step back to it adopts that text whole.
            onChange: (next: string) => {
              if (blocked !== undefined) return;
              editor.setText(next);
              record({
                text: next,
                shown: next,
                draft: state.draft,
                selectedId: state.selectedId,
              });
            },
            ...(blocked === undefined ? {} : { blocked }),
          }}
          stage={stage}
          agents={agents}
          openProperties={opens}
          showProperties={picks}
          openParams={paramOpens}
          openChecks={checkOpens}
          openIntent={intentOpens}
          intent={{
            outcome: state.draft.outcome ?? state.saved.view.intent.outcome,
            ...(intentBlocker === undefined
              ? {}
              : { disabledReason: intentBlocker }),
            checkCount: (state.draft.checks ?? []).length,
            paramCount: state.draft.params.length,
          }}
          onOutcomeChange={(outcome) => {
            if (intentBlocker === undefined) editor.setOutcome(outcome);
          }}
          params={state.draft.params}
          checks={state.draft.checks ?? []}
          checksDisabled={checkSourceBlocker !== undefined}
          checksDisabledReason={checkSourceBlocker}
          checksStructuralDisabled={checkStructuralBlocker !== undefined}
          checksStructuralDisabledReason={checkStructuralBlocker}
          paramsDisabled={paramsSourceBlocker !== undefined}
          paramsDisabledReason={paramsMessage}
          onParamChange={(id, change) => {
            editedField.current = `param:${id}`;
            editor.setParam(id, change);
          }}
          onParamAdd={editor.addParam}
          onParamRemove={editor.removeParam}
          onCheckChange={(key, check) => {
            if (checkSourceBlocker === undefined) {
              editedField.current = `check:${key}`;
              editor.setCheck(key, check);
            }
          }}
          onCheckAdd={() => {
            if (checkStructuralBlocker === undefined) editor.addCheck();
          }}
          onCheckRemove={(key) => {
            if (checkStructuralBlocker === undefined) editor.removeCheck(key);
          }}
          onLinkOutput={(targetId) => {
            if (picked) linkStages(picked.id, targetId);
          }}
          onLoopChange={(loop) => {
            if (picked && loopSourceBlocker === undefined) {
              editedField.current = `loop:${picked.id}`;
              editor.setLoop(picked.id, loop);
            }
          }}
          onDoneWhenChange={(ids) => {
            if (picked && doneWhenSourceBlocker === undefined) {
              editedField.current = `done-when:${picked.id}`;
              editor.setDoneWhen(picked.id, ids);
            }
          }}
          onOutputChange={(id, change) => {
            if (picked && outputSourceBlocker === undefined) {
              const output = picked.outputs?.find(
                (candidate) => candidate.id === id,
              );
              if (output) {
                const field = output.name === change.name ? 'path' : 'name';
                changedOutputField.current = {
                  stageId: picked.id,
                  outputId: id,
                  field,
                };
                editedField.current = `output:${picked.id}:${id}:${field}`;
              }
              editor.setOutput(picked.id, id, change);
            }
          }}
          onOutputAdd={() => {
            if (picked && outputStructuralBlocker === undefined) {
              editor.addOutput(picked.id);
            }
          }}
          onOutputRemove={(id) => {
            if (picked && outputStructuralBlocker === undefined) {
              editor.removeOutput(picked.id, id);
            }
          }}
          {...(offered.length === 0 || !knownKind
            ? {}
            : {
                onKindChange: (kind: KindName) => {
                  if (!picked || frozen !== undefined) return;
                  const blocked = kindChangeBlocker(state, picked.id, kind);
                  if (blocked !== undefined) {
                    refuse(blocked);
                    return;
                  }
                  editor.setKind(picked.id, kind);
                  announceEdit(
                    `${picked.name} became ${kind === 'agent' ? 'an agent stage' : kind === 'human_review' ? 'a Human review' : 'a Human input'}.`,
                  );
                },
              })}
          onNotePathChange={(path) => {
            if (picked && outputStructuralBlocker === undefined) {
              editor.setNotePath(picked.id, path);
            }
          }}
          onStageChange={({ values: next }) => {
            if (!picked) return;
            const name = next.name ?? '';
            const agent = next.agent ?? '';
            if (name !== picked.name) editor.rename(picked.id, name);
            if (agent !== picked.agent) editor.setAgent(picked.id, agent);
            if (picked.kind !== undefined) {
              // An absent instruction shows as an empty box: only a typed change is an edit.
              const instruction = next[picked.kind];
              if (
                instruction !== undefined &&
                instruction !== (picked.instruction ?? '')
              ) {
                editor.setInstruction(picked.id, instruction);
              }
            }
            const typed = next.prompt ?? '';
            if (promptRead && typed !== picked.prompt) {
              editor.setPrompt(picked.id, typed);
            }
          }}
          {...(picked && editable
            ? {
                onStageMove: (direction: 'up' | 'down') =>
                  moveTo(
                    picked.id,
                    pickedIndex + (direction === 'up' ? -1 : 1),
                  ),
                moveUpDisabled: pickedIndex <= 0,
                moveDownDisabled:
                  pickedIndex < 0 ||
                  pickedIndex >= state.draft.stages.length - 1,
                ...(moveDisabledReason === undefined
                  ? {}
                  : { moveDisabledReason }),
              }
            : {})}
          // A read-only recipe can be looked at, so the panel offers no
          // stage action it would only refuse.
          {...(editable
            ? {
                onStageDelete: () => {
                  if (picked) deleteStage(picked.id, 'panel');
                },
              }
            : {})}
          deleteDisabled={deleteBlocker !== undefined}
          deleteDisabledReason={deleteBlocker ?? LAST_STAGE_REASON}
        >
          {editable ? (
            <SpaceBetween size="s">
              {!controlsInPageHeader && (
                <SaveControls
                  state={state}
                  onSave={() => {
                    if (refusal !== undefined || written === undefined) return;
                    setSent(written);
                    editor.save();
                  }}
                />
              )}
              <Button
                iconName="add-plus"
                disabled={insertDisabledReason !== undefined}
                disabledReason={insertDisabledReason}
                onClick={() =>
                  insertAgent(state.draft.stages.length, DEFAULT_AGENT)
                }
              >
                Add {nextStageName(state.draft)}
              </Button>
              <ComponentsTray
                agents={agents}
                gates={offered}
                disabled={insertDisabledReason !== undefined}
                disabledReason={
                  insertDisabledReason ?? 'A stage can be added to this recipe.'
                }
                // The banner over the drawing already says why.
                quiet={frozen !== undefined}
                onAdd={(agent) => insertAgent(state.draft.stages.length, agent)}
              />
            </SpaceBetween>
          ) : undefined}
        </DesignerLayout>
      </SpaceBetween>
      {linkRequest &&
        (() => {
          const source = state.draft.stages.find(
            (stage) => stage.id === linkRequest.sourceId,
          );
          const target = state.draft.stages.find(
            (stage) => stage.id === linkRequest.targetId,
          );
          return source && target ? (
            <LinkOutputDialog
              sourceName={source.name}
              targetName={target.name}
              outputs={source.outputs ?? []}
              values={linkRequest.values}
              onChange={(values) =>
                setLinkRequest((request) =>
                  request ? { ...request, values } : request,
                )
              }
              onCancel={() => setLinkRequest(undefined)}
              onConfirm={confirmLink}
              onError={announceLinkDialogError}
            />
          ) : null;
        })()}
    </section>
  );
}
