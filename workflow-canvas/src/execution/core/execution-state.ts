// SPDX-License-Identifier: Apache-2.0

/**
 * A trust refusal as the state holds it: the `fix` of the server and the goal
 * of the refused start, so the same run can be asked for again. `refusal`
 * counts the refusals in a row, from 1, so each new refusal has a number of
 * its own. `closed` is set when the dialog of this refusal was closed; a
 * start drops it with the rest of the error.
 */
export interface TrustRefusal {
  /** The sentence of the server: why nothing was asked, or what came of the question. */
  message: string;
  fix: string;
  goal: string;
  refusal: number;
  closed?: true;
  /** Set when a waiting dialog was shown for the start that was refused. */
  afterQuestion?: true;
  /** Set when the person said no in the terminal; no question comes again. */
  declined?: true;
  /**
   * The `reason` of the server's refusal, as it sent it. The dialog reads it
   * with `trustReasonOf`; none, from an older server, is an unknown reason.
   */
  reason?: string;
}

/**
 * The terminal question a start is expected to wait on, as the state holds
 * it. `refusal` is the number the refusal that may follow will have, and
 * `closed` is set when the person closed the dialog meanwhile.
 */
export interface TerminalQuestion {
  refusal: number;
  closed?: true;
}

/**
 * Where the page is in the life of a run, as `TrustDialog` reads it. The Run
 * view holds a run in its own state and builds this shape for the dialog.
 */
export type ExecutionState =
  | { phase: 'idle' }
  | {
      phase: 'starting';
      /** The trust refusals in a row before this start, when there were any. */
      trustRefusals?: number;
      /** Set when the page expects the terminal of `flow view` to ask. */
      asking?: TerminalQuestion;
    }
  | {
      phase: 'error';
      message: string;
      started: boolean;
      /** Set when the start got no clear answer, so the run may be going. */
      maybeStarted?: true;
      /** The run that was being followed, when the failure came after it began. */
      runId?: string;
      /** Set when the start was refused because the recipe is not trusted. */
      trust?: TrustRefusal;
    };
