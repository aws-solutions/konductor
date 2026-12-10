// SPDX-License-Identifier: Apache-2.0
/**
 * Checks which file `getRunWorkflow` compares a run's copy with: the one in the
 * place the run started from, whatever other places hold a file of that name.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { countingSuffix, FakeClock } from '../test-support/fake-clock.ts';
import type { ShippedWorkflow } from './library.ts';
import { RunSimulator } from './runs.ts';
import { WorkflowStore } from './store.ts';
import { WorkflowApi } from './workflow-api.ts';

const COPY = 'name: mine\n';
const EDITED = 'name: mine\n# edited\n';

let runs: RunSimulator;

beforeEach(() => {
  runs = new RunSimulator({
    clock: new FakeClock(),
    suffix: countingSuffix(),
  });
});

function api(options: {
  project?: Record<string, string>;
  user?: Record<string, string>;
  shipped?: Record<string, string>;
}): WorkflowApi {
  const library: ShippedWorkflow[] = Object.entries(options.shipped ?? {}).map(
    ([stem, text]) => ({
      name: `library/${stem}`,
      title: stem,
      summary: 'A built-in workflow.',
      status: 'ready',
      text,
    }),
  );
  return new WorkflowApi({
    root: 'hello',
    store: new WorkflowStore({ hello: COPY, ...options.project }),
    userStore: new WorkflowStore(options.user ?? {}),
    runs,
    library,
  });
}

function startRun(scope: string | undefined, workflow = 'mine'): string {
  return runs.start(workflow, ['a'], 'goal', {}, COPY, scope);
}

describe('getRunWorkflow `changed`', () => {
  it('compares a run of a user workflow with the user file, with no project file of that name', () => {
    const runId = startRun('user');
    expect(api({ user: { mine: COPY } }).getRunWorkflow(runId).changed).toBe(
      false,
    );
    // A project file of the same name does not stand in for it.
    expect(
      api({ user: { mine: COPY }, project: { mine: EDITED } }).getRunWorkflow(
        runId,
      ).changed,
    ).toBe(false);
    expect(api({ user: { mine: EDITED } }).getRunWorkflow(runId).changed).toBe(
      true,
    );
    expect(api({ project: { mine: COPY } }).getRunWorkflow(runId).changed).toBe(
      true,
    );
  });

  it('compares a run of a project workflow with the project file and not the user file', () => {
    const runId = startRun('project');
    expect(
      api({ project: { mine: EDITED }, user: { mine: COPY } }).getRunWorkflow(
        runId,
      ).changed,
    ).toBe(true);
    expect(api({ project: { mine: COPY } }).getRunWorkflow(runId).changed).toBe(
      false,
    );
  });

  it('compares a run of a shipped workflow with the built-in text', () => {
    const runId = startRun('shipped');
    expect(api({ shipped: { mine: COPY } }).getRunWorkflow(runId).changed).toBe(
      false,
    );
    expect(
      api({
        shipped: { mine: EDITED },
        project: { mine: COPY },
      }).getRunWorkflow(runId).changed,
    ).toBe(true);
  });

  it('reads a run from a place the server does not know as changed', () => {
    const runId = startRun('future');
    expect(api({ project: { mine: COPY } }).getRunWorkflow(runId).changed).toBe(
      true,
    );
  });

  it('keeps the text of the run whatever the file now holds', () => {
    const runId = startRun('user');
    expect(api({ user: { mine: EDITED } }).getRunWorkflow(runId).text).toBe(
      COPY,
    );
  });
});
