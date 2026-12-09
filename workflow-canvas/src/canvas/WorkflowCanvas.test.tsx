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

    expect(onSelect).toHaveBeenCalledWith(node.dataset.id, 'key');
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
        name: new RegExp(problem.replace(/[\\{}]/g, '\\$&')),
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

describe('WorkflowCanvas, on Delete and Backspace over a stage card', () => {
  // Draws a canvas that can select and delete, and gives back the card of
  // the first stage with the calls it makes.
  function deletable(nodeId = 'stage-draft') {
    const onDelete = vi.fn();
    const onSelect = vi.fn();
    render(
      <WorkflowCanvas
        graph={GRAPH}
        selection={{ selectedId: nodeId, onSelect }}
        deletion={{ onDelete }}
      />,
    );
    return {
      onDelete,
      onSelect,
      card: screen.getByTestId('node-stage-draft').parentElement!,
      pane: document.querySelector<HTMLElement>('.react-flow__pane')!,
    };
  }

  it('asks for the stage of the card to be deleted', () => {
    const { onDelete, card } = deletable();

    fireEvent.keyDown(card, { key: 'Delete' });

    expect(onDelete).toHaveBeenCalledWith(card.dataset.id);
  });

  it('takes Backspace for the same ask', () => {
    const { onDelete, card } = deletable();

    fireEvent.keyDown(card, { key: 'Backspace' });

    expect(onDelete).toHaveBeenCalledWith(card.dataset.id);
  });

  it('asks for nothing when the key lands away from a card', () => {
    const { onDelete, pane } = deletable();

    fireEvent.keyDown(pane, { key: 'Delete' });

    expect(onDelete).not.toHaveBeenCalled();
  });

  it('leaves the key alone on a drawing that deletes nothing', () => {
    const heard = vi.fn();
    render(
      <div onKeyDown={(event) => heard(event.key)}>
        <WorkflowCanvas
          graph={GRAPH}
          selection={{ selectedId: 'stage-draft', onSelect: vi.fn() }}
        />
      </div>,
    );
    const card = screen.getByTestId('node-stage-draft').parentElement!;

    fireEvent.keyDown(card, { key: 'Delete' });

    expect(heard).toHaveBeenCalledWith('Delete');
  });
});

describe('WorkflowCanvas, on a click on a stage card', () => {
  it('asks for the keys of the card that is picked already', () => {
    const onSelect = vi.fn();
    render(
      <WorkflowCanvas
        graph={GRAPH}
        selection={{ selectedId: 'stage-draft', onSelect }}
      />,
    );
    const card = screen.getByTestId('node-stage-draft').parentElement!;

    fireEvent.click(card);

    expect(onSelect).toHaveBeenCalledWith('stage-draft', 'pointer');
  });

  it('asks for the findings, not the keys, on a stage problem', () => {
    const onSelect = vi.fn();
    const onProblems = vi.fn();
    render(
      <WorkflowCanvas
        graph={buildGraph(
          {
            ...HELLO_VIEW,
            stages: HELLO_VIEW.stages.map((stage, index) =>
              index === 0 ? { ...stage, problems: ['Needs a fix.'] } : stage,
            ),
          },
          'kiro-cli',
        )}
        selection={{ selectedId: 'stage-draft', onSelect, onProblems }}
      />,
    );

    fireEvent.click(screen.getByText('Needs a fix.'));

    expect(onProblems).toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();
  });
});

// The actions of a run-order arrow are not tested here: React Flow draws no
// edge until it has measured both of its nodes, and jsdom measures nothing,
// so no arrow reaches this DOM. They are covered in e2e/editing/shell-arrows.

describe('WorkflowCanvas, what a screen reader hears on an arrow', () => {
  it('says what Delete does to an arrow, not to a stage', () => {
    render(
      <WorkflowCanvas
        graph={GRAPH}
        selection={{ selectedId: undefined, onSelect: vi.fn() }}
      />,
    );
    const node = document.querySelector('[id^="react-flow__node-desc"]');
    const edge = document.querySelector('[id^="react-flow__edge-desc"]');

    expect(node?.textContent).toContain('Press Delete to delete the stage');
    expect(edge?.textContent).toContain(
      'moves the stage a picked run-order arrow points at to the end',
    );
    expect(edge?.textContent).not.toContain('delete the stage');
  });
});
