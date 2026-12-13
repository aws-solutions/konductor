// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from 'react';
import { messageOf } from '../api/message-of';
import type { WorkflowExtras } from '../api/workflow-extras';
import type { NextData } from '../next-ui/use-next-data';

const NO_EXTRAS: WorkflowExtras = { stageFields: {} };

const EXTRAS_FAILED = 'The server did not give the inputs of this recipe.';

/** The inputs of a Library recipe, in the shape the root's are read in. */
export type LibraryExtras = Pick<NextData, 'extras' | 'ready' | 'failure'>;

/**
 * Reads the default goal, params and checks of the Library recipe `name`
 * through `read`, so a run of it as it ships asks for its own inputs and not
 * the root's. Until the read for this `name` has answered, nothing is ready.
 */
export function useLibraryExtras(
  read:
    | ((name: string, signal: AbortSignal) => Promise<WorkflowExtras>)
    | undefined,
  name: string | undefined,
): LibraryExtras {
  const [held, setHeld] = useState<{
    read: typeof read;
    name: string;
    extras: WorkflowExtras;
    failure?: string;
  }>();
  useEffect(() => {
    if (read === undefined || name === undefined) return;
    const controller = new AbortController();
    void read(name, controller.signal)
      .then((extras) => {
        if (!controller.signal.aborted) setHeld({ read, name, extras });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setHeld({
          read,
          name,
          extras: NO_EXTRAS,
          failure: messageOf(error, EXTRAS_FAILED),
        });
      });
    return () => controller.abort();
  }, [read, name]);
  if (held === undefined || held.read !== read || held.name !== name) {
    return { extras: NO_EXTRAS, ready: false };
  }
  return {
    extras: held.extras,
    ready: held.failure === undefined,
    ...(held.failure === undefined ? {} : { failure: held.failure }),
  };
}
