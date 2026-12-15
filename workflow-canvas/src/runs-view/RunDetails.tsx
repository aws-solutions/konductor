// SPDX-License-Identifier: Apache-2.0
import CopyToClipboard from '@cloudscape-design/components/copy-to-clipboard';
import ExpandableSection from '@cloudscape-design/components/expandable-section';
import KeyValuePairs from '@cloudscape-design/components/key-value-pairs';
import { useState } from 'react';
import type { WorkflowView } from '../api/types';
import {
  checkRows,
  viewChecks,
  type ReadChecks,
} from '../execution/core/run-checks';
import { useRunChecks } from '../run-view/use-run-checks';
import { runDetails, type RunDetailsInput } from './run-details';

/**
 * The Details of an opened run, shut until the person opens them: the run id
 * with a control that copies it, then each line of `runDetails`. The checks
 * are read from `GET /api/runs/{id}` only once the Details are open, so a
 * look at a run costs no read for them, and read as the floor's check rows
 * do, against the checks the drawn file declares.
 */
export function RunDetails({
  runId,
  known,
  workflow,
  readChecks,
  reread,
}: {
  runId: string;
  /** What the page already holds of the run. */
  known: Omit<RunDetailsInput, 'checks'>;
  /** The file the run is drawn against, whose declared checks are listed. */
  workflow: WorkflowView;
  /** `undefined` without a session, which reads nothing. */
  readChecks: ReadChecks | undefined;
  /** Any value that, when it changes, reads the checks again. */
  reread: unknown;
}) {
  const [expanded, setExpanded] = useState(false);
  const checks = useRunChecks({
    read: expanded ? readChecks : undefined,
    runId,
    reread,
  });
  const details = runDetails({
    ...known,
    checks: checks.answered
      ? checkRows(
          viewChecks(workflow),
          checks.states,
          workflow.stages.map((stage) => stage.name),
        )
      : undefined,
  });
  return (
    <ExpandableSection
      headerText="Details"
      variant="footer"
      expanded={expanded}
      onChange={({ detail }) => setExpanded(detail.expanded)}
      data-testid="run-details"
    >
      <KeyValuePairs
        columns={3}
        items={[
          {
            label: 'Run id',
            value: (
              <CopyToClipboard
                variant="inline"
                textToCopy={runId}
                copyButtonAriaLabel="Copy run id"
                copySuccessText="Run id copied"
                copyErrorText="The run id could not be copied. Select it and copy it yourself."
              />
            ),
          },
          ...details.map((detail) => ({
            label: detail.label,
            value: detail.value,
          })),
        ]}
      />
    </ExpandableSection>
  );
}
