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
import type { ReadRunParams } from '../execution/core/runs-place';
import { useRunChecks } from '../run-view/use-run-checks';
import {
  NO_OTHER_PARAMS,
  runDetails,
  runParamLines,
  type RunDetailsInput,
  type RunParamLine,
} from './run-details';
import { useRunRead } from './use-run-read';

// Each value is text React escapes, never markup, and a long one wraps.
function ParamList({ lines }: { lines: readonly RunParamLine[] }) {
  if (lines.length === 0) return NO_OTHER_PARAMS;
  return (
    <ul
      className="wf-run-params"
      tabIndex={0}
      aria-label="Params"
      data-testid="run-details-params"
    >
      {lines.map(({ name, value }) => (
        <li key={name}>
          <code>{name}</code>{' '}
          <span className="wf-run-param-value">{value}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * The Details of an opened run, shut until the person opens them: the run id
 * with a control that copies it, then each line of `runDetails`, then the
 * params the run started with when the server gives them. The checks and the
 * params are read from `GET /api/runs/{id}` only once the Details are open,
 * so a look at a run costs no read for them. The checks are read as the
 * floor's check rows do, against the checks the drawn file declares.
 */
export function RunDetails({
  runId,
  known,
  workflow,
  readChecks,
  readParams,
  reread,
}: {
  runId: string;
  /** What the page already holds of the run. */
  known: Omit<RunDetailsInput, 'checks' | 'params'>;
  /** The file the run is drawn against, whose declared checks are listed. */
  workflow: WorkflowView;
  /** `undefined` without a session, which reads nothing. */
  readChecks: ReadChecks | undefined;
  /** `undefined` without a session, which reads nothing. */
  readParams: ReadRunParams | undefined;
  /** Any value that, when it changes, reads the checks again. */
  reread: unknown;
}) {
  const [expanded, setExpanded] = useState(false);
  // The params of a run never change, so once its Details have been open they
  // are not read again on the next open.
  const [openedFor, setOpenedFor] = useState<string>();
  const checks = useRunChecks({
    read: expanded ? readChecks : undefined,
    runId,
    reread,
  });
  const params = useRunRead({
    read: expanded || openedFor === runId ? readParams : undefined,
    runId,
  });
  const paramLines = runParamLines(params);
  const details = runDetails({
    ...known,
    params,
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
      onChange={({ detail }) => {
        setExpanded(detail.expanded);
        if (detail.expanded) setOpenedFor(runId);
      }}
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
            value: detail.long ? (
              <div
                className="wf-run-long"
                tabIndex={0}
                role="region"
                aria-label={detail.label}
              >
                {detail.value}
              </div>
            ) : (
              detail.value
            ),
          })),
          ...(paramLines === undefined
            ? []
            : [{ label: 'Params', value: <ParamList lines={paramLines} /> }]),
        ]}
      />
    </ExpandableSection>
  );
}
