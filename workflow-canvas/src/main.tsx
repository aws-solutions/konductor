// SPDX-License-Identifier: Apache-2.0
import '@cloudscape-design/global-styles/index-base.css';
import './theme/fonts';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { sessionRunMemory } from './execution/run-memory';
import { createHttpApi } from './api/http-api';
import { LaunchNotice } from './launch/LaunchNotice';
import { LaunchWait } from './launch/LaunchWait';
import { takeLaunchCode, watchLaunchCode } from './launch/launch-code';
import { sessionStorageMemory } from './launch/session-memory';
import { createSwapRisk, guardOffers } from './launch/swap-guard';
import { createNextPorts } from './next-ui/next-http';
import { tapSessions } from './next-ui/session-tap';
import { installTheme } from './theme/install';
import { useWorkflowSource } from './workflow/use-workflow-source';
import {
  forgetIfStill,
  type LoadedWorkflow,
  type NothingOpen,
} from './workflow/load-workflow';
import { createWorkflowSource } from './workflow/workflow-source';

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');

installTheme(document.body);

const sessions = sessionStorageMemory(window);

// The Design, Run and Library views make their own calls. Each loaded
// workflow gets its own, built from the token that workflow was loaded with,
// so no call of theirs can address another session.
const tap = tapSessions(createHttpApi());

const nextPortsFor = (workflow: LoadedWorkflow) => {
  const token = tap.tokenOf(workflow.document);
  // A 401 of this token drops the kept session only while it is still that
  // token's: a call of a workflow that has been replaced can answer after the
  // new one was kept. That is the loader's own rule for a 401, so these calls
  // follow it through the loader's `forgetIfStill` and the two cannot drift.
  return createNextPorts(token, {
    onSessionLost: () => {
      if (token === undefined) return;
      forgetIfStill(sessions, { token, harness: workflow.harness });
    },
  });
};

// The same for a session whose server has no recipe open: its calls are those
// of the start screen, and its token never leaves the loader but through them.
const nextPortsForNothingOpen = (nothingOpen: NothingOpen) =>
  nothingOpen.withToken((token) =>
    createNextPorts(token, {
      onSessionLost: () =>
        forgetIfStill(sessions, { token, harness: nothingOpen.harness }),
    }),
  );

// A launch code in the address is a freshly opened page, which starts on the
// start screen; a reload has no code and goes back to the recipe it showed.
const firstCode = takeLaunchCode(window);
const source = createWorkflowSource(tap.api, firstCode, sessions);
const swapRisk = createSwapRisk();
watchLaunchCode(
  window,
  guardOffers(
    swapRisk,
    (question) => window.confirm(question),
    (code) => void source.offer(code),
  ),
);

const runMemory = sessionRunMemory(window);

function Root() {
  const load = useWorkflowSource(source);
  return (
    <App
      load={load}
      startScreen={firstCode !== undefined}
      notice={
        <>
          <LaunchWait load={load} source={source} />
          <LaunchNotice source={source} />
        </>
      }
      runMemory={runMemory}
      swapRisk={swapRisk}
      nextPortsFor={nextPortsFor}
      nextPortsForNothingOpen={nextPortsForNothingOpen}
    />
  );
}

createRoot(root).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
