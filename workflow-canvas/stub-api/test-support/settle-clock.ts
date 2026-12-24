// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FakeClock } from './fake-clock.ts';

/** The longest that moving time waits for a run to end, in milliseconds. */
export const SETTLE_CEILING_MS = 10_000;

/** How often the state files and the lock are looked at while waiting, in milliseconds. */
const POLL_MS = 20;

/** The exit code that `flock` gives when the lock is held, so it is not mixed up with a failure to run. */
const HELD = 75;

/** The status of the run with this folder name, as its state file says, or undefined when it cannot be read. */
function statusOf(runsDir: string, run: string): string | undefined {
  try {
    const text = readFileSync(join(runsDir, run, 'state.json'), 'utf8');
    return (JSON.parse(text) as { status?: string }).status;
  } catch {
    return undefined;
  }
}

/** Whether the run with this folder name is still `running`, as its state file says. */
function isRunning(runsDir: string, run: string): boolean {
  try {
    return statusOf(runsDir, run) === 'running';
  } catch {
    // A folder with no state yet is not a run to wait for. A state that cannot be parsed is read as "not running"
    // too, which is safe only because the server writes `state.json` by rename, so a read never sees half a file.
    return false;
  }
}

/**
 * The id of the run whose process holds the workspace lock, or `undefined` when
 * the lock is free. The server gives the lock back after it has written the
 * last state of a run, so a run that reads as ended can still hold it for a
 * moment, and a start in that moment would be refused.
 */
function lockHolder(runsDir: string): string | undefined {
  const lock = join(runsDir, 'lock');
  if (!existsSync(lock)) return undefined;
  const probe = spawnSync(
    'flock',
    ['-n', '-s', '-E', String(HELD), lock, 'true'],
    { stdio: 'ignore' },
  );
  if (probe.error) {
    if ((probe.error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(
        'Moving time against the real server needs the `flock` program, which is on Linux and not on macOS. See the ' +
          'real-server section of the canvas README.',
      );
    }
    throw probe.error;
  }
  if (probe.status === 0) return undefined;
  if (probe.status !== HELD) {
    throw new Error(`flock could not look at ${lock}: exit ${probe.status}`);
  }
  try {
    const record = JSON.parse(readFileSync(lock, 'utf8')) as {
      run_id?: string;
    };
    return record.run_id ?? 'a run whose lock record has no id';
  } catch {
    return 'a run whose lock record could not be read';
  }
}

/**
 * The clock of a test against the real server. The stub's tests move time to
 * let a run get on, so here moving time waits until the runs that the test
 * started have left `running` and the server has given the workspace lock back,
 * and throws at the ceiling if one has not. A run that stays `running` on
 * purpose, such as the one that another program holds, is named in `except`.
 */
export class SettleClock extends FakeClock {
  /** How many times a call to `advance` has waited, for a test. */
  waits = 0;
  private readonly runsDir: string;
  private readonly except: readonly string[];
  private readonly ceilingMs: number;

  constructor(
    runsDir: string,
    except: readonly string[] = [],
    ceilingMs: number = SETTLE_CEILING_MS,
  ) {
    super();
    this.runsDir = runsDir;
    this.except = except;
    this.ceilingMs = ceilingMs;
  }

  /** The id of a run that the test is still waiting for, if there is one. */
  private pending(): string | undefined {
    let runs: string[] = [];
    try {
      runs = readdirSync(this.runsDir);
    } catch {
      // No folder of runs yet, so no run and no lock.
      return undefined;
    }
    const running = runs
      .filter((run) => !this.except.includes(run))
      .find((run) => isRunning(this.runsDir, run));
    if (running !== undefined) return running;
    const holder = lockHolder(this.runsDir);
    if (holder === undefined || this.except.includes(holder)) return undefined;
    // A run that waits for a person holds the lock and goes on only when the test answers it, so it is as far as time
    // can take it. One that was asked to stop ends at its next look.
    const stopped = existsSync(join(this.runsDir, holder, 'stop'));
    return statusOf(this.runsDir, holder) === 'waiting' && !stopped
      ? undefined
      : holder;
  }

  override advance(): void {
    const sleep = new Int32Array(new SharedArrayBuffer(4));
    // The ceiling is read from the clock, not counted in sleeps: each poll also runs `flock`, which takes time.
    const started = Date.now();
    for (;;) {
      const pending = this.pending();
      if (pending === undefined) return;
      if (Date.now() - started >= this.ceilingMs) {
        throw new Error(
          `run ${pending} was still going ${this.ceilingMs} ms after time was moved`,
        );
      }
      Atomics.wait(sleep, 0, 0, POLL_MS);
      this.waits += 1;
    }
  }
}
