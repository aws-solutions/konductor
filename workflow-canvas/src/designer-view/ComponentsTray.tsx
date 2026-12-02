// SPDX-License-Identifier: Apache-2.0
import Box from '@cloudscape-design/components/box';
import Button from '@cloudscape-design/components/button';
import FormField from '@cloudscape-design/components/form-field';
import Input from '@cloudscape-design/components/input';
import SpaceBetween from '@cloudscape-design/components/space-between';
import { useId, useMemo, useState, type DragEvent } from 'react';
import { AGENT_DRAG_TYPE } from '../canvas/agent-drag';
import { agentColor } from '../canvas/agent-badge';
import { AgentGlyph, agentKindLabel } from '../canvas/agent-icon';
import { DRAG_HINT } from '../canvas/port-hints';
import type { AgentOption } from './field-rules';
import './components-tray.css';

/**
 * The agents a stage can be given: filter them, then drag one onto the
 * drawing or press Enter on it to add it at the end. Each card carries a grip
 * and the hint, so the drag is something a person can see rather than guess.
 *
 * A tray that cannot add a stage stays where it is, greyed, with `note`
 * saying why. A read-only recipe is the case that matters: the cards are the
 * only sign that a recipe is something to build from, so taking them off the
 * page would leave nothing to say so.
 */
export function ComponentsTray({
  agents,
  disabled,
  disabledReason,
  note,
  onAdd,
}: {
  agents: readonly AgentOption[];
  disabled: boolean;
  disabledReason: string;
  /** What the greyed tray says. It defaults to `disabledReason`. */
  note?: string;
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
  const drag = (event: DragEvent<HTMLButtonElement>, id: string) => {
    if (disabled) {
      event.preventDefault();
      return;
    }
    event.dataTransfer.effectAllowed = 'copy';
    event.dataTransfer.setData(AGENT_DRAG_TYPE, id);
  };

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
        <p className="wf-tray-hint" id={hintId} data-testid="tray-hint">
          {disabled ? (note ?? disabledReason) : DRAG_HINT}
        </p>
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
                'aria-describedby': hintId,
                title: disabled ? (note ?? disabledReason) : DRAG_HINT,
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
      </div>
      {shown.length === 0 && (
        <Box color="text-body-secondary">No agents match the filter.</Box>
      )}
    </SpaceBetween>
  );
}
