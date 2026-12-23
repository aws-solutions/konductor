// SPDX-License-Identifier: Apache-2.0
import { vi } from 'vitest';
import { ApiError } from '../api/api';
import type { WorkflowExtras } from '../api/workflow-extras';
import type { NextPorts } from '../next-ui/next-http';

/** The extras of the sample workflow: the keys of a stage and its goal. */
export const FAKE_EXTRAS: WorkflowExtras = {
  stageFields: {
    agent: [
      { key: 'name', type: 'name', required: true },
      { key: 'agent', type: 'name', required: true },
    ],
  },
  goalDefault: 'Add a greeting to the README',
};

/**
 * The calls the views make beyond the session's own, answered at once. The
 * reads of the run events and of the run itself never settle, so a follower
 * reads only what a test answers. Pass `over` to change one call.
 */
export function fakeNextPorts(over: Partial<NextPorts> = {}): NextPorts {
  return {
    loadExtras: vi.fn(() => Promise.resolve(FAKE_EXTRAS)),
    listAgents: vi.fn(() =>
      Promise.resolve([{ id: 'k-developer', summary: 'Code' }]),
    ),
    listLibrary: vi.fn(() => Promise.resolve([])),
    getLibrary: vi.fn(() => Promise.reject(new Error('No library entry.'))),
    copyLibrary: vi.fn(() => Promise.reject(new Error('No library copy.'))),
    createWorkflow: vi.fn(() =>
      Promise.reject(new Error('No workflow was created.')),
    ),
    listWorkflows: vi.fn(() => Promise.resolve([])),
    openWorkflow: vi.fn(() =>
      Promise.reject(new Error('No workflow was opened.')),
    ),
    listRuns: vi.fn(() => Promise.resolve([])),
    startRun: vi.fn(() => Promise.resolve('20261024-0412-a7b3c')),
    readTrust: vi.fn(() => Promise.resolve(undefined)),
    readChecks: vi.fn(() => Promise.resolve({})),
    readRunState: vi.fn(() => new Promise<never>(() => undefined)),
    readRunHarness: vi.fn(() => Promise.resolve('kiro-cli')),
    readRunParams: vi.fn(() => Promise.resolve(undefined)),
    readRunWorkflow: vi.fn(() =>
      Promise.reject(new Error('This run did not keep a copy.')),
    ),
    stopRun: vi.fn(() => Promise.resolve('requested' as const)),
    readStageOutput: vi.fn(() =>
      Promise.reject(
        new ApiError('This stage kept no output.', 404, 'no_output'),
      ),
    ),
    resumeRun: vi.fn(() =>
      Promise.resolve({
        runId: '20261024-0501-k3m9q',
        resumedFrom: '20261024-0412-a7b3c',
      }),
    ),
    sendStageInput: vi.fn(() => Promise.resolve(0)),
    answerStage: vi.fn(() => Promise.resolve()),
    readEvents: vi.fn(
      () => new Promise<never>(() => undefined),
    ) as unknown as NextPorts['readEvents'],
    validate: vi.fn(() =>
      Promise.resolve({
        errors: 0,
        warnings: 0,
        infos: 0,
        view: null,
        diagnostics: [],
      }),
    ),
    ...over,
  };
}
