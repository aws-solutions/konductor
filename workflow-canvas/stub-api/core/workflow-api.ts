// SPDX-License-Identifier: Apache-2.0
import {
  DEFAULT_MAX_ITERATIONS,
  HARNESS,
  HASH_PATTERN,
  isName,
  MAX_TEXT_BYTES,
  quoteValue,
  RUN_ID_PATTERN,
} from './contract.ts';
import { AGENTS, type Agent } from './agents.ts';
import type { Clock } from './clock.ts';
import { ApiError, badName, badRequest } from './errors.ts';
import { stageFieldsOf } from './fields.ts';
import { sha256Hex } from './hash.ts';
import {
  findLibrary,
  listLibrary,
  SHIPPED_LIBRARY,
  type LibraryEntry,
  type ShippedWorkflow,
} from './library.ts';
import type {
  CheckResult,
  LocalWorkflow,
  Run,
  RunEvent,
  RunSummary,
  RunWorkflow,
  SaveResult,
  StageOutput,
  WorkflowDocument,
  WorkflowView,
} from './model.ts';
import { BUILD_SLICE, type Slice } from './keys.ts';
import type { LoopPlan } from './loop-run.ts';
import type { GatePlan, RunChecks, RunPlan, RunSimulator } from './runs.ts';
import type { Behavior } from './sample.ts';
import { readStageOutput } from './stage-output.ts';
import { WorkflowStore } from './store.ts';
import { checkWorkflowText } from './validator.ts';

/** An answer of `GET /api/runs/{id}/events`, and when the next event is due. */
export interface RunEventsPage {
  events: RunEvent[];
  next: number;
  finished: boolean;
  nextAt?: number;
}

export interface WorkflowApiOptions {
  /**
   * The one workflow that can be loaded, saved, checked and run. Left out, no
   * workflow is open, as for `flow view` with no name.
   */
  root?: string;
  /** The project folder, where the root starts and a new file goes. */
  store: WorkflowStore;
  /**
   * The user folder, which a root can be opened from and a run of a user
   * workflow is compared with. The default is an empty one.
   */
  userStore?: WorkflowStore;
  /** The project folder as the session shows it. */
  projectRoot?: string;
  runs: RunSimulator;
  /**
   * The time the pause after an unanswered trust question is counted in. Left
   * out, time never passes, which only a test of that pause would notice.
   */
  clock?: Clock;
  /** How a run of the root is answered. The default is a run that passes. */
  behavior?: Behavior;
  library?: readonly ShippedWorkflow[];
  /** The agents the server has, which `listAgents` reports. */
  agents?: readonly Agent[];
  /** The newest slice the build reads. The default is that of a release. */
  build?: Slice;
}

/**
 * The operations of the contract, free of HTTP. Each makes its checks in the
 * contract's order and throws an `ApiError` for the first one that fails.
 */
export class WorkflowApi {
  root: string | undefined;
  readonly projectRoot: string | undefined;
  private readonly store: WorkflowStore;
  private readonly userStore: WorkflowStore;
  /** The folder the root is in, which a load, a save and a run read. */
  private rootStore: WorkflowStore;
  private readonly runs: RunSimulator;
  private readonly behavior: Behavior;
  private readonly library: readonly ShippedWorkflow[];
  private readonly agents: readonly Agent[];
  private readonly build: Slice;
  /**
   * The hash each trusted file had, by name; the root at the start stands for
   * a terminal trust.
   */
  private readonly trusted = new Map<string, string>();
  private readonly clock: Clock;
  /**
   * What the terminal of `flow view` remembers of the questions it put, as
   * `trust_ask.rs` does: the refusals and unanswered questions together, no
   * question about other bytes before `quietUntil`, and the bytes of the
   * latest question that timed out, which are asked again at once.
   */
  private refusals = 0;
  private quietUntil: number | undefined;
  private unanswered: { reference: string; hash: string } | undefined;
  private otherRunStarted = false;
  private otherRunId: string | undefined;
  /** The param values each run started with, by run id, as the real server keeps them apart from the run state. */
  private readonly runParams = new Map<string, Record<string, string>>();

  constructor(options: WorkflowApiOptions) {
    this.root = options.root;
    this.projectRoot = options.projectRoot;
    this.store = options.store;
    this.userStore = options.userStore ?? new WorkflowStore();
    this.rootStore = this.store;
    this.runs = options.runs;
    this.clock = options.clock ?? { now: () => 0 };
    this.behavior = options.behavior ?? {};
    this.library = options.library ?? SHIPPED_LIBRARY;
    this.agents = options.agents ?? AGENTS;
    this.build = options.build ?? BUILD_SLICE;
    const startHash =
      this.root === undefined
        ? undefined
        : this.rootStore.read(this.root)?.hash;
    if (this.root !== undefined && !this.behavior.untrusted && startHash)
      this.trusted.set(this.root, startHash);
  }

  loadWorkflow(name: string | undefined): WorkflowDocument {
    const given = this.checkedName(name);
    const root = this.open();
    const target = given ?? root;
    if (target !== root) {
      throw new ApiError('not_found', 'There is no workflow with this name.');
    }
    const file = this.rootStore.read(target);
    if (!file) return emptyDocument(target, this.build);
    const check = this.check(file.text, target);
    return {
      name: target,
      text: file.text,
      hash: file.hash,
      read_only: false,
      // As a start decides it: a file is trusted only for the bytes it had when it was trusted.
      trusted: this.trusted.get(target) === file.hash,
      can_ask_trust: this.canAsk(target, file.hash),
      view: check.view,
      diagnostics: check.diagnostics,
      stage_fields: stageFieldsOf(this.build),
    };
  }

  saveWorkflow(request: {
    name: string | undefined;
    text: string;
    base_hash: string | null;
  }): SaveResult {
    const target = this.writableName(request.name);
    if (request.base_hash !== null && !HASH_PATTERN.test(request.base_hash)) {
      throw new ApiError(
        'bad_hash',
        'base_hash must be 64 hex digits or null.',
      );
    }
    const check = checkText(request.text, target, this.build);
    if (!check.view) throw invalidWorkflow(check);
    const hash = this.rootStore.save(target, request.text, request.base_hash);
    return { hash, view: check.view, diagnostics: check.diagnostics };
  }

  checkWorkflow(request: {
    name: string | undefined;
    text: string;
  }): CheckResult {
    return checkText(request.text, this.writableName(request.name), this.build);
  }

  /**
   * Starts a run of the saved root workflow, or of a `library/<name>` as it
   * ships, and returns its id. The refusals come in the order of the
   * contract: the file, the workflow, the params, trust, a run that is
   * active, the harness. The root is trusted only while its file still has
   * the bytes it had when the stub started.
   */
  startRun(
    name: string | undefined,
    params: Record<string, string>,
  ): { run_id: string } {
    if (name?.startsWith('library/')) return this.startLibraryRun(name, params);
    const target = this.writableName(name);
    const file = this.rootStore.read(target);
    if (!file) {
      throw new ApiError('not_found', 'The workflow has not been saved yet.');
    }
    const check = this.check(file.text, target);
    if (!check.view) throw invalidWorkflow(check);
    const view = check.view;
    const values = resolveParams(params, view);
    const stageNames = view.stages.map((stage) => stage.name);
    if (this.trusted.get(target) !== file.hash) {
      throw this.trustRefusal(target, file.hash);
    }
    this.refuseBusyOrNoHarness();
    const runId = this.runs.start(
      target,
      stageNames,
      params.goal ?? '',
      this.planOfRun(view),
      file.text,
      this.rootStore === this.store ? 'project' : 'user',
    );
    this.runParams.set(runId, values);
    return { run_id: runId };
  }

  /**
   * Runs a ready Library entry from the text it ships with. Nothing is
   * written and the root stays, but a workflow must be open. The stub's
   * repository has no tool configuration, so only a `run` check makes it
   * need trust.
   */
  private startLibraryRun(
    name: string,
    params: Record<string, string>,
  ): { run_id: string } {
    // The format of the name, then whether a workflow is open, then the entry.
    if (!/^library\/[a-z0-9][a-z0-9-]{0,63}$/.test(name)) throw badName();
    this.open();
    const { text } = this.readyLibrary(name);
    const target = name.slice('library/'.length);
    const view = this.check(text, target).view;
    if (!view) {
      throw new ApiError(
        'io_error',
        'The server could not read or write its files.',
      );
    }
    const values = resolveParams(params, view);
    if ((view.intent.accept ?? []).some((check) => check.run !== undefined)) {
      throw this.trustRefusal(name, sha256Hex(text));
    }
    this.refuseBusyOrNoHarness();
    const runId = this.runs.start(
      target,
      view.stages.map((stage) => stage.name),
      params.goal ?? '',
      { checks: checksOf(view), outputs: outputsOf(view) },
      text,
      'shipped',
    );
    this.runParams.set(runId, values);
    return { run_id: runId };
  }

  /**
   * Whether `flow view` could ask a person about these bytes now. A question
   * that is open, or a no that was given, means it cannot. With a person who
   * never answers, it follows the same rules as a start does, so the hint and
   * the start agree.
   */
  private canAsk(reference: string, hash: string): boolean {
    const question = this.behavior.trustQuestion;
    if (question === undefined) return true;
    if (question === 'pending' || question === 'declined') return false;
    return this.terminalVerdict(reference, hash) === 'asked';
  }

  /**
   * What the terminal does with a question about these bytes, in the order of
   * `ask` in `trust_ask.rs`: the cap of refusals, then the pause after an
   * unanswered question, which the bytes that timed out are exempt from.
   */
  private terminalVerdict(
    reference: string,
    hash: string,
  ): 'asked' | 'capped' | 'cooldown' {
    if (this.refusals >= TRUST_MAX_REFUSALS) return 'capped';
    const quiet =
      this.quietUntil !== undefined && this.clock.now() < this.quietUntil;
    const timedOut =
      this.unanswered?.reference === reference && this.unanswered.hash === hash;
    return quiet && !timedOut ? 'cooldown' : 'asked';
  }

  /**
   * The refusal for a start whose bytes are not trusted, as the terminal of
   * `flow view` shapes it. A person who never answers (`unanswered`) lets the
   * question time out, and its bytes are asked again at once. One whose
   * question ended with Ctrl+C, a stop or the end of input (`cancelled`) is
   * counted and paused the same way, with no bytes exempt. A question that is
   * open has no `fix`: the person has the answer in front of them. A no has
   * one, as every other refusal that names a command does.
   */
  private trustRefusal(reference: string, hash: string): ApiError {
    const question = this.behavior.trustQuestion;
    if (question === 'pending') {
      return new ApiError(
        'trust_pending',
        'A trust question is already open in the terminal of flow view.',
      );
    }
    if (question === 'declined') {
      return new ApiError('trust_declined', DECLINED_MESSAGE, {
        fix: trustFix(reference),
        reason: 'declined' satisfies TrustReason,
      });
    }
    if (question === 'unanswered' || question === 'cancelled') {
      const verdict = this.terminalVerdict(reference, hash);
      if (verdict === 'capped') {
        return untrusted(reference, 'capped', CAPPED_MESSAGE);
      }
      if (verdict === 'cooldown') {
        return untrusted(reference, 'cooldown', COOLDOWN_MESSAGE);
      }
      this.refusals += 1;
      this.quietUntil = this.clock.now() + TRUST_COOLDOWN_MS;
      this.unanswered =
        question === 'unanswered' ? { reference, hash } : undefined;
      return question === 'unanswered'
        ? untrusted(reference, 'timed_out', UNANSWERED_MESSAGE)
        : untrusted(reference, 'ended', ENDED_MESSAGE);
    }
    return untrusted(reference);
  }

  // The last refusals of a start, in the contract's order: a run that is active, then the harness.
  private refuseBusyOrNoHarness(): void {
    this.findOtherRun();
    const active = this.runs.activeRunId();
    if (active) {
      throw new ApiError(
        'already_running',
        'A run is already active in this workspace.',
        {
          run_id: active,
        },
      );
    }
    if (this.behavior.harnessUnavailable) {
      throw new ApiError(
        'harness_unavailable',
        `${HARNESS} is not installed.`,
        {
          fix: `Install ${HARNESS} and sign in, then try again.`,
        },
      );
    }
  }

  /** The runs of the root, newest first: the stub keeps every run it played. */
  listRuns(limit: number): { runs: RunSummary[] } {
    // With no workflow open there is no root, so no run belongs to it.
    if (this.root === undefined) return { runs: [] };
    this.findOtherRun();
    return { runs: this.runs.list(this.root, limit) };
  }

  /**
   * In a busy workspace another program's run is there before any call, so
   * the first call that reads runs finds it, and every later call sees the
   * same run. It never ends.
   */
  private findOtherRun(): void {
    const root = this.root;
    if (!this.behavior.busy || this.otherRunStarted || root === undefined) {
      return;
    }
    const file = this.rootStore.read(root);
    const view = file && this.check(file.text, root).view;
    if (!view) return;
    this.otherRunStarted = true;
    const stageNames = view.stages.map((stage) => stage.name);
    this.otherRunId = this.runs.start(root, stageNames, goalOfOther(view), {
      neverEnds: true,
      checks: checksOf(view),
      ...gatesPlanOf(view),
    });
  }

  /** Lists the shipped workflows without their source text. */
  listLibrary(): { entries: LibraryEntry[] } {
    return { entries: listLibrary(this.library) };
  }

  /** Opens a ready shipped workflow as a read-only document. */
  loadLibrary(
    name: string,
  ): WorkflowDocument & { text: string; view: WorkflowView } {
    const entry = this.readyLibrary(name);
    const text = entry.text;
    const target = name.slice('library/'.length);
    const check = this.check(text, target);
    if (!check.view) {
      throw new ApiError(
        'io_error',
        'The server could not read or write its files.',
      );
    }
    // A Library entry needs trust for a `run` check, as a start of it decides. The server also asks for repo tool
    // configuration files, which the stub has none of.
    const needsTrust = (check.view.intent.accept ?? []).some(
      (accepted) => accepted.run !== undefined,
    );
    return {
      name,
      text,
      hash: sha256Hex(text),
      read_only: true,
      trusted: !needsTrust,
      // As the server answers: bytes that need no confirmation are never asked about.
      can_ask_trust: needsTrust && this.canAsk(name, sha256Hex(text)),
      view: check.view,
      diagnostics: check.diagnostics,
      stage_fields: stageFieldsOf(this.build),
    };
  }

  /** Copies a ready shipped workflow and makes the copy this session's root. */
  copyLibrary(name: string, as: string): WorkflowDocument {
    if (!isName(as)) throw badName();
    const source = this.loadLibrary(name);
    return this.adopt(as, source.text);
  }

  /**
   * Creates a workflow and makes it this session's root. The text is held to
   * the rules of a save and is refused with the same diagnostics.
   */
  createWorkflow(name: string, text: string): WorkflowDocument {
    if (!isName(name)) throw badName();
    const check = checkText(text, name, this.build);
    if (!check.view) throw invalidWorkflow(check);
    return this.adopt(name, text);
  }

  /**
   * Writes a new file and moves the session root to it, which is what a copy
   * and a create both do. The refusals come in the contract's order: a name
   * that exists, then a run that is active. Either one writes nothing and
   * leaves the root where it was. The new file starts untrusted, so its first
   * run asks for the trust command.
   */
  private adopt(name: string, text: string): WorkflowDocument {
    if (this.projectRoot === undefined) {
      throw new ApiError(
        'no_project',
        'This session has no project folder to write in.',
        {
          fix: 'Start `flow view` in a project, a folder that has a .konductor folder.',
        },
      );
    }
    if (this.store.read(name)) {
      throw new ApiError(
        'conflict',
        'A workflow with this name already exists.',
      );
    }
    this.findOtherRun();
    const active = this.runs.activeRunId();
    if (active) {
      throw new ApiError(
        'already_running',
        'A run is already active in this workspace.',
        { run_id: active },
      );
    }
    this.store.save(name, text, null);
    this.root = name;
    this.rootStore = this.store;
    return this.loadWorkflow(undefined);
  }

  /**
   * The workflows of the project and user folders, in name order, each name
   * once: the project file wins, as a bare name opens it.
   */
  listWorkflows(): { workflows: LocalWorkflow[] } {
    const project = this.projectStore();
    const names = [
      ...new Set([...(project?.names() ?? []), ...this.userStore.names()]),
    ].sort();
    return {
      workflows: names.map((name) =>
        project?.read(name)
          ? {
              name,
              scope: 'project',
              path: `${this.projectRoot ?? '.'}/.konductor/workflows/${name}.yml`,
            }
          : { name, scope: 'user', path: `~/.konductor/workflows/${name}.yml` },
      ),
    };
  }

  /**
   * Makes a project or user workflow the session root. A shipped name is not
   * found, because the Library copies it instead. Writes nothing.
   */
  openWorkflow(name: string): WorkflowDocument {
    if (!isName(name)) throw badName();
    const store = [this.projectStore(), this.userStore].find((one) =>
      one?.read(name),
    );
    if (!store) {
      throw new ApiError(
        'not_found',
        'There is no workflow with this name in your folders.',
      );
    }
    this.findOtherRun();
    const active = this.runs.activeRunId();
    if (active) {
      throw new ApiError(
        'already_running',
        'A run is already active in this workspace.',
        { run_id: active },
      );
    }
    this.root = name;
    this.rootStore = store;
    return this.loadWorkflow(undefined);
  }

  // With no project folder a create has nowhere to write, so the list and an
  // open use the user folder only, as the real server does.
  private projectStore(): WorkflowStore | undefined {
    return this.projectRoot === undefined ? undefined : this.store;
  }

  private readyLibrary(name: string): { text: string } {
    listLibrary(this.library);
    if (!/^library\/[a-z0-9][a-z0-9-]{0,63}$/.test(name)) {
      throw badName();
    }
    const entry = findLibrary(name, this.library);
    if (!entry) {
      throw new ApiError(
        'not_found',
        'There is no library workflow with this name.',
      );
    }
    if (entry.status !== 'ready' || entry.text === undefined) {
      throw new ApiError(
        'not_available',
        'This library workflow is not available yet.',
      );
    }
    return { text: entry.text };
  }

  listAgents(): { agents: Agent[] } {
    return { agents: [...this.agents] };
  }

  getRun(runId: string): Run {
    this.findOtherRun();
    const run = RUN_ID_PATTERN.test(runId) ? this.runs.get(runId) : undefined;
    if (!run) throw new ApiError('not_found', 'There is no run with this id.');
    const params = this.runParams.get(runId);
    return params ? { ...run, params: { ...params } } : run;
  }

  /**
   * The text a run started from, and whether the workflow in the place the run
   * started from has other bytes now or is gone. A run of another program, and
   * one that started before copies were kept, has no copy.
   */
  getRunWorkflow(runId: string): RunWorkflow {
    this.findOtherRun();
    const run = RUN_ID_PATTERN.test(runId) ? this.runs.get(runId) : undefined;
    if (!run) throw new ApiError('not_found', 'There is no run with this id.');
    const text = this.runs.workflowText(runId);
    if (text === undefined) {
      throw new ApiError(
        'workflow_not_kept',
        'This run did not keep a copy of its workflow.',
      );
    }
    return { text, changed: this.changedSince(runId, run.workflow, text) };
  }

  /**
   * Whole records of a stage's output from `offset`. The stage is found in
   * the run's own `order`, so a name such as `..` or `__proto__` is no stage.
   */
  getStageOutput(
    runId: string,
    stage: string,
    offset: number,
    limit: number,
    iteration?: number,
  ): StageOutput {
    this.findOtherRun();
    const run = RUN_ID_PATTERN.test(runId) ? this.runs.get(runId) : undefined;
    if (!run) throw new ApiError('not_found', 'There is no run with this id.');
    const state = run.order.includes(stage) ? run.stages[stage] : undefined;
    if (!state) {
      throw new ApiError(
        'not_found',
        'There is no stage with this name in the run.',
      );
    }
    const kept = this.runs.stageOutput(runId, stage, iteration);
    if (kept === undefined) {
      throw new ApiError('no_output', 'This stage kept no output.');
    }
    // An earlier pass has ended, whatever the stage does now.
    const finished =
      run.status === 'passed' ||
      run.status === 'halted' ||
      kept.ended ||
      (state.status !== 'pending' &&
        state.status !== 'running' &&
        state.status !== 'waiting');
    return readStageOutput(kept.text, offset, limit, finished);
  }

  /**
   * Whether the workflow in the place the run started from has other bytes
   * now, or is gone. A place that is not `project`, `user` or `shipped` is one
   * of a later build, and cannot be looked at.
   */
  private changedSince(runId: string, workflow: string, text: string): boolean {
    const saved = (() => {
      switch (this.runs.scopeOf(runId)) {
        case 'project':
          return this.store.read(workflow)?.text;
        case 'user':
          return this.userStore.read(workflow)?.text;
        case 'shipped':
          return findLibrary(`library/${workflow}`, this.library)?.text;
        default:
          return undefined;
      }
    })();
    return saved === undefined || sha256Hex(saved) !== sha256Hex(text);
  }

  /**
   * Asks a run to stop and gives the run as it was. The stub ends the run at once, so a read after this one shows it
   * `halted`; the real server needs a moment.
   */
  stopRun(runId: string): Run {
    this.findOtherRun();
    const run = RUN_ID_PATTERN.test(runId) ? this.runs.get(runId) : undefined;
    if (!run) throw new ApiError('not_found', 'There is no run with this id.');
    // A run that waits for a person is live, and a stop ends the wait.
    if (run.status !== 'running' && run.status !== 'waiting') {
      throw new ApiError(
        'not_running',
        'The run is not running, so there is nothing to stop.',
      );
    }
    this.runs.stop(runId);
    return run;
  }

  /**
   * Starts a new run that picks up a halted one at `fromStage`, or at its
   * first stage that did not pass. The refusals come in the order of the
   * contract: the run, its state, the kept workflow, the kept params,
   * `fromStage`, then trust, a run that is active and the harness. The stub
   * has no project files, so it never finds an output that changed.
   */
  resumeRun(
    runId: string,
    fromStage: string | undefined,
  ): { run_id: string; resumed_from: string } {
    this.findOtherRun();
    const old = RUN_ID_PATTERN.test(runId) ? this.runs.get(runId) : undefined;
    if (!old) throw new ApiError('not_found', 'There is no run with this id.');
    if (old.status !== 'halted') {
      throw cannotResume('not_halted', 'Only a halted run can be resumed.');
    }
    const text = this.runs.workflowText(runId);
    if (text === undefined) {
      throw cannotResume(
        'workflow_not_kept',
        'This run did not keep a copy of its workflow.',
      );
    }
    const changed = () =>
      cannotResume(
        'workflow_changed',
        'The workflow changed since this run started, so it cannot be resumed.',
      );
    if (this.changedSince(runId, old.workflow, text)) throw changed();
    const check = this.check(text, old.workflow);
    if (!check.view) throw invalidWorkflow(check);
    const view = check.view;
    const names = view.stages.map((stage) => stage.name);
    if (names.join('\n') !== old.order.join('\n')) throw changed();
    const params = this.runParams.get(runId);
    if (!params) {
      throw cannotResume(
        'params_not_kept',
        'This run did not keep its params.',
      );
    }
    const first = old.order.findIndex(
      (name) => old.stages[name]?.status !== 'passed',
    );
    const from = fromStage === undefined ? first : names.indexOf(fromStage);
    if (from === -1) {
      throw new ApiError(
        'bad_request',
        '`from_stage` is not a stage of the workflow.',
      );
    }
    if (from > first) {
      throw cannotResume(
        'from_stage_later',
        `The run can resume from \`${old.order[first] ?? ''}\` or an earlier stage, the first stage that did not pass.`,
      );
    }
    // The server looks for an active run before it plans again, so before trust.
    const active = this.runs.activeRunId();
    if (active) {
      throw new ApiError(
        'already_running',
        'A run is already active in this workspace.',
        { run_id: active },
      );
    }
    // A shipped run needs trust only for a `run` check, as its start does, and is named by its `library/` id.
    const shipped = this.runs.scopeOf(runId) === 'shipped';
    const needsTrust = shipped
      ? (view.intent.accept ?? []).some((check) => check.run !== undefined)
      : this.trusted.get(old.workflow) !== sha256Hex(text);
    if (needsTrust) {
      throw this.trustRefusal(
        shipped ? `library/${old.workflow}` : old.workflow,
        sha256Hex(text),
      );
    }
    if (this.behavior.harnessUnavailable) {
      throw new ApiError(
        'harness_unavailable',
        `${HARNESS} is not installed.`,
        { fix: `Install ${HARNESS} and sign in, then try again.` },
      );
    }
    const newId = this.runs.start(
      old.workflow,
      names,
      params.goal ?? '',
      { ...this.planOfRun(view), from, resumedFrom: runId },
      text,
      this.runs.scopeOf(runId),
    );
    this.runParams.set(newId, { ...params });
    return { run_id: newId, resumed_from: runId };
  }

  /**
   * Answers a typed message for a stage of a run, in the order of the
   * contract: the run, the stage, the state of the run, the server that
   * started it, then the stage itself. A stage whose recipe turns typing on
   * takes it as the `claude` harness would, and the stub sends it on at once,
   * so none is ever queued ahead of it. Any other stage runs as the `fake`
   * harness does, which opens no stage for typed input, so the stub never
   * answers `input_off`. The text goes only into the run's output.
   */
  sendStageInput(
    runId: string,
    stage: string,
    text: string,
  ): { queued: number } {
    this.findOtherRun();
    const run = RUN_ID_PATTERN.test(runId) ? this.runs.get(runId) : undefined;
    if (!run) throw new ApiError('not_found', 'There is no run with this id.');
    if (!run.order.includes(stage)) {
      throw new ApiError('not_found', 'The run has no stage with this name.');
    }
    if (run.status !== 'running') throw stageNotRunning();
    if (runId === this.otherRunId) {
      throw new ApiError(
        'not_this_server',
        'This server did not start the run, so it cannot send a message to it.',
      );
    }
    switch (this.runs.typeInput(runId, stage, text)) {
      case 'sent':
        return { queued: 0 };
      case 'input_limit':
        throw new ApiError(
          'input_limit',
          'The stage takes no more typed messages: it has had 20 typed turns, or 20 messages wait for the next one.',
        );
      case 'not_running':
        throw stageNotRunning();
    }
  }

  /**
   * Answers a gate that waits, in the order of the contract: the run and the stage, the server that started the run,
   * that the stage waits, that the server knows the gate (the stub knows every gate it holds), that the body has the shape of the gate's kind, then the answer. The text is
   * checked and dropped: the stub keeps the decision and nothing else, as the real server keeps the text only in the
   * files the gate declares.
   */
  answerStage(runId: string, stage: string, answer: StageAnswer): Run {
    this.findOtherRun();
    const run = RUN_ID_PATTERN.test(runId) ? this.runs.get(runId) : undefined;
    if (!run) throw new ApiError('not_found', 'There is no run with this id.');
    if (!run.order.includes(stage)) {
      throw new ApiError('not_found', 'The run has no stage with this name.');
    }
    if (runId === this.otherRunId) {
      throw new ApiError(
        'not_this_server',
        'This server did not start the run, so it cannot answer its gate.',
      );
    }
    const gate = this.runs.waitingGate(runId, stage);
    if (!gate) {
      throw new ApiError(
        'not_waiting',
        'The stage is not waiting for an answer.',
      );
    }
    const approve = checkAnswer(gate, answer);
    // A real server can end the wait between the check and the answer; the stub has one thread.
    if (this.runs.answerGate(runId, stage, approve) !== 'taken') {
      throw new ApiError(
        'not_waiting',
        'The stage is not waiting for an answer.',
      );
    }
    return this.getRun(runId);
  }

  /**
   * The events of a run after the `seq` given, as far as they have happened.
   * `nextAt` says when the next one happens, for a caller that waits for it.
   */
  runEvents(runId: string, after: number): RunEventsPage {
    this.findOtherRun();
    const known = RUN_ID_PATTERN.test(runId) ? this.runs.events(runId) : null;
    if (!known)
      throw new ApiError('not_found', 'There is no run with this id.');
    if (after > known.lastSeq) {
      // A follower that read console lines that are gone, or a client that made
      // the number up. A run that has ended has nothing more to give.
      if (!known.finished) {
        throw new ApiError(
          'bad_request',
          '`after` is past the last event of the run.',
        );
      }
      return { events: [], next: after, finished: true };
    }
    const events = known.events.filter((event) => event.seq > after);
    return {
      events,
      next: events.at(-1)?.seq ?? after,
      finished: known.finished,
      ...(known.nextAt === undefined ? {} : { nextAt: known.nextAt }),
    };
  }

  private planOfRun(view: WorkflowView): RunPlan {
    const { blocks, unwrittenOutput, loopFails } = this.behavior;
    const checks = checksOf(view);
    const outputs = outputsOf(view);
    const typed = view.stages
      .filter((stage) => stage.typed_input === true)
      .map((stage) => stage.name);
    const gates = gatesOf(view);
    const typedInput = {
      ...(gates.length === 0 ? {} : { gates }),
      ...(typed.length === 0 ? {} : { typedInput: typed }),
      ...loopsOf(view),
      ...(loopFails === undefined
        ? {}
        : {
            fails: {
              at: Math.min(loopFails.stage, view.stages.length - 1),
              times: loopFails.times,
            },
          }),
    };
    if (blocks) {
      const at = Math.min(blocks.stage, view.stages.length - 1);
      if (view.stages[at]?.on_fail !== undefined) {
        throw new Error('`blocks` may not name a loop tail; use `loopFails`.');
      }
      return {
        block: { at: blocks.stage, reason: blocks.reason },
        checks,
        outputs,
        ...typedInput,
      };
    }
    // An output left unwritten on a tail repeats on the real server, as `blocks` would.
    const tail = view.stages.find(
      (stage) => stage.name === unwrittenOutput?.stage,
    )?.on_fail;
    if (tail !== undefined && declares(view, unwrittenOutput)) {
      throw new Error(
        '`unwrittenOutput` may not name a loop tail; use `loopFails`.',
      );
    }
    return declares(view, unwrittenOutput)
      ? { unwritten: unwrittenOutput, checks, outputs, ...typedInput }
      : { checks, outputs, ...typedInput };
  }

  // A missing name stays missing, which means the root; a malformed one is refused.
  private checkedName(name: string | undefined): string | undefined {
    if (name !== undefined && !isName(name)) {
      throw badName();
    }
    return name;
  }

  /**
   * The open workflow, or the 409 that says there is none. It comes after the
   * format of the name and before the name is compared with the root.
   */
  private open(): string {
    if (this.root === undefined) {
      throw new ApiError(
        'no_workflow_open',
        'No workflow is open. Open or create one first.',
        {
          fix: 'Open one of your workflows, copy one from the Library, or make a new one.',
        },
      );
    }
    return this.root;
  }

  // A check at the slice the stub was started with.
  private check(text: string, name: string): CheckResult {
    return checkWorkflowText(text, name, this.build);
  }

  private writableName(name: string | undefined): string {
    const given = this.checkedName(name);
    const root = this.open();
    const target = given ?? root;
    if (target !== root) {
      throw new ApiError(
        'read_only_workflow',
        'The session root changed. Reload the page before saving, checking, or running.',
      );
    }
    return target;
  }
}

// The run that another program started has a goal the stub never saw, so it
// stands in the workflow's default goal, or its outcome.
function goalOfOther(view: WorkflowView): string {
  return view.params?.goal?.default ?? view.intent.outcome;
}

// The checks the run reports: every id of `intent.accept`, and the ids each
// stage's `done_when` names. The validator has already held every `done_when`
// id to a check the file declares.
function checksOf(view: WorkflowView): RunChecks {
  const named = view.stages.flatMap((stage) =>
    stage.done_when === undefined
      ? []
      : [[stage.name, stage.done_when] as const],
  );
  return {
    ids: (view.intent.accept ?? []).map((check) => check.id),
    doneWhen: Object.fromEntries(named),
  };
}

// The gate part of a plan: left out for a workflow with no gate.
function gatesPlanOf(view: WorkflowView): { gates?: GatePlan[] } {
  const gates = gatesOf(view);
  return gates.length === 0 ? {} : { gates };
}

// The gates of a checked workflow, by the places of their stages.
function gatesOf(view: WorkflowView): GatePlan[] {
  return view.stages.flatMap((stage, at): GatePlan[] => {
    const kind = stage.kind;
    if (kind !== 'human_review' && kind !== 'human_input') return [];
    const outputs = Object.entries(stage.outputs ?? {});
    return [
      {
        at,
        kind,
        instruction:
          (kind === 'human_review' ? stage.human_review : stage.human_input) ??
          '',
        ...(stage.outcome === undefined ? {} : { outcome: stage.outcome }),
        ...(kind === 'human_input'
          ? { questions: outputs.map(([name, path]) => ({ name, path })) }
          : {}),
        ...(kind === 'human_review' && outputs[0] !== undefined
          ? { notePath: outputs[0][1] }
          : {}),
      },
    ];
  });
}

/** The answer of a person to a gate, as the route reads it. */
export type StageAnswer =
  { decision: string; note?: string } | { answers: Record<string, string> };

// Characters that typed text refuses: a control character other than tab and line feed, and a format character other
// than the zero width joiners. A lone surrogate never gets here: the reader refuses the body.
const REFUSED_CHARS = /[\p{Cc}\p{Cf}]/u;
const MAX_GATE_TEXT = 2048;

function badAnswer(): ApiError {
  return new ApiError('bad_answer', 'The answer cannot be used.');
}

function goodText(text: string): boolean {
  if ([...text].length > MAX_GATE_TEXT) return false;
  return [...text].every(
    (char) =>
      char === '\t' ||
      char === '\n' ||
      char === '\u200c' ||
      char === '\u200d' ||
      !REFUSED_CHARS.test(char),
  );
}

// The shape of the gate's kind (400), then the answer (422). The result is whether the person approved.
function checkAnswer(gate: GatePlan, answer: StageAnswer): boolean {
  if (gate.kind === 'human_review') {
    if (!('decision' in answer)) throw badRequest();
    if (answer.decision !== 'approve' && answer.decision !== 'reject') {
      throw badAnswer();
    }
    if (answer.note !== undefined) {
      if (gate.notePath === undefined || !goodText(answer.note)) {
        throw badAnswer();
      }
    }
    return answer.decision === 'approve';
  }
  if (!('answers' in answer)) throw badRequest();
  const asked = (gate.questions ?? []).map((question) => question.name);
  const given = Object.keys(answer.answers);
  if (
    given.length !== asked.length ||
    !asked.every((name) => given.includes(name))
  ) {
    throw badAnswer();
  }
  if (!Object.values(answer.answers).every(goodText)) throw badAnswer();
  return true;
}

// The loops of a checked workflow, by the places of their stages. The check
// has held each `on_fail` to this stage or an earlier one.
function loopsOf(view: WorkflowView): { loops?: LoopPlan[] } {
  const names = view.stages.map((stage) => stage.name);
  const loops = view.stages.flatMap((stage, tail): LoopPlan[] =>
    stage.on_fail === undefined
      ? []
      : [
          {
            entry: names.indexOf(stage.on_fail),
            tail,
            max: stage.max_iterations ?? DEFAULT_MAX_ITERATIONS,
            continues: stage.on_exhausted === 'continue',
          },
        ],
  );
  return loops.length === 0 ? {} : { loops };
}

// The paths each stage declares, in file order. A stage that passes reports
// them all, because the runner blocks a stage whose declared file is missing.
function outputsOf(view: WorkflowView): Record<string, string[]> {
  return Object.fromEntries(
    view.stages.map((stage) => [
      stage.name,
      Object.values(stage.outputs ?? {}),
    ]),
  );
}

// A run takes the goal and the params the workflow declares, and nothing
// else. The HTTP layer has already checked the shape of each value, so what
// is left needs the declaration: a name the file does not declare, and a
// required param with neither a value nor a default. A name is matched as an
// own key, so an inherited name such as `constructor` is undeclared. It gives
// the value of each param the run takes, the goal and defaults included.
function resolveParams(
  params: Record<string, string>,
  view: WorkflowView,
): Record<string, string> {
  const declared = view.params ?? {};
  for (const name of Object.keys(params)) {
    if (name === 'goal' || Object.hasOwn(declared, name)) continue;
    throw new ApiError(
      'bad_params',
      `The workflow does not declare the param ${quoteValue(name)}.`,
    );
  }
  for (const [name, param] of Object.entries(declared)) {
    const missing =
      param.required === true &&
      !Object.hasOwn(params, name) &&
      param.default === undefined;
    if (missing) {
      throw new ApiError(
        'bad_params',
        `The param ${quoteValue(name)} is required and has no default, so the run needs a value for it.`,
      );
    }
  }
  const values: Record<string, string> = { goal: params.goal ?? '' };
  for (const [name, param] of Object.entries(declared)) {
    if (name === 'goal') continue;
    const value = Object.hasOwn(params, name) ? params[name] : param.default;
    if (value !== undefined) values[name] = value;
  }
  return values;
}

// Whether a stage of the workflow declares the output named. An own-key
// check, so an inherited name such as `constructor` is not taken as declared.
function declares(
  view: WorkflowView,
  named: { stage: string; output: string } | undefined,
): named is { stage: string; output: string } {
  if (!named) return false;
  const stage = view.stages.find((found) => found.name === named.stage);
  return Object.hasOwn(stage?.outputs ?? {}, named.output);
}

function emptyDocument(name: string, build: Slice): WorkflowDocument {
  return {
    name,
    text: null,
    hash: null,
    read_only: false,
    trusted: false,
    can_ask_trust: false,
    view: null,
    diagnostics: [],
    stage_fields: stageFieldsOf(build),
  };
}

// The size limit comes before the check, as the contract orders them.
function checkText(text: string, name: string, build: Slice): CheckResult {
  if (new TextEncoder().encode(text).length > MAX_TEXT_BYTES) {
    throw new ApiError('too_large', 'The workflow text is too large.');
  }
  return checkWorkflowText(text, name, build);
}

// How long the terminal of `flow view` waits before it asks about other bytes,
// and how many refusals and unanswered questions it puts up with: the
// `COOLDOWN` and `MAX_REFUSALS` of `trust_ask.rs`.
const TRUST_COOLDOWN_MS = 10_000;
const TRUST_MAX_REFUSALS = 3;

// The texts of a refusal that the terminal shapes, as the server words them.
const UNANSWERED_MESSAGE = 'The question in the flow view terminal timed out.';
const ENDED_MESSAGE =
  'The question in the flow view terminal ended before an answer, so nothing was trusted.';
const COOLDOWN_MESSAGE =
  'A trust question ended moments ago, so flow view waits 10 seconds before it asks again.';
const CAPPED_MESSAGE =
  'flow view stopped asking after three questions went unanswered or were refused. It asks again after it restarts.';
const DECLINED_MESSAGE =
  'You answered no in the flow view terminal, so it will not ask about this version of the recipe again until flow view restarts.';
const CANNOT_ASK_MESSAGE =
  'This recipe is not trusted yet, and flow view cannot ask in its terminal.';

// The fix names the exact command, and it is the only text in backticks.
function trustFix(name: string): string {
  return `Run \`konductor flow trust ${name}\` in a terminal in the project folder, then press Run again.`;
}

/**
 * Why a start was refused for trust, as the `reason` of the error body. The
 * stub has no run that holds the project, so it never gives `locked`, and no
 * server that stops, so it never gives `stopping`.
 */
type TrustReason =
  'timed_out' | 'cooldown' | 'capped' | 'declined' | 'ended' | 'cannot_ask';

function untrusted(
  name: string,
  reason: TrustReason = 'cannot_ask',
  message = CANNOT_ASK_MESSAGE,
): ApiError {
  return new ApiError('trust_required', message, {
    fix: trustFix(name),
    reason,
  });
}

function cannotResume(reason: string, message: string): ApiError {
  return new ApiError('cannot_resume', message, { reason });
}

function invalidWorkflow(check: CheckResult): ApiError {
  return new ApiError('invalid_workflow', 'The workflow has errors.', {
    diagnostics: check.diagnostics,
  });
}

function stageNotRunning(): ApiError {
  return new ApiError(
    'not_running',
    'The stage is not running, so it takes no message.',
  );
}
