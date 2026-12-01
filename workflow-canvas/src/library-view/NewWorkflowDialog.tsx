// SPDX-License-Identifier: Apache-2.0
import Alert from '@cloudscape-design/components/alert';
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import FormField from '@cloudscape-design/components/form-field';
import Grid from '@cloudscape-design/components/grid';
import Header from '@cloudscape-design/components/header';
import Input from '@cloudscape-design/components/input';
import KeyValuePairs from '@cloudscape-design/components/key-value-pairs';
import Modal from '@cloudscape-design/components/modal';
import SpaceBetween from '@cloudscape-design/components/space-between';
import Steps from '@cloudscape-design/components/steps';
import Tiles from '@cloudscape-design/components/tiles';
import { useMemo, useState } from 'react';
import { CodeText } from '../code-pane/CodeText';
// Straight from the module, not the editing core's barrel: the wizard is the
// only reader of the starters, and almost every view imports that barrel.
import { STARTERS, starterOf, starterText } from '../designer/core/starters';
import { nameErrorOf } from './name-rule';

/** The longest `intent.outcome` the contract takes, in code points. */
const OUTCOME_LONGEST = 300;

/**
 * Why the wizard will not create from an empty agent catalog. Every starter's
 * stages name an agent, so a server with none has nothing a run could use.
 * The server takes the text as it is sent, so this is the page's own refusal.
 */
const NO_AGENTS = 'There is no agent for the first stage of a new recipe.';
const NO_AGENTS_FIX =
  'Install the agents with `konductor install`, then try again.';

function outcomeErrorOf(outcome: string): string | undefined {
  if (outcome.trim() === '') return 'Say what the run must achieve.';
  return [...outcome].length > OUTCOME_LONGEST
    ? `Use at most ${OUTCOME_LONGEST} characters.`
    : undefined;
}

/**
 * The New recipe wizard: the details of the file in step 1, then the file it
 * will write in step 2. The text of step 2 is the text the create sends,
 * so what a person approves is what is written.
 *
 * The caller makes the request and owns what comes back, as it does for a
 * Library copy: `saving` holds the wizard while the call is in flight and
 * `failure` is the server's refusal, which leaves the wizard open on the
 * review so the name or the starter can be changed.
 */
export function NewWorkflowDialog({
  agents,
  saving,
  failure,
  createDisabledReason,
  onDismiss,
  onCreate,
  onCandidateEdited,
}: {
  /** The agent ids `GET /api/agents` listed, in its order. */
  agents: readonly string[];
  saving: boolean;
  failure?: string;
  /** Why the file cannot be created now, such as a run that is active. */
  createDisabledReason?: string;
  onDismiss: () => void;
  onCreate: (name: string, text: string) => void;
  /**
   * Called when a detail of the candidate changes, and when the wizard goes
   * back to change one: a refusal the server gave is about the candidate it
   * was given, so it must not outlive it.
   */
  onCandidateEdited: () => void;
}) {
  const [onReview, setOnReview] = useState(false);
  const [name, setName] = useState('');
  const [outcome, setOutcome] = useState('');
  const [starterId, setStarterId] = useState(STARTERS[0]!.id);
  const nameError = nameErrorOf(name, 'Enter a recipe name.');
  const outcomeError = outcomeErrorOf(outcome);
  const detailsDone = nameError === undefined && outcomeError === undefined;
  const text = useMemo(
    () => starterText(starterOf(starterId), { name, outcome, agents }),
    [agents, name, outcome, starterId],
  );
  const step = onReview ? 2 : 1;
  // An empty catalog is a state the contract names, so the wizard says the
  // same thing the server would and keeps Create out of reach.
  const noAgents = agents.length === 0;
  const createRefusal = noAgents ? NO_AGENTS : createDisabledReason;
  return (
    <Modal
      visible
      onDismiss={() => !saving && onDismiss()}
      closeAriaLabel="Close the dialog"
      header={`New recipe: Step ${step}`}
      footer={
        <Box float="right">
          <SpaceBetween direction="horizontal" size="xs">
            <Button disabled={saving} onClick={onDismiss}>
              Cancel
            </Button>
            {onReview && (
              <Button
                disabled={saving}
                onClick={() => {
                  onCandidateEdited();
                  setOnReview(false);
                }}
              >
                Previous
              </Button>
            )}
            {onReview ? (
              <Button
                variant="primary"
                loading={saving}
                disabled={createRefusal !== undefined}
                disabledReason={createRefusal}
                onClick={() => onCreate(name, text)}
              >
                Create
              </Button>
            ) : (
              <Button
                variant="primary"
                disabled={!detailsDone}
                onClick={() => setOnReview(true)}
              >
                Next
              </Button>
            )}
          </SpaceBetween>
        </Box>
      }
    >
      <Grid gridDefinition={[{ colspan: 4 }, { colspan: 8 }]}>
        <Steps
          ariaLabel="New recipe steps"
          steps={[
            {
              status: onReview ? 'success' : 'in-progress',
              header: 'Step 1',
              details: 'Details',
            },
            {
              status: onReview ? 'in-progress' : 'pending',
              header: 'Step 2',
              details: 'Review',
            },
          ]}
        />
        {onReview ? (
          <SpaceBetween size="l">
            <Header variant="h2">Review</Header>
            {noAgents && (
              <Alert type="error" header={NO_AGENTS}>
                {NO_AGENTS_FIX}
              </Alert>
            )}
            {failure && <Alert type="error">{failure}</Alert>}
            <KeyValuePairs
              columns={1}
              items={[
                {
                  label: 'File',
                  value: <Box variant="code">{`${name}.yml`}</Box>,
                },
              ]}
            />
            <FormField label="The recipe it will write" stretch>
              <CodeText
                text={text}
                label="The recipe it will write"
                readOnly
                testId="new-workflow-yaml"
                wrap="soft"
                onChange={() => undefined}
              />
            </FormField>
            {/* The command says "flow", not "recipe", so the one sentence
                that joins the two words goes wherever the page hands a
                command over. */}
            <Alert type="info" header="Trust it before the first run">
              A new recipe starts untrusted. Run{' '}
              <Box variant="code" display="inline">
                {`konductor flow trust ${name}`}
              </Box>{' '}
              in a terminal before you run it. A recipe is a workflow file,
              which is the word the command line uses for one.
            </Alert>
          </SpaceBetween>
        ) : (
          <SpaceBetween size="l">
            <Header variant="h2">Details</Header>
            {noAgents && (
              <Alert type="error" header={NO_AGENTS}>
                {NO_AGENTS_FIX}
              </Alert>
            )}
            <FormField
              label="Recipe name"
              description="The file name, without .yml."
              errorText={nameError}
            >
              <Input
                value={name}
                disabled={saving}
                onChange={({ detail }) => {
                  onCandidateEdited();
                  setName(detail.value);
                }}
              />
            </FormField>
            <FormField
              label="Outcome"
              description="One line saying what must be true when the run is done."
              errorText={outcomeError}
            >
              <Input
                value={outcome}
                disabled={saving}
                onChange={({ detail }) => {
                  onCandidateEdited();
                  setOutcome(detail.value);
                }}
              />
            </FormField>
            <FormField
              label="Starter recipe"
              description="The stages the recipe starts with. Every one of them runs in sequence, and you can change them afterwards."
            >
              <Tiles
                columns={1}
                value={starterId}
                items={STARTERS.map((starter) => ({
                  value: starter.id,
                  label: starter.title,
                  description: starter.summary,
                }))}
                onChange={({ detail }) => {
                  onCandidateEdited();
                  setStarterId(detail.value);
                }}
              />
            </FormField>
          </SpaceBetween>
        )}
      </Grid>
    </Modal>
  );
}
