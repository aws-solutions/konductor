// SPDX-License-Identifier: Apache-2.0
import Tabs from '@cloudscape-design/components/tabs';
import { useMemo } from 'react';
import type { WorkflowView } from '../api/types';
import { CodeLines } from '../code-pane/CodeLines';
import { textLines } from '../designer-view/text-lines';
import { ConsolePane } from './ConsolePane';
import { StageDetail } from './StageDetail';
import type { CheckRow } from './core/run-checks';
import type { FollowedStage } from './core/run-follow';
import { stagePanelView, type StagePanelView } from './core/stage-panel';
import type { ReasonSentence } from './core/stage-detail';
import './stage-panel.css';

/** The tab a panel opens on, for the caller that holds which one is chosen. */
export const STAGE_PANEL_FIRST_TAB = 'agent';

const NOT_IN_FILE =
  'The saved file no longer has this stage, so its keys are not shown.';

// The run was started elsewhere: by another window, or before a reload. This
// version of the API does not give a run its own workflow, so the keys below
// are the file as it stands, which need not be the one that run used.
const NOT_OF_THIS_RUN =
  'These are the keys of the file as it is saved now. This run was started elsewhere, so the API cannot say which file it used.';

// The harness of this run could not be read, so the one shown is the setting
// of the session this page is in. Saying which it is keeps a run that was not
// started here from being read as a run of the harness in use now.
const HARNESS_NOT_OF_RUN =
  'The harness this run used could not be read, so the one above is the current setting.';

// The contract gives a run's stages a state and nothing about their files, so
// what a run left behind is not on the page. This says so where a person
// would look for it.
const OUTPUT_NOT_REPORTED =
  'The run does not report which of these the stage left behind.';

function Keys({
  rows,
}: {
  rows: readonly { readonly key: string; readonly value: string }[];
}) {
  return (
    <dl className="wf-stage-keys">
      {rows.map((row) => (
        <div className="wf-stage-key" key={row.key}>
          <dt>{row.key}</dt>
          <dd>{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function AgentTab({
  stage,
  harnessOfThisRun,
}: {
  stage: StagePanelView;
  harnessOfThisRun: boolean;
}) {
  return (
    <>
      <Keys
        rows={[
          { key: 'agent', value: stage.agent },
          { key: 'harness', value: stage.harness },
        ]}
      />
      {!harnessOfThisRun && (
        <p className="wf-stage-note">{HARNESS_NOT_OF_RUN}</p>
      )}
    </>
  );
}

function OutputTab({ stage }: { stage: StagePanelView }) {
  if (stage.outputs.length === 0) {
    return <p className="wf-stage-note">This stage declares no output.</p>;
  }
  return (
    <>
      <Keys
        rows={stage.outputs.map((output) => ({
          key: output.name,
          value: output.path,
        }))}
      />
      <p className="wf-stage-note">{OUTPUT_NOT_REPORTED}</p>
    </>
  );
}

function YamlTab({
  name,
  stage,
  text,
}: {
  name: string;
  stage: StagePanelView;
  text: string;
}) {
  const range = stage.range;
  const lines = useMemo(
    () =>
      range === undefined
        ? []
        : textLines(text).slice(range.line - 1, range.end_line),
    [range, text],
  );
  if (lines.length === 0) {
    return (
      <p className="wf-stage-note">
        The file does not say where this stage is.
      </p>
    );
  }
  return (
    <div className="wf-code-pane">
      <p className="wf-code-note">Read-only.</p>
      <CodeLines lines={lines} label={`Lines of stage ${name}`} />
    </div>
  );
}

/**
 * The panel of the picked stage, beside the drawing in Run mode: its name,
 * where it is, the checks it waits for and why it stopped the run, then a tab
 * each for its agent, its console, the outputs it declares and its lines of
 * the saved file. Everything in it is read-only. The tabs are Cloudscape
 * `Tabs`, as the Design view's side panel uses, so the arrow keys move
 * between them and each panel is reachable with Tab.
 *
 * Which tab is chosen belongs to the caller, not here: the panel is mounted
 * again for each stage, so a tab held here would drop back to Agent every
 * time the run moved on.
 */
export function StagePanel({
  stage,
  workflow,
  harness,
  harnessOfThisRun = true,
  text,
  ofThisRun = true,
  reported = true,
  runFinished,
  checks,
  reasonSentence,
  tab,
  onTab,
}: {
  /** The stage as `applyRunEvents` keeps it. */
  stage: FollowedStage;
  /** The workflow this run is drawn against, which `ofThisRun` tells of. */
  workflow: WorkflowView;
  /** The harness that runs the stages. */
  harness: string;
  /**
   * Whether `harness` is the one this run used. With `false` the Agent tab
   * says it is the current setting of the session instead.
   */
  harnessOfThisRun?: boolean;
  /** The text of the saved file, for the stage's own lines. */
  text: string;
  /**
   * Whether that file is the one this run was started from. With `false` it
   * is the file as it is saved now, which the panel says.
   */
  ofThisRun?: boolean;
  /** Whether an event of the run named this stage, for `StageDetail`. */
  reported?: boolean;
  /** Whether the run has ended. */
  runFinished: boolean;
  /** The checks this stage waits for, in the order of the file. */
  checks: readonly CheckRow[];
  reasonSentence: ReasonSentence;
  /** The chosen tab, which the caller holds so it outlives this panel. */
  tab: string;
  /** Told the tab a person chose. */
  onTab: (tab: string) => void;
}) {
  const keys = stagePanelView(workflow, stage.name, harness);
  return (
    <section className="wf-stage-panel" data-testid="run-stage-panel">
      <StageDetail
        stage={stage}
        runFinished={runFinished}
        reported={reported}
        checks={checks}
        reasonSentence={reasonSentence}
      />
      {!ofThisRun && <p className="wf-stage-note">{NOT_OF_THIS_RUN}</p>}
      {keys === undefined ? (
        <p className="wf-stage-note">{NOT_IN_FILE}</p>
      ) : (
        <Tabs
          ariaLabel={`Stage ${stage.name}`}
          // A narrow panel makes Cloudscape add arrows to scroll the tab
          // strip. They are icon buttons, so they need these names.
          i18nStrings={{
            scrollLeftAriaLabel: 'Scroll tabs left',
            scrollRightAriaLabel: 'Scroll tabs right',
          }}
          activeTabId={tab}
          onChange={({ detail }) => onTab(detail.activeTabId)}
          tabs={[
            {
              id: 'agent',
              label: 'Agent',
              content: (
                <AgentTab stage={keys} harnessOfThisRun={harnessOfThisRun} />
              ),
            },
            {
              id: 'console',
              label: 'Console',
              contentRenderStrategy: 'eager',
              content: <ConsolePane stage={stage} runFinished={runFinished} />,
            },
            {
              id: 'output',
              label: 'Output',
              content: <OutputTab stage={keys} />,
            },
            {
              id: 'yaml',
              label: 'YAML',
              content: <YamlTab name={stage.name} stage={keys} text={text} />,
            },
          ]}
        />
      )}
    </section>
  );
}
