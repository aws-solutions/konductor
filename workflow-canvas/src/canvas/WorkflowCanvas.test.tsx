// SPDX-License-Identifier: Apache-2.0
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { buildGraph } from '../graph';
import { HELLO_VIEW } from '../test-support/fixtures';
import { WorkflowCanvas, type CanvasSelection } from './WorkflowCanvas';

const GRAPH = buildGraph(HELLO_VIEW, 'kiro-cli');

// Draws the canvas under a parent that hears the keys which reach it.
function drawn(selection?: CanvasSelection) {
  const heard = vi.fn();
  render(
    <div onKeyDown={(event) => heard(event.key)}>
      <WorkflowCanvas graph={GRAPH} selection={selection} />
    </div>,
  );
  return { heard, node: screen.getByTestId('node-stage-draft').parentElement! };
}

describe('WorkflowCanvas, on the Escape key', () => {
  it('lets the key go on in a canvas that cannot select', () => {
    const { heard, node } = drawn();

    fireEvent.keyDown(node, { key: 'Escape' });

    expect(heard).toHaveBeenCalledWith('Escape');
  });

  it('lets the key go on to the page in a canvas that can select', () => {
    const { heard, node } = drawn({ selectedId: undefined, onSelect: vi.fn() });

    fireEvent.keyDown(node, { key: 'Escape' });

    expect(heard).toHaveBeenCalledWith('Escape');
  });

  it('lets an open dialog hear the key while a node has focus', () => {
    const closed = vi.fn();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closed();
    };
    document.addEventListener('keydown', onKey);
    const { node } = drawn({ selectedId: 'stage-draft', onSelect: vi.fn() });

    fireEvent.keyDown(node, { key: 'Escape' });
    document.removeEventListener('keydown', onKey);

    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('keeps React Flow from handling the key on a node', () => {
    const { node } = drawn({ selectedId: undefined, onSelect: vi.fn() });

    expect(node.classList.contains('nokey')).toBe(true);
  });
});

describe('WorkflowCanvas, on Enter and Space', () => {
  it('chooses the stage and lets the key go on', () => {
    const onSelect = vi.fn();
    const { heard, node } = drawn({ selectedId: undefined, onSelect });

    fireEvent.keyDown(node, { key: 'Enter' });

    expect(onSelect).toHaveBeenCalledWith(node.dataset.id);
    expect(heard).toHaveBeenCalledWith('Enter');
  });
});

// A workflow whose second stage reads an output of the first, so the graph
// carries a data edge as well as its run-order edges.
const LINKED = {
  name: 'linked',
  intent: { outcome: 'Ship it' },
  stages: [
    {
      name: 'plan',
      agent: 'k-architect',
      outputs: { design: 'DESIGN.md' },
    },
    { name: 'build', agent: 'k-developer', prompt: 'Read {plan.design}.' },
  ],
};

const nodeDescription = () =>
  [...document.querySelectorAll('[id^="react-flow__node-desc"]')]
    .map((element) => element.textContent)
    .join(' ');

describe('WorkflowCanvas on a drawing that cannot be edited', () => {
  it('shows no data port on a read-only card, and offers no connection', () => {
    render(
      <WorkflowCanvas
        graph={buildGraph({ ...LINKED, readOnly: true }, 'kiro-cli')}
        selection={{
          selectedId: undefined,
          opens: 'detail',
          onSelect: vi.fn(),
        }}
      />,
    );
    const ports = document.querySelectorAll('.wf-data-port');

    // The ports stay in place, because an output link is anchored to them,
    // and every one of them is quiet.
    expect(ports.length).toBe(4);
    expect(document.querySelectorAll('.wf-data-port-quiet').length).toBe(4);
    expect(document.querySelectorAll('.wf-data-port.connectable').length).toBe(
      0,
    );
  });

  it('shows the data ports on a drawing that can be edited', () => {
    render(
      <WorkflowCanvas
        graph={buildGraph(LINKED, 'kiro-cli')}
        selection={{ selectedId: undefined, onSelect: vi.fn() }}
        linking={{ onDelete: vi.fn() }}
      />,
    );

    expect(document.querySelectorAll('.wf-data-port').length).toBe(4);
    expect(document.querySelectorAll('.wf-data-port-quiet').length).toBe(0);
  });

  it('says choosing a stage shows its details, not that it edits one', () => {
    render(
      <WorkflowCanvas
        graph={buildGraph({ ...LINKED, readOnly: true }, 'kiro-cli')}
        selection={{
          selectedId: undefined,
          opens: 'detail',
          onSelect: vi.fn(),
        }}
      />,
    );

    expect(nodeDescription()).toContain('show its details');
    expect(nodeDescription()).not.toContain('Properties');
  });

  it('says choosing a stage edits it when the canvas can edit', () => {
    render(
      <WorkflowCanvas
        graph={buildGraph(LINKED, 'kiro-cli')}
        selection={{ selectedId: undefined, onSelect: vi.fn() }}
      />,
    );

    expect(nodeDescription()).toContain('edit it in Properties');
  });
});

describe('WorkflowCanvas stage diagnostics', () => {
  it('shows the diagnostic text and includes it in the node name', () => {
    const problem = 'The reference {plan.missing} names no output.';
    const graph = buildGraph(
      {
        name: 'broken',
        intent: { outcome: 'Fix it.' },
        stages: [{ name: 'plan', agent: 'k-architect', problems: [problem] }],
      },
      'kiro-cli',
    );
    const onProblems = vi.fn();
    render(
      <WorkflowCanvas
        graph={graph}
        selection={{
          onSelect: vi.fn(),
          onProblems,
          selectedId: undefined,
        }}
      />,
    );
    expect(screen.getByText(problem)).toBeDefined();
    expect(
      screen.getByRole('group', {
        name: new RegExp(problem.replace(/[{}]/g, '\\$&')),
      }),
    ).toBeDefined();
    const action = screen.getByRole('button', {
      name: 'Show 1 finding for stage plan',
    });
    fireEvent.click(action);
    fireEvent.keyDown(action, { key: 'Enter' });
    expect(onProblems).toHaveBeenCalledTimes(2);
    expect(onProblems).toHaveBeenLastCalledWith('stage-plan');
  });
});

describe('WorkflowCanvas corner controls', () => {
  // Two fit controls would behave differently: React Flow's own button takes
  // this component's `fitViewOptions`, so it fits without the map's gutter and
  // can put the last card's right port back under the map.
  it('leaves Fit to the floor bar and keeps only the zoom buttons', () => {
    const { container } = render(<WorkflowCanvas graph={GRAPH} />);
    const controls = container.querySelector('.react-flow__controls')!;

    expect(controls.querySelector('.react-flow__controls-fitview')).toBeNull();
    expect(
      [...controls.querySelectorAll('button')].map((button) =>
        button.getAttribute('aria-label'),
      ),
    ).toEqual(['Zoom In', 'Zoom Out']);
  });
});
