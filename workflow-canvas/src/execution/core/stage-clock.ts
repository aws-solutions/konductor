// SPDX-License-Identifier: Apache-2.0
import type { FollowedRun } from './run-follow';

/**
 * When this page first saw a stage at work, and when it first saw that stage
 * finish, in milliseconds since the epoch.
 */
export interface StageSpan {
  readonly startedAt: number;
  /** Set once the page has seen the stage pass or stop the run. */
  readonly endedAt?: number;
}

/** The span of every stage the page has watched, by stage name. */
export type StageSpans = Readonly<Record<string, StageSpan>>;

/** A run nothing has been watched of yet, as one object for every render. */
export const NO_STAGE_SPANS: StageSpans = {};

/**
 * The spans after one read of `run` at `now`.
 *
 * The contract times a run and not its stages: `stage_state` carries a stage
 * and a status, and `GET /api/runs/{id}` gives each stage a status alone, so
 * no event says when a stage started. What the page can say is what it
 * watched, which is what this keeps: a stage opens its span the first time
 * the page sees it running, and closes it the first time the page sees it
 * passed or blocked.
 *
 * A stage the page never saw running gets no span at all, so a stage already
 * finished when the page joined the run, and one that went from queued to
 * finished between two reads, carry no time rather than a `0:00` that reads
 * as a stage that took no time. A page that joined a run mid-flight times
 * the running stage from when it started watching, which is later than the
 * stage began; the view that shows the time says so.
 */
export function watchStages(
  held: StageSpans,
  run: FollowedRun,
  now: number,
): StageSpans {
  let changed = false;
  const spans: Record<string, StageSpan> = { ...held };
  for (const stage of run.stages) {
    const span = spans[stage.name];
    if (stage.status === 'running' && span === undefined) {
      spans[stage.name] = { startedAt: now };
      changed = true;
    }
    const finished = stage.status === 'passed' || stage.status === 'blocked';
    if (finished && span !== undefined && span.endedAt === undefined) {
      spans[stage.name] = { startedAt: span.startedAt, endedAt: now };
      changed = true;
    }
  }
  return changed ? spans : held;
}

/**
 * How long `name` has been at work as the page watched it, in milliseconds:
 * to the end of its span once it has one, else to `now`. It is `undefined`
 * for a stage the page never saw start, which has no time of its own to show.
 */
export function stageElapsedMs(
  spans: StageSpans,
  name: string,
  now: number,
): number | undefined {
  const span = spans[name];
  if (span === undefined) return undefined;
  return Math.max(0, (span.endedAt ?? now) - span.startedAt);
}
