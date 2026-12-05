// SPDX-License-Identifier: Apache-2.0
import { useRef } from 'react';
import type { FollowedRun } from './core/run-follow';
import {
  NO_STAGE_SPANS,
  watchStages,
  type StageSpans,
} from './core/stage-clock';

interface Watched {
  readonly runId: string | undefined;
  readonly run: FollowedRun | undefined;
  readonly spans: StageSpans;
}

const NOTHING_WATCHED: Watched = {
  runId: undefined,
  run: undefined,
  spans: NO_STAGE_SPANS,
};

/**
 * The span of every stage of `run` the page has watched, grown by one read
 * each time the run changes. The contract gives a stage no timestamp, so this
 * is the page's own record of what it saw: `watchStages` says what it holds
 * and what it leaves out.
 *
 * Another run starts afresh, because runs of one workflow share stage names
 * and a span of one run says nothing about the next. The spans are read
 * against `now` at the moment the run changed, not at every render, so the
 * clock tick that redraws the elapsed times does not move a stage's start.
 */
export function useStageClock({
  runId,
  run,
  now,
}: {
  /** The run the spans belong to; a change of it drops them. */
  readonly runId: string | undefined;
  /** The run as `applyRunEvents` keeps it, or `undefined` before there is one. */
  readonly run: FollowedRun | undefined;
  /** The time now, in milliseconds. */
  readonly now: () => number;
}): StageSpans {
  const watched = useRef<Watched>(NOTHING_WATCHED);
  const held = watched.current;
  if (held.runId !== runId) {
    watched.current = {
      runId,
      run,
      spans:
        run === undefined
          ? NO_STAGE_SPANS
          : watchStages(NO_STAGE_SPANS, run, now()),
    };
  } else if (held.run !== run) {
    watched.current = {
      runId,
      run,
      spans:
        run === undefined
          ? NO_STAGE_SPANS
          : watchStages(held.spans, run, now()),
    };
  }
  return watched.current.spans;
}
