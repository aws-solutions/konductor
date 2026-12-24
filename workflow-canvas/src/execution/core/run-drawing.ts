// SPDX-License-Identifier: Apache-2.0
import { gateKindOf } from '../../api/types';
import type { StageRunCard, StageSpec, WorkflowSpec } from '../../graph';
import type { WorkflowView } from '../../api/types';
import {
  shownLines,
  stageReported,
  type FollowedRun,
  type FollowedStage,
} from './run-follow';
import { isWaitingStage, type Attention } from './attention';
import { stageStateWord } from './stage-detail';

/** How many of a stage's console lines its card in the drawing shows. */
export const CARD_CONSOLE_LINES = 3;

// How much of a stage's bar is filled. The run reports a stage's state and
// nothing finer, so a stage at work has no share of its own and its bar is
// left without one.
function doneOf(stage: FollowedStage): number | undefined {
  if (stage.status === 'pending') return 0;
  if (stage.status === 'running') return undefined;
  return 1;
}

// Why a stage's card shows no line. A stage can still print its first line
// only while the run goes on and the stage has not finished; past that, and
// for lines the server or the run-wide cap dropped, none is coming. A server
// that reports no output sends none at all.
function emptyNoteOf(
  stage: FollowedStage,
  runFinished: boolean,
  outputUnreported: boolean,
): string {
  if (outputUnreported) return 'No output reported';
  const canStillPrint =
    !runFinished && (stage.status === 'pending' || stage.status === 'running');
  return !stage.dropped && canStillPrint ? 'No output yet' : 'No output held';
}

/** Where one stage of a run is, as its card in the drawing shows it. */
export function stageRunCard(
  stage: FollowedStage,
  runFinished: boolean,
  outputUnreported = false,
): StageRunCard {
  const done = doneOf(stage);
  const shown = shownLines(stage);
  const held = shown.slice(-CARD_CONSOLE_LINES);
  const dropped = stage.dropped || shown.length > held.length;
  const lines = held.map(({ text }) => text);
  return {
    state: stage.status,
    word: stageStateWord(stage.status, runFinished),
    ...(done === undefined ? {} : { done }),
    lines,
    ...(dropped ? { dropped: true as const } : {}),
    ...(lines.length === 0
      ? { emptyNote: emptyNoteOf(stage, runFinished, outputUnreported) }
      : {}),
  };
}

/**
 * The card of a stage no event of the run named, drawn against a file that is
 * not the run's own. The page cannot say whether the stage ran, or was even
 * in that run, so the card says that and claims nothing: no share of its bar,
 * and a note in place of lines it never saw. A card with no run at all says
 * that no run has started, which about a run that has been and gone would be
 * read as the stage not having run.
 */
export const UNREPORTED_RUN_CARD: StageRunCard = {
  state: 'unknown',
  word: 'Not reported',
  lines: [],
  emptyNote: 'No output reported',
};

// The drawn stage keeps the keys of the file, so Run and Design draw the same
// card and the same output links.
function stageSpecOf(stage: WorkflowView['stages'][number]): StageSpec {
  return {
    name: stage.name,
    agent: stage.agent,
    // A gate takes the person mark and shows no agent; any other kind draws as an agent.
    ...(gateKindOf(stage) === undefined ? {} : { kind: stage.kind }),
    ...(stage.outcome === undefined ? {} : { outcome: stage.outcome }),
    ...(stage.prompt === undefined ? {} : { prompt: stage.prompt }),
    ...(stage.prompt_file === undefined
      ? {}
      : { prompt_file: stage.prompt_file }),
    ...(stage.outputs === undefined ? {} : { outputs: stage.outputs }),
    ...(stage.on_fail === undefined ? {} : { on_fail: stage.on_fail }),
    ...(stage.max_iterations === undefined
      ? {}
      : { max_iterations: stage.max_iterations }),
  };
}

/**
 * The workflow as the Run view draws it: the saved file, with the state, the
 * bar and the last console lines of each stage taken from `run` when there is
 * a run to draw. Without a run the stages carry nothing of one, and their
 * cards keep the room a run needs all the same, so the drawing never changes
 * size under a person who is watching.
 *
 * `view` is the source the Run view draws: the file kept for a run this page
 * started, the copy the server kept for a run it did not start, or else the
 * file as it is saved now. With
 * `ofThisRun` false the file is not the one the run used, so only the stages
 * the run's events named carry a state; the rest take
 * `UNREPORTED_RUN_CARD`, which says the run reported nothing of them rather
 * than claiming they did not run. The spec is read-only: nothing in the Run
 * drawing can be edited.
 *
 * With `attention`, the stage it names carries the ribbon that says the run
 * is waiting for the person there. That holds whether there is a run to draw
 * or not: a start the server refused because the recipe is not trusted leaves
 * no run behind, and the card of the stage that would have run first is where
 * the page says so.
 */
export function runDrawingSpec(
  view: WorkflowView,
  run: FollowedRun | undefined,
  {
    runFinished = false,
    ofThisRun = true,
    outputUnreported = false,
    attention,
  }: {
    readonly runFinished?: boolean;
    readonly ofThisRun?: boolean;
    /** Whether the server reports no stage output, so no card waits for a line. */
    readonly outputUnreported?: boolean;
    /**
     * The stage the run is waiting for the person at, when it is waiting.
     * Its card takes the ribbon and the attention outline; the Stages list
     * and the notice in the floor bar mark the same stage.
     */
    readonly attention?: Attention | undefined;
  } = {},
): WorkflowSpec {
  const cards = new Map<string, StageRunCard>(
    run === undefined
      ? []
      : run.stages.map((stage) => [
          stage.name,
          ofThisRun || stageReported(run, stage.name)
            ? stageRunCard(stage, runFinished, outputUnreported)
            : UNREPORTED_RUN_CARD,
        ]),
  );
  return {
    name: view.name,
    intent: { outcome: view.intent.outcome },
    paramCount: Object.keys(view.params ?? {}).length,
    checkCount: (view.intent.accept ?? []).length,
    readOnly: true,
    runMode: true,
    stages: view.stages.map((stage) => {
      const card = cards.get(stage.name);
      return {
        ...stageSpecOf(stage),
        ...(card === undefined ? {} : { run: card }),
        ...(isWaitingStage(attention, stage.name)
          ? { attention: attention?.pill }
          : {}),
      };
    }),
  };
}
