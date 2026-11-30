// SPDX-License-Identifier: Apache-2.0

/**
 * Reads the harness a run used, as `GET /api/runs/{id}` reports it. It must
 * reject when its signal aborts, as `fetch` does. `GET /api/runs` carries no
 * harness, so a past run's own harness takes this one read.
 */
export type ReadRunHarness = (
  runId: string,
  signal: AbortSignal,
) => Promise<string>;
