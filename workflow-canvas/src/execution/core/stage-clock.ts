// SPDX-License-Identifier: Apache-2.0
import type { FollowedRun, FollowedStage } from './run-follow';

/**
 * When a stage started, and when it finished, in milliseconds since the
 * epoch.
 */
export interface StageSpan {
  readonly startedAt: number;
  /** Set once the stage has passed or stopped the run. */
  readonly endedAt?: number;
  /** True when the times are when this page saw the stage, not the run's own. */
  readonly watched?: true;
}

/** The span of every stage that has one, by stage name. */
export type StageSpans = Readonly<Record<string, StageSpan>>;

/** A run with no span yet, as one object for every render. */
export const NO_STAGE_SPANS: StageSpans = {};

function isFinished(stage: FollowedStage): boolean {
  return stage.status === 'passed' || stage.status === 'blocked';
}

// A finished stage whose last event had no readable `at` ends where the page
// first saw it finished.
function spanOfEvents(
  stage: FollowedStage,
  held: StageSpan | undefined,
  now: number,
): StageSpan | undefined {
  if (stage.startedAt === undefined) return undefined;
  const endedAt =
    stage.endedAt ?? (isFinished(stage) ? (held?.endedAt ?? now) : undefined);
  return endedAt === undefined
    ? { startedAt: stage.startedAt }
    : { startedAt: stage.startedAt, endedAt };
}

function sameSpan(a: StageSpan | undefined, b: StageSpan): boolean {
  return (
    a !== undefined &&
    a.startedAt === b.startedAt &&
    a.endedAt === b.endedAt &&
    a.watched === b.watched
  );
}

/**
 * The spans after one read of `run` at `now`.
 *
 * A stage takes its times from the `at` of its `stage_state` events, so a
 * stage that finished before the page joined the run is timed too. A run read
 * through `GET /api/runs/{id}` alone has no stage times, so there the page
 * keeps what it watched: a span opens the first time it sees the stage
 * running and closes the first time it sees it passed or blocked. A stage it
 * never saw running then gets no span, rather than a `0:00` that reads as a
 * stage that took no time.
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
    const timed = spanOfEvents(stage, span, now);
    if (timed !== undefined) {
      if (!sameSpan(span, timed)) {
        spans[stage.name] = timed;
        changed = true;
      }
      continue;
    }
    if (stage.status === 'running' && span === undefined) {
      spans[stage.name] = { startedAt: now, watched: true };
      changed = true;
    }
    if (isFinished(stage) && span !== undefined && span.endedAt === undefined) {
      spans[stage.name] = { ...span, endedAt: now };
      changed = true;
    }
  }
  return changed ? spans : held;
}

/**
 * How long `name` has been at work, in milliseconds: to the end of its span
 * once it has one, else to `now`. It is `undefined` for a stage with no span,
 * which has no time of its own to show.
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
