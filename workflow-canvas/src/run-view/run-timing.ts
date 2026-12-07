// SPDX-License-Identifier: Apache-2.0
import type { RunSummaryRow } from '../execution/core/run-history';
import { timestampMs } from '../execution/core/timestamp';
import type { RunTiming } from '../execution/core/run-progress';

/**
 * When a run started, for the progress strip: the `started_at` of its `row`
 * in `GET /api/runs`, or `firstSeen`, the time the page began to follow it,
 * when the list does not have the run or its time cannot be read. A run the
 * page started has `firstSeen` within a moment of its real start; a run from
 * before a reload gets its time from the list.
 */
export function runTiming(
  row: RunSummaryRow | undefined,
  firstSeen: number,
): RunTiming {
  const startedAt = row === undefined ? undefined : timestampMs(row.started_at);
  return { startedAt: startedAt ?? firstSeen };
}
