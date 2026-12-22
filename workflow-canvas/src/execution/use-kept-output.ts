// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from 'react';
import { ApiError } from '../api/api';
import type { FollowedStage } from './core/run-follow';
import {
  readKeptOutput,
  stageOutputReady,
  type KeptOutput,
  type ReadStageOutput,
} from './core/stage-output';

/**
 * What a failed read of a stage's kept output says: a 404 `no_output` is a
 * stage that kept none, which is not a failure.
 */
export function keptOutputFailure(error: unknown): KeptOutput {
  if (error instanceof ApiError && error.code === 'no_output') {
    return { kind: 'none' };
  }
  return {
    kind: 'failed',
    message: error instanceof Error ? error.message : String(error),
  };
}

/**
 * The output `stage` of `runId` kept, read once its session has ended, or
 * `undefined` while there is nothing to read: no reader, no run, or a stage
 * still at work. Each `stage_state` event that moves the stage on gives a new
 * state, time or reason, and the output is read again from its start.
 */
export function useKeptOutput(
  read: ReadStageOutput | undefined,
  runId: string | undefined,
  stage: FollowedStage,
  /** An earlier pass of a stage of a loop body to read; left out, the newest. */
  iteration?: number,
): KeptOutput | undefined {
  // An earlier pass has ended, whatever the stage does now.
  const ready = iteration !== undefined || stageOutputReady(stage);
  const key =
    read !== undefined && runId !== undefined && ready
      ? JSON.stringify(
          // An earlier pass does not change, so the newest pass moving on does
          // not read it again.
          iteration === undefined
            ? [
                runId,
                stage.name,
                stage.status,
                stage.endedAt,
                stage.reason,
                stage.iteration,
              ]
            : [runId, stage.name, iteration],
        )
      : undefined;
  const [held, setHeld] = useState<{ key: string; output: KeptOutput }>();
  const name = stage.name;
  useEffect(() => {
    if (key === undefined || read === undefined || runId === undefined) {
      return undefined;
    }
    const controller = new AbortController();
    setHeld({ key, output: { kind: 'reading' } });
    readKeptOutput(read, runId, name, controller.signal, iteration).then(
      (output) => setHeld({ key, output }),
      (error: unknown) => {
        if (!controller.signal.aborted) {
          setHeld({ key, output: keptOutputFailure(error) });
        }
      },
    );
    return () => controller.abort();
  }, [key, read, runId, name, iteration]);
  if (key === undefined) return undefined;
  // Until the effect has run for a new key, what is held is another stage's.
  return held?.key === key ? held.output : { kind: 'reading' };
}
