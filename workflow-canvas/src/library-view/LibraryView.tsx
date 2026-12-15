// SPDX-License-Identifier: Apache-2.0
import Alert from '@cloudscape-design/components/alert';
import Badge from '@cloudscape-design/components/badge';
import Box from '@cloudscape-design/components/box';
import Button, { type ButtonProps } from '@cloudscape-design/components/button';
import Container from '@cloudscape-design/components/container';
import Header from '@cloudscape-design/components/header';
import SpaceBetween from '@cloudscape-design/components/space-between';
import StatusIndicator from '@cloudscape-design/components/status-indicator';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { LibraryReasons } from '../api/capabilities';
import type { LibraryEntry, WorkflowDocument } from '../api/types';
import { COPY_TO_CHANGE, DesignView } from '../design-view/DesignView';
import type { Scheduler } from '../execution/core';
import { timerScheduler } from '../execution/timer-scheduler';
import type { LibraryDocument, NextPorts } from '../next-ui/next-http';
import { useEditor } from '../designer/use-editor';
import type { LoadedWorkflow } from '../workflow/load-workflow';
import { nameErrorOf } from './name-rule';
import { NewWorkflowDialog } from './NewWorkflowDialog';
import { RecipeNameDialog } from './RecipeNameDialog';
import { messageOf, settleRootMove } from './root-move';
import {
  ROOT_MOVING,
  YourRecipes,
  type YoursPorts,
} from '../start-view/YourRecipes';

/** The Library's name for copying a shipped recipe into your folder to edit it. */
export const COPY_AND_EDIT = 'Copy and edit';

/** Its name when the copy opens on Run, after Start from Library. */
export const COPY_AND_RUN = 'Copy and run';

/** The way on that the read-only note gives, in the words of the copy button. */
function copyNoteOf(copyAction: string): string {
  return copyAction === COPY_AND_RUN
    ? `${COPY_AND_RUN} this recipe to run it`
    : COPY_TO_CHANGE;
}

function copyNameOf(entry: LibraryEntry): string {
  const bare = entry.name.slice('library/'.length);
  return `${bare.slice(0, 59)}-copy`;
}

function EntryDetails({
  entry,
  badge,
}: {
  entry: LibraryEntry;
  badge: ReactNode;
}) {
  return (
    <SpaceBetween size="s">
      <Box>{entry.summary}</Box>
      <SpaceBetween direction="horizontal" size="xs" alignItems="center">
        {badge}
        {entry.waits && <Box color="text-body-secondary">{entry.waits}</Box>}
      </SpaceBetween>
    </SpaceBetween>
  );
}

function EntryCard({
  entry,
  onOpen,
  onCopy,
  openRef,
  openRefusal,
  copyRefusal,
  copyAction,
}: {
  entry: LibraryEntry;
  onOpen: () => void;
  onCopy: () => void;
  openRef: (button: ButtonProps.Ref | null) => void;
  openRefusal?: string;
  copyRefusal?: string;
  copyAction: string;
}) {
  const actions = (
    <SpaceBetween direction="horizontal" size="xs">
      <Button
        ref={openRef}
        ariaLabel={`Open ${entry.title}`}
        disabled={openRefusal !== undefined}
        disabledReason={openRefusal}
        onClick={onOpen}
      >
        Open
      </Button>
      <Button
        ariaLabel={`${copyAction} ${entry.title}`}
        variant="primary"
        disabled={copyRefusal !== undefined}
        disabledReason={copyRefusal}
        onClick={onCopy}
      >
        {copyAction}
      </Button>
    </SpaceBetween>
  );
  return (
    <Container
      header={
        <Header variant="h2" actions={actions}>
          {entry.title}
        </Header>
      }
    >
      <EntryDetails entry={entry} badge={<Badge color="green">Ready</Badge>} />
    </Container>
  );
}

function UpcomingCard({ entry }: { entry: LibraryEntry }) {
  return (
    <Container header={<Header variant="h3">{entry.title}</Header>}>
      <EntryDetails
        entry={entry}
        badge={<Badge color="grey">Upcoming</Badge>}
      />
    </Container>
  );
}

function UpcomingSection({ entries }: { entries: LibraryEntry[] }) {
  if (entries.length === 0) return null;
  return (
    <SpaceBetween size="m">
      <Header variant="h2">Upcoming</Header>
      {entries.map((entry) => (
        <UpcomingCard key={entry.name} entry={entry} />
      ))}
    </SpaceBetween>
  );
}

function YoursSection({
  root,
  yours,
  onRootUncertain,
}: {
  root: string;
  yours: YoursPorts;
  onRootUncertain: (message: string) => void;
}) {
  return (
    <Container
      header={
        <Header
          variant="h2"
          description="Your other recipes, in this project and in your own folder."
        >
          Yours
        </Header>
      }
    >
      <YourRecipes root={root} {...yours} onRootUncertain={onRootUncertain} />
    </Container>
  );
}

function LibraryPreview({
  document,
  workflow,
  ports,
  agents,
  scheduler,
  copyAction,
}: {
  document: WorkflowDocument;
  workflow: LoadedWorkflow;
  ports: NextPorts;
  agents: readonly { readonly id: string; readonly summary: string }[];
  scheduler: Scheduler;
  copyAction: string;
}) {
  const loaded = useMemo(
    () => ({ ...workflow, document }),
    [workflow, document],
  );
  const editor = useEditor(loaded, scheduler);
  const validate = useCallback(
    (request: { name?: string; text: string }, signal: AbortSignal) =>
      ports.validate({ ...request, name: workflow.document.name }, signal),
    [ports, workflow.document.name],
  );
  if (!editor) return null;
  return (
    <DesignView
      editor={editor}
      loaded={loaded}
      harness={workflow.harness}
      validate={validate}
      scheduler={scheduler}
      stageFields={{ agent: document.stageFields.agent }}
      agents={agents}
      readOnlyNote={copyNoteOf(copyAction)}
    />
  );
}

type LibraryState =
  | { ports: NextPorts; phase: 'loading' }
  | { ports: NextPorts; phase: 'loaded'; entries: LibraryEntry[] }
  | { ports: NextPorts; phase: 'failed'; message: string }
  | { ports: NextPorts; phase: 'unavailable'; message: string };

/**
 * Lists your own recipes under Yours when the server lists them, then the
 * shipped ones, ready first and planned last under Upcoming. Previews ready
 * entries read-only and copies one into the workflow folder. With `onRun`, an
 * opened entry also offers Run, which runs it as it ships.
 */
export function LibraryView({
  ports,
  workflow,
  agents,
  onRootMoved,
  onRootUncertain,
  onAnnounce,
  activeRunReason,
  library,
  createReason,
  beforeRootMove = () => true,
  yours,
  moving = false,
  copyAction = COPY_AND_EDIT,
  onRun,
  runReason = activeRunReason,
  scheduler = timerScheduler,
}: {
  ports: NextPorts;
  workflow: LoadedWorkflow;
  agents: readonly { readonly id: string; readonly summary: string }[];
  /** `via` says which call moved the root: a Library copy or a new recipe. */
  onRootMoved: (document: WorkflowDocument, via: 'copy' | 'create') => void;
  onRootUncertain: (message: string) => void;
  onAnnounce: (message: string) => void;
  activeRunReason?: string;
  /** Why the parts of the Library this server has not got are unavailable. */
  library?: LibraryReasons;
  /** Why a recipe cannot be created from the page on this server. */
  createReason?: string;
  /** Asked before the root moves, with the words for what is opening. */
  beforeRootMove?: (what: string) => boolean;
  /** Left out for a server that does not list them: no Yours section. */
  yours?: YoursPorts;
  /** Whether an open of one of your recipes is in flight. */
  moving?: boolean;
  /** The words of the copy button, which follow where the copy lands. */
  copyAction?: string;
  /**
   * Takes an opened entry to Run, to run it as it ships. Without it there is
   * no Run, as on a server that cannot run a Library recipe.
   */
  onRun?: (document: LibraryDocument) => void;
  /** Why Run is off; it defaults to `activeRunReason`. */
  runReason?: string;
  scheduler?: Scheduler;
}) {
  const movingReason = moving ? ROOT_MOVING : undefined;
  const agentIds = useMemo(() => agents.map((agent) => agent.id), [agents]);
  const [read, setRead] = useState<LibraryState>();
  const list: LibraryState =
    read?.ports === ports ? read : { ports, phase: 'loading' };
  const entries = list.phase === 'loaded' ? list.entries : [];
  const ready = entries.filter((entry) => entry.status === 'ready');
  const upcoming = entries.filter((entry) => entry.status === 'planned');
  const [opened, setOpened] = useState<{
    entry: LibraryEntry;
    document?: LibraryDocument;
    failure?: string;
  }>();
  const [copying, setCopying] = useState<LibraryEntry>();
  const [copyName, setCopyName] = useState('');
  const [copyFailure, setCopyFailure] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createFailure, setCreateFailure] = useState<string>();
  const [createSaving, setCreateSaving] = useState(false);
  const detailRequest = useRef<AbortController | undefined>(undefined);
  const copyRequest = useRef(false);
  const createRequest = useRef(false);
  const backButton = useRef<ButtonProps.Ref>(null);
  const newButton = useRef<ButtonProps.Ref>(null);
  const entryButtons = useRef(new Map<string, ButtonProps.Ref>());
  const restoreFocus = useRef<string | undefined>(undefined);

  useEffect(() => () => detailRequest.current?.abort(), []);
  useLayoutEffect(() => {
    if (opened) backButton.current?.focus();
    else if (restoreFocus.current) {
      entryButtons.current.get(restoreFocus.current)?.focus();
      restoreFocus.current = undefined;
    }
  }, [opened?.entry.name]);

  const listReason = library?.list;
  useEffect(() => {
    // A server that does not serve the list answers the call with the same
    // 404 as a path that does not exist, so the list is not asked for at all.
    if (listReason !== undefined) {
      setRead({ ports, phase: 'unavailable', message: listReason });
      return;
    }
    const controller = new AbortController();
    setRead({ ports, phase: 'loading' });
    void ports
      .listLibrary(controller.signal)
      .then((entries) => {
        if (!controller.signal.aborted) {
          setRead({ ports, phase: 'loaded', entries });
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setRead({
            ports,
            phase: 'failed',
            message: messageOf(error, 'The recipe library did not load.'),
          });
        }
      });
    return () => controller.abort();
  }, [ports, listReason]);

  const openRefusal = library?.open ?? movingReason;
  const open = useCallback(
    (entry: LibraryEntry) => {
      if (openRefusal !== undefined) return;
      detailRequest.current?.abort();
      const controller = new AbortController();
      detailRequest.current = controller;
      setOpened({ entry });
      void ports
        .getLibrary(entry.name, controller.signal)
        .then((document) => {
          if (controller.signal.aborted) return;
          setOpened({ entry, document });
          onAnnounce(`${entry.title} opened read-only.`);
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          setOpened({
            entry,
            failure: messageOf(error, 'The library recipe did not load.'),
          });
        })
        .finally(() => {
          if (detailRequest.current === controller)
            detailRequest.current = undefined;
        });
    },
    [onAnnounce, openRefusal, ports],
  );

  const copyRefusal = library?.copy ?? activeRunReason ?? movingReason;
  const copyToEdit = useCallback(
    (entry: LibraryEntry) => {
      if (copyRefusal !== undefined) return;
      setCopying(entry);
      setCopyName(copyNameOf(entry));
      setCopyFailure(undefined);
    },
    [copyRefusal],
  );
  const nameError = nameErrorOf(copyName, 'Enter a recipe name.');
  function createCopy() {
    if (
      !copying ||
      nameError ||
      copyRefusal !== undefined ||
      copyRequest.current ||
      !beforeRootMove('the copy')
    )
      return;
    copyRequest.current = true;
    setSaving(true);
    setCopyFailure(undefined);
    void settleRootMove(
      ports.copyLibrary(copying.name, copyName),
      {
        onMoved: (document) => {
          setCopying(undefined);
          onAnnounce(`${copyName} created and opened.`);
          onRootMoved(document, 'copy');
        },
        onUncertain: onRootUncertain,
        onRefused: setCopyFailure,
      },
      'The recipe was not copied.',
    ).finally(() => {
      copyRequest.current = false;
      setSaving(false);
    });
  }

  function closeWizard() {
    setCreating(false);
    setCreateFailure(undefined);
    newButton.current?.focus();
  }

  const createRefusal = createReason ?? activeRunReason ?? movingReason;
  function createWorkflow(name: string, text: string) {
    if (
      createRefusal !== undefined ||
      createRequest.current ||
      !beforeRootMove('the new recipe')
    ) {
      return;
    }
    createRequest.current = true;
    setCreateSaving(true);
    setCreateFailure(undefined);
    void settleRootMove(
      ports.createWorkflow(name, text),
      {
        onMoved: (document) => {
          setCreating(false);
          onAnnounce(`${name} created and opened.`);
          onRootMoved(document, 'create');
        },
        onUncertain: onRootUncertain,
        onRefused: setCreateFailure,
      },
      'The recipe was not created.',
    ).finally(() => {
      createRequest.current = false;
      setCreateSaving(false);
    });
  }

  function backToList() {
    detailRequest.current?.abort();
    detailRequest.current = undefined;
    restoreFocus.current = opened?.entry.name;
    setOpened(undefined);
    onAnnounce('Library list opened.');
  }

  return (
    <Box padding={{ top: 'm' }}>
      <SpaceBetween size="m">
        {opened ? (
          <SpaceBetween size="m">
            <Header
              variant="h2"
              description={opened.entry.summary}
              actions={
                <SpaceBetween direction="horizontal" size="xs">
                  <Button ref={backButton} onClick={backToList}>
                    Back to Library
                  </Button>
                  {onRun && opened.document && (
                    <Button
                      iconName="caret-right-filled"
                      ariaLabel={`Run ${opened.entry.title} as it is`}
                      disabled={runReason !== undefined}
                      disabledReason={runReason}
                      onClick={() => {
                        const { document } = opened;
                        if (document && runReason === undefined)
                          onRun(document);
                      }}
                    >
                      Run
                    </Button>
                  )}
                  <Button
                    variant="primary"
                    disabled={copyRefusal !== undefined}
                    disabledReason={copyRefusal}
                    onClick={() => copyToEdit(opened.entry)}
                  >
                    {copyAction}
                  </Button>
                </SpaceBetween>
              }
            >
              {opened.entry.title}
            </Header>
            {opened.failure && <Alert type="error">{opened.failure}</Alert>}
            {!opened.document && !opened.failure && (
              <StatusIndicator type="loading">Opening recipe</StatusIndicator>
            )}
            {opened.document && (
              <LibraryPreview
                document={opened.document}
                workflow={workflow}
                ports={ports}
                agents={agents}
                scheduler={scheduler}
                copyAction={copyAction}
              />
            )}
          </SpaceBetween>
        ) : (
          <SpaceBetween size="m">
            <Header
              variant="h2"
              actions={
                <Button
                  ref={newButton}
                  variant="primary"
                  disabled={createRefusal !== undefined}
                  disabledReason={createRefusal}
                  onClick={() => {
                    setCreateFailure(undefined);
                    setCreating(true);
                  }}
                >
                  New recipe
                </Button>
              }
            >
              Recipe Library
            </Header>
            {yours && (
              <YoursSection
                root={workflow.document.name}
                yours={yours}
                onRootUncertain={onRootUncertain}
              />
            )}
            {list.phase === 'unavailable' && (
              <Box
                color="text-status-inactive"
                data-testid="library-unavailable"
              >
                {list.message}
              </Box>
            )}
            {list.phase === 'failed' && (
              <Alert type="error">{list.message}</Alert>
            )}
            {list.phase === 'loading' && (
              <StatusIndicator type="loading">Loading Library</StatusIndicator>
            )}
            {list.phase === 'loaded' && list.entries.length === 0 && (
              <Box color="text-status-inactive">
                No shipped recipes are available.
              </Box>
            )}
            {ready.map((entry) => (
              <EntryCard
                key={entry.name}
                entry={entry}
                {...(openRefusal === undefined ? {} : { openRefusal })}
                {...(copyRefusal === undefined ? {} : { copyRefusal })}
                onOpen={() => open(entry)}
                copyAction={copyAction}
                onCopy={() => copyToEdit(entry)}
                openRef={(button) => {
                  if (button) entryButtons.current.set(entry.name, button);
                  else entryButtons.current.delete(entry.name);
                }}
              />
            ))}
            <UpcomingSection entries={upcoming} />
          </SpaceBetween>
        )}
        {creating && (
          <NewWorkflowDialog
            agents={agentIds}
            saving={createSaving}
            failure={createFailure}
            createDisabledReason={createRefusal}
            onDismiss={closeWizard}
            onCreate={createWorkflow}
            onCandidateEdited={() => setCreateFailure(undefined)}
          />
        )}
        <RecipeNameDialog
          visible={copying !== undefined}
          header={`${copyAction} this recipe`}
          submitLabel="Create copy"
          name={copyName}
          saving={saving}
          failure={copyFailure}
          refusal={copyRefusal}
          onName={setCopyName}
          onDismiss={() => setCopying(undefined)}
          onSubmit={createCopy}
        />
      </SpaceBetween>
    </Box>
  );
}
