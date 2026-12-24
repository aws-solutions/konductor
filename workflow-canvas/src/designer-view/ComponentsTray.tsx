// SPDX-License-Identifier: Apache-2.0
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import FormField from '@cloudscape-design/components/form-field';
import Input from '@cloudscape-design/components/input';
import SpaceBetween from '@cloudscape-design/components/space-between';
import { useId, useMemo, useState, type DragEvent } from 'react';
import { AGENT_DRAG_TYPE } from '../canvas/agent-drag';
import { agentColor } from '../canvas/agent-badge';
import { AgentGlyph, PersonGlyph, agentKindLabel } from '../canvas/agent-icon';
import { DRAG_HINT } from '../canvas/port-hints';
import type { AgentOption } from './field-rules';
import './components-tray.css';

/**
 * The two kinds of stage that wait for a person. The tray hands their ids to `onAdd` in place of an agent id, and an
 * agent id is a name, which has no underscore, so the two never meet.
 */
const GATES = [
  {
    id: 'human_review',
    title: 'Human review',
    summary: 'A person reads the work and approves or rejects it',
    color: 2,
  },
  {
    id: 'human_input',
    title: 'Human input',
    summary: 'A person types the answers to questions',
    color: 0,
  },
] as const;

/**
 * The agents a stage can be given: filter them, then drag one onto the
 * drawing or press Enter on it to add it at the end. Each card carries a grip
 * and the hint, so the drag is something a person can see rather than guess.
 *
 * A tray that cannot add a stage stays where it is, greyed, and says why,
 * unless `quiet` says a banner on the page already does.
 */
export function ComponentsTray({
  agents,
  gates: offered = [],
  disabled,
  disabledReason,
  quiet = false,
  onAdd,
}: {
  agents: readonly AgentOption[];
  /** The stages for a person that the server describes; none by default. */
  gates?: readonly (typeof GATES)[number]['id'][];
  disabled: boolean;
  disabledReason: string;
  /** Leaves `disabledReason` off the greyed tray; the cards keep it. */
  quiet?: boolean;
  onAdd: (agent: string) => void;
}) {
  const [filter, setFilter] = useState('');
  const hintId = useId();
  const shown = useMemo(() => {
    const query = filter.trim().toLocaleLowerCase();
    return query === ''
      ? agents
      : agents.filter(({ id, summary }) =>
          `${id} ${summary}`.toLocaleLowerCase().includes(query),
        );
  }, [agents, filter]);
  const hint = disabled ? (quiet ? undefined : disabledReason) : DRAG_HINT;
  const drag = (event: DragEvent<HTMLButtonElement>, id: string) => {
    if (disabled) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.effectAllowed = 'copy';
    event.dataTransfer.setData(AGENT_DRAG_TYPE, id);
  };

  const gates = GATES.filter(({ id, title, summary }) => {
    if (!offered.includes(id)) return false;
    const query = filter.trim().toLocaleLowerCase();
    return (
      query === '' || `${title} ${summary}`.toLocaleLowerCase().includes(query)
    );
  });
  return (
    <SpaceBetween size="s">
      <Box variant="awsui-key-label">Components</Box>
      <FormField label="Filter components">
        <Input
          type="search"
          clearAriaLabel="Clear component filter"
          value={filter}
          onChange={({ detail }) => setFilter(detail.value)}
        />
      </FormField>
      <div
        className="wf-tray"
        data-dead={disabled ? 'true' : undefined}
        data-testid="components-tray"
      >
        {hint !== undefined && (
          <p className="wf-tray-hint" id={hintId} data-testid="tray-hint">
            {hint}
          </p>
        )}
        <SpaceBetween size="xs">
          {shown.map(({ id, summary }) => (
            <Button
              key={id}
              fullWidth
              disabled={disabled}
              disabledReason={disabledReason}
              onClick={() => onAdd(id)}
              nativeButtonAttributes={{
                draggable: !disabled,
                onDragStart: (event) => drag(event, id),
                className: `wf-component-row wf-agent-color-${agentColor(id)}`,
                ...(hint === undefined ? {} : { 'aria-describedby': hintId }),
                title: disabled ? disabledReason : DRAG_HINT,
              }}
            >
              <span
                className="wf-component-face"
                title={`${agentKindLabel(id)}: ${id}`}
                aria-hidden="true"
              >
                <AgentGlyph agent={id} />
              </span>
              <Box className="wf-component-copy">
                <Box fontWeight="bold">{id}</Box>
                <Box color="text-body-secondary" fontSize="body-s">
                  {summary}
                </Box>
              </Box>
              {/* The grip says the card can be picked up and dragged. */}
              <span
                className="wf-component-grip"
                data-testid={`component-grip-${id}`}
                aria-hidden="true"
              />
            </Button>
          ))}
        </SpaceBetween>
        {gates.length > 0 && (
          <div role="group" aria-label="Stages for a person">
            <SpaceBetween size="xs">
              <Box variant="awsui-key-label">Stages for a person</Box>
              {gates.map(({ id, title, summary, color }) => (
                <Button
                  key={id}
                  fullWidth
                  disabled={disabled}
                  disabledReason={disabledReason}
                  onClick={() => onAdd(id)}
                  nativeButtonAttributes={{
                    draggable: !disabled,
                    onDragStart: (event) => drag(event, id),
                    className: `wf-component-row wf-agent-color-${color}`,
                    ...(hint === undefined
                      ? {}
                      : { 'aria-describedby': hintId }),
                    title: disabled ? disabledReason : DRAG_HINT,
                  }}
                >
                  <span
                    className="wf-component-face"
                    title={title}
                    aria-hidden="true"
                  >
                    <PersonGlyph />
                  </span>
                  <Box className="wf-component-copy">
                    <Box fontWeight="bold">{title}</Box>
                    <Box color="text-body-secondary" fontSize="body-s">
                      {summary}
                    </Box>
                  </Box>
                  <span
                    className="wf-component-grip"
                    data-testid={`component-grip-${id}`}
                    aria-hidden="true"
                  />
                </Button>
              ))}
            </SpaceBetween>
          </div>
        )}
      </div>
      {shown.length === 0 && gates.length === 0 && (
        <Box color="text-body-secondary">
          {offered.length === 0
            ? 'No agents match the filter.'
            : 'No components match the filter.'}
        </Box>
      )}
    </SpaceBetween>
  );
}
