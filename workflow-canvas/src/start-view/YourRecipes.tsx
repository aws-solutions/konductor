// SPDX-License-Identifier: Apache-2.0
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import SpaceBetween from '@cloudscape-design/components/space-between';
import { useEffect, useRef, useState } from 'react';
import type { LocalRecipe, WorkflowDocument } from '../api/types';
import { messageOf, settleRootMove } from '../library-view/root-move';

/** Where a recipe lives, in the words of the start screen. */
export const SCOPE_LABEL: Readonly<Record<LocalRecipe['scope'], string>> = {
  project: 'this project',
  user: 'all projects',
};

/** Why the other start choices wait while one of your recipes opens. */
export const ROOT_MOVING = 'A recipe is opening. Wait for it to finish.';

/** What "Open yours" needs to list the recipes of the two folders and open one. */
export interface YoursPorts {
  list: (signal: AbortSignal) => Promise<LocalRecipe[]>;
  /** Left out when the server cannot open one; see `YourRecipes`. */
  open?: (name: string) => Promise<WorkflowDocument>;
  /** Why no recipe can be opened now, such as a run that is active. */
  openRefusal?: string;
  /** Asks before an open of `name` drops unsaved changes; `false` keeps the page as it is. */
  beforeOpen: (name: string) => boolean;
  /** Told when an open starts and when it settles, so the page can hold everything else still meanwhile. */
  onMoving: (moving: boolean) => void;
  onOpened: (document: WorkflowDocument) => void;
}

type Listed =
  | { kind: 'loading' }
  | { kind: 'failed'; message: string }
  | { kind: 'ready'; recipes: readonly LocalRecipe[] };

/**
 * The recipes of the project and user folders, other than the one the page
 * has open, each with where it lives. The start screen and the Library both
 * show it. Opening one moves the session root to it. Without `open` the
 * server cannot do that, and each one shows the command that opens it in a
 * new session instead.
 */
export function YourRecipes({
  root,
  list,
  open,
  openRefusal,
  beforeOpen,
  onMoving,
  onOpened,
  onRootUncertain,
}: YoursPorts & {
  /** The recipe the page opened on, which the list leaves out; none when no recipe is open. */
  root?: string;
  onRootUncertain: (message: string) => void;
}) {
  const [listed, setListed] = useState<Listed>({ kind: 'loading' });
  const [opening, setOpening] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const inFlight = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    list(controller.signal).then(
      (recipes) => setListed({ kind: 'ready', recipes }),
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setListed({
          kind: 'failed',
          message: messageOf(error, 'Your recipes could not be listed.'),
        });
      },
    );
    return () => controller.abort();
  }, [list]);

  const waiting = (name: string) => opening !== undefined && opening !== name;

  function openOne(name: string) {
    if (!open || inFlight.current || !beforeOpen(name)) return;
    inFlight.current = true;
    onMoving(true);
    setOpening(name);
    setFailure(undefined);
    void settleRootMove(
      open(name),
      {
        onMoved: onOpened,
        onUncertain: onRootUncertain,
        onRefused: setFailure,
      },
      'The recipe was not opened.',
    ).finally(() => {
      inFlight.current = false;
      onMoving(false);
      setOpening(undefined);
    });
  }

  if (listed.kind === 'loading') {
    return <Box color="text-status-inactive">Listing your recipes.</Box>;
  }
  if (listed.kind === 'failed') {
    return <Box color="text-status-error">{listed.message}</Box>;
  }
  const others = listed.recipes.filter((recipe) => recipe.name !== root);
  if (others.length === 0) {
    return (
      <Box color="text-status-inactive">
        {root === undefined
          ? 'No recipes in this project or in your own folder.'
          : 'No other recipes in this project or in your own folder.'}
      </Box>
    );
  }
  return (
    <SpaceBetween size="xs">
      <ul className="wf-your-recipes" aria-label="Your recipes">
        {others.map((recipe) => (
          <li key={recipe.name}>
            {open ? (
              <Button
                variant="inline-link"
                ariaLabel={`Open ${recipe.name}, ${SCOPE_LABEL[recipe.scope]}`}
                loading={opening === recipe.name}
                disabled={openRefusal !== undefined || waiting(recipe.name)}
                disabledReason={
                  openRefusal ??
                  (waiting(recipe.name) ? ROOT_MOVING : undefined)
                }
                onClick={() => openOne(recipe.name)}
              >
                {recipe.name}
              </Button>
            ) : (
              <Box variant="code">{`konductor flow view ${recipe.name}`}</Box>
            )}{' '}
            <Box variant="small" display="inline">
              {SCOPE_LABEL[recipe.scope]}, {recipe.path}
            </Box>
          </li>
        ))}
      </ul>
      {!open && (
        <Box variant="small">
          This version of Konductor cannot switch recipes from the page. Run the
          command in a terminal to open one.
        </Box>
      )}
      {failure !== undefined && (
        <div role="alert">
          <Box color="text-status-error">{failure}</Box>
        </div>
      )}
    </SpaceBetween>
  );
}
