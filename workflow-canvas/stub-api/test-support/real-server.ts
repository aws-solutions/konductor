// SPDX-License-Identifier: Apache-2.0
/**
 * Starts the real server, `konductor flow view`, for the suite that otherwise
 * runs against the stub. Set `WC_SERVER_BIN` to the `konductor` binary to use
 * it. The project is a temporary folder with the sample workflow files and the
 * prompt files they name, a scratch home and a fake harness, and the root is
 * trusted first, as a user would with `konductor flow trust`.
 *
 * What the stub's fixtures simulate, the real server is put into:
 * `untrusted` is a root that is not trusted, `busy` is a lock that another
 * process holds, `blocks` is a fake reply that ends the stage badly, and
 * `harnessUnavailable` is a harness that is not on the `PATH`.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import {
  closeSync,
  constants,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { FIXTURES, SAMPLE_FILES, SAMPLE_ROOT } from '../core/sample.ts';
import type { Behavior } from '../core/sample.ts';
import type { StageReason } from '../core/model.ts';

/** The binary of the real server, or undefined for the stub. */
export const SERVER_BIN = process.env.WC_SERVER_BIN || undefined;

/** A test that needs the stub's own controls, such as its clock. */
export class NotApplicable extends Error {}

export interface RealServer {
  host: string;
  port: number;
  origin: string;
  launchCode: string;
  /** Lets the held first stage go. A server that holds nothing ignores it. */
  release(): Promise<void>;
  /** The folder where the server keeps the state of each run, for a test that waits on a run. */
  runsDir: string;
  close(): Promise<void>;
}

export interface RealOptions {
  files?: Readonly<Record<string, string>>;
  root?: string | null;
  behavior?: Behavior;
  launchCode: string;
  /** The first stage of a run waits on a pipe until `release()`. */
  hold?: boolean;
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Writes to the pipe that holds a stage. A pipe opened for writing with no
 * reader at the other end fails with ENXIO, so the open is tried again until
 * the fake harness has it open for reading, or the time is up.
 */
async function writeToPipe(pipe: string, giveUpAfterMs: number) {
  const until = Date.now() + giveUpAfterMs;
  for (;;) {
    try {
      const fd = openSync(pipe, constants.O_WRONLY | constants.O_NONBLOCK);
      try {
        writeSync(fd, 'go');
      } finally {
        closeSync(fd);
      }
      return;
    } catch (error) {
      const { code } = error as { code?: string };
      if (code !== 'ENXIO' || Date.now() >= until) return;
      await sleep(10);
    }
  }
}

/** The exit status of a command for a workflow that has errors. */
const EXIT_WORKFLOW_ERRORS = 65;

/** A valid workflow with this name, for a root that the test wants with no file. */
const placeholder = (name: string): string =>
  `format: konductor/1\nname: ${name}\nversion: 0.1.0\nintent:\n  outcome: Placeholder\nstages:\n  - name: write\n    agent: k-developer\n`;

/** The run that another program holds, as the `busy` fixture of the stub has it. */
export const BUSY_RUN_ID = '20261024-0412-00001';

const SUCCESS = 'KONDUCTOR_RESULT {"status": "success", "outputs": []}';

/** The reply of a stage that reports the files it wrote, as a stage that passes does. */
const succeededWith = (paths: readonly string[]): string =>
  `KONDUCTOR_RESULT ${JSON.stringify({ status: 'success', outputs: paths })}`;

/** The reply of the fake harness that ends a stage with this reason. */
const BLOCKING_REPLY: Partial<Record<StageReason, object>> = {
  RESULT_MISSING: { reply: 'I forgot to report.' },
  RESULT_INVALID: { reply: 'KONDUCTOR_RESULT {not json' },
  RESULT_FAILURE: {
    reply: 'KONDUCTOR_RESULT {"status": "failure", "outputs": []}',
  },
  SESSION_FAILED: { reply: 'no', exit_status: 1 },
  TIMEOUT: { reply: SUCCESS, duration_ms: 31 * 60_000 },
};

/** The reasons that a stage gets from the files it declares, not from its reply. */
const OUTPUT_REASONS: readonly StageReason[] = [
  'OUTPUT_MISSING',
  'OUTPUT_UNCHANGED',
];

/** The check that a blocked stage is made to name and fail: a file that nothing writes. */
const BLOCKED_CHECK = 'readme-exists';

/** The output that a blocked stage is made to declare and leave alone. */
const BLOCKED_OUTPUT = { name: 'blocked', path: 'BLOCKED.md' };

/** One file that a stage declares: its output name and its path. */
interface Output {
  name: string;
  path: string;
}

/** The stages that wait for a person: those with a `human_review` or a `human_input` key. */
function gateStages(text: string): Set<string> {
  const gates = new Set<string>();
  let stage = '';
  for (const line of text.split('\n')) {
    const named = /^ {2}- name: ([a-z0-9-]+)$/.exec(line);
    if (named) stage = named[1] ?? '';
    else if (/^ {4}human_(review|input):/.test(line) && stage) gates.add(stage);
  }
  return gates;
}

/**
 * The outputs that each stage of a workflow declares, in the order of the
 * file, read from its text. Only the block style that the samples use is read.
 * A gate declares its outputs in any style, and the fake harness writes none of them.
 */
function declaredOutputs(text: string): Map<string, Output[]> {
  const found = new Map<string, Output[]>();
  const gates = gateStages(text);
  let stage = '';
  let inOutputs = false;
  for (const line of text.split('\n')) {
    const named = /^ {2}- name: ([a-z0-9-]+)$/.exec(line);
    if (named) {
      stage = named[1] ?? '';
      inOutputs = false;
      found.set(stage, []);
    } else if (gates.has(stage)) {
      continue;
    } else if (/^ {4}outputs:\s*$/.test(line)) {
      inOutputs = true;
    } else if (/^ {4}outputs:/.test(line)) {
      // A flow style `outputs: {a: b}` would read as no outputs, and the fake would not write the file.
      throw new Error(
        `stage ${stage} declares outputs in a style that is not read: ${line.trim()}`,
      );
    } else if (inOutputs) {
      const output = /^ {6}([a-z][a-z0-9-]*): (\S+)$/.exec(line);
      if (output)
        found
          .get(stage)
          ?.push({ name: output[1] ?? '', path: output[2] ?? '' });
      else if (/^ {6}[^\s#]/.test(line)) {
        throw new Error(
          `stage ${stage} declares an output in a style that is not read: ${line.trim()}`,
        );
      } else inOutputs = false;
    }
  }
  return found;
}

/**
 * The files that the `file` checks of each stage need, by stage name: the
 * paths of the checks that its `done_when` lists, read from the text. A real
 * run judges the check, so the fake has to leave the file. Only the block
 * style of `accept` and the flow style of `done_when` that the samples use is
 * read, and a `run` check needs no file.
 */
function checkedFiles(text: string): Map<string, string[]> {
  const files = new Map<string, string>();
  let id = '';
  for (const line of text.split('\n')) {
    const named = /^ {4}- id: ([a-z0-9-]+)$/.exec(line);
    if (named) id = named[1] ?? '';
    const file = /^ {6}file: (\S+)$/.exec(line);
    if (file && id) files.set(id, file[1] ?? '');
  }
  const found = new Map<string, string[]>();
  let stage = '';
  for (const line of text.split('\n')) {
    const named = /^ {2}- name: ([a-z0-9-]+)$/.exec(line);
    if (named) stage = named[1] ?? '';
    const listed = /^ {4}done_when: \[(.*)\]$/.exec(line);
    if (listed && stage) {
      const paths = (listed[1] ?? '')
        .split(',')
        .map((item) => files.get(item.trim()))
        .filter((path): path is string => path !== undefined);
      found.set(stage, paths);
    }
  }
  return found;
}

/** The workflow with a stage that names the check that fails, a file that nothing writes. */
export function withBlockedCheck(text: string, stage: string): string {
  if (!text.includes(`- id: ${BLOCKED_CHECK}\n`)) {
    throw new Error(`the workflow has no check ${BLOCKED_CHECK}`);
  }
  const agent = new RegExp(`(^ {2}- name: ${stage}\\n {4}agent: .*\\n)`, 'm');
  if (checkedFiles(text).has(stage)) {
    throw new Error(`stage ${stage} already names checks`);
  }
  const changed = text.replace(agent, `$1    done_when: [${BLOCKED_CHECK}]\n`);
  if (changed === text) {
    throw new Error(
      `stage ${stage} has no \`agent\` line right after its name`,
    );
  }
  return changed;
}

/** The reasons that only a gate gives, with the answer that the fake script gives the gate for each. */
const GATE_REASONS: Partial<Record<StageReason, object>> = {
  REJECTED: { decision: 'reject' },
  // An answer that the route refuses is not usable, so the gate has no one to ask.
  NEEDS_PERSON: { decision: 'maybe' },
};

/**
 * The workflow with a gate in place of a stage: the `agent` line and the prompt keys of the stage give way to
 * `human_review`, which a person answers and a script can reject.
 */
export function withGate(text: string, stage: string): string {
  const lines = text.split('\n');
  const at = lines.indexOf(`  - name: ${stage}`);
  if (at < 0 || !/^ {4}agent: /.test(lines[at + 1] ?? '')) {
    throw new Error(
      `stage ${stage} has no \`agent\` line right after its name`,
    );
  }
  lines[at + 1] = '    human_review: Read it and decide.';
  for (
    let i = at + 2;
    i < lines.length && !/^ {2}- name: /.test(lines[i] ?? '');
    i += 1
  ) {
    if (/^ {4}prompt(_file)?: /.test(lines[i] ?? '')) {
      lines.splice(i, 1);
      i -= 1;
    }
  }
  return lines.join('\n');
}

/** The workflow with a stage that declares the output a blocked stage leaves alone. */
export function withBlockedOutput(text: string, stage: string): string {
  const agent = new RegExp(`(^ {2}- name: ${stage}\\n {4}agent: .*\\n)`, 'm');
  if (declaredOutputs(text).get(stage)?.length) {
    throw new Error(`stage ${stage} already declares outputs`);
  }
  const changed = text.replace(
    agent,
    `$1    outputs:\n      ${BLOCKED_OUTPUT.name}: ${BLOCKED_OUTPUT.path}\n`,
  );
  if (changed === text) {
    throw new Error(
      `stage ${stage} has no \`agent\` line right after its name`,
    );
  }
  return changed;
}

function stageNames(text: string): string[] {
  return [...text.matchAll(/^ {2}- name: ([a-z0-9-]+)$/gm)].map(
    (m) => m[1] ?? '',
  );
}

/**
 * The goal that the run of another program has: the default goal of the
 * workflow, or its outcome when it has none, as the stub's `busy` run has.
 */
function goalOfOther(text: string): string {
  const unquoted = (value: string) => value.replace(/^'(.*)'$/, '$1');
  const given = /^ {4}default: (.*)$/m.exec(text)?.[1];
  if (given !== undefined) return unquoted(given);
  return unquoted(/^ {2}outcome: (.*)$/m.exec(text)?.[1] ?? '');
}

/** A process that holds the workspace lock, and the run it says it runs. */
function holdWorkspace(
  project: string,
  stages: string[],
  text: string,
): ChildProcess {
  const runs = join(project, '.konductor/runs');
  mkdirSync(join(runs, BUSY_RUN_ID), { recursive: true });
  const owner = { pid: 1, started: '2026-10-24T04:12:05Z' };
  // A gate that the other program asks waits, and a run that waits reads as live.
  const gates = gateStages(text);
  const first = stages[0] ?? '';
  const run = {
    run_id: BUSY_RUN_ID,
    workflow: 'busy',
    harness: 'fake',
    goal: goalOfOther(text),
    status: gates.has(first) ? 'waiting' : 'running',
    started_at: '2026-10-24T04:12:05Z',
    finished_at: null,
    exit_code: null,
    order: stages,
    stages: Object.fromEntries(
      stages.map((s, i) => {
        if (i !== 0) return [s, { status: 'pending' }];
        return gates.has(s)
          ? [s, { status: 'waiting', wait_ends_at: '2026-10-24T05:12:05Z' }]
          : [s, { status: 'running' }];
      }),
    ),
    reported_outputs: {},
    checks: {},
    owner,
  };
  writeFileSync(
    join(runs, BUSY_RUN_ID, 'state.json'),
    JSON.stringify(run, null, 2),
  );
  // The server reads what a waiting gate shows from the workflow that the run kept.
  if (gates.size > 0)
    writeFileSync(join(runs, BUSY_RUN_ID, 'workflow.yml'), text);
  const lock = join(runs, 'lock');
  writeFileSync(lock, JSON.stringify({ ...owner, run_id: BUSY_RUN_ID }));
  // The shell opens the lock file, takes the lock and becomes `sleep`.
  return spawn(
    'sh',
    ['-c', 'exec 9<>"$0"; flock --exclusive 9 && exec sleep 3600', lock],
    { stdio: 'ignore' },
  );
}

export async function startRealServer(
  bin: string,
  options: RealOptions,
): Promise<RealServer> {
  // `null` starts `flow view` with no name, so no workflow is open.
  const root =
    options.root === null ? undefined : (options.root ?? SAMPLE_ROOT);
  const behavior =
    options.behavior ??
    (root === undefined ? undefined : FIXTURES[root]?.behavior) ??
    {};
  // `flow view` of a name with no file is a usage error, so a root with no file
  // starts with a placeholder, which the test removes once the server is up.
  const given =
    root === undefined ? undefined : (options.files ?? SAMPLE_FILES)[root];
  const original = root === undefined ? '' : (given ?? placeholder(root));
  const stages = stageNames(original);
  const blocked = behavior.blocks;
  // A stage that is blocked for an output declares one, which the fake leaves alone.
  const blockedStage = blocked
    ? stages[Math.min(blocked.stage, stages.length - 1)]
    : undefined;
  const forOutput =
    blocked !== undefined && OUTPUT_REASONS.includes(blocked.reason);
  const forCheck = blocked?.reason === 'CHECK_FAILED';
  let text = original;
  if (forOutput && blockedStage) text = withBlockedOutput(text, blockedStage);
  if (forCheck && blockedStage) text = withBlockedCheck(text, blockedStage);
  const gateReason =
    blocked && blockedStage ? GATE_REASONS[blocked.reason] : undefined;
  if (gateReason && blockedStage) text = withGate(text, blockedStage);
  const files = {
    ...(options.files ?? SAMPLE_FILES),
    ...(root === undefined ? {} : { [root]: text }),
  };
  const dir = mkdtempSync(join(tmpdir(), 'wc-real-server-'));
  const project = join(dir, 'project');
  const home = join(dir, 'home');
  const page = join(dir, 'page');
  const workflows = join(project, '.konductor/workflows');
  for (const folder of [workflows, home, page]) {
    mkdirSync(folder, { recursive: true });
  }
  // A git top folder bounds the search for agent files at the project, so a
  // folder above the scratch one, wherever TMPDIR is, cannot change the hash
  // that a trust record covers.
  mkdirSync(join(project, '.git'));
  writeFileSync(join(page, 'index.html'), '<!doctype html><title>t</title>');
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(workflows, `${name}.yml`), content);
    // A workflow reads its prompt files at check time, as the stub does not.
    for (const m of content.matchAll(/^\s+prompt_file: (\S+)$/gm)) {
      writeFileSync(join(workflows, m[1] ?? ''), 'Review the draft.');
    }
  }
  // The fake harness reads this pipe to its end before the first stage goes on.
  const pipe = join(dir, 'hold');
  if (options.hold) execFileSync('mkfifo', [pipe]);
  // An output that an earlier case left alone was there before the run, before its session.
  if (blocked?.reason === 'OUTPUT_UNCHANGED') {
    writeFileSync(join(project, BLOCKED_OUTPUT.path), 'from before the run\n');
  }
  // The fake writes each file that a stage declares, except the one that the case leaves alone.
  const declared = declaredOutputs(text);
  const checked = checkedFiles(text);
  const left =
    forOutput && blockedStage
      ? { stage: blockedStage, output: BLOCKED_OUTPUT.name }
      : behavior.unwrittenOutput;
  const gates = gateStages(text);
  const entries = stages.map((stage, index) => {
    // A gate is left to the route, which a test answers.
    if (gates.has(stage)) {
      return [
        stage,
        stage === blockedStage && gateReason ? gateReason : { defer: true },
      ];
    }
    const stop =
      blocked && index === Math.min(blocked.stage, stages.length - 1)
        ? BLOCKING_REPLY[blocked.reason]
        : undefined;
    const written = (declared.get(stage) ?? []).filter(
      (o) => !(left?.stage === stage && left.output === o.name),
    );
    const writes = [
      ...written.map((o) => ({ path: o.path, content: `${o.name}\n` })),
      ...(forCheck && stage === blockedStage
        ? []
        : (checked.get(stage) ?? [])
      ).map((path) => ({
        path,
        content: 'checked\n',
      })),
    ];
    const held = options.hold && index === 0 ? { wait_for: pipe } : {};
    const success = { reply: succeededWith(written.map((o) => o.path)) };
    // A blocked session leaves a standard error tail, as the stub's scripted output does.
    const blockedSession = stop &&
      blocked && { ...stop, stderr: `${blocked.reason}: exit status 1` };
    const session = { ...(blockedSession || success), ...held };
    const sessionOfStage = writes.length > 0 ? { ...session, writes } : session;
    // A stage whose first passes fail replies in pass order, and the last reply repeats.
    const fails = behavior.loopFails;
    if (fails && index === Math.min(fails.stage, stages.length - 1)) {
      const failed = { ...BLOCKING_REPLY.RESULT_FAILURE, ...held };
      return [
        stage,
        [...Array<object>(fails.times).fill(failed), sessionOfStage],
      ];
    }
    return [stage, sessionOfStage];
  });
  const script = join(dir, 'script.json');
  writeFileSync(
    script,
    JSON.stringify({ stages: Object.fromEntries(entries) }),
  );
  // The stub's own harness is `kiro-cli`, so a missing one has the stub's words.
  const harness = behavior.harnessUnavailable ? 'kiro-cli' : 'fake';
  const env = {
    ...process.env,
    HOME: home,
    KONDUCTOR_CANVAS_DIR: page,
    KONDUCTOR_FAKE_SCRIPT: script,
    KONDUCTOR_LAUNCH_CODE: options.launchCode,
    // A harness that is not installed is one that no folder of the PATH has.
    ...(behavior.harnessUnavailable ? { PATH: '/usr/bin:/bin' } : {}),
  };
  if (root !== undefined && !behavior.untrusted) {
    try {
      execFileSync(bin, ['flow', 'trust', root, '--yes'], {
        cwd: project,
        env,
        stdio: ['ignore', 'ignore', 'pipe'],
      });
    } catch (error) {
      // A workflow with errors cannot be trusted (exit 65), and the server
      // still starts on it. Any other failure would show later as a
      // misleading trust_required, so it stops here with its own words.
      const failure = error as { status?: number; stderr?: Buffer };
      if (failure.status !== EXIT_WORKFLOW_ERRORS) {
        const why = failure.stderr?.toString() ?? String(error);
        rmSync(dir, { recursive: true, force: true });
        throw new Error(`konductor flow trust failed: ${why}`);
      }
    }
  }
  const holder = behavior.busy
    ? holdWorkspace(project, stages, text)
    : undefined;
  const child = spawn(
    bin,
    [
      'flow',
      'view',
      ...(root === undefined ? [] : [root]),
      '--harness',
      harness,
    ],
    {
      cwd: project,
      env,
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  );
  const cleanup = () => {
    holder?.kill();
    rmSync(dir, { recursive: true, force: true });
  };
  const line = await new Promise<string>((resolve, reject) => {
    const lines = createInterface({ input: child.stdout });
    lines.once('line', resolve);
    child.once('exit', (code) =>
      reject(new Error(`konductor flow view ended with ${code}`)),
    );
  }).catch((error: unknown) => {
    cleanup();
    throw error;
  });
  if (root !== undefined && given === undefined) {
    rmSync(join(workflows, `${root}.yml`));
  }
  const match = /^http:\/\/127\.0\.0\.1:(\d+)\/#(\S+)$/.exec(line);
  if (!match) throw new Error(`not a launch address: ${line}`);
  return {
    host: '127.0.0.1',
    origin: `http://127.0.0.1:${match[1]}`,
    port: Number(match[1]),
    launchCode: match[2] ?? '',
    runsDir: join(project, '.konductor/runs'),
    release: async () => {
      if (options.hold) await writeToPipe(pipe, 10_000);
    },
    close: async () => {
      // A run that is still held would keep the server from stopping until its grace period ends.
      if (options.hold) await writeToPipe(pipe, 200);
      await new Promise<void>((resolve) => {
        child.once('exit', () => {
          cleanup();
          resolve();
        });
        child.kill('SIGTERM');
      });
    },
  };
}
