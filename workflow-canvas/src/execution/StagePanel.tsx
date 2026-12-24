// SPDX-License-Identifier: Apache-2.0
import FormField from '@cloudscape-design/components/form-field';
import Select from '@cloudscape-design/components/select';
import Tabs from '@cloudscape-design/components/tabs';
import { useId, useMemo, useState } from 'react';
import { type WorkflowView } from '../api/types';
import { CodeLines } from '../code-pane/CodeLines';
import { textLines } from '../designer-view/text-lines';
import { HarnessOutput } from './HarnessOutput';
import { KeptOutput } from './KeptOutput';
import { StageInputBox } from './StageInputBox';
import type { StageInputPorts } from './use-stage-input';
import { GateForm, GateUnverified } from './GateForm';
import { GATE_NOT_ANSWERABLE } from './core/gate-form';
import { UNVERIFIED_KIND } from './core/gate-rules';
import type { GatePanelPorts } from './use-gate-answer';
import { StageDetail } from './StageDetail';
import { StagesList } from './StagesList';
import type { CheckRow } from './core/run-checks';
import type { FollowedStage } from './core/run-follow';
import { formatElapsed } from './core/run-progress';
import { stageElapsedMs, type StageSpans } from './core/stage-clock';
import {
  stageDeclared,
  stageLoopPasses,
  stagePanelView,
  type StagePanelView,
} from './core/stage-panel';
import type { StageRow } from './core/stage-rows';
import type { ReadStageOutput } from './core/stage-output';
import {
  doingNowText,
  stageIsGate,
  type ReasonSentence,
} from './core/stage-detail';
import { useKeptOutput } from './use-kept-output';
import { recipeTakesInput, stageTakesInput } from './core/stage-input';
import './stage-panel.css';

/** The tab a panel opens on, for the caller that holds which one is chosen. */
export const STAGE_PANEL_FIRST_TAB = 'agent';

const NOT_IN_FILE =
  'The saved file no longer has this stage, so its keys are not shown.';

// The run was started elsewhere: by another window, or before a reload. The
// server gave no copy of the file it used, so the keys below are the file as
// it stands, which need not be the one that run used.
const NOT_OF_THIS_RUN =
  'These are the keys of the file as it is saved now. This run was started elsewhere, and the page could not get the file it used.';

// The harness of this run could not be read, so the one shown is the setting
// of the session this page is in. Saying which it is keeps a run that was not
// started here from being read as a run of the harness in use now.
const HARNESS_NOT_OF_RUN =
  'The harness this run used could not be read, so the one above is the current setting.';

// An older server reports no paths for a stage, and none reports them for a
// stage that has not passed. This says so where a person would look for them.
const OUTPUT_NOT_REPORTED =
  'The run does not report which of these the stage left behind.';

// An empty list cannot tell a stage that reported nothing from a run kept
// before the server reported paths, so this claims neither.
const NO_PATHS_REPORTED = 'The run reported no paths for this stage.';

// The paths are the stage's own report from when it passed. Only declared
// outputs are checked on disk, and the server does not look again later.
const PATHS_LABEL = 'Reported when it passed';

// A stage whose events carry no time is timed by what the page watched. A
// stage it never saw start then has no time of its own.
const TIME_NOT_WATCHED = 'Not watched';

const TIME_FROM_WATCHING =
  'The server sent no start time for this stage, so the time above is counted from when this page began watching the run, not from when the stage began.';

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

/** One tile of the Agent tab: what it is about, and the one value for it. */
function Tile({
  label,
  value,
  wide = false,
}: {
  label: string;
  value: string;
  /** The tile takes the whole row, for a value as long as a line of output. */
  wide?: boolean;
}) {
  return (
    <div className="wf-stage-tile" data-wide={wide ? 'true' : undefined}>
      <span className="wf-stage-tile-label">{label}</span>
      <span className="wf-stage-tile-value" title={value}>
        {value}
      </span>
    </div>
  );
}

/**
 * The Agent tab: what the stage is doing now, how long it has been at work
 * and the harness that runs it, then the output that harness streams and,
 * once its session has ended, the output the stage kept.
 */
function AgentTab({
  stage,
  keys,
  harnessOfThisRun,
  timeFromJoin,
  runId,
  runFinished,
  elapsedMs,
  outputReason,
  readStageOutput,
  passChoice,
  input,
  gate,
  isGate,
}: {
  stage: FollowedStage;
  keys: StagePanelView;
  harnessOfThisRun: boolean;
  /** Whether the time is the page's own, counted from when it came to the run. */
  timeFromJoin: boolean;
  runId: string | undefined;
  runFinished: boolean;
  /** How long the stage has been at work, or `undefined` with no span. */
  elapsedMs: number | undefined;
  /** Why no output is reported at all, on a server that reports none. */
  outputReason: string | undefined;
  readStageOutput: ReadStageOutput | undefined;
  /** Whether a person may pick the pass whose output is read. */
  passChoice: boolean;
  /** The typed-message box under the output, when the run can have one. */
  input:
    { ports: StageInputPorts; turnedOn: boolean; nowMs: number } | undefined;
  /** The form of a gate that waits for a person, which shows in place of the output. */
  gate: { ports: GatePanelPorts; nowMs: number } | undefined;
  /** Whether the stage is a gate: it has no harness, no output to read and no message to type. */
  isGate: boolean;
}) {
  // The pass picked, by run and stage, so another stage opens on its newest.
  const [picked, setPicked] = useState<{ key: string; iteration: number }>();
  const pickKey = `${runId ?? ''}/${stage.name}`;
  const newest = stage.iteration ?? 1;
  const earlier = passChoice ? (stage.passes ?? []) : [];
  const chosen =
    picked?.key === pickKey && picked.iteration < newest
      ? picked.iteration
      : undefined;
  const asking = gate !== undefined && stage.waiting === true;
  const kept = useKeptOutput(
    isGate ? undefined : readStageOutput,
    runId,
    stage,
    chosen,
  );
  // With no way to answer, the page is not following the run, which is the truer thing to say.
  if (
    gate !== undefined &&
    stage.waiting === true &&
    stage.kind === UNVERIFIED_KIND
  ) {
    return (
      <div className="wf-stage-agent">
        <GateUnverified stage={stage} nowMs={gate.nowMs} />
      </div>
    );
  }
  if (isGate && !asking && stage.waiting === true && !runFinished) {
    return (
      <div className="wf-stage-agent">
        <p className="wf-stage-note" data-testid="run-gate-not-answerable">
          {GATE_NOT_ANSWERABLE}
        </p>
      </div>
    );
  }
  if (asking) {
    return (
      <div className="wf-stage-agent">
        <GateForm
          ports={gate.ports}
          runId={runId}
          stage={stage}
          nowMs={gate.nowMs}
        />
      </div>
    );
  }
  return (
    <div className="wf-stage-agent">
      <div className="wf-stage-tiles">
        <Tile
          label="Doing now"
          value={doingNowText(stage, runFinished, outputReason !== undefined)}
          wide
        />
        <Tile
          label="Time"
          value={
            elapsedMs === undefined
              ? TIME_NOT_WATCHED
              : formatElapsed(elapsedMs)
          }
        />
        {!isGate && <Tile label="Harness" value={keys.harness} />}
      </div>
      {!isGate && !harnessOfThisRun && (
        <p className="wf-stage-note">{HARNESS_NOT_OF_RUN}</p>
      )}
      {timeFromJoin && elapsedMs !== undefined && (
        <p className="wf-stage-note">{TIME_FROM_WATCHING}</p>
      )}
      {!isGate && (
        <HarnessOutput
          stage={stage}
          runId={runId}
          runFinished={runFinished}
          reason={outputReason}
        />
      )}
      {!isGate && readStageOutput !== undefined && earlier.length > 0 && (
        <FormField label="Pass">
          <Select
            selectedOption={{
              value: String(chosen ?? newest),
              label: `Pass ${chosen ?? newest}`,
            }}
            options={[...earlier.map((pass) => pass.iteration), newest].map(
              (iteration) => ({
                value: String(iteration),
                label: `Pass ${iteration}`,
              }),
            )}
            onChange={({ detail }) =>
              setPicked({
                key: pickKey,
                iteration: Number(detail.selectedOption.value),
              })
            }
          />
        </FormField>
      )}
      {kept !== undefined && <KeptOutput output={kept} stage={stage.name} />}
      {!isGate && input && (
        <StageInputBox
          ports={input.ports}
          runId={runId}
          stage={stage}
          turnedOn={input.turnedOn}
          harness={keys.harness}
          nowMs={input.nowMs}
        />
      )}
    </div>
  );
}

/** The paths a passed stage reported, in the order it reported them. */
function ReportedPaths({ paths }: { paths: readonly string[] }) {
  const label = useId();
  return (
    <div className="wf-stage-paths">
      <p className="wf-stage-paths-label" id={label}>
        {PATHS_LABEL}
      </p>
      <ul aria-labelledby={label}>
        {paths.map((path, at) => (
          <li key={at}>{path}</li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The Output tab: the outputs the stage declares, then the paths it reported
 * when it passed, or a note on why there are none to show.
 */
function OutputTab({
  stage,
  keys,
}: {
  stage: FollowedStage;
  keys: StagePanelView;
}) {
  const declared = keys.outputs;
  const reported = stage.status === 'passed' ? stage.outputs : undefined;
  return (
    <div className="wf-stage-output">
      {declared.length === 0 ? (
        <p className="wf-stage-note">This stage declares no output.</p>
      ) : (
        <Keys
          rows={declared.map((output) => ({
            key: output.name,
            value: output.path,
          }))}
        />
      )}
      {reported === undefined ? (
        declared.length > 0 && (
          <p className="wf-stage-note">{OUTPUT_NOT_REPORTED}</p>
        )
      ) : reported.length === 0 ? (
        <p className="wf-stage-note">{NO_PATHS_REPORTED}</p>
      ) : (
        <ReportedPaths paths={reported} />
      )}
    </div>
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
      <CodeLines
        lines={lines}
        label={`Lines of stage ${name}`}
        resetOn={name}
      />
    </div>
  );
}

/**
 * The Agent view of the picked stage, down the side of the Run floor: its
 * name and state, the checks it waits for and why it stopped the run, the
 * agent and harness that run it, then a tab each for what the agent is doing,
 * the outputs the stage declares with the paths it reported when it passed,
 * and its lines of the saved file. Everything in it is read-only.
 *
 * **Agent** is the tab a run is watched on: tiles for what the stage is doing
 * now, how long it has been at work and the harness, over the output that
 * harness streams. The run streams those lines once, to the page, so the lines
 * here and the ones on the stage card are the same lines and neither fetches
 * them. Once the stage's session has ended, the tab reads the output the stage
 * kept, which outlives the live lines. **Stages** is every stage of the recipe
 * as a row, so a person reaches any of them without hunting for its card in a
 * long drawing; a row picks that stage, as clicking its card does. The tabs are
 * Cloudscape `Tabs`, as the Design view's side panel uses, so the arrow keys
 * move between them and each panel is reachable with Tab.
 *
 * Which tab is chosen belongs to the caller, not here, so the tab a person
 * chose stays chosen as the run moves from stage to stage.
 */
export function StagePanel({
  stage,
  workflow,
  harness,
  harnessOfThisRun = true,
  runJoined = false,
  text,
  ofThisRun = true,
  reported = true,
  runId,
  runFinished,
  outputReason,
  readStageOutput,
  readStagePass = false,
  checks,
  reasonSentence,
  spans,
  nowMs,
  rows,
  onPick,
  focusRequest = 0,
  tab,
  onTab,
  stageInput,
  gate,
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
  /**
   * Whether the page came to this run after it started, by joining it or by
   * opening it in the Runs place. A time the page watched is then counted
   * from that moment, which the Agent tab says.
   */
  runJoined?: boolean;
  /** The text of the saved file, for the stage's own lines. */
  text: string;
  /**
   * Whether that file is the one this run was started from. With `false` it
   * is the file as it is saved now, which the panel says.
   */
  ofThisRun?: boolean;
  /** Whether an event of the run named this stage, for `StageDetail`. */
  reported?: boolean;
  /**
   * The run the stage belongs to, so the output box can tell one run's stage
   * from the next run's stage of the same name.
   */
  runId: string | undefined;
  /** Whether the run has ended. */
  runFinished: boolean;
  /** Why no output is reported at all, on a server that reports none. */
  outputReason?: string | undefined;
  /**
   * Reads the output a stage kept; `undefined` on a server that does not list
   * `getStageOutput`, where the Agent tab shows only the live lines.
   */
  readStageOutput?: ReadStageOutput | undefined;
  /**
   * Whether the server reads a chosen pass of a stage's output, as one that
   * lists `stageOutputIteration` does. Without it no pass can be picked.
   */
  readStagePass?: boolean;
  /** The checks this stage waits for, in the order of the file. */
  checks: readonly CheckRow[];
  reasonSentence: ReasonSentence;
  /** The span of each stage, from `useStageClock`. */
  spans: StageSpans;
  /** The time the elapsed figure is read against, in milliseconds. */
  nowMs: number;
  /** Every stage of the recipe as a row, for the Stages tab. */
  rows: readonly StageRow[];
  /** Takes the name of the stage whose row was pressed in that tab. */
  onPick: (name: string) => void;
  /** A changed non-zero value takes the keyboard to the stage's heading. */
  focusRequest?: number;
  /** The chosen tab, which the caller holds so it outlives this panel. */
  tab: string;
  /** Told the tab a person chose. */
  onTab: (tab: string) => void;
  /**
   * The calls of the typed-message box, from a server that lists
   * `sendStageInput`. The box shows while the run goes on, for a recipe with
   * a stage that turns typing on.
   */
  stageInput?: StageInputPorts | undefined;
  /** The calls of the form that answers a waiting gate, on a server that has them. */
  gate?: GatePanelPorts | undefined;
}) {
  const keys = stagePanelView(workflow, stage.name, harness);
  // A gate has no agent, harness, output or typed message: it is a gate when it waits, or the run or the file says so.
  const declared = ofThisRun ? stageDeclared(workflow, stage.name) : undefined;
  const gateStage = stageIsGate(stage, declared);
  const elapsedMs = stageElapsedMs(spans, stage.name, nowMs);
  return (
    <section className="wf-stage-panel" data-testid="run-stage-panel">
      <p className="wf-stage-kicker">Agent view</p>
      <StageDetail
        stage={stage}
        runFinished={runFinished}
        reported={reported}
        checks={checks}
        focusRequest={focusRequest}
        reasonSentence={reasonSentence}
        declared={declared}
        passes={ofThisRun ? stageLoopPasses(workflow, stage.name) : undefined}
      />
      {keys !== undefined && !gateStage && (
        <p className="wf-stage-agent-line">
          {keys.agent} &middot; {keys.harness}
        </p>
      )}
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
              // The output box keeps its scroll and its following while
              // another tab is open, so a run watched here and left for
              // YAML comes back on its latest line.
              contentRenderStrategy: 'eager',
              content: (
                <AgentTab
                  stage={stage}
                  keys={keys}
                  harnessOfThisRun={harnessOfThisRun}
                  timeFromJoin={
                    runJoined && spans[stage.name]?.watched === true
                  }
                  runId={runId}
                  runFinished={runFinished}
                  elapsedMs={elapsedMs}
                  outputReason={outputReason}
                  readStageOutput={readStageOutput}
                  passChoice={readStagePass}
                  input={
                    stageInput && !runFinished && recipeTakesInput(workflow)
                      ? {
                          ports: stageInput,
                          turnedOn: stageTakesInput(workflow, stage.name),
                          nowMs,
                        }
                      : undefined
                  }
                  gate={
                    gate && !runFinished ? { ports: gate, nowMs } : undefined
                  }
                  isGate={gateStage}
                />
              ),
            },
            {
              id: 'stages',
              label: 'Stages',
              content: (
                <StagesList
                  rows={rows}
                  picked={stage.name}
                  onPick={onPick}
                  label={`Stages of this run, ${stage.name} open`}
                />
              ),
            },
            {
              id: 'output',
              label: 'Output',
              content: <OutputTab stage={stage} keys={keys} />,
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
