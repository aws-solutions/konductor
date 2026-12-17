// SPDX-License-Identifier: Apache-2.0
import { ApiError } from '../api/api';
import { RunStartUnsure } from '../execution/core/ports';
import { messageOf } from '../api/message-of';

/** What `POST /api/runs/{id}/resume` answered with its 202. */
export interface Resumed {
  /** The new run, which the page follows. */
  readonly runId: string;
  /** The run it picked up. */
  readonly resumedFrom: string;
}

/**
 * Asks the server to resume a halted run, as `POST /api/runs/{id}/resume`
 * does with `{}`. It rejects with the server's `ApiError` on a refusal, on
 * no answer, and when its signal aborts.
 */
export type ResumeRun = (
  runId: string,
  signal: AbortSignal,
) => Promise<Resumed>;

/** Why a resume was refused, in the page's words, and what to do about it. */
export interface ResumeRefusal {
  /** The alert's header, when it is not `RESUME_REFUSED`. */
  readonly header?: string;
  /**
   * Whether the server may have started a run anyway, so Resume stays off
   * for this run until it is opened again.
   */
  readonly unsure?: boolean;
  readonly sentence: string;
  readonly fix?: string;
}

/** Where the page's ask to resume the opened run is. */
export type RunResumeState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'asking' }
  | { readonly kind: 'refused'; readonly refusal: ResumeRefusal };

/** What the page says while the ask to resume is in flight. */
export const RESUME_ASKING = 'Asking the server to resume the run.';

/** The header of the alert of a resume the server did not take. */
export const RESUME_REFUSED = 'The run could not be resumed';

/** Why Resume is off while another run is going. */
export const RESUME_WHILE_GOING =
  'Another run is going. Resume is on again once it ends.';

/** The header of a refusal whose new run may be going anyway. */
export const RESUME_STARTED_ELSEWHERE = 'A new run was started';

/** The header of a resume whose outcome the page does not know. */
export const RESUME_UNSURE = 'It is not known whether the run was resumed';

/** Why Resume is off after a resume whose outcome is not known. */
export const RESUME_UNSURE_OFF =
  'A new run may have started. Go back to All runs to see; Resume is on again when you open this run again.';

/** The run a resume started for the recipe open before. */
export class ResumedForEarlierRecipe extends RunStartUnsure {}

/**
 * The error of a resume answered after another recipe opened: the server
 * started `runId`, but for the recipe open before, so this page does not
 * follow it. It is a `RunStartUnsure` because this page cannot follow or
 * check that run, though the server did start it.
 */
export function resumedForEarlierRecipe(runId: string): RunStartUnsure {
  return new ResumedForEarlierRecipe(
    `It is run ${runId}, of the recipe open before. Open that recipe again to find it under Runs.`,
  );
}

/**
 * What the page says when the server started the new run but the page did
 * not take it up, because a start of its own was in flight.
 */
export function notFollowedSentence(resumed: Resumed): string {
  return `The server started the new run ${resumed.runId} while the page was starting a run of its own, so the page did not switch to it. Find it under All runs.`;
}

/** What the page says once the new run is followed. */
export function resumedSentence(resumed: Resumed): string {
  return `Resumed. Following the new run ${resumed.runId}.`;
}

const START_AGAIN = 'Start a new run with Run instead.';

// The refusals of `cannot_resume`, by `reason`. A reason the contract adds
// later has no entry, and the server's own sentence is shown for it.
const BY_REASON: Readonly<Record<string, ResumeRefusal>> = {
  outputs_changed: {
    sentence:
      'A file that an earlier stage made has changed since that stage passed, so its work cannot be carried over.',
    fix: 'Put the file back as it was, or start a new run with Run.',
  },
  outputs_not_kept: {
    sentence:
      'An earlier stage kept no record of the files it made, so nobody can tell whether they changed.',
    fix: START_AGAIN,
  },
  params_not_kept: {
    sentence:
      'This run did not keep the values it was started with, so they cannot be used again.',
    fix: START_AGAIN,
  },
  workflow_changed: {
    sentence: 'The recipe has changed since this run started.',
    fix: 'Put the recipe back as it was, or start a new run with Run.',
  },
  workflow_not_kept: {
    sentence: 'This run kept no copy of its recipe.',
    fix: START_AGAIN,
  },
  not_halted: {
    sentence:
      'Only a run that was stopped or blocked can be resumed, and this one is going or passed.',
  },
};

const NO_ANSWER: ResumeRefusal = {
  sentence: 'The server did not answer, so the new run may have started.',
  fix: 'Go back to All runs to see whether it is listed.',
};

/**
 * The `fix` of a trust refusal ends with "press Run again", which is the
 * button of the Run view. Here the button is Resume, so the last words say so.
 */
function resumeFixOf(fix: string | undefined): string | undefined {
  return fix?.replace(/press Run again\.$/, 'press Resume again.');
}

/** The refusal to show for an ask to resume that failed with `error`. */
export function resumeRefusalOf(error: unknown): ResumeRefusal {
  if (error instanceof ResumedForEarlierRecipe) {
    return { header: RESUME_STARTED_ELSEWHERE, sentence: error.message };
  }
  if (error instanceof RunStartUnsure) {
    return {
      header: RESUME_UNSURE,
      sentence: error.message,
      fix: NO_ANSWER.fix,
      unsure: true,
    };
  }
  if (!(error instanceof ApiError)) {
    return { sentence: messageOf(error, NO_ANSWER.sentence) };
  }
  if (error.status === 0) return NO_ANSWER;
  if (error.code === 'cannot_resume' && error.reason !== undefined) {
    const known = BY_REASON[error.reason];
    if (known) return known;
  }
  if (error.code === 'trust_required') {
    return {
      sentence: 'The recipe is not trusted yet.',
      fix:
        resumeFixOf(error.fix) ??
        'Trust it with `konductor flow trust` in a terminal, then press Resume again.',
    };
  }
  // `flow view` asks the person in its terminal, so both answers point there.
  if (error.code === 'trust_pending') {
    return {
      sentence:
        'The terminal where flow view runs is asking whether to trust the recipe.',
      fix: 'Answer it there, then press Resume again.',
    };
  }
  if (error.code === 'trust_declined') {
    return {
      sentence:
        'The recipe was not trusted in the terminal where flow view runs.',
      // A no holds for these bytes until `flow view` restarts, so pressing
      // Resume again would not ask: the command is the way.
      fix:
        resumeFixOf(error.fix) ??
        'Trust it with `konductor flow trust` in a terminal, then press Resume again.',
    };
  }
  if (error.code === 'invalid_workflow') {
    return {
      sentence: 'The recipe this run used no longer passes the checks.',
      fix: 'Open it in Design to see what is wrong, then start a new run with Run.',
    };
  }
  if (error.code === 'already_running') {
    return {
      sentence: 'Another run is going.',
      fix: 'Wait for it to end, then press Resume again.',
    };
  }
  return { sentence: messageOf(error, NO_ANSWER.sentence) };
}

/** The sentence the page's live region announces for a refusal. */
export function refusalAnnouncement(refusal: ResumeRefusal): string {
  return [`${refusal.header ?? RESUME_REFUSED}.`, refusal.sentence, refusal.fix]
    .filter((part) => part !== undefined)
    .join(' ');
}
