// SPDX-License-Identifier: Apache-2.0
import type { TerminalQuestion } from '../execution/core/execution-state';
import type { RunSummaryRow } from '../execution/core/run-history';
import type { StageDeclared } from '../execution/core/stage-detail';
import type { RunParams } from './run-params';

/**
 * Where starting a run is. A run that is `going` is the one the view
 * follows; `joined` means the server already had it, so its goal is not the
 * text in the Goal box. `unsure` is a start whose outcome the server did not
 * report: a run may be going, so the view offers a reload instead of a
 * second start. `trust` is a start the server refused because the workflow
 * is not trusted yet. A start that is `starting` with `asking` is one the
 * page expects the terminal of `flow view` to ask about: the dialog is open
 * while the call is held, and it is told apart from a refusal.
 */
export type RunStart =
  | { readonly kind: 'idle' }
  | { readonly kind: 'starting'; readonly asking?: TerminalAsk }
  | {
      readonly kind: 'going';
      readonly runId: string;
      readonly joined: boolean;
    }
  | { readonly kind: 'unsure'; readonly message: string }
  | { readonly kind: 'failed'; readonly message: string }
  | {
      readonly kind: 'trust';
      readonly message: string;
      /** The `fix` of the server, which names the command that trusts it. */
      readonly fix: string;
      /** The goal shown by the shared trust dialog. */
      readonly goal: string;
      /** The complete refused request, so Run again sends the same values. */
      readonly params: RunParams;
      /** Counts the refusals in a row, from 1, so each has its own number. */
      readonly refusal: number;
      /** Set once the dialog of this refusal has been closed. */
      readonly closed?: true;
      /**
       * Set when the page showed the waiting dialog for this start, so a
       * question may have been put in the terminal and gone unanswered.
       */
      readonly afterQuestion?: true;
      /**
       * Set when the person said no in the terminal of `flow view`, which asks
       * no more for these bytes until it restarts: only the command can trust
       * them now.
       */
      readonly declined?: true;
      /** The `reason` of the server's refusal; none from an older server. */
      readonly reason?: string;
    };

/**
 * The dialog of a start that waits for the person to answer in the terminal.
 * `refusal` is the number the refusal that may follow will have, so closing
 * this dialog and the refusal that comes after it are told apart by the
 * state, and the refusal opens the dialog again.
 */
export type TerminalAsk = TerminalQuestion;

/** The terminal question a start is waiting on, or `undefined` when none. */
export function terminalAskOf(start: RunStart): TerminalAsk | undefined {
  return start.kind === 'starting' ? start.asking : undefined;
}

/** A start the server refused because the recipe is not trusted. */
export type TrustRefused = Extract<RunStart, { kind: 'trust' }>;

/** The trust refusal to show, or `undefined` when there is none. */
export function trustRefusalOf(start: RunStart): TrustRefused | undefined {
  return start.kind === 'trust' ? start : undefined;
}

/** The run the view follows, or `undefined` when there is none. */
export function followedRunId(start: RunStart): string | undefined {
  return start.kind === 'going' ? start.runId : undefined;
}

/**
 * Whether the Goal box holds the goal of the run that is followed, so it
 * shows that goal and the Run button judges it. A run that was already going
 * owns the box only while it goes on: once it has ended, the box goes back to
 * the goal of the next run, which the person can read and change, so the box
 * and the Run button never judge different text.
 */
export function goalIsOfThisRun(
  start: RunStart,
  runFinished: boolean,
): boolean {
  return start.kind !== 'going' || !start.joined || runFinished;
}

/** The most characters of a goal that the note on a joined run quotes. */
export const NOTE_GOAL_CHARS = 200;

// The first `limit` characters of `goal`, counted in code points as the
// server counts them, cut back to the last word boundary when that leaves
// any text.
function goalStart(goal: string, limit: number): string {
  const chars = Array.from(goal);
  if (chars.length <= limit) return goal;
  const cut = chars.slice(0, limit).join('');
  const next = chars[limit] ?? '';
  const start = /\s/.test(next) ? cut : cut.replace(/\s+\S*$/, '');
  return (start === '' ? cut : start).trimEnd();
}

/**
 * What is known of the goal of a run this page did not start, from its row in
 * `GET /api/runs`. The row may be missing while the list loads. The goal may
 * be the recipe's default rather than typed text, so the sentence does not
 * say anyone typed it. A goal the server cut is named as cut and never as
 * the whole goal. With `limit`, a goal longer than that is quoted only up to
 * it, and the sentence says the goal starts with that text.
 */
export function joinedGoalSentence(
  row: RunSummaryRow | undefined,
  limit = Infinity,
): string {
  if (row === undefined) {
    return 'This run was already going, so its goal is not known here.';
  }
  if (row.goal === '') return 'This run was already going, with no goal.';
  const shown = goalStart(row.goal, limit);
  if (row.goal_truncated) {
    return `This run was already going, with a goal too long to show whole. It starts "${shown}".`;
  }
  return shown === row.goal
    ? `This run was already going, with the goal "${row.goal}".`
    : `This run was already going, with a long goal. It starts "${shown}".`;
}

/**
 * Whether the page took up a run the server already had, so a stage time it
 * watched, rather than read from the run's events, is counted from the moment
 * it joined and not from the stage's own start.
 */
export function runWasJoined(start: RunStart): boolean {
  return start.kind === 'going' && start.joined;
}

/**
 * Whether Run can be pressed: no start is in flight, no run is being
 * followed unless it has ended, the outcome of the last start is known, and
 * the goal and the params are ones the API takes.
 */
export function canStartRun({
  start,
  runFinished,
  goalProblem,
  paramsProblem,
}: {
  readonly start: RunStart;
  /** True once the run that is followed has ended. */
  readonly runFinished: boolean;
  /** Why the goal cannot be sent, from `goalProblem`. */
  readonly goalProblem: string | undefined;
  /** Why the params cannot be sent, from `paramsProblem`. */
  readonly paramsProblem?: string | undefined;
}): boolean {
  if (goalProblem !== undefined || paramsProblem !== undefined) return false;
  switch (start.kind) {
    case 'idle':
    case 'failed':
    // The workflow has to be trusted in a terminal, and then the same run
    // can be asked for again from here.
    case 'trust':
      return true;
    case 'going':
      return runFinished;
    case 'starting':
    case 'unsure':
      return false;
  }
}

/**
 * The sentence for a run that is still going on the server while this page
 * has stopped following it. A second start would be refused, so the way out
 * is to follow the run again or to reload.
 */
export const UNFOLLOWED_RUN_REASON =
  'A run is in progress and is no longer followed. Follow it again, or reload the page.';

/**
 * The sentence for a run started on a page that has no way to read it. No
 * follower will report its end, so Run can only come back with a reload, and
 * the outcome is in the Runs place.
 */
export const UNREAD_RUN_REASON =
  'The run was started, and this version of Konductor does not report how it is going. Open Runs to see how it ended, or reload the page to start another.';

/** Why Run cannot be pressed, as a sentence, or `undefined` when it can. */
export function startDisabledReason({
  start,
  runFinished,
  goalProblem,
  paramsProblem,
  followFailed = false,
  noRunRead = false,
}: {
  readonly start: RunStart;
  readonly runFinished: boolean;
  readonly goalProblem: string | undefined;
  readonly paramsProblem?: string | undefined;
  /** True once the follower of the run gave up, so the run cannot be read. */
  readonly followFailed?: boolean;
  /**
   * True when the page has no reader for a run at all, so no follower will
   * ever report that this one ended.
   */
  readonly noRunRead?: boolean;
}): string | undefined {
  if (canStartRun({ start, runFinished, goalProblem, paramsProblem })) {
    return undefined;
  }
  if (start.kind === 'starting') return 'The run is starting.';
  // A run that has ended is not in the way: what is left is the next goal.
  if (start.kind === 'going' && !runFinished) {
    // With no reader the status stays idle, so `followFailed` never becomes
    // true and the plain in-progress sentence would be the only one left.
    if (noRunRead) return UNREAD_RUN_REASON;
    return followFailed ? UNFOLLOWED_RUN_REASON : 'A run is in progress.';
  }
  if (start.kind === 'unsure') {
    return 'It is not known whether the last run started. Reload the page.';
  }
  // The goal comes first: it is the box above the params, so a person reads
  // the reason for the one they would fill in first.
  return goalProblem ?? paramsProblem;
}

/** What went wrong with a start, for the alert under the button. */
export interface StartNotice {
  readonly header: string;
  readonly message: string;
}

const UNSURE_FIX =
  'Reload the page to see whether it is going; starting another run may run the recipe twice.';

/** The notice to show for `start`, or `undefined` when there is nothing to say. */
export function startNotice(start: RunStart): StartNotice | undefined {
  if (start.kind === 'failed' || start.kind === 'trust') {
    return { header: 'The run did not start.', message: start.message };
  }
  if (start.kind === 'unsure') {
    return {
      header: 'It is not known whether the run started.',
      message: `${start.message} ${UNSURE_FIX}`,
    };
  }
  return undefined;
}

/*
 * The Goal box is one line, so a line break in the workflow's default goal
 * becomes a space and the person reads what the run is given.
 */
function oneLine(text: string): string {
  return text.replace(/\s*[\r\n]+\s*/g, ' ');
}

/**
 * The text of the Goal box: what the person typed, or the workflow's default
 * goal on one line until they type. An empty box the person cleared stays
 * empty, because `typed` is then the empty string, not `undefined`.
 */
export function goalText(
  typed: string | undefined,
  declared: string | undefined,
): string {
  return typed ?? oneLine(declared ?? '');
}

/** What a key press tells the Goal box, as the browser reports it. */
export interface GoalKey {
  readonly key: string;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly altKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
}

/**
 * Whether a key press in the Goal box asks for the run to start: Enter on its
 * own. Enter with Alt, Ctrl, Cmd or Shift is another command, or a line break
 * in a box that takes one, so it starts nothing. The Enter that ends typing
 * in another script starts nothing either: Safari reports it with
 * `isComposing` false and the key code 229, so both are checked.
 */
export function startsOnEnter(key: GoalKey): boolean {
  if (key.altKey || key.ctrlKey || key.metaKey || key.shiftKey) return false;
  return key.key === 'Enter' && !key.isComposing && key.keyCode !== 229;
}

/**
 * Which workflow a typed goal and typed param values belong to: the calls of
 * its session. Those are built once for the workflow that loaded, so they
 * tell one workflow from another and do not change when the page reads that
 * workflow's fields again, as it does after a save. What a person types
 * therefore survives a reread and is lost only when the workflow is replaced.
 *
 * The declared params are not part of this. Reading them again yields an
 * equal list under a new identity, and a list that keys the typed values
 * would drop them on every save; the current declarations are applied by
 * `paramBoxes` instead, which draws a box per declared param and takes what
 * was typed for it.
 */
export interface GoalSource {
  readonly start: unknown;
  readonly list: unknown;
}

/** Whether two goal sources are the same workflow. */
export function sameGoalSource(
  a: GoalSource | undefined,
  b: GoalSource,
): boolean {
  return a !== undefined && a.start === b.start && a.list === b.list;
}

/**
 * Where the run of the view is, for the page around it: whether a run would
 * be lost if the workflow were replaced, and the sentences to announce.
 */
export interface RunLifecycle {
  /** True while a run of this page is going, so a swap would lose it. */
  readonly active: boolean;
  /** Where the run is, as a sentence, or empty before there is one. */
  readonly status: string;
  /** The reason code of the blocked stage after a halted run. */
  readonly reason?: string;
  /**
   * What the run's own file declares for that stage, so the announcement
   * names its files or checks. Absent when the file drawn is not the run's.
   */
  readonly declared?: StageDeclared;
  /** That stage is a gate, which changes the sentence of `SESSION_FAILED`. */
  readonly gate?: true;
  /** The line the server gave for that stage, when it had one. */
  readonly detail?: string;
  /** Why the run could not be started or followed, if that happened. */
  readonly error?: string;
  /**
   * What the run is waiting for the person to do, as one sentence, when it is
   * waiting. It is announced with `error`, so the pattern is heard once.
   */
  readonly attention?: string;
}

/** A page with no run yet. */
export const NO_RUN_LIFECYCLE: RunLifecycle = { active: false, status: '' };
