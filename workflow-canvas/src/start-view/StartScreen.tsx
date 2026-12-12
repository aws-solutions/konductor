// SPDX-License-Identifier: Apache-2.0
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import ColumnLayout from '@cloudscape-design/components/column-layout';
import Container from '@cloudscape-design/components/container';
import Header from '@cloudscape-design/components/header';
import SpaceBetween from '@cloudscape-design/components/space-between';
import { useRef, useState, type ReactNode } from 'react';
import type { LocalRecipe, WorkflowDocument } from '../api/types';
import { starterOf, starterText } from '../designer/core/starters';
import { nameErrorOf } from '../library-view/name-rule';
import { NO_AGENTS, NO_AGENTS_FIX } from '../library-view/NewWorkflowDialog';
import { RecipeNameDialog } from '../library-view/RecipeNameDialog';
import { settleRootMove } from '../library-view/root-move';
import { ROOT_MOVING, YourRecipes } from './YourRecipes';

/** The outcome a blank recipe starts with, until its person edits it. */
export const BLANK_OUTCOME = 'Say what the run must achieve.';

/** The canvas view a Library pick lands on once its copy is made. */
export type StartLanding = 'designer' | 'execution';

/** What "Open yours" needs to list the recipes of the two folders and open one. */
export interface YoursPorts {
  list: (signal: AbortSignal) => Promise<LocalRecipe[]>;
  /** Left out when the server cannot open one; see `YourRecipes`. */
  open?: (name: string) => Promise<WorkflowDocument>;
  openRefusal?: string;
  beforeOpen: (name: string) => boolean;
  onMoving: (moving: boolean) => void;
  onOpened: (document: WorkflowDocument) => void;
}

function Choice({
  title,
  summary,
  action,
}: {
  title: string;
  summary: string;
  action: ReactNode;
}) {
  return (
    <Container header={<Header variant="h2">{title}</Header>} fitHeight>
      <Box padding={{ bottom: 's' }}>{summary}</Box>
      {action}
    </Container>
  );
}

/**
 * The first view of a freshly opened page: start a blank recipe, copy or
 * start from one in the Library, or keep the recipe the page opened on.
 * Blank asks only for a name; the Library choices hand over to the Library,
 * where the person picks a recipe and names the copy. With `yours`, "Open
 * yours" also lists the recipes of the project and user folders.
 */
export function StartScreen({
  root,
  agents,
  createWorkflow,
  createRefusal,
  libraryRefusal,
  onCreated,
  onRootUncertain,
  onLibrary,
  onKeep,
  yours,
  moving = false,
}: {
  /** The name of the recipe the page opened on; left out when the server has none open. */
  root?: string;
  /** The agent ids `GET /api/agents` listed, in its order. */
  agents: readonly string[];
  createWorkflow: (name: string, text: string) => Promise<WorkflowDocument>;
  /** Why a recipe cannot be created now, such as a run that is active. */
  createRefusal?: string;
  /** Why the Library cannot be copied from now. */
  libraryRefusal?: string;
  onCreated: (document: WorkflowDocument) => void;
  onRootUncertain: (message: string) => void;
  onLibrary: (landing: StartLanding) => void;
  onKeep: () => void;
  /** Left out for a server that does not list them: the card keeps the opened recipe only. */
  yours?: YoursPorts;
  /** Whether an open of one of your recipes is in flight. */
  moving?: boolean;
}) {
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string>();
  const inFlight = useRef(false);
  const movingReason = moving ? ROOT_MOVING : undefined;
  const blankRefusal =
    createRefusal ??
    movingReason ??
    (agents.length === 0 ? `${NO_AGENTS} ${NO_AGENTS_FIX}` : undefined);
  const libraryWait = libraryRefusal ?? movingReason;

  function createBlank() {
    if (
      blankRefusal !== undefined ||
      inFlight.current ||
      nameErrorOf(name, '') !== undefined
    )
      return;
    inFlight.current = true;
    setSaving(true);
    setFailure(undefined);
    const text = starterText(starterOf('blank'), {
      name,
      outcome: BLANK_OUTCOME,
      agents,
    });
    void settleRootMove(
      createWorkflow(name, text),
      {
        onMoved: (document) => {
          setNaming(false);
          onCreated(document);
        },
        onUncertain: onRootUncertain,
        onRefused: setFailure,
      },
      'The recipe was not created.',
    ).finally(() => {
      inFlight.current = false;
      setSaving(false);
    });
  }

  return (
    <Box padding={{ top: 'm' }}>
      <ColumnLayout columns={2}>
        <Choice
          title="Blank"
          summary="An empty canvas with one stage. You only give it a name."
          action={
            <Button
              variant="primary"
              disabled={blankRefusal !== undefined}
              disabledReason={blankRefusal}
              onClick={() => {
                setFailure(undefined);
                setNaming(true);
              }}
            >
              Start blank
            </Button>
          }
        />
        <Choice
          title="Copy from Library"
          summary="Pick a shipped recipe and edit your own copy of it."
          action={
            <Button
              disabled={libraryWait !== undefined}
              disabledReason={libraryWait}
              onClick={() => onLibrary('designer')}
            >
              Copy from Library
            </Button>
          }
        />
        <Choice
          title="Start from Library"
          summary="Pick a shipped recipe and run it as it is. The page makes a copy for the run."
          action={
            <Button
              disabled={libraryWait !== undefined}
              disabledReason={libraryWait}
              onClick={() => onLibrary('execution')}
            >
              Start from Library
            </Button>
          }
        />
        <Choice
          title="Open yours"
          summary={
            root === undefined
              ? yours
                ? 'No recipe is open yet. Open one of yours.'
                : 'No recipe is open yet.'
              : yours
                ? `Keep working on ${root}, the recipe this page opened on, or open another of yours.`
                : `Keep working on ${root}, the recipe this page opened on.`
          }
          action={
            <SpaceBetween size="s">
              {root !== undefined && (
                <Button
                  disabled={moving}
                  disabledReason={movingReason}
                  onClick={onKeep}
                >{`Keep editing ${root}`}</Button>
              )}
              {yours && (
                <YourRecipes
                  root={root}
                  {...yours}
                  onRootUncertain={onRootUncertain}
                />
              )}
            </SpaceBetween>
          }
        />
      </ColumnLayout>
      <RecipeNameDialog
        visible={naming}
        header="Blank recipe"
        submitLabel="Create"
        name={name}
        saving={saving}
        failure={failure}
        refusal={blankRefusal}
        onName={(next) => {
          setFailure(undefined);
          setName(next);
        }}
        onDismiss={() => setNaming(false)}
        onSubmit={createBlank}
      />
    </Box>
  );
}
