// SPDX-License-Identifier: Apache-2.0

/**
 * A run was asked for while another is active; `runId` is the active one.
 * `startRun` of `createNextPorts` rejects with it, so the caller can follow
 * that run.
 */
export class RunAlreadyActive extends Error {
  readonly runId: string;

  constructor(message: string, runId: string) {
    super(message);
    this.name = 'RunAlreadyActive';
    this.runId = runId;
  }
}

/**
 * A start whose outcome is not known: the server did not answer, or accepted
 * the run in a reply that could not be read. The run may be going.
 * `startRun` of `createNextPorts` rejects with it. A resume answered after
 * another recipe opened rejects with it too, for a run this page cannot follow.
 */
export class RunStartUnsure extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RunStartUnsure';
  }
}

/**
 * The recipe is not trusted, so the run did not start; `startRun` of
 * `createNextPorts` rejects with it. `fix` is the sentence that names the
 * command that trusts it, which the person runs in a terminal: the page never
 * grants trust. `declined` is set when the person said no in the terminal of
 * `flow view`, which then asks no more until it restarts, so only the command
 * can trust it. `reason` is the `reason` of the error body, when the server
 * sent one: why it refused, which the dialog reads instead of the sentence.
 */
export class RunNeedsTrust extends Error {
  readonly fix: string;
  readonly declined: boolean;
  readonly reason: string | undefined;

  constructor(message: string, fix: string, declined = false, reason?: string) {
    super(message);
    this.name = 'RunNeedsTrust';
    this.fix = fix;
    this.declined = declined;
    this.reason = reason;
  }
}

/**
 * The only source of time for the core, so a test can move it by hand. The
 * timer adapter lives in the layer that draws the views.
 */
export interface Scheduler {
  /** Resolves after `ms` milliseconds, or at once when the signal aborts. */
  wait(ms: number, signal: AbortSignal): Promise<void>;
}

/**
 * What survives a reload of the page: the id of the latest run, so that the
 * page can find a run that is still going. The adapter is
 * `execution/run-memory.ts`.
 */
export interface RunMemory {
  /** The id of the latest run that was remembered, if any. */
  recall(): string | undefined;
  remember(runId: string): void;
  /** Drops the run that was remembered, once it has ended or is gone. */
  forget(): void;
}
