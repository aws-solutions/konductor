// SPDX-License-Identifier: Apache-2.0
/** Checks that moving time on the clock of the real-server suite waits for the runs to end. */
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SettleClock } from './settle-clock.ts';

let runs: string;

const state = (run: string, status: string): string => {
  mkdirSync(join(runs, run), { recursive: true });
  const file = join(runs, run, 'state.json');
  writeFileSync(file, JSON.stringify({ run_id: run, status }));
  return file;
};

beforeEach(() => {
  runs = mkdtempSync(join(tmpdir(), 'settle-clock-'));
});

afterEach(() => {
  rmSync(runs, { recursive: true, force: true });
});

describe('the clock of the real-server suite', () => {
  it('does not wait when no run is going', () => {
    const clock = new SettleClock(runs, [], 5_000);
    clock.advance();
    state('20261024-0412-00001', 'passed');
    clock.advance();
    expect(clock.waits).toBe(0);
  });

  it('does not wait when the runs folder is not there yet', () => {
    const clock = new SettleClock(join(runs, 'none'), [], 5_000);
    clock.advance();
    expect(clock.waits).toBe(0);
  });

  it('waits until a running run has left running', async () => {
    const file = state('20261024-0412-00001', 'running');
    // Another process ends the run once the clock has begun to wait, so what ends the wait is the file.
    const ender = spawn(
      'sh',
      [
        '-c',
        'sleep 0.3; printf \'{"status":"halted"}\' > "$0.tmp"; mv "$0.tmp" "$0"',
        file,
      ],
      { stdio: 'ignore' },
    );
    const done = new Promise((resolve) => ender.once('exit', resolve));
    const clock = new SettleClock(runs, [], 8_000);
    clock.advance();
    expect(clock.waits).toBeGreaterThan(0);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      status: 'halted',
    });
    await done;
  });

  it('does not wait for a run that is named as one that stays running', () => {
    state('20261024-0412-00001', 'running');
    const clock = new SettleClock(runs, ['20261024-0412-00001'], 8_000);
    clock.advance();
    expect(clock.waits).toBe(0);
  });

  it('gives up at the ceiling for a run that never ends', () => {
    state('20261024-0412-00001', 'running');
    const clock = new SettleClock(runs, [], 100);
    expect(() => clock.advance()).toThrow(
      /run 20261024-0412-00001 was still going 100 ms/,
    );
    // One look every 20 ms, up to the ceiling of 100 ms.
    expect(clock.waits).toBe(5);
  });

  it('waits for the lock to be given back after the run has ended', async () => {
    state('20261024-0412-00001', 'passed');
    const lock = join(runs, 'lock');
    const ready = join(runs, 'ready');
    writeFileSync(lock, JSON.stringify({ run_id: '20261024-0412-00001' }));
    // The holder tells the test it has the lock before the clock is asked to move.
    const holder = spawn(
      'flock',
      [lock, 'sh', '-c', 'touch "$0"; sleep 0.3', ready],
      { stdio: 'ignore' },
    );
    const done = new Promise((resolve) => holder.once('exit', resolve));
    while (!existsSync(ready)) await new Promise((r) => setTimeout(r, 10));
    const clock = new SettleClock(runs, [], 8_000);
    clock.advance();
    expect(clock.waits).toBeGreaterThan(0);
    await done;
  });

  it('does not wait for a lock held by a run that is named', async () => {
    const lock = join(runs, 'lock');
    const ready = join(runs, 'ready');
    writeFileSync(lock, JSON.stringify({ run_id: '20261024-0412-00001' }));
    const holder = spawn(
      'flock',
      [lock, 'sh', '-c', 'touch "$0"; sleep 1', ready],
      { stdio: 'ignore' },
    );
    const done = new Promise((resolve) => holder.once('exit', resolve));
    while (!existsSync(ready)) await new Promise((r) => setTimeout(r, 10));
    const clock = new SettleClock(runs, ['20261024-0412-00001'], 8_000);
    clock.advance();
    expect(clock.waits).toBe(0);
    await done;
  });

  it('throws at the ceiling for a lock that is never given back', async () => {
    const lock = join(runs, 'lock');
    const ready = join(runs, 'ready');
    writeFileSync(lock, JSON.stringify({ run_id: '20261024-0412-00002' }));
    const holder = spawn(
      'flock',
      [lock, 'sh', '-c', 'touch "$0"; sleep 1', ready],
      { stdio: 'ignore' },
    );
    const done = new Promise((resolve) => holder.once('exit', resolve));
    while (!existsSync(ready)) await new Promise((r) => setTimeout(r, 10));
    const clock = new SettleClock(runs, [], 100);
    expect(() => clock.advance()).toThrow(/run 20261024-0412-00002 was still/);
    await done;
  });
});
